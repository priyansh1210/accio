import json
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import pytest

from app.orders import order_status

DOSA = {"dish_id": "D0001", "quantity": 1}  # R001, ₹343, veg, no allergens, 10 minutes


def fill(call, **item):
    return call("POST", "/api/cart/items", **(DOSA | item))


def preview(call, code=200):
    return call("POST", "/api/orders/preview", code)


def place(call, confirmation_id, code=200):
    return call("POST", "/api/orders", code, confirmation_id=confirmation_id)


def order(call):
    fill(call)
    return place(call, preview(call)["confirmation_id"])


# Cart


def test_cart_adds_up(shopper):
    call = shopper()
    fill(call)
    cart = fill(call, dish_id="D0005", quantity=2)
    assert [(i["dish_id"], i["quantity"], i["line_total"]) for i in cart["items"]] == [("D0001", 1, 343), ("D0005", 2, 572)]
    assert cart["item_total"] == 915 and cart["total"] == 915 + cart["delivery_fee"]
    assert cart["eta_minutes"] == 30 + cart["travel_minutes"]  # dishes cook together, so the slowest counts
    assert call("GET", "/api/cart") == cart


def test_make_it_two_then_remove(shopper):
    call = shopper()
    fill(call)
    assert fill(call)["items"][0]["quantity"] == 2
    assert call("PUT", "/api/cart/items/D0001", quantity=5)["items"][0]["quantity"] == 5
    assert call("PUT", "/api/cart/items/D0001", quantity=0)["items"] == []
    call("PUT", "/api/cart/items/D0001", 404, quantity=1)


@pytest.mark.parametrize(
    "profile, dish, reason",
    [
        ({"allergens": ["Peanuts"]}, "D0156", "contains peanut"),
        ({"diet": "veg"}, "D0002", "nonveg"),
        ({"diet": "veg"}, "D0159", "egg"),
        ({"diet": "jain"}, "D0001", "not Jain-friendly"),
        ({}, "D0301", "closed"),
        ({"city": "Mumbai"}, "D0001", "does not deliver to Mumbai"),
    ],
)
def test_dishes_the_user_must_not_get(shopper, profile, dish, reason):
    call = shopper(**profile)
    assert reason in fill_refused(call, dish)
    assert call("GET", "/api/cart")["items"] == []


def fill_refused(call, dish, quantity=1):
    return call("POST", "/api/cart/items", 409, dish_id=dish, quantity=quantity)["detail"]


def test_one_restaurant_per_cart(shopper):
    call = shopper()
    fill(call)
    assert "Empty it before" in fill_refused(call, "D0151")
    assert call("DELETE", "/api/cart")["items"] == []
    assert fill(call, dish_id="D0151")["restaurant_id"] == "R007"


def test_quantity_limits(shopper):
    call = shopper()
    fill(call, quantity=50)
    fill_refused(call, "D0001")
    for quantity in (0, -1, 51):
        call("POST", "/api/cart/items", 422, dish_id="D0001", quantity=quantity)
    call("POST", "/api/cart/items", 404, dish_id="D9999")


def test_parallel_adds_are_all_counted(shopper):
    call = shopper()
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda _: fill(call), range(8)))
    assert call("GET", "/api/cart")["items"][0]["quantity"] == 8


def test_parallel_adds_cannot_mix_restaurants(shopper):
    call = shopper()

    def add(dish):
        try:
            fill(call, dish_id=dish)
        except AssertionError:
            pass  # one of the two is refused

    with ThreadPoolExecutor(8) as pool:
        list(pool.map(add, ["D0001", "D0151"] * 4))
    assert len(call("GET", "/api/cart")["items"]) == 1


# Preview and confirmation


def test_order_matches_the_preview(shopper):
    call = shopper(budget=500)
    fill(call)
    quote = preview(call)
    placed = place(call, quote["confirmation_id"])
    assert placed["status"] == "PLACED" and placed["total"] == quote["total"]
    assert placed["address"] == quote["address"] == "Bengaluru city centre"
    assert placed["items"] == [{"dish_id": "D0001", "name": "Mysore Masala Dosa", "unit_price": 343, "quantity": 1}]
    assert call("GET", "/api/cart")["items"] == []


