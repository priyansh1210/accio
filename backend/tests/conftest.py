import os

import psycopg
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.seed import seed

URL = os.environ.get("TEST_DATABASE_URL", "postgresql://postgres:postgres@127.0.0.1:55432/twiggy_test")


@pytest.fixture(scope="session")
def seeded():
    with psycopg.connect(URL, autocommit=True, connect_timeout=5) as conn:
        # These tests drop every table, so refuse to touch anything but a test database.
        assert conn.info.dbname.endswith("_test"), "TEST_DATABASE_URL must name a *_test database"
        conn.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public")
        seed(conn)
        yield conn


@pytest.fixture
def conn(seeded):
    """Undo whatever a test changes."""
    with seeded.transaction(force_rollback=True):
        yield seeded


@pytest.fixture
def client(seeded, monkeypatch):
    """The real app with its own connections, so commits behave as they do in production."""
    monkeypatch.setenv("DATABASE_URL", URL)
    with TestClient(app) as test_client:
        yield test_client
    seeded.execute("TRUNCATE users, rate_limits CASCADE")


@pytest.fixture
def shopper(client):
    """Make a fresh user and return a function that calls the API as them."""

    def make(**profile):
        body = {"diet": "nonveg", "allergens": [], "city": "Bengaluru"} | profile
        token = client.post("/api/eval/token", json=body).json()["token"]

        def call(method, path, code=200, raw=False, **json):
            headers = {"Authorization": f"Bearer {token}"}
            response = client.request(method, path, headers=headers, **({"json": json} if json else {}))
            assert response.status_code == code, response.text
            if raw:
                return response.text
            return response.json() if response.content else None

        return call

    return make


@pytest.fixture
def menu(client, seeded):
    """For tests that change the menu. The dataset is restored afterwards."""
    yield seeded
    seed(seeded)
