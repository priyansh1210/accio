"""Create the tables and load the dataset. Run: python -m app.seed"""

import json
import os
from pathlib import Path

import psycopg
from psycopg import sql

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


if __name__ == "__main__":
    with psycopg.connect(os.environ["DATABASE_URL"]) as connection:
        seed(connection)
    print("Seeded.")
