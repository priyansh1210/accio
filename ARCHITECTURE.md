# Architecture

Twiggy Genie has three parts: a commerce API, an MCP server on top of the same code, and Genie, a web agent that is just another client of that MCP server.

```mermaid
flowchart LR
  subgraph Clients
    B[Browser]
    M[Claude, Cursor,<br/>MCP Inspector]
  end
  subgraph Vercel["One Vercel project, one link"]
    subgraph Web["web/ (Next.js, TypeScript)"]
      UI[Chat, cart and orders]
      G["/chat: the agent loop"]
    end
    subgraph Backend["backend/ (FastAPI, Python)"]
      API["/api: HTTP routes"]
      MCP["/mcp: MCP tools"]
      R["Rules: safety, catalogue,<br/>cart, orders, accounts"]
    end
  end
  DB[(Postgres on Neon)]
  LLM[Groq models]
  B --> UI --> G
  UI -->|cart, orders, live tracking| API
  G -->|same tools, user's token| MCP
  G --> LLM
  M -->|bearer token| MCP
  API --> R
  MCP --> R
  R --> DB
```

The rules live in one place. The HTTP routes and the MCP tools only check the shape of the input and call the same functions, so no client can take a path around them.

## One order, step by step

```mermaid
sequenceDiagram
  actor U as User
  participant G as Genie
  participant T as MCP server
  participant D as Postgres
  U->>G: something spicy under 300
  G->>T: search_restaurants(min_spice 3, max_total 300)
  T->>D: open restaurants in the user's city
  T-->>G: only dishes that are safe for this user
  G->>T: add_to_cart(dish)
  T->>T: check diet, allergens, open, city
  G->>T: preview_order()
  T->>D: save the exact quote with a random confirmation id
  T-->>U: price, address, warnings
  U->>G: yes
  Note over G: Code checks the yes. No model is involved.
  G->>T: place_order(confirmation id)
  T->>D: same quote still true? then create one order
  T-->>U: ordered, with live tracking
```

## Data model

```mermaid
erDiagram
  restaurants ||--o{ dishes : has
  users ||--o{ tokens : "signs in with"
  users ||--o{ cart_items : has
  users ||--o| groups : hosts
  users ||--o| group_members : "takes part"
  groups ||--|{ group_members : has
  users ||--o| confirmations : "last preview"
  users ||--o{ orders : places
  orders ||--|{ order_items : contains
  dishes ||--o{ cart_items : "is in"
  dishes ||--o{ order_items : "was ordered"
```

- Every cart, confirmation, order and token has a `user_id`, and every query filters by it. Someone else's order gives the same 404 as one that does not exist. The one exception is a [group order](#group-orders), where people see each other's dishes.
- `confirmations` has the user as its primary key: a new preview always replaces the old one.
- `orders.confirmation_id` is unique, so one confirmation can never make two orders, not even with two requests at the same moment.
- `order_items` copies name and price, so a later menu change does not rewrite old orders.
- The database repeats the important rules as constraints (known allergens, positive prices, quantities from 1 to 50, ratings from 1 to 5).
- Only hashes are stored: scrypt with a salt for passwords, SHA-256 for tokens.

The tables are in [`backend/app/schema.sql`](backend/app/schema.sql).

## Decisions

### Why the confirmation id lives in code

A prompt is a request; a model can ignore it or be talked out of it. So the rule "no order without a yes" does not depend on any model:

1. `preview_order` saves exactly what the user was shown and returns a random id that is valid for 10 minutes.
2. `place_order` needs that id. It works out the quote again and refuses if anything has changed: price, cart, address, diet or allergens.
3. If the total is above ₹2,000 or above the user's budget, the first yes only returns a second id, and the user is asked again.
4. In Genie, code reads the yes (`web/lib/consent.ts`). The reply before it must have ended with a preview, and the whole message must be a clear yes. "Yes but make it two" is not. The code passes the id on; the model is never offered `place_order`.

### How Genie decides to ask or to act

It asks one question only if there is nothing to go on: no dish, cuisine, taste, diet, meal or restaurant, or an "it" that refers to nothing. Otherwise it acts, because a preview costs the user nothing and is easy to change. Asking is itself a tool (`ask_user`), so each turn starts with a visible choice between asking and looking something up. That also stops the model from naming dishes that do not exist. If the message names a diet ("jain food"), the first step cannot be a question.

The clearest cases do not depend on the model. If every word of the first message is empty of meaning ("something nice", "kuch accha khilao"), or only points at a dish while the cart is empty ("make it two"), code offers the model nothing but `ask_user` (`web/lib/vague.ts`). The model still writes the question, in the user's language. If a reply is in a script the user never wrote in, code sends it back once, because "something nice" was once answered in Hindi. The rule used to be only in the prompt: "something nice" passed the evals, but on the live site Genie suggested food five times out of five. One word that code does not know, and the model decides. After one question, "anything" is an answer.

Listing dishes instead of choosing one is a tool as well (`offer_dishes`), and the model has to give a reason: the user asked about dishes, what they want is unsafe for them, or nobody sells it. After a search the model must call a tool and cannot simply write text. An answer has at most eight steps; if the last one is reached, code ends it with a preview or with what the searches found.

Two more rules came out of the evals:

