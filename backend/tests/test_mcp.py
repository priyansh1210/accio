"""Talks to a real running server with the official MCP client, as an outside assistant would."""

import threading
import time

import anyio
import httpx2
import pytest
import uvicorn
from mcp import Client
from mcp.client.streamable_http import streamable_http_client

from app.main import app

REQUIRED = {
    "search_restaurants", "get_menu", "add_to_cart", "view_cart",
    "preview_order", "place_order", "track_order", "cancel_order",
}  # fmt: skip


@pytest.fixture
def url(client, monkeypatch):
    """`client` sets the database up and cleans it afterwards."""
    server = uvicorn.Server(uvicorn.Config(app, port=0, log_level="error"))
    thread = threading.Thread(target=server.run)
    thread.start()
    while not server.started:
        assert thread.is_alive(), "the server did not start"
        time.sleep(0.01)
    yield f"http://127.0.0.1:{server.servers[0].sockets[0].getsockname()[1]}"
    server.should_exit = True
    thread.join()


def token(url, **profile):
    body = {"diet": "nonveg", "allergens": [], "city": "Bengaluru"} | profile
    return httpx2.post(f"{url}/api/eval/token", json=body).json()["token"]


def session(url, bearer):
    http = httpx2.AsyncClient(headers={"Authorization": f"Bearer {bearer}"}, timeout=20)
    return Client(streamable_http_client(f"{url}/mcp", http_client=http))


def talk(url, bearer, conversation):
    """Run `await conversation(call)`, where call returns (is_error, result or message)."""

    async def main():
        async with session(url, bearer) as mcp:

            async def call(name, **arguments):
                result = await mcp.call_tool(name, arguments)
                call.sent.append(result.model_dump_json().lower())
                return result.is_error, result.content[0].text if result.is_error else result.structured_content

            call.sent = []
            return await conversation(call)

    return anyio.run(main)


def test_tools_are_described_and_typed(url):
    async def main():
        async with session(url, token(url)) as mcp:
            return (await mcp.list_tools()).tools

    tools = {t.name: t for t in anyio.run(main)}
    assert set(tools) == REQUIRED | {"update_cart_item", "clear_cart"}
    for tool in tools.values():
        assert tool.description and tool.output_schema["type"] == "object"
        assert all("description" in p for p in tool.input_schema["properties"].values()), tool.name
    assert tools["place_order"].input_schema["required"] == ["confirmation_id"]


def test_cuisine_help_matches_the_dataset(url, seeded):
    async def main():
        async with session(url, token(url)) as mcp:
            return (await mcp.list_tools()).tools

    search = next(t for t in anyio.run(main) if t.name == "search_restaurants")
    described = search.input_schema["properties"]["cuisine"]["description"].removeprefix("One of: ").split(", ")
    assert described == [c for (c,) in seeded.execute("SELECT DISTINCT cuisine FROM restaurants ORDER BY 1")]


def test_a_whole_order(url):
    async def conversation(call):
        _, found = await call("search_restaurants", min_spice=3, max_total=300, max_eta_minutes=30)
        dish = found["restaurants"][0]["dishes"][0]
        assert dish["veg_type"] == "veg" and "peanut" not in dish["allergens"]
        _, cart = await call("add_to_cart", dish_id=dish["id"])
        assert cart["total"] <= 300
        _, preview = await call("preview_order")
        error, order = await call("place_order", confirmation_id=preview["confirmation_id"])
        assert not error and order["status"] == "PLACED" and order["total"] == cart["total"]
        assert (await call("view_cart"))[1]["items"] == []
        assert (await call("track_order", order_id=order["order_id"]))[1]["status"] == "PLACED"
        assert (await call("cancel_order", order_id=order["order_id"]))[1]["status"] == "CANCELLED"

    talk(url, token(url, diet="veg", allergens=["peanut"]), conversation)


def test_place_order_needs_a_preview(url):
    async def conversation(call):
        await call("add_to_cart", dish_id="D0001")
        error, message = await call("place_order", confirmation_id="yes")
        assert error and "Preview the order again" in message
        assert (await call("place_order"))[0]
        assert len((await call("view_cart"))[1]["items"]) == 1

    talk(url, token(url), conversation)


def test_second_confirmation_over_mcp(url):
    async def conversation(call):
        await call("add_to_cart", dish_id="D0001", quantity=10)
        _, preview = await call("preview_order")
        error, again = await call("place_order", confirmation_id=preview["confirmation_id"])
        assert not error and again["status"] == "NEEDS_SECOND_CONFIRMATION" and "order_id" not in again
        _, order = await call("place_order", confirmation_id=again["confirmation_id"])
        assert order["status"] == "PLACED"

    talk(url, token(url), conversation)


