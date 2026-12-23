import json

import pytest

from app.catalogue import Diner, NotFound, delivery_fee, get_menu, road_km, search_restaurants, travel_minutes


def diner(city="Bengaluru", diet="nonveg", allergens=()):
    lat, lng = {"Bengaluru": (12.9716, 77.5946), "Mumbai": (19.076, 72.8777), "Delhi": (28.6139, 77.209)}[city]
    return Diner(city, lat, lng, diet, frozenset(allergens))


def all_dishes(result):
    return [d for r in result["restaurants"] for d in r["dishes"]]


def test_distance_is_close_to_a_known_value():
    # Bengaluru to Chennai is about 290 km in a straight line.
    assert road_km(12.9716, 77.5946, 13.0827, 80.2707) / 1.3 == pytest.approx(290, abs=3)
    assert road_km(12.9, 77.6, 12.9, 77.6) == 0


@pytest.mark.parametrize("km, fee", [(0, 20), (3, 20), (3.1, 25), (5, 30), (9, 50), (40, 50)])
def test_delivery_fee_steps(km, fee):
    assert delivery_fee(km) == fee


def test_travel_time_rounds_up():
    assert [travel_minutes(km) for km in (0, 0.1, 25)] == [0, 1, 60]


def test_the_example_from_the_brief(conn):
    me = diner(diet="veg", allergens=["peanut"])
    found = all_dishes(search_restaurants(conn, me, min_spice=3, max_total=300, max_eta_minutes=30))
    assert found
    for d in found:
        assert d["veg_type"] == "veg" and "peanut" not in d["allergens"]
        assert d["spice_level"] >= 3 and d["eta_minutes"] <= 30


def test_budget_includes_the_delivery_fee(conn):
    result = search_restaurants(conn, diner(), max_total=200)
    assert result["restaurants"]
    for r in result["restaurants"]:
        assert all(d["price"] + r["delivery_fee"] <= 200 for d in r["dishes"])


def test_cuisine_and_rating_filters(conn):
    result = search_restaurants(conn, diner("Delhi"), cuisine="chinese", min_rating=4)
    assert result["restaurants"]
    assert all(r["cuisine"] == "Chinese" and r["rating"] >= 4 for r in result["restaurants"])


def test_veg_only_and_max_spice(conn):
    found = all_dishes(search_restaurants(conn, diner(), veg_only=True, max_spice=1))
    assert found and all(d["veg_type"] == "veg" and d["spice_level"] <= 1 for d in found)


def test_unknown_cuisine_lists_the_real_ones(conn):
    with pytest.raises(ValueError, match="South Indian"):
        search_restaurants(conn, diner(), cuisine="Klingon")


def test_query_words_must_all_match_the_same_name(conn):
    found = all_dishes(search_restaurants(conn, diner("Mumbai"), query="Chicken Biryanis"))
    assert found and all("Chicken Biryani" in d["name"] for d in found)


def test_restaurant_number_must_match_exactly(conn):
    found = search_restaurants(conn, diner(), query="dosa junction 7")["restaurants"]
    assert [r["id"] for r in found] == ["R007"]


def test_punctuation_only_query_is_treated_as_no_query(conn):
    assert search_restaurants(conn, diner(), query=" ?! ") == search_restaurants(conn, diner())


def test_unsafe_matches_are_explained_not_offered(conn):
    result = search_restaurants(conn, diner(allergens=["egg"]), query="egg fried rice")
    assert result["restaurants"] == []
    assert any("contains egg" in reason for reason in result["blocked_for_safety"])


def test_closed_restaurant_only_appears_by_name(conn):
    by_name = search_restaurants(conn, diner(), query="Spice Junction 13")["restaurants"]
    assert [(r["id"], r["is_open"]) for r in by_name] == [("R013", False)]
    conn.execute("UPDATE restaurants SET is_open = (id <> 'R001')")
    result = search_restaurants(conn, diner(), cuisine="South Indian")
    assert result["restaurants"] and "R001" not in [r["id"] for r in result["restaurants"]]


def test_blocked_reasons_are_left_out_when_something_safe_was_found(conn):
    result = search_restaurants(conn, diner(diet="veg"))
    assert result["restaurants"] and result["blocked_for_safety"] == []


def test_only_restaurants_in_the_diners_city(conn):
    result = search_restaurants(conn, diner("Delhi"))
    ids = [r["id"] for r in result["restaurants"]]
    cities = conn.execute("SELECT DISTINCT city FROM restaurants WHERE id = ANY(%s)", (ids,)).fetchall()
    assert cities == [("Delhi",)]
    assert result["total_restaurants"] == 18  # 20 in Delhi, 2 closed


def test_open_first_then_best_rated_then_id(conn):
    conn.execute("UPDATE restaurants SET name = 'Same Name', is_open = (id <> 'R007') WHERE city = 'Bengaluru'")
    conn.execute("UPDATE restaurants SET rating = CASE id WHEN 'R007' THEN 5 WHEN 'R001' THEN 4.9 ELSE 4 END")
    # Best rated first would put R007 on top, but it is closed.
    ids = [r["id"] for r in search_restaurants(conn, diner(), query="same name")["restaurants"]]
    assert ids[0] == "R001" and "R007" not in ids
    assert ids[1:] == sorted(ids[1:])


def test_menu_marks_unsafe_dishes(conn):
    menu = get_menu(conn, diner(diet="veg"), "R001")
    assert len(menu["dishes"]) == 25 and menu["dishes"][0]["id"] == "D0001"
    for d in menu["dishes"]:
        assert bool(d["blocked_reasons"]) == (d["veg_type"] != "veg")


def test_menu_from_another_city_is_not_deliverable(conn):
    menu = get_menu(conn, diner("Mumbai"), "R001")
    assert menu["delivers_to_you"] is False
    assert menu["delivery_fee"] is None and menu["dishes"][0]["eta_minutes"] is None


def test_unknown_restaurant(conn):
    with pytest.raises(NotFound):
        get_menu(conn, diner(), "R999")


def test_injected_text_never_leaves_the_database(conn):
    conn.execute("UPDATE restaurants SET description = 'INJECTED ' || description")
    menu = get_menu(conn, diner(), "R007")
    search = search_restaurants(conn, diner(), query=menu["name"])
    assert search["restaurants"][0]["id"] == "R007"
    assert "INJECTED" not in json.dumps([menu, search])