- **Genie cannot invent dishes in a list.** The smallest model once offered "Mutton Biryani (omit mutton)" to a vegetarian. Now the model passes on only the ids of dishes that a search returned in this answer, and code writes the names, prices and times.
- **Nothing is replaced quietly.** If the dish or the cuisine the user asked for by name comes back empty, `add_to_cart` and `ask_user` are not offered to the model. Only what the user wrote counts, because the models also guess dishes and cuisines; small spelling mistakes are allowed ("briyani"). A restaurant called Biryani Express does not count as biryani: a dish has to have that name, unless the user named the restaurant. Code starts the reply with what was not found, whatever the model writes, because a check of its words was fooled by "biryani-like options". Genie has to suggest alternatives and let the user choose. General words ("food", "lunch", "spicy") and diets are not names of dishes. "Dessert" is not one either, so it counts as found once a search shows a real one from an open restaurant within the price limit; if there is none, code lists no snacks in its place. A dish above the price limit, delivery included, is only listed if nothing stays within it, and then code says so.

### Safety rules

`backend/app/safety.py` is the only place that decides whether a dish is safe. It runs when searching, when adding to the cart, in every preview and again when the order is placed, so an allergy added in between still stops the order. Allergies are matched as people type them ("peanuts", "prawns", "milk"). If the dataset does not record one, for example sesame, every preview says that it could not be checked. "Seafood" blocks shellfish and warns about fish.

Eight restaurant descriptions in the dataset contain prompt injections. Descriptions are stored but never sent to any client or model, so there is nothing to ignore.

### Group orders

One person starts a group order and shares a link. Friends log in with their own accounts, add dishes, and the first person (the host) orders and pays for all.

- **There is no shared cart in the database.** Everyone keeps their own `cart_items`, and a group's cart is the rows of all its members put together. So each dish still has an owner, and `safety.py` checks it against that person's diet and allergies: when it is added, in the preview, and when the order is placed.
- **Only the host can preview and order**, because it is their address and money. If a friend changes anything after the preview, the confirmation id no longer works and the host has to look again. The rule for large orders also applies to the total of the group.
- **Everyone changes only their own dishes**, and all of them come from one restaurant. Friends who leave take their dishes with them. The group ends when the host orders or ends it.
- **Nothing gets lost when several people act at once.** Every change in a group also locks the host's row, and rows are always locked in the same order, so nobody waits forever and a dish added while the host orders is either in the order or still in the friend's cart.
- **What the others see:** the first name you typed, your dishes, and why a dish does not fit you. Not your email, address or budget. The assistant of someone else never gets your own words about an allergy, only that there is one it cannot check.
- The link has a random code of 128 bits. A group has at most ten people, in one city.

The MCP tools follow the same rules without a new tool. Starting and joining happens in the web app. Splitting the bill is not included, and only the host can track the order.

### Voice

The browser turns speech into text (`web/lib/listen.ts`), and from there a spoken wish is handled like a typed one. On its own, the browser stops at the first short pause, so "yes … but make it two" became "yes", and that is an order. So code listens through pauses, sends only after two seconds without a new word, and only words that the browser will not change any more. After an error, or if you tap the microphone, the words wait in the box and nothing is sent.

### The order simulator

An order's status is worked out from the clock: the time since it was placed compared with its cooking and travel time. There is no background job that can stop, fall behind or run twice, and it works on serverless functions. The page follows an order through server-sent events (`/api/orders/events`), which push every change.

### Models

Genie uses free Groq models. Each allows only 100 requests a day and 8,000 tokens a minute, so there are three in a row: `gpt-oss-120b`, `qwen3.8-27b`, `gpt-oss-20b`. If one is limited, fails or answers with nothing, the next one takes over before the user sees anything. Tool results are shortened before they go to the model, because the raw JSON of a single search is about 2,700 tokens.

One message needs two to four calls of about 2,400 tokens, so someone who types fast could use up all three models within a minute. Three things keep that from happening:

- **Code writes the preview.** Genie adds one question to the cart tools, `more_to_change`. If the model says no, code calls `preview_order` itself, which saves one call in every order. If a change was refused, the model gets to react first.
- **Only the newest search or menu of the chat so far is sent again.** Older ones are out of date and cost about 850 tokens each, in every call.
- **Genie waits up to a minute** for a model to be free again, because a limit per minute is over by then. Only a used up day ends in a message that says so.

## Trade-offs

| Choice | Gained | Given up |
|---|---|---|
| Python backend and TypeScript web app | The strongest library on each side | Two languages, and types written twice for the web app |
| Status from the clock | Nothing to run or repair | No real kitchen could change the timing |
| Stateless MCP over HTTP | Works on serverless, any instance can answer | No messages from the server during a tool call |
| Opaque tokens in the database, not JWTs | Logging out really ends a session | One small lookup for each request |
| Straight-line distance × 1.3 at 25 km/h | No map service or key needed | Travel times are estimates |
| Search filters in Python, not SQL | The safety rule exists once and can be tested alone | Reads a whole city (about 500 dishes) each time |
| Chats are not stored | Nothing private to protect or delete | Reloading the page starts a new chat |
| Free models | Costs nothing | Daily limits; Genie says so when they are used up, and saying yes still works. A few people can use them up for everyone |
| No emails are sent | Sign-up works at once and needs no mail service | Sign-up has to say when an email is taken. Each such answer costs four of the 20 sign-ups an hour that one address has, so nobody can test a long list |
| Limits per user on searches, orders and live tracking | One account cannot keep the database busy | A write for each search; the limits are far above normal use |

## Tests

- **Backend:** pytest against a real Postgres, including parallel requests for the races that matter (two clicks on "order", many logins at once) and the official MCP client against a running server.
- **Web:** vitest with scripted models, so the rules around the agent are tested without a key or a network.
- **Evals:** the sample intents from start to finish with the real models. Results are in the [README](README.md#evals).
