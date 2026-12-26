"""Limits on what one caller or one user can do."""

import ipaddress
import os
from uuid import UUID

import psycopg
from starlette.requests import Request


class TooMany(Exception):
    def __init__(self, seconds: int):
        super().__init__("Too many attempts. Try again later.")
        self.seconds = seconds


def count(conn: psycopg.Connection, key: str, limit: int, minutes: int, uses: int = 1) -> None:
    """Count one more use of key (or several), or raise TooMany. A single statement, so parallel calls cannot slip past."""
    used, seconds = conn.execute(
        """INSERT INTO rate_limits AS r (key, count, resets_at)
           VALUES (%s, %s, now() + make_interval(mins => %s))
           ON CONFLICT (key) DO UPDATE SET
               count = CASE WHEN r.resets_at <= now() THEN EXCLUDED.count ELSE r.count + EXCLUDED.count END,
               resets_at = CASE WHEN r.resets_at <= now() THEN EXCLUDED.resets_at ELSE r.resets_at END
           RETURNING count, ceil(extract(epoch FROM resets_at - now()))::int""",
        (key, uses, minutes),
    ).fetchone()
    if used > limit:
        raise TooMany(seconds)


def count_search(conn: psycopg.Connection, user_id: UUID) -> None:
    """Every search reads the whole menu of a city. One answer of Genie needs 8 at most."""
    count(conn, f"search {user_id}", limit=120, minutes=1)


def reset(conn: psycopg.Connection, key: str) -> None:
    """Forget this key, and tidy up expired ones. SKIP LOCKED keeps parallel clean-ups from blocking."""
    conn.execute(
        """DELETE FROM rate_limits WHERE key IN (
               SELECT key FROM rate_limits WHERE key = %s OR resets_at <= now() FOR UPDATE SKIP LOCKED)""",
        (key,),
    )


def caller_address(request: Request) -> str:
    """The caller's IP. X-Forwarded-For is trusted only on Vercel, which overwrites whatever was sent."""
    if os.environ.get("VERCEL"):
        address = request.headers.get("x-forwarded-for", "")
    else:
        address = request.client.host if request.client else ""
    try:
        ip = ipaddress.ip_address(address.strip())
    except ValueError:
        return "unknown"
    # One home or server usually gets a whole IPv6 /64, so count it as one caller.
    return str(ipaddress.ip_network((ip, 64), strict=False)) if ip.version == 6 else str(ip)
