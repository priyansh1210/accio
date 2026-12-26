from concurrent.futures import ThreadPoolExecutor

import pytest
from starlette.requests import Request

from app import accounts
from app.limits import caller_address

PROFILE = {"address": "12 MG Road", "city": "Bengaluru", "diet": "veg", "allergens": ["Peanuts", "sesame"], "budget": 400}
ACCOUNT = {"email": "Asha@Example.com", "password": "correct horse", "profile": PROFILE}


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def sign_up(client, **changes):
    response = client.post("/api/auth/signup", json=ACCOUNT | changes)
    assert response.status_code == 201, response.text
    return bearer(response.json()["token"])


def log_in(client, email="asha@example.com", password="correct horse"):
    return client.post("/api/auth/login", json={"email": email, "password": password})


def test_sign_up_log_in_and_profile(client):
    sign_up(client)
    token = log_in(client, email=" ASHA@example.com ").json()["token"]
    me = client.get("/api/me", headers=bearer(token)).json()
    assert me["email"] == "asha@example.com"
    assert (me["allergens"], me["untracked_allergens"]) == (["peanut"], ["sesame"])
    assert (me["lat"], me["lng"], me["budget"]) == (12.9716, 77.5946, 400)
    assert "password_hash" not in me


def test_email_can_only_be_used_once_even_at_the_same_moment(client):
    with ThreadPoolExecutor(5) as pool:
        codes = list(pool.map(lambda _: client.post("/api/auth/signup", json=ACCOUNT).status_code, range(5)))
    assert sorted(codes) == [201, 409, 409, 409, 409]


def test_wrong_email_and_wrong_password_look_the_same(client):
    sign_up(client)
    wrong_password, wrong_email = log_in(client, password="nope"), log_in(client, email="nobody@example.com")
    assert wrong_password.status_code == wrong_email.status_code == 401
    assert wrong_password.json() == wrong_email.json()


def test_parallel_password_guesses_are_limited(client):
    sign_up(client)
    with ThreadPoolExecutor(8) as pool:
        codes = list(pool.map(lambda _: log_in(client, password="guess").status_code, range(16)))
    assert codes.count(401) == accounts.MAX_LOGINS_SAME_PLACE and codes.count(429) == 6
    blocked = log_in(client)  # even the right password must wait
    assert blocked.status_code == 429 and 0 < int(blocked.headers["Retry-After"]) <= 15 * 60
    assert log_in(client, email="other@example.com").status_code == 401  # other accounts are unaffected


@pytest.fixture
def on_vercel(client, monkeypatch):
    monkeypatch.setenv("VERCEL", "1")

    def post(path, address, body):
        return client.post(path, json=body, headers={"X-Forwarded-For": address}).status_code

    return post


def test_a_stranger_cannot_lock_the_owner_out(client, on_vercel):
    sign_up(client)
    wrong = {"email": "asha@example.com", "password": "guess"}
    codes = [on_vercel("/api/auth/login", "203.0.113.7", wrong) for _ in range(12)]
    assert codes[-1] == 429
    assert on_vercel("/api/auth/login", "198.51.100.4", wrong | {"password": "correct horse"}) == 200


@pytest.mark.parametrize("vary", ["address", "email"])
def test_spreading_guesses_out_is_limited_too(on_vercel, monkeypatch, vary):
    monkeypatch.setattr(accounts, "MAX_LOGINS_PER_EMAIL", 5)
    monkeypatch.setattr(accounts, "MAX_LOGINS_PER_ADDRESS", 5)
    codes = []
    for i in range(6):
        address = f"203.0.113.{i}" if vary == "address" else "203.0.113.7"
        email = f"user{i}@example.com" if vary == "email" else "asha@example.com"
        codes.append(on_vercel("/api/auth/login", address, {"email": email, "password": "guess"}))
    assert codes == [401] * 5 + [429]


