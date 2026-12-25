"""Create the tables, load the dataset and add the demo login. Run: python -m app.seed"""

import json
import os
from pathlib import Path

import psycopg
from psycopg import sql

from app import accounts

BACKEND = Path(__file__).parents[1]
COLUMNS = {
    "restaurants": [
        "id", "name", "city", "cuisine", "description", "lat", "lng",
        "rating", "open_hours", "is_open", "price_band",
    ],
    "dishes": [
        "id", "restaurant_id", "name", "veg_type", "jain_friendly", "spice_level",
        "allergens", "price", "prep_minutes", "rating",
    ],
}  # fmt: skip
# Public on purpose: it is in the README, so that reviewers can look around without signing up.
DEMO_EMAIL, DEMO_PASSWORD = "demo@twiggy.example", "twiggy-genie"
DEMO_PROFILE = {"address": "12 MG Road", "city": "Bengaluru", "diet": "veg", "allergens": ["peanut"], "budget": 500}


def seed(conn: psycopg.Connection) -> None:
    """Load everything or nothing. Running it again updates the rows in place."""
    with conn.transaction(), conn.cursor() as cur:
        cur.execute((BACKEND / "app" / "schema.sql").read_text(encoding="utf-8"))
        for table, columns in COLUMNS.items():
            rows = json.loads((BACKEND / "data" / f"{table}.json").read_text(encoding="utf-8"))
            query = sql.SQL("INSERT INTO {} ({}) VALUES ({}) ON CONFLICT (id) DO UPDATE SET {}").format(
                sql.Identifier(table),
                sql.SQL(", ").join(map(sql.Identifier, columns)),
                sql.SQL(", ").join(map(sql.Placeholder, columns)),
                sql.SQL(", ").join(sql.SQL("{0} = EXCLUDED.{0}").format(sql.Identifier(c)) for c in columns[1:]),
            )
            cur.executemany(query, rows)


def add_demo_user(conn: psycopg.Connection) -> None:
    try:
        accounts.create_user(conn, DEMO_PROFILE, DEMO_EMAIL, DEMO_PASSWORD)
    except accounts.EmailTaken:
        pass  # from an earlier run


if __name__ == "__main__":
    with psycopg.connect(os.environ["DATABASE_URL"]) as connection:
        seed(connection)
        add_demo_user(connection)
    print("Seeded.")
