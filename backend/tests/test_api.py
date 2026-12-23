from concurrent.futures import ThreadPoolExecutor

import pytest

from app.accounts import MAX_LOGIN_ATTEMPTS, TooManyAttempts, _count_attempt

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
        codes = list(pool.map(lambda _: log_in(client, password="guess").status_code, range(MAX_LOGIN_ATTEMPTS + 6)))
    assert codes.count(401) == MAX_LOGIN_ATTEMPTS and codes.count(429) == 6
    assert log_in(client).status_code == 429  # even the right password must wait
    assert log_in(client, email="other@example.com").status_code == 401  # other accounts are unaffected


def test_a_guess_waits_for_the_one_before_it(client, seeded):
    seeded.execute("INSERT INTO login_attempts SELECT 'a@b.co' FROM generate_series(1, %s)", (MAX_LOGIN_ATTEMPTS - 1,))
    with client.app.state.pool.connection() as first, client.app.state.pool.connection() as second:
        with ThreadPoolExecutor(1) as pool:
            with first.transaction():
                _count_attempt(first, "a@b.co")  # takes the last allowed attempt, not yet committed
                waiting = pool.submit(_count_attempt, second, "a@b.co")
                with pytest.raises(TimeoutError):
                    waiting.result(timeout=0.5)
            with pytest.raises(TooManyAttempts):
                waiting.result(timeout=5)


def test_writes_are_saved_before_the_response(client):
    with client.app.state.pool.connection() as conn:
        assert conn.autocommit


def test_attempts_expire_and_success_resets_them(client, seeded):
    sign_up(client)
    for _ in range(MAX_LOGIN_ATTEMPTS):
        log_in(client, password="guess")
    seeded.execute("UPDATE login_attempts SET at = at - interval '15 minutes'")
    assert log_in(client).status_code == 200
    assert seeded.execute("SELECT count(*) FROM login_attempts").fetchone() == (0,)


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
