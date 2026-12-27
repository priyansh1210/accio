"""Preview, place, track and cancel. Nothing is ordered without a confirmation id from a preview."""

import secrets
from datetime import datetime, timedelta
from typing import NotRequired, TypedDict
from uuid import UUID

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from app import limits
from app.accounts import User, group_host, lock_user
from app.cart import Cart, Refused, view_cart
from app.catalogue import NotFound

CONFIRMATION_MINUTES = 10
ACCEPTED_AFTER = timedelta(minutes=1)
PREPARING_AFTER = timedelta(minutes=2)
FINISHED = ("DELIVERED", "CANCELLED")

# With the items and the database's clock, so a list of orders is still one query.
SELECT_ORDER = """
    SELECT o.*, r.name AS restaurant_name, now() AS now,
           (SELECT json_agg(json_strip_nulls(json_build_object('dish_id', i.dish_id, 'name', i.name,
                                              'unit_price', i.unit_price, 'quantity', i.quantity,
                                              'ordered_by', i.ordered_by)) ORDER BY i.dish_id)
            FROM order_items i WHERE i.order_id = o.id) AS items
    FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
"""


class Preview(Cart):
    confirmation_id: str
    expires_in_minutes: int


class OrderItem(TypedDict):
    dish_id: str
    name: str
    unit_price: int
    quantity: int
    ordered_by: NotRequired[str]


class Order(TypedDict):
    order_id: str
    status: str
    restaurant_name: str
    items: list[OrderItem]
    delivery_fee: int
    total: int
    address: str
    placed_at: str
    minutes_left: int
    rating: int | None


class Placed(TypedDict):
    """An order, or status NEEDS_SECOND_CONFIRMATION with a new confirmation_id and no order_id."""

    status: str
    total: int
    message: NotRequired[str]
    confirmation_id: NotRequired[str]
    expires_in_minutes: NotRequired[int]
    order_id: NotRequired[str]
    restaurant_name: NotRequired[str]
    items: NotRequired[list[OrderItem]]
    delivery_fee: NotRequired[int]
    address: NotRequired[str]
    placed_at: NotRequired[str]
    minutes_left: NotRequired[int]


def preview_order(conn: psycopg.Connection, user_id: UUID) -> Preview:
    """Quote the cart and return a confirmation id for exactly that quote."""
    with conn.transaction():
        user = _lock_payer(conn, user_id)
        quote = view_cart(conn, user)
        if quote["problems"]:
            raise Refused(" ".join(quote["problems"]))
        return quote | _new_confirmation(conn, user_id, quote, asked_twice=False)


def place_order(conn: psycopg.Connection, user_id: UUID, confirmation_id: str) -> Placed:
    """Place the previewed order, or ask a second time if it is large or over budget."""
    limits.count(conn, f"order {user_id}", limit=60, minutes=60)  # orders are kept for good
    with conn.transaction():
        user = _lock_payer(conn, user_id)
        used = conn.execute(
            "SELECT id FROM orders WHERE user_id = %s AND confirmation_id = %s", (user_id, confirmation_id)
        ).fetchone()
        if used:
            raise Refused(f"This confirmation was already used for order {used[0]}. No new order was placed.")
        confirmation = conn.execute(
            """SELECT quote, asked_twice FROM confirmations
               WHERE user_id = %s AND id = %s AND expires_at > now()""",
            (user_id, confirmation_id),
        ).fetchone()
        if confirmation is None:
            raise Refused("This confirmation is not valid or has expired. Preview the order again.")
        quote, asked_twice = confirmation
        if view_cart(conn, user) != quote:
            raise Refused("The cart, prices or profile changed since the preview. Preview the order again.")

        if quote["ask_twice"] and not asked_twice:
            return {
                "status": "NEEDS_SECOND_CONFIRMATION",
                "message": " ".join(quote["warnings"]) + " Ask the user to confirm once more.",
                "total": quote["total"],
            } | _new_confirmation(conn, user_id, quote, asked_twice=True)

        order_id = "TW-" + secrets.token_hex(5).upper()
        conn.execute(
            """INSERT INTO orders (id, user_id, restaurant_id, confirmation_id, address, delivery_fee,
                                   total, prep_minutes, travel_minutes)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)""",
            (
                order_id, user_id, quote["restaurant_id"], confirmation_id, quote["address"],
                quote["delivery_fee"], quote["total"], quote["prep_minutes"], quote["travel_minutes"],
            ),
        )  # fmt: skip
        with conn.cursor() as cur:
            cur.executemany(
                """INSERT INTO order_items (order_id, dish_id, name, unit_price, quantity, ordered_by)
                   VALUES (%s, %s, %s, %s, %s, %s)""",
                [(order_id, i["dish_id"], i["name"], i["unit_price"], i["quantity"], i.get("ordered_by")) for i in quote["items"]],
            )
        conn.execute("DELETE FROM confirmations WHERE user_id = %s", (user_id,))
        conn.execute(
            """DELETE FROM cart_items WHERE user_id = %(id)s
               OR user_id IN (SELECT user_id FROM group_members WHERE host_id = %(id)s)""",
            {"id": user_id},
        )
        conn.execute("DELETE FROM groups WHERE host_id = %s", (user_id,))  # a group is for one order
        return track_order(conn, user_id, order_id)


