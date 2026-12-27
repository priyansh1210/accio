"""Group orders. Everyone fills a cart of their own, under their own diet and allergens. The host orders them all together."""

import secrets
from typing import TypedDict
from uuid import UUID

import psycopg

from app.accounts import lock_user
from app.cart import Refused
from app.catalogue import NotFound

MAX_PEOPLE = 10


class Group(TypedDict):
    invite: str
    is_host: bool
    host: str
    people: list[str]


def view_group(conn: psycopg.Connection, user_id: UUID) -> Group | None:
    row = conn.execute(
        """SELECT g.code, g.host_id = %(id)s, (SELECT name FROM group_members WHERE user_id = g.host_id),
                  ARRAY(SELECT name FROM group_members WHERE host_id = g.host_id ORDER BY joined_at, name)
           FROM group_members m JOIN groups g USING (host_id) WHERE m.user_id = %(id)s""",
        {"id": user_id},
    ).fetchone()
    return Group(invite=row[0], is_host=row[1], host=row[2], people=row[3]) if row else None


def start_group(conn: psycopg.Connection, user_id: UUID, name: str) -> Group:
    with conn.transaction():
        lock_user(conn, user_id)
        _refuse_if_in_a_group(conn, user_id)
        # Whoever has the code can join, so nobody may be able to guess it.
        conn.execute("INSERT INTO groups (host_id, code) VALUES (%s, %s)", (user_id, secrets.token_urlsafe(16)))
        conn.execute("INSERT INTO group_members (user_id, host_id, name) VALUES (%s, %s, %s)", (user_id, user_id, name))
        return view_group(conn, user_id)


def join_group(conn: psycopg.Connection, user_id: UUID, invite: str, name: str) -> Group:
    with conn.transaction():
        found = conn.execute("SELECT host_id FROM groups WHERE code = %s", (invite,)).fetchone()
        if found is None:
            raise NotFound("This group order has ended, or the link is not complete.")
        host_id = found[0]
        user = lock_user(conn, user_id, also=host_id)  # so the host cannot order, and nobody else join, in between
        _refuse_if_in_a_group(conn, user_id)
        group = conn.execute(
            """SELECT u.city, ARRAY(SELECT lower(name) FROM group_members WHERE host_id = g.host_id)
               FROM groups g JOIN users u ON u.id = g.host_id WHERE g.code = %s""",
            (invite,),
        ).fetchone()
        if group is None:
            raise NotFound("This group order has ended.")
        city, names = group
        if len(names) >= MAX_PEOPLE:
            raise Refused(f"This group order is full: {MAX_PEOPLE} people at most.")
        if name.lower() in names:
            raise Refused(f"There is already a {name} in this group order. Please use another name.")
        if city != user.city:
            raise Refused(f"This group order is delivered in {city}, and your profile says {user.city}.")
        conn.execute("INSERT INTO group_members (user_id, host_id, name) VALUES (%s, %s, %s)", (user_id, host_id, name))
        (restaurants,) = conn.execute(
            """SELECT count(DISTINCT d.restaurant_id) FROM cart_items c JOIN dishes d ON d.id = c.dish_id
               JOIN group_members m USING (user_id) WHERE m.host_id = %s""",
            (host_id,),
        ).fetchone()
        if restaurants > 1:
            raise Refused("Your cart has dishes from another restaurant than this group order. Empty it before you join.")
        return view_group(conn, user_id)


def leave_group(conn: psycopg.Connection, user_id: UUID) -> None:
    """Everyone keeps their own dishes. If the host leaves, the group order ends for all."""
    with conn.transaction():
        lock_user(conn, user_id)
        conn.execute("DELETE FROM groups WHERE host_id = %s", (user_id,))
        conn.execute("DELETE FROM group_members WHERE user_id = %s", (user_id,))


def _refuse_if_in_a_group(conn: psycopg.Connection, user_id: UUID) -> None:
    if view_group(conn, user_id):
        raise Refused("You are already in a group order. Leave it first.")
