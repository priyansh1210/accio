# Twiggy Genie

Order food from any AI assistant, over MCP. Built for India AI Open, Round 2 (AI Engineer, Build).

**Status:** in progress. Done: diet and allergen rule, database and seed, restaurant search and menus.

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