def _lock_payer(conn: psycopg.Connection, user_id: UUID) -> User:
    """In a group order only the host can preview and order: it is their address and their money."""
    user = lock_user(conn, user_id)
    if group_host(conn, user_id) not in (None, user_id):
        raise Refused("Your dishes are in the group order. Only its host can preview and place it.")
    return user


def _new_confirmation(conn: psycopg.Connection, user_id: UUID, quote: dict, *, asked_twice: bool) -> dict:
    """Replace any earlier confirmation of this user."""
    confirmation_id = secrets.token_urlsafe(16)
    conn.execute(
        """INSERT INTO confirmations (user_id, id, quote, asked_twice, expires_at)
           VALUES (%s, %s, %s, %s, now() + make_interval(mins => %s))
           ON CONFLICT (user_id) DO UPDATE SET id = EXCLUDED.id, quote = EXCLUDED.quote,
               asked_twice = EXCLUDED.asked_twice, expires_at = EXCLUDED.expires_at""",
        (user_id, confirmation_id, Jsonb(quote), asked_twice, CONFIRMATION_MINUTES),
    )
    return {"confirmation_id": confirmation_id, "expires_in_minutes": CONFIRMATION_MINUTES}


def order_status(order: dict, now: datetime) -> str:
    """Work the status out from the clock, so there is no background job that can stop."""
    if order["cancelled_at"]:
        return "CANCELLED"
    age = now - order["placed_at"]
    ready = timedelta(minutes=order["prep_minutes"])
    if age >= ready + timedelta(minutes=order["travel_minutes"]):
        return "DELIVERED"
    if age >= ready:
        return "OUT_FOR_DELIVERY"
    if age >= PREPARING_AFTER:
        return "PREPARING"
    if age >= ACCEPTED_AFTER:
        return "ACCEPTED"
    return "PLACED"


def track_order(conn: psycopg.Connection, user_id: UUID, order_id: str) -> Order:
    return _describe(_load_order(conn, user_id, order_id))


def _describe(order: dict) -> Order:
    now = order["now"]
    status = order_status(order, now)
    arrives = order["placed_at"] + timedelta(minutes=order["prep_minutes"] + order["travel_minutes"])
    return {
        "order_id": order["id"],
        "status": status,
        "restaurant_name": order["restaurant_name"],
        "items": order["items"],
        "delivery_fee": order["delivery_fee"],
        "total": order["total"],
        "address": order["address"],
        "placed_at": order["placed_at"].isoformat(),
        "minutes_left": -((now - arrives) // timedelta(minutes=1)) if status not in FINISHED else 0,
        "rating": order["rating"],
    }


def recent_orders(conn: psycopg.Connection, user_id: UUID) -> list[Order]:
    """The last 50 orders, newest first."""
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(
            f"{SELECT_ORDER} WHERE o.user_id = %s ORDER BY o.placed_at DESC, o.id LIMIT 50", (user_id,)
        ).fetchall()
    return [_describe(row) for row in rows]


def rate_order(conn: psycopg.Connection, user_id: UUID, order_id: str, stars: int) -> Order:
    """Rate a delivered order. Rating again replaces the old stars."""
    status = track_order(conn, user_id, order_id)["status"]
    if status != "DELIVERED":
        raise Refused(f"This order is {status}. Only delivered orders can be rated.")
    conn.execute("UPDATE orders SET rating = %s WHERE id = %s", (stars, order_id))
    return track_order(conn, user_id, order_id)


def cancel_order(conn: psycopg.Connection, user_id: UUID, order_id: str) -> Order:
    """Cancel until the kitchen starts. Cancelling twice is harmless."""
    with conn.transaction():
        order = _load_order(conn, user_id, order_id, lock=True)
        status = order_status(order, order["now"])
        if status in ("PLACED", "ACCEPTED"):
            conn.execute("UPDATE orders SET cancelled_at = now() WHERE id = %s", (order_id,))
        elif status != "CANCELLED":
            raise Refused(f"This order is {status} and can no longer be cancelled.")
        return track_order(conn, user_id, order_id)


def _load_order(conn: psycopg.Connection, user_id: UUID, order_id: str, *, lock: bool = False) -> dict:
    """Someone else's order looks the same as a missing one."""
    with conn.cursor(row_factory=dict_row) as cur:
        order = cur.execute(
            f"{SELECT_ORDER} WHERE o.id = %s AND o.user_id = %s {'FOR UPDATE OF o' if lock else ''}",
            (order_id, user_id),
        ).fetchone()
    if order is None:
        raise NotFound(f"no order with id {order_id!r}")
    return order
