import psycopg
import pytest

from app.seed import seed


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


@pytest.mark.parametrize("change", ["allergens = '{Peanuts}'", "veg_type = 'vegan'", "price = 0"])
def test_database_rejects_bad_rows(conn, change):
    with pytest.raises(psycopg.errors.CheckViolation), conn.transaction():
        conn.execute(f"UPDATE dishes SET {change} WHERE id = 'D0001'")
