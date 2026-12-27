"""The HTTP API. Routes check the shape of the input; the rules live in the other modules."""

import asyncio
import json
import os
import time
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from functools import partial
from typing import Annotated, Literal, Self, TypedDict

import psycopg
from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from psycopg_pool import ConnectionPool
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from starlette.concurrency import run_in_threadpool
from starlette.routing import Route
from starlette.types import Receive, Scope, Send

from app import accounts, cart, catalogue, groups, limits, orders
from app.accounts import User
from app.inputs import (
    NO_NUL,
    ConfirmationId,
    Cuisine,
    DishId,
    MaxEta,
    MaxSpice,
    MaxTotal,
    MinRating,
    MinSpice,
    NewQuantity,
    OrderId,
    Quantity,
    RestaurantId,
    SearchText,
    Stars,
    VegOnly,
)
from app.mcp_server import build_mcp
from app.safety import DIETS


@asynccontextmanager
async def lifespan(app: FastAPI):
    # autocommit: a write is saved before the response is sent. Without it, the pool would commit
    # after "OK" had already gone out. Multi-step writes open a transaction themselves.
    # prepare_threshold: Neon's pooled connections do not keep prepared statements.
    # check: replaces connections that Neon dropped while the database was asleep.
    with ConnectionPool(
        os.environ["DATABASE_URL"],
        min_size=0,
        max_size=10,
        timeout=10,
        kwargs={"autocommit": True, "prepare_threshold": None},
        check=ConnectionPool.check_connection,
    ) as pool:
        app.state.pool = pool
        # Built here because its session manager can only be started once.
        server, app.state.mcp = build_mcp(pool)
        async with server.session_manager.run():
            yield


class McpEndpoint:
    """Hand /mcp to the MCP app. /mcp/ works too: a redirect would make clients drop their token."""

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        await scope["app"].state.mcp({**scope, "path": "/mcp", "raw_path": b"/mcp"}, receive, send)


app = FastAPI(
    title="Twiggy Commerce API",
    lifespan=lifespan,
    routes=[Route("/mcp", McpEndpoint()), Route("/mcp/", McpEndpoint())],
)


@app.exception_handler(RequestValidationError)
def invalid_request(_: Request, error: RequestValidationError) -> JSONResponse:
    """Say what is wrong without echoing the input, which may be a password."""
    return JSONResponse({"detail": [{"loc": e["loc"], "msg": e["msg"]} for e in error.errors()]}, 422)


@app.exception_handler(catalogue.NotFound)
def not_found(_: Request, error: catalogue.NotFound) -> JSONResponse:
    return JSONResponse({"detail": str(error)}, 404)


@app.exception_handler(cart.Refused)
def refused(_: Request, error: cart.Refused) -> JSONResponse:
    return JSONResponse({"detail": str(error)}, 409)


@app.exception_handler(limits.TooMany)
def too_many(_: Request, error: limits.TooMany) -> JSONResponse:
    return JSONResponse({"detail": str(error)}, 429, {"Retry-After": str(error.seconds)})


def get_conn(request: Request) -> Iterator[psycopg.Connection]:
    with request.app.state.pool.connection() as conn:
        yield conn


Conn = Annotated[psycopg.Connection, Depends(get_conn)]
Bearer = Annotated[HTTPAuthorizationCredentials | None, Depends(HTTPBearer(auto_error=False))]


COOKIE = "twiggy_token"
DEVICE_COOKIE = "twiggy_device"
WATCH_EVERY_SECONDS = 2
STREAM_SECONDS = 45  # Vercel ends the function after 60. The browser reconnects by itself.


def get_token(request: Request, bearer: Bearer) -> str | None:
    """The bearer token, or our own web app's cookie. If there is an Authorization header, only it counts."""
    if "authorization" in request.headers:
        return bearer.credentials if bearer else None
    return request.cookies.get(COOKIE)


SentToken = Annotated[str | None, Depends(get_token)]


def remember(conn: psycopg.Connection, response: Response, token: str) -> None:
    """Keep the web app signed in, and know this browser again at a later login.

    Page scripts cannot read these cookies and other sites cannot make a browser send them.
    """
    day = 24 * 60 * 60
    safe = {"httponly": True, "samesite": "strict", "secure": bool(os.environ.get("VERCEL"))}  # local development has no https
    response.set_cookie(COOKIE, token, max_age=accounts.TOKEN_DAYS * day, **safe)
    response.set_cookie(DEVICE_COOKIE, accounts.device_code(conn, token), max_age=365 * day, path="/api/auth", **safe)


def user_or_401(conn: psycopg.Connection, token: str | None) -> User:
    user = accounts.user_for_token(conn, token) if token else None
    if user is None:
        raise HTTPException(401, "missing, wrong or expired token", {"WWW-Authenticate": "Bearer"})
    return user


