"""Search, menus, delivery time and delivery fee, always for one particular diner."""

import math
import re
from collections import defaultdict
from dataclasses import dataclass
from typing import TypedDict

import psycopg
from psycopg.rows import dict_row

from app.safety import violations

EARTH_RADIUS_KM = 6371
ROAD_FACTOR = 1.3  # roads are longer than a straight line
RIDER_KMH = 25
MAX_RESTAURANTS = 10
MAX_DISHES_EACH = 5
CITY_CENTRES = {
    "Bengaluru": (12.9716, 77.5946),
    "Mumbai": (19.0760, 72.8777),
    "Delhi": (28.6139, 77.2090),
    "Hyderabad": (17.3850, 78.4867),
    "Chennai": (13.0827, 80.2707),
    "Pune": (18.5204, 73.8567),
}


class NotFound(Exception):
    pass


class BadFilter(ValueError):
    pass


@dataclass(frozen=True)
class Diner:
    city: str
    lat: float
    lng: float
    diet: str
    allergens: frozenset[str]


class Dish(TypedDict):
    id: str
    name: str
    price: int
    veg_type: str
    jain_friendly: bool
    spice_level: int
    allergens: list[str]
    rating: float
    eta_minutes: int | None


class MenuDish(Dish):
    blocked_reasons: list[str]


class FoundRestaurant(TypedDict):
    id: str
    name: str
    cuisine: str
    rating: float
    is_open: bool
    open_hours: str
    delivery_fee: int
    dishes: list[Dish]


class SearchResult(TypedDict):
    total_restaurants: int
    restaurants: list[FoundRestaurant]
    blocked_for_safety: list[str]


class Menu(TypedDict):
    id: str
    name: str
    city: str
    cuisine: str
    rating: float
    is_open: bool
    open_hours: str
    delivers_to_you: bool
    delivery_fee: int | None
    dishes: list[MenuDish]


def road_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Haversine distance, stretched to approximate roads."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lng2 - lng1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_KM * math.asin(math.sqrt(h)) * ROAD_FACTOR


def travel_minutes(km: float) -> int:
    return math.ceil(km / RIDER_KMH * 60)


def delivery_fee(km: float) -> int:
    """Rupees: 20 for the first 3 km, then 5 for each further km started, at most 50."""
    return min(50, 20 + 5 * math.ceil(max(0, km - 3)))


def _words(text: str) -> set[str]:
    """Whole words, ignoring case and a plural s. Whole, so that "7" does not match "97"."""
    return {word.removesuffix("s") for word in re.findall(r"\w+", text.lower())}


def search_restaurants(
    conn: psycopg.Connection,
    diner: Diner,
    *,
    query: str = "",
    cuisine: str | None = None,
    veg_only: bool = False,
    max_total: int | None = None,
    min_rating: float | None = None,
    max_eta_minutes: int | None = None,
    min_spice: int | None = None,
    max_spice: int | None = None,
) -> SearchResult:
    """Find restaurants in the diner's city with dishes that fit the filters and are safe for them.

    max_total covers one dish plus the delivery fee. Closed restaurants appear only when
    searched for by name. If nothing safe was found, blocked_for_safety says what was ruled out.
    """
    with conn.cursor(row_factory=dict_row) as cur:
        cuisines = [r["cuisine"] for r in cur.execute("SELECT DISTINCT cuisine FROM restaurants ORDER BY 1")]
        if cuisine is not None and cuisine.lower() not in {c.lower() for c in cuisines}:
            raise BadFilter(f"unknown cuisine {cuisine!r}; choose from {', '.join(cuisines)}")
        rows = cur.execute(
            """SELECT d.*, r.name AS restaurant_name, r.cuisine, r.lat, r.lng,
                      r.rating AS restaurant_rating, r.is_open, r.open_hours
               FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
               WHERE r.city = %s AND (%s::text IS NULL OR lower(r.cuisine) = lower(%s))
               ORDER BY d.rating DESC, d.price, d.id""",
            (diner.city, cuisine, cuisine),
        ).fetchall()

    wanted = _words(query)
    found: dict[str, dict] = {}
    dishes = defaultdict(list)
    blocked: list[str] = []
    for row in rows:
        by_name = bool(wanted) and wanted <= _words(row["restaurant_name"])
        if not by_name and not (row["is_open"] and wanted <= _words(row["name"])):
            continue
        km = road_km(diner.lat, diner.lng, row["lat"], row["lng"])
        fee, eta = delivery_fee(km), row["prep_minutes"] + travel_minutes(km)
        if (
            (veg_only and row["veg_type"] != "veg")
            or (max_total is not None and row["price"] + fee > max_total)
            or (min_rating is not None and row["restaurant_rating"] < min_rating)
            or (max_eta_minutes is not None and eta > max_eta_minutes)
            or (min_spice is not None and row["spice_level"] < min_spice)
            or (max_spice is not None and row["spice_level"] > max_spice)
        ):
            continue
        if reasons := violations(row, diner.diet, diner.allergens):
            blocked += reasons
            continue
        found.setdefault(
            row["restaurant_id"],
            {
                "id": row["restaurant_id"],
                "name": row["restaurant_name"],
                "cuisine": row["cuisine"],
                "rating": row["restaurant_rating"],
                "is_open": row["is_open"],
                "open_hours": row["open_hours"],
                "delivery_fee": fee,
            },
        )
        dishes[row["restaurant_id"]].append(_dish(row, eta))

    ranked = sorted(found.values(), key=lambda r: (not r["is_open"], -r["rating"], r["id"]))
    return {
        "total_restaurants": len(ranked),
        "restaurants": [r | {"dishes": dishes[r["id"]][:MAX_DISHES_EACH]} for r in ranked[:MAX_RESTAURANTS]],
        "blocked_for_safety": [] if ranked else sorted(set(blocked))[:MAX_DISHES_EACH],
    }


def get_menu(conn: psycopg.Connection, diner: Diner, restaurant_id: str) -> Menu:
    """The full menu. Dishes the diner must not eat are listed with the reasons."""
    with conn.cursor(row_factory=dict_row) as cur:
        restaurant = cur.execute(
            """SELECT id, name, city, cuisine, rating, is_open, open_hours, lat, lng
               FROM restaurants WHERE id = %s""",
            (restaurant_id,),
        ).fetchone()
        if restaurant is None:
            raise NotFound(f"no restaurant with id {restaurant_id!r}")
        rows = cur.execute("SELECT * FROM dishes WHERE restaurant_id = %s ORDER BY id", (restaurant_id,)).fetchall()

    km = road_km(diner.lat, diner.lng, restaurant.pop("lat"), restaurant.pop("lng"))
    delivers = restaurant["city"] == diner.city
    return restaurant | {
        "delivers_to_you": delivers,
        "delivery_fee": delivery_fee(km) if delivers else None,
        "dishes": [
            _dish(row, row["prep_minutes"] + travel_minutes(km) if delivers else None)
            | {"blocked_reasons": violations(row, diner.diet, diner.allergens)}
            for row in rows
        ],
    }


def _dish(row: dict, eta: int | None) -> Dish:
    fields = ("id", "name", "price", "veg_type", "jain_friendly", "spice_level", "allergens", "rating")
    return {f: row[f] for f in fields} | {"eta_minutes": eta}