def test_a_browser_that_logged_in_before_is_not_locked_out_by_guesses_from_many_places(client, monkeypatch):
    monkeypatch.setenv("VERCEL", "1")
    monkeypatch.setattr(accounts, "MAX_LOGINS_PER_EMAIL", 5)

    def browser(email):
        client.post("/api/auth/signup", json=ACCOUNT | {"email": email})
        return client.cookies["twiggy_device"]

    def attempt(address, password, device=""):
        client.cookies.clear()
        headers = {"X-Forwarded-For": address} | ({"Cookie": f"twiggy_device={device}".encode()} if device else {})
        return client.post("/api/auth/login", json={"email": "asha@example.com", "password": password}, headers=headers).status_code

    asha, ravi = browser("asha@example.com"), browser("ravi@example.com")
    assert [attempt(f"203.0.113.{i}", "guess") for i in range(6)] == [401] * 5 + [429]
    assert attempt("198.51.100.4", "correct horse") == 429  # a new browser has to wait
    assert attempt("198.51.100.4", "correct horse", device=ravi) == 429  # one account does not open another
    assert attempt("198.51.100.4", "correct horse", device="é") == 429
    assert attempt("198.51.100.4", "correct horse", device=asha) == 200
    guesses = [attempt(f"192.0.2.{i}", "guess", device=asha) for i in range(5)]
    assert guesses == [401] * 4 + [429]  # a stolen one does not allow endless guesses either


def test_sign_up_cannot_be_used_to_test_a_list_of_emails(client, on_vercel):
    sign_up(client)
    codes = [on_vercel("/api/auth/signup", "203.0.113.7", ACCOUNT) for _ in range(6)]
    assert codes == [409] * 5 + [429]
    unused = ACCOUNT | {"email": "new@example.com"}
    assert on_vercel("/api/auth/signup", "203.0.113.7", unused) == 429  # the same answer, so it says nothing
    assert on_vercel("/api/auth/signup", "198.51.100.4", unused) == 201


def test_a_blocked_address_cannot_fill_the_database(on_vercel, seeded, monkeypatch):
    monkeypatch.setattr(accounts, "MAX_LOGINS_PER_ADDRESS", 1)
    rows = []
    for i in range(4):
        on_vercel("/api/auth/login", "203.0.113.7", {"email": f"user{i}@example.com", "password": "guess"})
        rows += seeded.execute("SELECT count(*) FROM rate_limits").fetchone()
    assert rows[0] == rows[-1]


@pytest.mark.parametrize(
    "path, body, key, limit",
    [
        ("/api/auth/signup", ACCOUNT, "signup", 20),
        ("/api/eval/token", {"diet": "veg", "allergens": [], "city": "Pune"}, "eval", 300),
    ],
)
def test_creating_users_is_limited_per_caller(on_vercel, seeded, path, body, key, limit):
    seeded.execute("INSERT INTO rate_limits VALUES (%s, %s, now() + interval '1 hour')", (f"{key} 203.0.113.7", limit - 1))
    assert on_vercel(path, "203.0.113.7", body) < 300
    assert on_vercel(path, "203.0.113.7", body) == 429
    assert on_vercel(path, "198.51.100.4", body) != 429


@pytest.mark.parametrize(
    "vercel, header, expected",
    [
        ("1", "203.0.113.7", "203.0.113.7"),
        ("1", "2001:db8:1:2:aaaa::1", "2001:db8:1:2::/64"),
        ("1", "nonsense", "unknown"),
        ("", "203.0.113.7", "192.0.2.1"),  # off Vercel anyone can send this header
    ],
)
def test_who_is_calling(monkeypatch, vercel, header, expected):
    monkeypatch.setenv("VERCEL", vercel)
    scope = {"type": "http", "headers": [(b"x-forwarded-for", header.encode())], "client": ("192.0.2.1", 1)}
    assert caller_address(Request(scope)) == expected


def test_writes_are_saved_before_the_response(client):
    with client.app.state.pool.connection() as conn:
        assert conn.autocommit