def get_user(conn: Conn, token: SentToken) -> User:
    return user_or_401(conn, token)


Caller = Annotated[str, Depends(limits.caller_address)]
CurrentUser = Annotated[User, Depends(get_user)]


class Profile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    city: Literal[*catalogue.CITY_CENTRES]
    diet: Literal[*DIETS]
    allergens: list[Annotated[str, StringConstraints(max_length=50)]] = Field(default=[], max_length=30)
    budget: int | None = Field(default=None, gt=0, le=100_000)


class FullProfile(Profile):
    address: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300, pattern=NO_NUL)]
    lat: float | None = Field(default=None, ge=-90, le=90)
    lng: float | None = Field(default=None, ge=-180, le=180)

    @model_validator(mode="after")
    def both_or_neither(self) -> Self:
        if (self.lat is None) != (self.lng is None):
            raise ValueError("send both lat and lng, or neither")
        return self


Email = Annotated[
    str,
    StringConstraints(strip_whitespace=True, to_lower=True, max_length=254, pattern=r"^[^@\s\x00]+@[^@\s\x00]+\.[^@\s\x00]+$"),
]


class Login(BaseModel):
    email: Email
    password: str = Field(max_length=128)


class SignUp(BaseModel):
    email: Email
    password: str = Field(min_length=8, max_length=128)
    profile: FullProfile


class Token(BaseModel):
    token: str


@app.post("/api/auth/signup", status_code=201)
def sign_up(body: SignUp, conn: Conn, caller: Caller, response: Response) -> Token:
    count = partial(limits.count, conn, f"signup {caller}", limit=20, minutes=60)
    count()
    try:
        token = accounts.create_user(conn, body.profile.model_dump(), body.email, body.password)
    except accounts.EmailTaken:
        # This tells the caller that the email has an account, so it costs as much as four sign-ups.
        count(uses=3)
        raise HTTPException(409, "an account with this email already exists") from None
    except accounts.BadLocation as error:
        raise HTTPException(422, str(error)) from None
    remember(conn, response, token)
    return Token(token=token)


@app.post("/api/auth/login")
def log_in(body: Login, conn: Conn, caller: Caller, request: Request, response: Response) -> Token:
    try:
        token = accounts.log_in(conn, body.email, body.password, caller, request.cookies.get(DEVICE_COOKIE, ""))
    except accounts.BadCredentials:
        raise HTTPException(401, "wrong email or password") from None
    remember(conn, response, token)
    return Token(token=token)


@app.post("/api/auth/logout", status_code=204)
def log_out(conn: Conn, token: SentToken, response: Response) -> None:
    if token:
        accounts.log_out(conn, token)
        response.delete_cookie(COOKIE)  # only for who sent it, or a form on another site could log people out


@app.post("/api/eval/token")
def eval_token(body: Profile, conn: Conn, caller: Caller) -> Token:
    """Required by the brief: a fresh user with this profile. Public, so it grants nothing but itself."""
    limits.count(conn, f"eval {caller}", limit=300, minutes=60)
    return Token(token=accounts.create_user(conn, body.model_dump()))


@app.get("/api/me")
def me(user: CurrentUser) -> User:
    return user


@app.put("/api/me")
def update_me(body: FullProfile, user: CurrentUser, conn: Conn) -> None:
    try:
        accounts.update_profile(conn, user.id, body.model_dump())
    except accounts.BadLocation as error:
        raise HTTPException(422, str(error)) from None


class Filters(BaseModel):
    model_config = ConfigDict(extra="forbid")

    query: SearchText = ""
    cuisine: Cuisine = None
    veg_only: VegOnly = False
    max_total: MaxTotal = None
    min_rating: MinRating = None
    max_eta_minutes: MaxEta = None
    min_spice: MinSpice = None
    max_spice: MaxSpice = None


@app.get("/api/restaurants")
def search(filters: Annotated[Filters, Query()], user: CurrentUser, conn: Conn) -> catalogue.SearchResult:
    limits.count_search(conn, user.id)
    try:
        return catalogue.search_restaurants(conn, user, **filters.model_dump())
    except catalogue.BadFilter as error:
        raise HTTPException(422, str(error)) from None


@app.get("/api/restaurants/{restaurant_id}/menu")
def menu(restaurant_id: RestaurantId, user: CurrentUser, conn: Conn) -> catalogue.Menu:
    return catalogue.get_menu(conn, user, restaurant_id)


class NewItem(BaseModel):
    dish_id: DishId
    quantity: Quantity = 1


class ChangedItem(BaseModel):
    quantity: NewQuantity


class Confirmation(BaseModel):
    confirmation_id: ConfirmationId


class Rating(BaseModel):
    stars: Stars


@app.get("/api/cart")
def view_cart(user: CurrentUser, conn: Conn) -> cart.Cart:
    return cart.view_cart(conn, user)


