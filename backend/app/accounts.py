"""Users, passwords and bearer tokens. The same token works for the web API and for MCP."""

import hashlib
import hmac
import secrets
from dataclasses import dataclass
from uuid import UUID

import psycopg
from psycopg.rows import dict_row

from app import limits
from app.catalogue import CITY_CENTRES, Diner, road_km
from app.safety import normalise_allergens

TOKEN_DAYS = 30
LOGIN_WINDOW_MINUTES = 15
MAX_LOGINS_SAME_PLACE = 10  # one email from one address
MAX_LOGINS_PER_ADDRESS = 100
MAX_LOGINS_PER_EMAIL = 100  # guesses spread over many addresses
MAX_KM_FROM_CENTRE = 60
SALT_BYTES = 16


class EmailTaken(Exception):
    pass


class BadCredentials(Exception):
    pass


class BadLocation(ValueError):
    pass


@dataclass(frozen=True)
class User(Diner):
    id: UUID
    email: str | None
    address: str
    untracked_allergens: tuple[str, ...]
    budget: int | None


def hash_password(password: str, salt: bytes) -> bytes:
    """Salt followed by scrypt. Slow and memory-hungry on purpose, so guessing is expensive."""
    key = hashlib.scrypt(password.encode(), salt=salt, n=2**15, r=8, p=3, maxmem=64 * 1024 * 1024)
    return salt + key


# Checked when the email is unknown, so that both cases take the same time.
_DUMMY_HASH = hash_password(secrets.token_hex(), secrets.token_bytes(SALT_BYTES))


def _profile_columns(
    *, city: str, diet: str, allergens: list[str], budget: int | None,
    address: str | None = None, lat: float | None = None, lng: float | None = None,
) -> dict:  # fmt: skip
    """Turn what the user typed into column values. Without coordinates, use the city centre."""
    centre = CITY_CENTRES[city]
    if lat is None or lng is None:
        lat, lng = centre
    elif road_km(*centre, lat, lng) > MAX_KM_FROM_CENTRE:
        raise BadLocation(f"that location is not in {city}")
    tracked, untracked = normalise_allergens(allergens)
    return {
        "city": city, "diet": diet, "budget": budget, "address": address or f"{city} city centre", "lat": lat, "lng": lng,
        "allergens": sorted(tracked), "untracked_allergens": sorted(untracked),
    }  # fmt: skip


def create_user(conn: psycopg.Connection, profile: dict, email: str | None = None, password: str | None = None) -> str:
    """Create a user and return a token. Without an email it is a test user who cannot log in."""
    row = _profile_columns(**profile) | {
        "email": email,
        "password_hash": hash_password(password, secrets.token_bytes(SALT_BYTES)) if password else None,
    }
    try:
        with conn.transaction():
            (user_id,) = conn.execute(
                """INSERT INTO users (email, password_hash, address, city, lat, lng, diet,
                                      allergens, untracked_allergens, budget)
                   VALUES (%(email)s, %(password_hash)s, %(address)s, %(city)s, %(lat)s, %(lng)s, %(diet)s,
                           %(allergens)s, %(untracked_allergens)s, %(budget)s)
                   RETURNING id""",
                row,
            ).fetchone()
            return _issue_token(conn, user_id)
    except psycopg.errors.UniqueViolation:
        raise EmailTaken from None


def update_profile(conn: psycopg.Connection, user_id: UUID, profile: dict) -> None:
    conn.execute(
        """UPDATE users SET address = %(address)s, city = %(city)s, lat = %(lat)s, lng = %(lng)s,
                  diet = %(diet)s, allergens = %(allergens)s,
                  untracked_allergens = %(untracked_allergens)s, budget = %(budget)s
           WHERE id = %(id)s""",
        _profile_columns(**profile) | {"id": user_id},
    )


