# Twiggy Genie

Order food from any AI assistant, over MCP. Built for India AI Open, Round 2 (AI Engineer, Build).

**Status:** in progress. Done: diet and allergen rule, database and seed, restaurant search and menus, accounts and tokens, cart and orders with a confirmation id, MCP server.

## Run the backend tests

Needs Python 3.15 and Docker. From the project root:

```
docker compose up -d --wait
cd backend
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements-dev.txt
.venv\Scripts\python -m pytest
```

On macOS or Linux, use `.venv/bin/python`.

## Run the API locally

Set `DATABASE_URL` (see `.env.example`), then from `backend`:

```
python -m app.seed
python -m uvicorn app.main:app --reload
```

Interactive API docs are at `http://localhost:8000/docs`.

## Get a test token

```
curl -X POST http://localhost:8000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}'
```

This creates a fresh user and returns `{"token": "..."}`. Send it as `Authorization: Bearer <token>`. It lasts 30 days.

## Connect an MCP client

The MCP server is at `/mcp` (Streamable HTTP). Get a test token as shown above, then add this to your client, for example Cursor's `mcp.json`:

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "http://localhost:8000/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

Or call a tool from the command line with MCP Inspector:

```
npx @modelcontextprotocol/inspector --cli http://localhost:8000/mcp --transport http --header "Authorization: Bearer <token>" --method tools/list
```

Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `update_cart_item`, `clear_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

## Deploy

One Vercel project serves everything on one link (`vercel.json`).

1. Create a Neon project in **AWS Singapore**, the same region as the functions in `vercel.json`. Copy the **pooled** connection string.
2. Push this repo to GitHub and import it in Vercel. Keep the root directory as it is.
3. In Vercel, add `DATABASE_URL` with the Neon string, then deploy. Each build creates the tables and loads the dataset; it is safe to repeat.