def test_attempts_expire_and_success_resets_them(client, seeded):
    sign_up(client)
    for _ in range(accounts.MAX_LOGINS_SAME_PLACE + 1):
        last = log_in(client, password="guess")
    assert last.status_code == 429
    seeded.execute("UPDATE rate_limits SET resets_at = now()")
    assert log_in(client, password="guess").status_code == 401  # the count starts again
    assert log_in(client).status_code == 200
    assert seeded.execute("SELECT count(*) FROM rate_limits WHERE key LIKE 'login % %'").fetchone() == (0,)


def test_secrets_are_not_stored_in_the_clear(client, seeded):
    token = sign_up(client)["Authorization"].removeprefix("Bearer ")
    stored = str(seeded.execute("SELECT u.*, t.* FROM users u JOIN tokens t ON t.user_id = u.id").fetchall())
    assert token not in stored and "correct horse" not in stored


@pytest.mark.parametrize("headers", [{}, bearer("wrong"), {"Authorization": "Basic abc"}, bearer("")])
@pytest.mark.parametrize("path", ["/api/me", "/api/restaurants", "/api/restaurants/R001/menu"])
def test_every_private_route_needs_a_token(client, path, headers):
    assert client.get(path, headers=headers).status_code == 401


def test_expired_and_logged_out_tokens_stop_working(client, seeded):
    first, second = sign_up(client), bearer(log_in(client).json()["token"])
    assert client.post("/api/auth/logout", headers=first).status_code == 204
    assert client.get("/api/me", headers=first).status_code == 401
    assert client.get("/api/me", headers=second).status_code == 200
    seeded.execute("UPDATE tokens SET expires_at = now()")
    assert client.get("/api/me", headers=second).status_code == 401


def test_updating_a_profile_changes_only_that_user(client):
    asha, ravi = sign_up(client), sign_up(client, email="ravi@example.com")
    before = client.get("/api/me", headers=ravi).json()
    new = PROFILE | {"diet": "jain", "allergens": ["dairy"], "budget": None}
    assert client.put("/api/me", json=new, headers=asha).status_code == 200
    me = client.get("/api/me", headers=asha).json()
    assert (me["diet"], me["allergens"], me["untracked_allergens"], me["budget"]) == ("jain", ["dairy"], [], None)
    assert client.get("/api/me", headers=ravi).json() == before


@pytest.mark.parametrize(
    "change",
    [
        {"city": "Paris"},
        {"diet": "vegan"},
        {"budget": 0},
        {"address": "  "},
        {"address": "a\x00b"},
        {"lat": 12.9},
        {"lat": 19.07, "lng": 72.87},  # Mumbai coordinates for a Bengaluru address
        {"allergens": ["x" * 51]},
        {"is_admin": True},
    ],
)
def test_bad_profiles_are_rejected(client, change):
    assert client.post("/api/auth/signup", json=ACCOUNT | {"profile": PROFILE | change}).status_code == 422


@pytest.mark.parametrize("body", ['{"email": "a@b.co", "password": "\\ud800"}', '{"email": "a\\u0000@b.co", "password": "x"}', "[NaN]", "{"])
def test_strange_input_is_a_clean_error(client, body):
    response = client.post("/api/auth/login", content=body, headers={"Content-Type": "application/json"})
    assert response.status_code == 422


def test_nan_coordinates_do_not_skip_the_location_check(client):
    body = '{"email":"a@b.co","password":"longenough","profile":{"address":"x","city":"Pune","diet":"veg","lat":NaN,"lng":NaN}}'
    response = client.post("/api/auth/signup", content=body, headers={"Content-Type": "application/json"})
    assert response.status_code == 422


def test_errors_never_repeat_the_password(client):
    response = client.post("/api/auth/signup", json=ACCOUNT | {"password": "hunter2"})
    assert response.status_code == 422 and "hunter2" not in response.text


