# Twiggy Genie

Order food from any AI assistant, over MCP. Built for India AI Open, Round 2 (AI Engineer, Build).

**Status:** in progress. Done: diet and allergen rule, database and seed, restaurant search and menus, accounts and tokens, cart and orders with a confirmation id.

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
