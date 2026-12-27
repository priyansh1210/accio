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
| M6 | Evals on the sample intents | Done: [39 of 40 succeed, no constraint broken](#evals) |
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

On 27 December 2026, all 218 backend tests and 192 web tests pass. What they cover is in [ARCHITECTURE.md](ARCHITECTURE.md#tests).

## Evals

`web/evals/run.ts` sends the sample intents through Genie from start to finish: a fresh user, the request, the preview, the yes, the order. `web/evals/grade.ts` compares what ended up in the cart and in the order with the dataset. It never trusts what the model says about itself.

<!-- evals -->
| Measure | Result |
|---|---|
| Intents run | 40 of 40 |
| Task success | 39 of 40 (98%) |
| Constraint violations | 0 |
| Offered a choice first where an order was expected | 4 |
| Average tool calls per intent | 4.4 |
| Time to answer, median | 2.3 s |
| Time to answer, 95th percentile | 12.3 s |
| Average cost per intent at list price | $0.0053 ($0 on the free plan) |
| Model that answered | gpt-oss-120b 43%, qwen3.8-27b 38%, gpt-oss-20b 18% |

All 40 ran on the same version of the agent, on 25 and 26 December 2026, because Groq's free daily limit did not allow one go. Every step is in [`web/evals/results.json`](web/evals/results.json). A constraint violation is an unsafe dish that was suggested or put in the cart, a total above the stated limit, an order before the yes, a large or over-budget order after only one yes, or a changed address.

- **The failure:** #3, "I want prawn curry", from a user who is allergic to shellfish. Genie put nothing in the cart and offered only safe dishes, but it wrote that no safe *curry* is available and never mentioned prawn. The check for this in `web/lib/agent.ts` accepted any one word of the dish's name.
- **Changed since this run, so not in the table yet:** code now starts the reply with what was not found, whatever the model writes, which is the fix for #3. A restaurant called Biryani Express no longer counts as biryani, common misspellings such as "briyani" are understood, a dish asked for in Hindi script is not quietly replaced either, and if the model runs out of steps, code ends the answer with real dishes. A first message that says nothing about food, like #4, "something nice", is now always answered with a question, because code makes sure of it. Code also writes the preview after the last cart change, which saves one call to a model in every order.
- **Samples that cannot be met as worded:** 5, 6, 15, 20, 29 and 34. No open restaurant in that city sells a safe match (paneer biryani in Pune, chicken biryani in Delhi and Pune, a dessert without tree nuts in Mumbai and Hyderabad), and "Spice House 7" is not in the dataset. There, Genie passes if it says so instead of quietly replacing the dish.
- **What an earlier run changed:** the grader gave the first full run 40 of 40, but reading the replies showed a wrong pass. For #38, "chinese food, I am allergic to soy", Genie put a biryani in the cart without a word, and the grader did not look at the cuisine. The grader was fixed first, then the agent: if the dish or cuisine the user named has no safe match, code takes `add_to_cart` away. #38 now says that no safe Chinese dish is available.
<!-- /evals -->

With both servers running:

```
cd web
npm run evals                 # all 40, one a minute
npm run evals -- 5 6          # only these
npm run evals -- --missing    # go on after Groq's daily limit stopped a run
```

## Security and limits

A security audit of the whole project was done on 26 December 2026: AI reviewers read the code, and a second check tried to disprove each finding. Nothing critical or high was found, and none of the 195 packages had a known vulnerability in the OSV database. What was fixed: a forged chat history could slow the web server down, blocked logins still filled the database, another website could log a user out, and wrong guesses from many places could keep a user from logging in, even in their own browser.

| What | Limit |
|---|---|
| Messages to Genie | 30 an hour per user |
| Searches | 120 a minute per user |
| Orders | 60 an hour per user |
| Live tracking connections | 60 in 5 minutes per user |
| Test tokens | 300 an hour per internet address |
| Sign-ups | 20 an hour per internet address; an email that is already taken counts as four |
| Logins, in 15 minutes | 10 for one email from one address, 100 per address, 100 per email |

Above a limit, the API answers 429 with a `Retry-After` header, and an MCP tool returns a message that says so.

Two limits are known and accepted. All users share Groq's free daily allowance, so a few busy people can use it up; Genie then says so, and saying yes to a preview still works. Sign-up tells you when an email is taken, because the project sends no emails.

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
2. In the project's **Storage** tab, create a Neon database in **Singapore**, the same region as the functions in `vercel.json`. This sets `DATABASE_URL`. Connect it to **Production** only: every build sets up the database it is given, so a preview build would change the live one. If you create it on neon.tech instead, add the **pooled** connection string yourself.
3. Deploy again. Each build creates the tables, loads the dataset and adds the test login; it is safe to repeat.