def log_in(conn: psycopg.Connection, email: str, password: str, address: str, device: str = "") -> str:
    """Return a new token, or raise the same error for a wrong email and a wrong password.

    Attempts are counted before the password is checked. Counting per address as well as per email
    means a stranger who guesses wrong locks out themselves, not the owner of the account. Guesses
    from many addresses do block the email for a while, but not for a browser that has logged in before:
    it sends its device code and is counted apart.
    """
    same_place = f"login {address} {email}"
    # The address first: the other two keys hold an email that the caller makes up, and each new one is a new row.
    limits.count(conn, f"login {address}", MAX_LOGINS_PER_ADDRESS, LOGIN_WINDOW_MINUTES)
    limits.count(conn, same_place, MAX_LOGINS_SAME_PLACE, LOGIN_WINDOW_MINUTES)
    row = conn.execute("SELECT id, password_hash FROM users WHERE email = %s", (email,)).fetchone()
    user_id, stored = row or (None, _DUMMY_HASH)
    known = "known " if hmac.compare_digest(device.encode(), _device_code(stored).encode()) else ""
    limits.count(conn, f"{known}login {email}", MAX_LOGINS_PER_EMAIL, LOGIN_WINDOW_MINUTES)
    matches = hmac.compare_digest(hash_password(password, stored[:SALT_BYTES]), stored)
    if user_id is None or not matches:
        raise BadCredentials
    limits.reset(conn, same_place)
    with conn.transaction():
        conn.execute("DELETE FROM tokens WHERE user_id = %s AND expires_at <= now()", (user_id,))
        return _issue_token(conn, user_id)


def device_code(conn: psycopg.Connection, token: str) -> str:
    """Shows at a later login that this browser has been in this account before. It opens nothing by itself."""
    (stored,) = conn.execute(
        "SELECT password_hash FROM users u JOIN tokens t ON t.user_id = u.id WHERE t.hash = %s", (_token_hash(token),)
    ).fetchone()
    return _device_code(stored)


def _device_code(password_hash: bytes) -> str:
    """Made from the hash, so there is nothing to store, nobody can guess it, and a new password ends it."""
    return hmac.new(password_hash, b"device", "sha256").hexdigest()


def _issue_token(conn: psycopg.Connection, user_id: UUID) -> str:
    token = secrets.token_urlsafe(32)
    conn.execute(
        "INSERT INTO tokens (hash, user_id, expires_at) VALUES (%s, %s, now() + make_interval(days => %s))",
        (_token_hash(token), user_id, TOKEN_DAYS),
    )
    return token


def _token_hash(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


def user_for_token(conn: psycopg.Connection, token: str) -> User | None:
    return _load_user(
        conn,
        "JOIN tokens t ON t.user_id = u.id WHERE t.hash = %s AND t.expires_at > now()",
        _token_hash(token),
    )


def get_user(conn: psycopg.Connection, user_id: UUID) -> User | None:
    return _load_user(conn, "WHERE u.id = %s", user_id)


def lock_user(conn: psycopg.Connection, user_id: UUID, also: UUID | None = None) -> User:
    """Re-read the user and make other cart, order and profile changes of theirs wait.

    Call it first in the transaction: the profile read at login may be out of date.
    In a group order the host is locked as well, so that nobody changes a dish while the host orders.
    Always in the order of their ids, so that two people can never wait for each other.
    """
    while True:
        with conn.transaction() as attempt:
            host_id = also or group_host(conn, user_id)
            conn.execute("SELECT 1 FROM users WHERE id = ANY(%s) ORDER BY id FOR UPDATE", ([user_id, host_id or user_id],))
            if also or group_host(conn, user_id) in (host_id, None, user_id):
                return get_user(conn, user_id)
            raise psycopg.Rollback(attempt)  # they joined a group while we waited: let go, and lock its host as well


def group_host(conn: psycopg.Connection, user_id: UUID) -> UUID | None:
    """The host of the group order that this user is in. The host is in it too."""
    row = conn.execute("SELECT host_id FROM group_members WHERE user_id = %s", (user_id,)).fetchone()
    return row[0] if row else None


def _load_user(conn: psycopg.Connection, condition: str, value: bytes | UUID) -> User | None:
    with conn.cursor(row_factory=dict_row) as cur:
        row = cur.execute(
            f"""SELECT u.id, u.email, u.address, u.city, u.lat, u.lng, u.diet, u.allergens,
                       u.untracked_allergens, u.budget
                FROM users u {condition}""",
            (value,),
        ).fetchone()
    if row is None:
        return None
    row["allergens"] = frozenset(row["allergens"])
    row["untracked_allergens"] = tuple(row["untracked_allergens"])
    return User(**row)


def log_out(conn: psycopg.Connection, token: str) -> None:
    conn.execute("DELETE FROM tokens WHERE hash = %s", (_token_hash(token),))