def test_empty_cart_cannot_be_previewed(shopper):
    assert "empty" in preview(shopper(), 409)["detail"]


def test_made_up_confirmation_is_refused(shopper):
    call = shopper()
    fill(call)
    preview(call)
    for guess in ("", "yes", "x" * 22):
        place(call, guess, 409)


def test_someone_elses_confirmation_is_refused(shopper):
    asha, ravi = shopper(), shopper()
    fill(asha), fill(ravi)
    theirs = preview(asha)["confirmation_id"]
    preview(ravi)
    place(ravi, theirs, 409)
    assert place(asha, theirs)["status"] == "PLACED"


def test_expired_confirmation_is_refused(shopper, seeded):
    call = shopper()
    fill(call)
    confirmation = preview(call)["confirmation_id"]
    seeded.execute("UPDATE confirmations SET expires_at = now()")
    assert "expired" in place(call, confirmation, 409)["detail"]


def test_only_the_latest_preview_counts(shopper):
    call = shopper()
    fill(call)
    old, new = preview(call)["confirmation_id"], preview(call)["confirmation_id"]
    place(call, old, 409)
    place(call, new)


def test_double_click_places_one_order(shopper, seeded):
    call = shopper()
    fill(call)
    confirmation = preview(call)["confirmation_id"]

    def click(_):
        try:
            return place(call, confirmation)["order_id"]
        except AssertionError:
            return None

    with ThreadPoolExecutor(6) as pool:
        results = [r for r in pool.map(click, range(6)) if r]
    assert len(results) == 1
    assert seeded.execute("SELECT count(*) FROM orders").fetchone() == (1,)
    assert results[0] in place(call, confirmation, 409)["detail"]  # a retry learns which order it made


@pytest.mark.parametrize(
    "change",
    [
        "UPDATE dishes SET price = price + 1 WHERE id = 'D0001'",
        "UPDATE restaurants SET is_open = false WHERE id = 'R001'",
        "UPDATE dishes SET allergens = '{gluten}' WHERE id = 'D0001'",
        "UPDATE cart_items SET quantity = 2",
        "UPDATE users SET address = '221B Baker Street'",
        "UPDATE users SET diet = 'jain'",
    ],
)
def test_anything_that_changed_after_the_preview_stops_the_order(shopper, menu, change):
    call = shopper(allergens=["gluten"])
    fill(call)
    confirmation = preview(call)["confirmation_id"]
    menu.execute(change)
    assert "changed" in place(call, confirmation, 409)["detail"]
    assert menu.execute("SELECT count(*) FROM orders").fetchone() == (0,)


def test_allergy_added_after_the_dish_blocks_the_preview(shopper):
    call = shopper()
    fill(call, dish_id="D0156")
    profile = {"address": "12 MG Road", "city": "Bengaluru", "diet": "nonveg", "allergens": ["peanut"]}
    call("PUT", "/api/me", **profile)
    assert "contains peanut" in preview(call, 409)["detail"]
    assert "contains peanut" in call("GET", "/api/cart")["problems"][0]


def test_moving_city_blocks_the_preview(shopper):
    call = shopper()
    fill(call)
    call("PUT", "/api/me", address="1 Marine Drive", city="Mumbai", diet="nonveg")
    assert "does not deliver to Mumbai" in preview(call, 409)["detail"]


def test_untracked_allergen_is_warned_about(shopper):
    call = shopper(allergens=["sesame"])
    fill(call)
    assert any("sesame" in w for w in preview(call)["warnings"])


