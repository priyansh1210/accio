"""The cart, and the quote: what an order would cost and what is wrong with it."""

from typing import NotRequired, TypedDict
from uuid import UUID

import psycopg
from psycopg.rows import dict_row

from app.accounts import User, get_user, group_host, lock_user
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
    ordered_by: NotRequired[str]  # only in a group order: who gets how many
    yours: NotRequired[int]  # only in a group order: how many of them this user can change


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
    """Prices, fee and total, plus everything that would stop this cart from being ordered.

    In a group order: the dishes of everyone, each checked for the person who added it, delivered to the host.
    """
    host_id = group_host(conn, user.id)
    is_guest = host_id not in (None, user.id)
    payer = get_user(conn, host_id) if is_guest else user
    address = "the host of the group order" if is_guest else user.address
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(
            """SELECT d.*, c.quantity, r.name AS restaurant_name, r.city, r.is_open, r.lat, r.lng,
                      u.id AS eater_id, u.diet, u.allergens AS avoids, u.untracked_allergens, m.name AS eater
               FROM cart_items c
               JOIN users u ON u.id = c.user_id
               JOIN dishes d ON d.id = c.dish_id
               JOIN restaurants r ON r.id = d.restaurant_id
               LEFT JOIN group_members m ON m.user_id = c.user_id
               WHERE c.user_id = %s OR m.host_id = %s ORDER BY c.added_at, d.id""",
            (user.id, host_id),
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
            "address": address,
            "problems": ["Your cart is empty."],
            "warnings": [],
            "ask_twice": False,
        }

    place = rows[0]  # every item is from the same restaurant
    km = road_km(payer.lat, payer.lng, place["lat"], place["lng"])
    item_total = sum(row["price"] * row["quantity"] for row in rows)
    fee, prep, travel = delivery_fee(km), max(row["prep_minutes"] for row in rows), travel_minutes(km)
    total = item_total + fee

    problems = [
        f"{row['eater']}: {reason}" if host_id else reason
        for row in rows
        for reason in violations(row, row["diet"], set(row["avoids"]))
    ]
    if not place["is_open"]:
        problems.append(f"{place['restaurant_name']} is closed and cannot take orders.")
    if place["city"] != payer.city:
        problems.append(f"{place['restaurant_name']} does not deliver to {payer.city}.")

    warnings = []
    if host_id:  # without the allergy: that is free text, and the assistant of someone else would read it
        unchecked = dict.fromkeys(row["eater"] for row in rows if row["untracked_allergens"])
        warnings = [f"{name} has an allergy that we cannot check these dishes for." for name in unchecked]
    elif user.untracked_allergens:
        warnings.append(f"We cannot check these dishes for: {', '.join(user.untracked_allergens)}.")
    over_budget = payer.budget is not None and total > payer.budget
    if over_budget and not is_guest:  # the budget of the host is private
        warnings.append(f"The total of ₹{total} is above your budget of ₹{payer.budget}.")
    if total > ASK_TWICE_ABOVE:
        warnings.append(f"This is a large order: ₹{total}.")

    return {
        "restaurant_id": place["restaurant_id"],
        "restaurant_name": place["restaurant_name"],
        "items": [_line([row for row in rows if row["id"] == dish_id], user) for dish_id in dict.fromkeys(row["id"] for row in rows)],
        "item_total": item_total,
        "delivery_fee": fee,
        "total": total,
        "prep_minutes": prep,
        "travel_minutes": travel,
        "eta_minutes": prep + travel,
        "address": address,
        "problems": problems,
        "warnings": warnings,
        "ask_twice": total > ASK_TWICE_ABOVE or over_budget,
    }


def _line(rows: list[dict], user: User) -> CartItem:
    """One dish. In a group order several people may have added it."""
    quantity = sum(row["quantity"] for row in rows)
    line = CartItem(
        dish_id=rows[0]["id"], name=rows[0]["name"], quantity=quantity,
        unit_price=rows[0]["price"], line_total=rows[0]["price"] * quantity,
    )  # fmt: skip
    if rows[0]["eater"]:
        line["ordered_by"] = ", ".join(f"{row['eater']} × {row['quantity']}" for row in rows)
        line["yours"] = sum(row["quantity"] for row in rows if row["eater_id"] == user.id)
    return line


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
                """SELECT d.id, d.restaurant_id, c.quantity, c.user_id, r.name AS restaurant_name FROM cart_items c
                   JOIN dishes d ON d.id = c.dish_id JOIN restaurants r ON r.id = d.restaurant_id
                   LEFT JOIN group_members m ON m.user_id = c.user_id
                   WHERE c.user_id = %s OR m.host_id = %s""",
                (user.id, group_host(conn, user.id)),
            ).fetchall()

        if reasons := violations(dish, user.diet, user.allergens):
            raise Refused("; ".join(reasons))
        if not dish["is_open"]:
            raise Refused(f"{dish['restaurant_name']} is closed and cannot take orders.")
        if dish["city"] != user.city:
            raise Refused(f"{dish['restaurant_name']} does not deliver to {user.city}.")
        if in_cart and in_cart[0]["restaurant_id"] != dish["restaurant_id"]:
            if any(row["user_id"] != user.id for row in in_cart):
                raise Refused(f"This group order is from {in_cart[0]['restaurant_name']}. Choose something from there.")
            raise Refused(
                f"Your cart has dishes from {in_cart[0]['restaurant_name']}. "
                f"Empty it before ordering from {dish['restaurant_name']}."
            )
        already = next((row["quantity"] for row in in_cart if row["id"] == dish_id and row["user_id"] == user.id), 0)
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
            who = ", or somebody else in the group order added it" if group_host(conn, user.id) else ""
            raise NotFound(f"dish {dish_id!r} is not in the cart{who}")
        return view_cart(conn, user)


def clear_cart(conn: psycopg.Connection, user_id: UUID) -> Cart:
    with conn.transaction():
        user = lock_user(conn, user_id)
        conn.execute("DELETE FROM cart_items WHERE user_id = %s", (user_id,))
        return view_cart(conn, user)


def _check_quantity(asked: int, result: int) -> None:
    if asked < 1 or result > MAX_QUANTITY:
        raise Refused(f"The quantity of a dish must be between 1 and {MAX_QUANTITY}.")
