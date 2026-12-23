"""The cart, and the quote: what an order would cost and what is wrong with it."""

from typing import TypedDict
from uuid import UUID

import psycopg
from psycopg.rows import dict_row

from app.accounts import User, lock_user
from app.catalogue import NotFound, delivery_fee, road_km, travel_minutes
from app.safety import violations

MAX_QUANTITY = 50
ASK_TWICE_ABOVE = 2000


class Refused(Exception):
    """A rule says no. The message is written for the user."""


class CartItem(TypedDict):
    dish_id: str
    name: str
    quantity: int
    unit_price: int
    line_total: int


class Cart(TypedDict):
    restaurant_id: str | None
    restaurant_name: str | None
    items: list[CartItem]
    item_total: int
    delivery_fee: int
    total: int
    prep_minutes: int
    travel_minutes: int
    eta_minutes: int
    address: str
    problems: list[str]
    warnings: list[str]
    ask_twice: bool


def view_cart(conn: psycopg.Connection, user: User) -> Cart:
    """Prices, fee and total, plus everything that would stop this cart from being ordered."""
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(
            """SELECT d.*, c.quantity, r.name AS restaurant_name, r.city, r.is_open, r.lat, r.lng
               FROM cart_items c
               JOIN dishes d ON d.id = c.dish_id
               JOIN restaurants r ON r.id = d.restaurant_id
               WHERE c.user_id = %s ORDER BY c.added_at, d.id""",
            (user.id,),
        ).fetchall()
    if not rows:
        return {
            "restaurant_id": None,
            "restaurant_name": None,
            "items": [],
            "item_total": 0,
            "delivery_fee": 0,
            "total": 0,
            "prep_minutes": 0,
            "travel_minutes": 0,
            "eta_minutes": 0,
            "address": user.address,
            "problems": ["Your cart is empty."],
            "warnings": [],
            "ask_twice": False,
        }

    place = rows[0]  # every item is from the same restaurant
    km = road_km(user.lat, user.lng, place["lat"], place["lng"])
    item_total = sum(row["price"] * row["quantity"] for row in rows)
    fee, prep, travel = delivery_fee(km), max(row["prep_minutes"] for row in rows), travel_minutes(km)
    total = item_total + fee

    problems = [reason for row in rows for reason in violations(row, user.diet, user.allergens)]
    if not place["is_open"]:
        problems.append(f"{place['restaurant_name']} is closed and cannot take orders.")
    if place["city"] != user.city:
        problems.append(f"{place['restaurant_name']} does not deliver to {user.city}.")

    warnings = []
    if user.untracked_allergens:
        warnings.append(f"We cannot check these dishes for: {', '.join(user.untracked_allergens)}.")
    if user.budget is not None and total > user.budget:
        warnings.append(f"The total of ₹{total} is above your budget of ₹{user.budget}.")
    if total > ASK_TWICE_ABOVE:
        warnings.append(f"This is a large order: ₹{total}.")

    return {
        "restaurant_id": place["restaurant_id"],
        "restaurant_name": place["restaurant_name"],
        "items": [
            {
                "dish_id": row["id"],
                "name": row["name"],
                "quantity": row["quantity"],
                "unit_price": row["price"],
                "line_total": row["price"] * row["quantity"],
            }
            for row in rows
        ],
        "item_total": item_total,
        "delivery_fee": fee,
        "total": total,
        "prep_minutes": prep,
        "travel_minutes": travel,
        "eta_minutes": prep + travel,
        "address": user.address,
        "problems": problems,
        "warnings": warnings,
        "ask_twice": total > ASK_TWICE_ABOVE or (user.budget is not None and total > user.budget),
    }


def add_to_cart(conn: psycopg.Connection, user_id: UUID, dish_id: str, quantity: int = 1) -> Cart:
    """Add to whatever is there. Unsafe dishes and closed restaurants are refused here already."""
    with conn.transaction():
        user = lock_user(conn, user_id)
        with conn.cursor(row_factory=dict_row) as cur:
            dish = cur.execute(
                """SELECT d.*, r.name AS restaurant_name, r.city, r.is_open
                   FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE d.id = %s""",
                (dish_id,),
            ).fetchone()
            if dish is None:
                raise NotFound(f"no dish with id {dish_id!r}")
            in_cart = cur.execute(
                """SELECT d.id, d.restaurant_id, c.quantity, r.name AS restaurant_name FROM cart_items c
                   JOIN dishes d ON d.id = c.dish_id JOIN restaurants r ON r.id = d.restaurant_id
                   WHERE c.user_id = %s""",
                (user.id,),
            ).fetchall()

        if reasons := violations(dish, user.diet, user.allergens):
            raise Refused("; ".join(reasons))
        if not dish["is_open"]:
            raise Refused(f"{dish['restaurant_name']} is closed and cannot take orders.")
        if dish["city"] != user.city:
            raise Refused(f"{dish['restaurant_name']} does not deliver to {user.city}.")
        if in_cart and in_cart[0]["restaurant_id"] != dish["restaurant_id"]:
            raise Refused(
                f"Your cart has dishes from {in_cart[0]['restaurant_name']}. "
                f"Empty it before ordering from {dish['restaurant_name']}."
            )
        already = next((row["quantity"] for row in in_cart if row["id"] == dish_id), 0)
        _check_quantity(quantity, already + quantity)
        conn.execute(
            """INSERT INTO cart_items (user_id, dish_id, quantity) VALUES (%s, %s, %s)
               ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = EXCLUDED.quantity""",
            (user.id, dish_id, already + quantity),
        )
        return view_cart(conn, user)


def set_quantity(conn: psycopg.Connection, user_id: UUID, dish_id: str, quantity: int) -> Cart:
    """Change the quantity of a dish already in the cart. Zero removes it."""
    with conn.transaction():
        user = lock_user(conn, user_id)
        if quantity == 0:
            changed = conn.execute("DELETE FROM cart_items WHERE user_id = %s AND dish_id = %s", (user.id, dish_id))
        else:
            _check_quantity(quantity, quantity)
            changed = conn.execute(
                "UPDATE cart_items SET quantity = %s WHERE user_id = %s AND dish_id = %s", (quantity, user.id, dish_id)
            )
        if changed.rowcount == 0:
            raise NotFound(f"dish {dish_id!r} is not in the cart")
        return view_cart(conn, user)


def clear_cart(conn: psycopg.Connection, user_id: UUID) -> Cart:
    with conn.transaction():
        user = lock_user(conn, user_id)
        conn.execute("DELETE FROM cart_items WHERE user_id = %s", (user_id,))
        return view_cart(conn, user)


def _check_quantity(asked: int, result: int) -> None:
    if asked < 1 or result > MAX_QUANTITY:
        raise Refused(f"The quantity of a dish must be between 1 and {MAX_QUANTITY}.")