@pytest.mark.parametrize("profile, quantity", [({}, 6), ({"budget": 300}, 1)])
def test_large_or_over_budget_orders_ask_twice(shopper, profile, quantity):
    call = shopper(**profile)
    fill(call, quantity=quantity)
    first = preview(call)
    assert first["ask_twice"] and first["warnings"]
    again = place(call, first["confirmation_id"])
    assert again["status"] == "NEEDS_SECOND_CONFIRMATION" and "order_id" not in again
    place(call, first["confirmation_id"], 409)  # repeating the first answer is not a second yes
    assert place(call, again["confirmation_id"])["status"] == "PLACED"


def test_ask_twice_starts_just_above_2000(shopper, menu):
    call = shopper()
    fee = fill(call)["delivery_fee"]
    for price, expected in ((2000 - fee, False), (2001 - fee, True)):
        menu.execute("UPDATE dishes SET price = %s WHERE id = 'D0001'", (price,))
        assert preview(call)["ask_twice"] is expected


def test_exactly_on_budget_is_fine(shopper):
    total = fill(shopper())["total"]
    call = shopper(budget=total)
    assert fill(call)["ask_twice"] is False


# After ordering


def test_status_follows_the_clock():
    start = datetime(2026, 12, 23, 23, 55, tzinfo=UTC)  # crosses midnight
    made = {"placed_at": start, "cancelled_at": None, "prep_minutes": 10, "travel_minutes": 5}
    expected = {
        0: "PLACED", 0.99: "PLACED", 1: "ACCEPTED", 2: "PREPARING", 9.9: "PREPARING",
        10: "OUT_FOR_DELIVERY", 14.9: "OUT_FOR_DELIVERY", 15: "DELIVERED", 9999: "DELIVERED",
    }  # fmt: skip
    assert {m: order_status(made, start + timedelta(minutes=m)) for m in expected} == expected


def test_tracking_counts_down(shopper, seeded):
    call = shopper()
    placed = order(call)
    path = f"/api/orders/{placed['order_id']}"
    seeded.execute("UPDATE orders SET placed_at = now() - interval '12 minutes'")
    later = call("GET", path)
    assert later["status"] == "OUT_FOR_DELIVERY"
    assert later["minutes_left"] == placed["minutes_left"] - 12
    seeded.execute("UPDATE orders SET placed_at = now() - interval '2 hours'")
    assert (call("GET", path)["status"], call("GET", path)["minutes_left"]) == ("DELIVERED", 0)


def test_cancel_only_before_cooking(shopper, seeded):
    call = shopper()
    early, late = order(call), order(call)
    path = f"/api/orders/{early['order_id']}/cancel"
    assert call("POST", path)["status"] == "CANCELLED"
    assert call("POST", path)["status"] == "CANCELLED"
    seeded.execute("UPDATE orders SET placed_at = now() - interval '2 minutes' WHERE id = %s", (late["order_id"],))
    assert "PREPARING" in call("POST", f"/api/orders/{late['order_id']}/cancel", 409)["detail"]


def test_orders_are_private(shopper):
    path = f"/api/orders/{order(shopper())['order_id']}"
    stranger = shopper()
    stranger("GET", path, 404)
    stranger("POST", f"{path}/cancel", 404)


def test_menu_changes_do_not_rewrite_old_orders(shopper, menu):
    call = shopper()
    placed = order(call)
    menu.execute("UPDATE dishes SET price = 999, name = 'New' WHERE id = 'D0001'")
    assert call("GET", f"/api/orders/{placed['order_id']}")["items"] == placed["items"]


@pytest.mark.parametrize("method, path", [("GET", "/api/cart"), ("POST", "/api/cart/items"), ("PUT", "/api/cart/items/D0001"),
    ("DELETE", "/api/cart"), ("POST", "/api/orders/preview"), ("POST", "/api/orders"), ("GET", "/api/orders/x"), ("POST", "/api/orders/x/cancel"), ("PUT", "/api/orders/x/rating")])  # fmt: skip
def test_cart_and_orders_need_a_token(client, method, path):
    assert client.request(method, path).status_code == 401


