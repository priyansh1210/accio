# Twiggy Genie

Order food by saying what you feel like, in Twiggy's own chat or in any AI assistant that speaks MCP. Built for India AI Open, Round 2 (AI Engineer, Build).

- **Live:** https://accio-cyan.vercel.app (API docs at [/docs](https://accio-cyan.vercel.app/docs), MCP server at `https://accio-cyan.vercel.app/mcp`)
- **How it works and why:** [ARCHITECTURE.md](ARCHITECTURE.md)
- **Test login:** `demo@twiggy.example` with the password `twiggy-genie`. It is public and shared, so anyone can change its profile. Signing up takes ten seconds and gives you an account of your own.
- **Test token for MCP:** [see below](#get-a-test-token)

## What works

| | Requirement | Status |
|---|---|---|
| M1 | Sign-up, login, profile with address, diet, allergens and budget; every cart and order belongs to one user | Done |
| M2 | Search with filters, menus, carts, order lifecycle, closed restaurants take no orders | Done |
| M3 | MCP server with typed tools and a token per user; no order without a valid confirmation id | Done |
| M4 | Genie: orders in plain language, handles changes, asks when there is nothing to go on, always previews first | Done |
| M5 | Guardrails in code: allergens, diet, a second question above ₹2,000, injected menu text | Done |
| M6 | Evals on the sample intents | Runner and grader done; [full run on the current version in progress](#evals) |
| G1 | Streaming replies with a readable trace of the tool calls | Done |
| G2 | Remembers what you usually order ("my usual") | Done |
| G3 | Live order tracking, pushed with server-sent events | Done |
| Bonus | Voice ordering (speech in and out), Hinglish, ideas for the time of day | Done |
| Bonus | Group orders | Not built |

Voice uses the speech recognition built into Chrome, Edge and Safari; those browsers may send the recording to their own speech service. In other browsers the microphone button is not shown.

## Run it on your computer

Needs Docker, Python 3.15, Node 22.18 or newer and a free [Groq](https://console.groq.com/keys) key.

**1. The database and the API**, from the project root:

```
docker compose up -d --wait
docker compose exec db createdb -U postgres twiggy_dev
cd backend
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements-dev.txt
```

Set `DATABASE_URL` to `postgresql://postgres:postgres@127.0.0.1:55432/twiggy_dev` (in PowerShell: `$env:DATABASE_URL = "..."`), then:

```
.venv\Scripts\python -m app.seed
.venv\Scripts\python -m uvicorn app.main:app
```

The API docs are at `http://localhost:8000/docs`. On macOS or Linux, use `.venv/bin/python`.

**2. The web app**, in a second terminal, from `web`:

```
npm install
cp .env.example .env.local   # and fill in GROQ_API_KEY
npm run dev
```

Open `http://localhost:3000`. If PowerShell blocks `npm`, use `npm.cmd`.

## Tests

```
cd backend && .venv\Scripts\python -m pytest   # needs the database, uses its own twiggy_test
cd web && npm test                              # no key, no network
```

## Evals

`web/evals/run.ts` sends the sample intents through Genie from start to finish: a fresh user, the request, the preview, the yes, the order. `web/evals/grade.ts` compares what ended up in the cart and in the order with the dataset. It never trusts what the model says about itself.

<!-- evals -->
The full run on the current version is in progress: 8 of 40 intents so far, all 8 correct, 2 of them only after Genie first offered a choice. Groq's free daily limit spreads a run over more than one day.
<!-- /evals -->

With both servers running:

```
cd web
npm run evals                 # all 40, one a minute
npm run evals -- 5 6          # only these
npm run evals -- --missing    # go on after Groq's daily limit stopped a run
```

## Get a test token

```
curl -X POST https://accio-cyan.vercel.app/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}'
```

On your own computer, use `http://localhost:8000` instead, here and below. This creates a fresh user and returns `{"token": "..."}`. Send it as `Authorization: Bearer <token>`. It lasts 30 days.

## Connect an MCP client

The MCP server is at `/mcp` (Streamable HTTP). Get a test token as shown above, then add this to your client, for example Cursor's `mcp.json`:

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "https://accio-cyan.vercel.app/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

**Claude Code:**

```
claude mcp add --transport http twiggy https://accio-cyan.vercel.app/mcp --header "Authorization: Bearer <token>"
```

**Claude Desktop** starts local programs from its config file, so it needs the small `mcp-remote` bridge:

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://accio-cyan.vercel.app/mcp", "--header", "Authorization:${AUTH}"],
      "env": { "AUTH": "Bearer <token>" }
    }
  }
}
```

**MCP Inspector**, from the command line:

```
npx @modelcontextprotocol/inspector --cli https://accio-cyan.vercel.app/mcp --transport http --header "Authorization: Bearer <token>" --method tools/list
```

Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `update_cart_item`, `clear_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

## Deploy

One Vercel project serves everything on one link (`vercel.json`).

1. Push this repo to GitHub and import it in Vercel. Leave **Root Directory** empty: with `web` selected, Vercel ignores `vercel.json` and deploys no backend. Add `GROQ_API_KEY`. The first deploy fails, because there is no database yet.
2. In the project's **Storage** tab, create a Neon database in **Singapore**, the same region as the functions in `vercel.json`. This sets `DATABASE_URL`. If you create it on neon.tech instead, add the **pooled** connection string yourself.
3. Deploy again. Each build creates the tables, loads the dataset and adds the test login; it is safe to repeat.
