import os

import psycopg
import pytest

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