def test_history_is_every_order_of_this_user(shopper):
    mine, other = shopper(), shopper()
    order(other)
    ids = [order(mine)["order_id"] for _ in range(6)][::-1]
    history = mine("GET", "/api/orders")
    assert [o["order_id"] for o in history] == ids
    assert history[0] == mine("GET", f"/api/orders/{ids[0]}")
    assert [o["order_id"] for o in mine("POST", "/api/chat/turn")["orders"]] == ids


def test_live_tracking_pushes_each_change_until_delivery(shopper, seeded, monkeypatch):
    monkeypatch.setattr("app.main.WATCH_EVERY_SECONDS", 0.05)
    call, stranger = shopper(), shopper()
    placed = order(call)["order_id"]
    assert stranger("GET", "/api/orders/events", raw=True) == "retry: 1000\n\ndata: []\n\n"  # nothing to wait for
    with ThreadPoolExecutor() as background:
        stream = background.submit(call, "GET", "/api/orders/events", raw=True)
        for minutes in (12, 120):
            time.sleep(0.4)
            seeded.execute("UPDATE orders SET placed_at = now() - make_interval(mins => %s) WHERE id = %s", (minutes, placed))
        events = [json.loads(line[6:]) for line in stream.result(timeout=10).split("\n") if line.startswith("data: ")]
    assert [e[0]["status"] for e in events] == ["PLACED", "OUT_FOR_DELIVERY", "DELIVERED"]
    assert events[-1] == call("GET", "/api/orders")


@pytest.mark.parametrize("key, limit, method, path, body", [
    ("search", 120, "GET", "/api/restaurants", {}),
    ("order", 60, "POST", "/api/orders", {"confirmation_id": "x" * 22}),
    ("stream", 60, "GET", "/api/orders/events", {}),
])  # fmt: skip
def test_heavy_requests_are_limited_per_user(shopper, seeded, key, limit, method, path, body):
    call, other = shopper(), shopper()
    allowed = 409 if key == "order" else 200
    call(method, path, allowed, raw=True, **body)
    user = call("GET", "/api/me")["id"]
    changed = seeded.execute("UPDATE rate_limits SET count = %s WHERE key = %s", (limit - 1, f"{key} {user}"))
    assert changed.rowcount == 1
    call(method, path, allowed, raw=True, **body)
    assert "Too many" in call(method, path, 429, **body)["detail"]
    other(method, path, allowed, raw=True, **body)


def test_live_tracking_ends_with_the_time_limit_or_the_login(shopper, monkeypatch):
    monkeypatch.setattr("app.main.WATCH_EVERY_SECONDS", 0.05)
    call = shopper()
    order(call)
    with ThreadPoolExecutor() as background:
        stream = background.submit(call, "GET", "/api/orders/events", raw=True)
        time.sleep(0.4)
        call("POST", "/api/auth/logout", 204)
        assert "PLACED" in stream.result(timeout=10)
    call("GET", "/api/orders/events", 401)
    monkeypatch.setattr("app.main.STREAM_SECONDS", 0)
    other = shopper()
    order(other)
    assert "PLACED" in other("GET", "/api/orders/events", raw=True)


def test_only_the_owner_rates_and_only_after_delivery(shopper, seeded):
    call, stranger = shopper(), shopper()
    placed, cancelled = order(call)["order_id"], order(call)["order_id"]
    path = f"/api/orders/{placed}/rating"
    assert "PLACED" in call("PUT", path, 409, stars=5)["detail"]
    call("POST", f"/api/orders/{cancelled}/cancel")
    seeded.execute("UPDATE orders SET placed_at = now() - interval '2 hours'")
    assert "CANCELLED" in call("PUT", f"/api/orders/{cancelled}/rating", 409, stars=5)["detail"]
    stranger("PUT", path, 404, stars=1)
    for stars in (0, 6, 2.5, None):
        call("PUT", path, 422, stars=stars)
    assert call("GET", f"/api/orders/{placed}")["rating"] is None
    assert call("PUT", path, stars=2)["rating"] == 2
    assert call("PUT", path, stars=5)["rating"] == 5
    assert [o["rating"] for o in call("GET", "/api/orders")].count(5) == 1