@app.post("/api/cart/items")
def add_to_cart(body: NewItem, user: CurrentUser, conn: Conn) -> cart.Cart:
    return cart.add_to_cart(conn, user.id, body.dish_id, body.quantity)


@app.put("/api/cart/items/{dish_id}")
def set_quantity(dish_id: DishId, body: ChangedItem, user: CurrentUser, conn: Conn) -> cart.Cart:
    return cart.set_quantity(conn, user.id, dish_id, body.quantity)


@app.delete("/api/cart")
def clear_cart(user: CurrentUser, conn: Conn) -> cart.Cart:
    return cart.clear_cart(conn, user.id)


@app.post("/api/orders/preview")
def preview_order(user: CurrentUser, conn: Conn) -> orders.Preview:
    return orders.preview_order(conn, user.id)


@app.post("/api/orders", response_model_exclude_unset=True)
def place_order(body: Confirmation, user: CurrentUser, conn: Conn) -> orders.Placed:
    return orders.place_order(conn, user.id, body.confirmation_id)


@app.get("/api/orders")
def recent_orders(user: CurrentUser, conn: Conn) -> list[orders.Order]:
    return orders.recent_orders(conn, user.id)


@app.get("/api/orders/events")
async def order_events(request: Request, token: SentToken) -> StreamingResponse:
    """Live tracking as server-sent events: the list of orders again whenever something in it changes.

    Ends when nothing is on its way any more. Takes a connection only for each look, never while
    waiting, and checks the token each time, so logging out ends the stream.
    """

    def look(first: bool = False) -> list[orders.Order]:
        with request.app.state.pool.connection() as conn:
            user = user_or_401(conn, token)
            if first:  # a browser opens one a minute, and one each time the user comes back to the page
                limits.count(conn, f"stream {user.id}", limit=60, minutes=5)
            return orders.recent_orders(conn, user.id)

    now = await run_in_threadpool(look, True)

    async def events() -> AsyncIterator[str]:
        latest, sent, end = now, None, time.monotonic() + STREAM_SECONDS
        yield "retry: 1000\n\n"
        while True:
            if latest != sent:
                yield f"data: {json.dumps(latest)}\n\n"
                sent = latest
            if all(order["status"] in orders.FINISHED for order in latest) or time.monotonic() > end:
                return
            await asyncio.sleep(WATCH_EVERY_SECONDS)
            try:
                latest = await run_in_threadpool(look)
            except HTTPException:
                return

    # no-transform: compression would hold events back.
    return StreamingResponse(events(), media_type="text/event-stream", headers={"Cache-Control": "no-cache, no-transform"})


@app.get("/api/orders/{order_id}")
def track_order(order_id: OrderId, user: CurrentUser, conn: Conn) -> orders.Order:
    return orders.track_order(conn, user.id, order_id)


@app.post("/api/orders/{order_id}/cancel")
def cancel_order(order_id: OrderId, user: CurrentUser, conn: Conn) -> orders.Order:
    return orders.cancel_order(conn, user.id, order_id)


@app.put("/api/orders/{order_id}/rating")
def rate_order(order_id: OrderId, body: Rating, user: CurrentUser, conn: Conn) -> orders.Order:
    return orders.rate_order(conn, user.id, order_id, body.stars)


# Friends see this name, and so may the assistant of the host. Letters only leaves little room for instructions.
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=20, pattern=r"^\p{L}[\p{L}\p{M} .'-]*$")]


class NewGroup(BaseModel):
    name: Name


class Joining(NewGroup):
    invite: str = Field(max_length=50, pattern=NO_NUL)


@app.get("/api/group")
def view_group(user: CurrentUser, conn: Conn) -> groups.Group | None:
    return groups.view_group(conn, user.id)


@app.post("/api/group", status_code=201)
def start_group(body: NewGroup, user: CurrentUser, conn: Conn) -> groups.Group:
    return groups.start_group(conn, user.id, body.name)


@app.post("/api/group/join")
def join_group(body: Joining, user: CurrentUser, conn: Conn) -> groups.Group:
    return groups.join_group(conn, user.id, body.invite, body.name)


@app.delete("/api/group", status_code=204)
def leave_group(user: CurrentUser, conn: Conn) -> None:
    groups.leave_group(conn, user.id)


class ChatTurn(TypedDict):
    user: User
    group: groups.Group | None
    cart: cart.Cart
    orders: list[orders.Order]


@app.post("/api/chat/turn")
def chat_turn(user: CurrentUser, conn: Conn) -> ChatTurn:
    """What Genie needs to know before it answers. Counted, because all users share one AI allowance."""
    limits.count(conn, f"chat {user.id}", limit=30, minutes=60)
    return {
        "user": user,
        "group": groups.view_group(conn, user.id),
        "cart": cart.view_cart(conn, user),
        "orders": orders.recent_orders(conn, user.id),
    }
