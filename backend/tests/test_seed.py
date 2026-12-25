import psycopg
import pytest

from app import accounts
from app.seed import DEMO_EMAIL, DEMO_PASSWORD, add_demo_user, seed


def counts(conn):
    return conn.execute("SELECT (SELECT count(*) FROM restaurants), (SELECT count(*) FROM dishes)").fetchone()


def test_loads_the_whole_dataset(conn):
    assert counts(conn) == (120, 3000)
    assert conn.execute("SELECT name, price FROM dishes WHERE id = 'D0001'").fetchone() == ("Mysore Masala Dosa", 343)


def test_running_twice_repairs_rows_without_duplicates(conn):
    conn.execute("UPDATE dishes SET price = 1 WHERE id = 'D0001'")
    seed(conn)
    assert counts(conn) == (120, 3000)
    assert conn.execute("SELECT price FROM dishes WHERE id = 'D0001'").fetchone() == (343,)


def test_the_demo_login_works_after_every_deploy(conn):
    add_demo_user(conn)
    add_demo_user(conn)
    user = accounts.user_for_token(conn, accounts.log_in(conn, DEMO_EMAIL, DEMO_PASSWORD, "203.0.113.7"))
    assert (user.diet, user.allergens, user.budget) == ("veg", {"peanut"}, 500)


@pytest.mark.parametrize("change", ["allergens = '{Peanuts}'", "veg_type = 'vegan'", "price = 0"])
def test_database_rejects_bad_rows(conn, change):
    with pytest.raises(psycopg.errors.CheckViolation), conn.transaction():
        conn.execute(f"UPDATE dishes SET {change} WHERE id = 'D0001'")