def test_eval_token_contract(client):
    body = {"diet": "jain", "allergens": ["gluten"], "city": "Delhi", "budget": 500}
    first, second = (client.post("/api/eval/token", json=body) for _ in range(2))
    assert first.status_code == 200 and list(first.json()) == ["token"]
    a, b = (client.get("/api/me", headers=bearer(r.json()["token"])).json() for r in (first, second))
    assert a["id"] != b["id"]
    assert (a["diet"], a["allergens"], a["city"], a["budget"]) == ("jain", ["gluten"], "Delhi", 500)


def test_eval_token_without_a_budget(client):
    # Most of the sample intents have none.
    assert client.post("/api/eval/token", json={"diet": "veg", "allergens": [], "city": "Pune"}).status_code == 200


def test_search_and_menu_use_the_logged_in_profile(client):
    asha = sign_up(client)
    found = client.get("/api/restaurants", params={"max_total": 300, "min_spice": 3}, headers=asha).json()
    dishes = [d for r in found["restaurants"] for d in r["dishes"]]
    assert dishes and all(d["veg_type"] == "veg" and "peanut" not in d["allergens"] for d in dishes)
    menu = client.get("/api/restaurants/R001/menu", headers=asha).json()
    assert len(menu["dishes"]) == 25


@pytest.mark.parametrize(
    "path, code",
    [
        ("/api/restaurants/R999/menu", 404),
        ("/api/restaurants/R0%0001/menu", 422),
        ("/api/restaurants?cuisine=Klingon", 422),
        ("/api/restaurants?min_rating=nan", 422),
        ("/api/restaurants?max_price=300", 422),  # a misspelt filter must not be ignored
    ],
)
def test_bad_catalogue_requests(client, path, code):
    assert client.get(path, headers=sign_up(client)).status_code == code


# The web app: a cookie instead of a header


def test_web_app_cookie_signs_in_until_log_out(client):
    sign_up(client)
    cookie = log_in(client).headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=strict" in cookie
    assert client.get("/api/me").json()["email"] == "asha@example.com"
    stolen = client.cookies["twiggy_token"]
    assert client.get("/api/me", headers=bearer("wrong")).status_code == 401  # the header is never ignored
    assert client.post("/api/auth/logout").status_code == 204
    assert "twiggy_token" not in client.cookies
    assert client.get("/api/me").status_code == 401
    assert client.get("/api/me", headers=bearer(stolen)).status_code == 401  # the token itself is gone too


def test_another_site_cannot_log_the_user_out(client):
    # Browsers send no cookie with a form on another site, but they do obey a reply that deletes one.
    assert "set-cookie" not in client.post("/api/auth/logout").headers


@pytest.mark.parametrize("path, body", [("signup", ACCOUNT), ("login", {"email": "asha@example.com", "password": "correct horse"})])
def test_cookie_needs_https_on_vercel(client, monkeypatch, path, body):
    if path == "login":
        sign_up(client)
    monkeypatch.setenv("VERCEL", "1")
    assert "secure" in client.post(f"/api/auth/{path}", json=body).headers["set-cookie"].lower()


def test_cookie_does_not_open_the_mcp_server(client):
    sign_up(client)
    assert client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"}).status_code == 401


def test_chat_turn_gives_context_and_is_limited(client, shopper, seeded):
    call = shopper(diet="veg", budget=500)
    call("POST", "/api/cart/items", dish_id="D0001")
    turn = call("POST", "/api/chat/turn")
    assert turn["user"]["diet"] == "veg" and turn["cart"]["items"][0]["dish_id"] == "D0001" and turn["orders"] == []
    seeded.execute("UPDATE rate_limits SET count = 30 WHERE key = %s", (f"chat {turn['user']['id']}",))
    call("POST", "/api/chat/turn", 429)
    shopper()("POST", "/api/chat/turn")  # other users are unaffected
    assert client.post("/api/chat/turn").status_code == 401