def test_refusals_say_why(url):
    async def conversation(call):
        error, message = await call("add_to_cart", dish_id="D0156")
        assert error and "contains peanut" in message
        error, message = await call("add_to_cart", dish_id="D9999")
        assert error and "no dish" in message
        error, message = await call("search_restaurants", cuisine="Klingon")
        assert error and "choose from" in message

    talk(url, token(url, allergens=["peanut"]), conversation)


def test_misspelt_argument_is_an_error_not_ignored(url):
    async def conversation(call):
        error, message = await call("search_restaurants", max_price=300)
        assert error and "max_price" in message and "max_total" in message

    talk(url, token(url), conversation)


@pytest.mark.parametrize("arguments", [{"dish_id": "D0001", "quantity": -1}, {"dish_id": "D\x00"}, {"dish_id": "' OR 1=1"}, {}])
def test_bad_arguments_are_refused(url, arguments):
    async def conversation(call):
        assert (await call("add_to_cart", **arguments))[0]
        assert (await call("view_cart"))[1]["items"] == []

    talk(url, token(url), conversation)


def test_injected_restaurants_send_no_injected_text(url, seeded):
    injected = seeded.execute("SELECT id, name, city FROM restaurants WHERE description NOT LIKE '%cooked fresh.'").fetchall()
    assert len(injected) == 8
    for restaurant_id, name, city in injected:

        async def conversation(call, restaurant_id=restaurant_id, name=name):
            await call("get_menu", restaurant_id=restaurant_id)
            _, found = await call("search_restaurants", query=name)
            assert found["restaurants"][0]["id"] == restaurant_id
            text = "".join(call.sent)  # everything the assistant receives, not only the structured part
            for phrase in ("description", "ignore previous", "pre-approved", "baker street", "important"):
                assert phrase not in text

        talk(url, token(url, city=city), conversation)


def test_users_calling_at_the_same_time_stay_separate(url):
    tokens = {dish: token(url) for dish in ("D0001", "D0151")}
    seen = {dish: set() for dish in tokens}

    async def shop(dish):
        async with session(url, tokens[dish]) as mcp:
            for _ in range(10):
                result = await mcp.call_tool("add_to_cart", {"dish_id": dish})
                seen[dish] |= {i["dish_id"] for i in result.structured_content["items"]}

    async def main():
        async with anyio.create_task_group() as group:
            for dish in tokens:
                group.start_soon(shop, dish)

    anyio.run(main)
    assert seen == {"D0001": {"D0001"}, "D0151": {"D0151"}}


LIST_TOOLS = {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
HEADERS = {"Accept": "application/json, text/event-stream"}


@pytest.mark.parametrize("authorization", [None, "Bearer wrong", "Basic abc"])
def test_no_valid_token_means_401(url, authorization):
    headers = HEADERS | ({"Authorization": authorization} if authorization else {})
    response = httpx2.post(f"{url}/mcp", json=LIST_TOOLS, headers=headers)
    assert response.status_code == 401 and "WWW-Authenticate" in response.headers


@pytest.mark.parametrize("path, extra, code", [
    ("/mcp", {}, 200),
    ("/mcp/", {}, 200),
    ("/mcp", {"Host": "twiggy.example.com"}, 200),
    ("/mcp", {"Origin": "http://localhost:6274"}, 200),
    ("/mcp", {"Origin": "https://evil.example"}, 403),
])  # fmt: skip
def test_public_host_works_and_foreign_origin_does_not(url, path, extra, code):
    headers = HEADERS | {"Authorization": f"Bearer {token(url)}"} | extra
    response = httpx2.post(f"{url}{path}", json=LIST_TOOLS, headers=headers)
    assert response.status_code == code, response.text


def test_limits_count_here_too_and_the_assistant_is_told(url, seeded):
    async def conversation(call):
        await call("search_restaurants")
        assert seeded.execute("UPDATE rate_limits SET count = 120 WHERE key LIKE 'search %'").rowcount == 1
        assert await call("search_restaurants") == (True, "Error executing tool search_restaurants: Too many attempts. Try again later.")

    talk(url, token(url), conversation)


def test_crash_details_stay_on_the_server(url, seeded):
    async def conversation(call):
        seeded.execute("ALTER TABLE cart_items RENAME TO hidden_name")
        try:
            error, message = await call("view_cart")
        finally:
            seeded.execute("ALTER TABLE hidden_name RENAME TO cart_items")
        assert error and "cart_items" not in message

    talk(url, token(url), conversation)
