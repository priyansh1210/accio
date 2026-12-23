"""The HTTP API. Routes check the shape of the input; the rules live in the other modules."""

import os
from collections.abc import Iterator
from contextlib import asynccontextmanager
from typing import Annotated, Literal, Self

import psycopg
from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from psycopg_pool import ConnectionPool
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from starlette.routing import Route
from starlette.types import Receive, Scope, Send

from app import accounts, cart, catalogue, limits, orders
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


def get_user(conn: Conn, bearer: Bearer) -> User:
    user = accounts.user_for_token(conn, bearer.credentials) if bearer else None
    if user is None:
        raise HTTPException(401, "missing, wrong or expired token", {"WWW-Authenticate": "Bearer"})
    return user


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
def sign_up(body: SignUp, conn: Conn, caller: Caller) -> Token:
    limits.count(conn, f"signup {caller}", limit=20, minutes=60)
    try:
        return Token(token=accounts.create_user(conn, body.profile.model_dump(), body.email, body.password))
    except accounts.EmailTaken:
        raise HTTPException(409, "an account with this email already exists") from None
    except accounts.BadLocation as error:
        raise HTTPException(422, str(error)) from None


@app.post("/api/auth/login")
def log_in(body: Login, conn: Conn, caller: Caller) -> Token:
    try:
        return Token(token=accounts.log_in(conn, body.email, body.password, caller))
    except accounts.BadCredentials:
        raise HTTPException(401, "wrong email or password") from None


@app.post("/api/auth/logout", status_code=204)
def log_out(conn: Conn, bearer: Bearer) -> None:
    if bearer:
        accounts.log_out(conn, bearer.credentials)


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


@app.get("/api/orders/{order_id}")
def track_order(order_id: OrderId, user: CurrentUser, conn: Conn) -> orders.Order:
    return orders.track_order(conn, user.id, order_id)


@app.post("/api/orders/{order_id}/cancel")
def cancel_order(order_id: OrderId, user: CurrentUser, conn: Conn) -> orders.Order:
    return orders.cancel_order(conn, user.id, order_id)
