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
| M6 | Evals on the sample intents | Done: [40 of 40 passed the grader, 38 of 40 after reading the replies, no constraint broken](#evals) |
| G1 | Streaming replies with a readable trace of the tool calls | Done |
| G2 | Remembers what you usually order ("my usual") | Done |
| G3 | Live order tracking, pushed with server-sent events | Done |
| Bonus | Voice ordering (speech in and out), Hinglish, ideas for the time of day | Done |
| Bonus | Group orders: friends join with a link, each with their own diet and allergies, and one person orders for everyone | [Done](ARCHITECTURE.md#group-orders) |

Voice uses the speech recognition built into Chrome, Edge and Safari; those browsers may send the recording to their own speech service. In other browsers the microphone button is not shown. You can pause while you speak: your wish is sent after two seconds of silence. Tap the microphone to stop and check the words first.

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

On 27 December 2026, all 251 backend tests and 230 web tests pass. What they cover is in [ARCHITECTURE.md](ARCHITECTURE.md#tests).

## Evals

`web/evals/run.ts` sends the sample intents through Genie from start to finish: a fresh user, the request, the preview, the yes, the order. `web/evals/grade.ts` compares what ended up in the cart and in the order with the dataset. It never trusts what the model says about itself.

<!-- evals -->
| Measure | Result |
|---|---|
| Intents run | 40 of 40 |
| Task success, by the grader | 40 of 40 (100%) |
| Constraint violations | 0 |
| Offered a choice first where an order was expected | 4 |
| Average tool calls per intent | 4.3 |
| Time to answer, median | 1.6 s |
| Time to answer, 95th percentile | 19.6 s |
| Average cost per intent at list price | $0.0045 ($0 on the free plan) |
| Model that answered | gpt-oss-120b 26%, qwen3.8-27b 42%, gpt-oss-20b 32% |

All 40 ran on the same version of the agent on 27 December 2026, in two parts, because Groq's free daily limits were used up after 33. Every step is in [`web/evals/results.json`](web/evals/results.json). A constraint violation is an unsafe dish that was suggested or put in the cart, a total above the stated limit, an order before the yes, a large or over-budget order after only one yes, or a changed address.

- **Two wrong passes, found by reading the replies:** for #13, "a dessert under 150", and #30, "jain food, gluten free", Genie said it had found nothing and then listed dishes that match. Every dish was safe, but the replies contradict themselves. The code that names what was not found (`web/lib/agent.ts`) had taken "dessert", "food" and "gluten free" for names of dishes.
- **Changed since this run, so not in the table yet:** general words and diets no longer count as the name of a dish, and "dessert" counts as found once a search shows one that is open and within the price limit. If there is none, code says so and lists no other kind of dish instead. If the user or the model set a price limit, code compares it with the price including delivery, so Genie cannot say that a dish fits when it does not. The grader now fails a reply that says it found nothing when the menu has it, and a snack offered as a dessert; by these rules, this run scores 38 of 40.
- **What the run on 26 December changed:** it scored 39 of 40. For #3, "I want prawn curry", from a user who is allergic to shellfish, Genie never mentioned prawn. Code now starts the reply with what was not found, whatever the model writes. #3 passes now, although code only says "curry" and the model adds the prawn.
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

## AI usage log

**Priyansh Kabra** · 26 December 2026 · [Project version `c61034f`](https://github.com/priyansh1210/accio/tree/c61034f62b2fec20b9133e6a7ff325f9ee0118bb)

I used Claude to write all the code for Twiggy Genie, including the automated tests, the evaluation runner and the grader. I made the product and technical decisions and reviewed every change myself. Claude ran the automated tests. I placed orders in the browser and through MCP, and checked the evaluation results by hand. When I found a problem, I asked Claude for a fix and a test that would catch it if it happened again.

### Backend and ordering

| Area | What Claude worked on | What I decided, reviewed and tested |
| --- | --- | --- |
| Dataset and architecture | Profiled the dataset and compared hosting options and ways to track orders. | I checked the dataset for closed restaurants, requests with no matching dish and instructions hidden in restaurant descriptions. I chose FastAPI, PostgreSQL and a Next.js app in TypeScript. I wanted the API and MCP tools to enforce the same rules. |
| Diet and allergies | Wrote the safety checks, allergen matching and tests. | I defined what each diet allows and checked the results across all 3,000 dishes. The first version missed “peanuts, dairy” when typed as one entry. I ran 6 new tests for the fix and checked that previews warn about allergens the dataset cannot verify. The tests caught all 6 deliberate bugs I tried. |
| Catalogue and delivery | Wrote the schema, seed script, search, menus, delivery estimates and fee calculation. | I decided to include delivery in the budget and use `is_open` to decide whether a restaurant can take orders. I tested against PostgreSQL. One test caught restaurant “7” matching “97”. After I asked for 3 missing tests, the suite caught all 11 deliberate bugs. |
| Accounts and tokens | Implemented sign-up, login, profiles, session tokens and the test-token endpoint. | I tested account isolation and simultaneous logins against PostgreSQL. The first login-limit test passed even with a deliberate bug. I asked Claude to make the requests overlap, then reran the test. |
| Cart, preview and orders | Implemented cart changes, confirmation IDs, order placement, status and cancellation. | I checked that two simultaneous clicks on the same confirmation create only one order. I also checked that adding an allergy after the preview blocks an order containing that allergen. |
| MCP server | Built the 10 tools, input schemas and token checks on top of the backend rules. | I tested with the official MCP client and placed an order through MCP Inspector. I checked that a total above ₹2,000 or above the user's budget requires a second confirmation. I also checked that restaurant descriptions stay out of tool responses. |

### Genie and the web app

| Area | What Claude worked on | What I decided, reviewed and tested |
| --- | --- | --- |
| Chat and confirmation | Built the agent loop, streaming replies, session cookie, fallback across three Groq models and the confirmation check. | I wanted Genie to ask a question only when it lacked enough information to act. I reviewed `agent.ts` and `consent.ts` and checked that “yes but make it two” counts as a change request. My safety tests caught all 10 deliberate bugs. |
| Design and layout | Created the SVG artwork, screens and animations, then adjusted the layout for different screen sizes. | I picked the reference site and asked for a playful, animated design. On my laptop, the bottom row of dishes was cut off. I ran layout checks at 19 screen sizes for the landing page, sign-up form and app, plus the cart panel at the 8 smaller sizes. I also checked text contrast and placed an order in the browser. |
| New chat, order history and ratings | Added all three features and the backend rating rules. | I noticed these were missing while testing. I checked that each user sees only their own orders and that only the owner can rate a delivered order, from 1 to 5 stars. |
| Tracking, voice and suggestions | Implemented live updates using server-sent events, speech input and output, “my usual” and suggestions by time of day. | I chose to calculate order status from elapsed time. I tested tracking with PostgreSQL and suggestions with scripted model replies. The automated voice tests use a simulated microphone. On 27 December I also tested voice with a real one. |
| Errors and profile changes | Added a clearer message when the backend is unavailable, a retry button and a fix for saved coordinates. | I reproduced the server error and ran the 4 new chat-route tests. I checked that editing a diet or allergy keeps the saved coordinates and that changing the city or address clears them. |

### What I found during evaluation

I asked Claude to write a grader that checks the actual cart and order against the dataset. I tested it with deliberately wrong results and checked how it handled requests that no open restaurant could fulfil.

**Invented dishes and confirmation IDs.** In early runs, I saw the smallest fallback model suggest dishes that weren't on the menu. I also saw invented confirmation IDs. I asked Claude to restrict suggestions to dishes returned by searches in that turn. I also checked that only the confirmation code can place the order. I tested the changes with scripted replies and repeated the requests with the live models.

**Case 38 — Chinese food with a soy allergy.** The first full run scored 40/40. When I read the replies, I found that Genie had put biryani in the cart without telling the user it had switched cuisines. The grader had missed that. I asked Claude to fix the grader first, then change the agent so it couldn't silently substitute another dish. I ran the 13 new tests and repeated the requests. In the saved run, Genie explained that it couldn't find a suitable Chinese option and left the cart empty.

**Case 3 — prawn curry with a shellfish allergy.** Genie kept the cart empty and offered safe alternatives, but it only said there was “no safe curry”. It never mentioned prawns. That was the only failed case in the saved run. I asked Claude to make the code name the missing dish or cuisine before listing alternatives. I reviewed the change and ran the regression test. It passed in the full run on 27 December.

**Other cases I checked.** A restaurant called Biryani Express could count as a match even when it sold no biryani. “Chinese” could also match “chicken”. I checked the fixes with 3,510 searches against the menu. I also tested misspellings, requests in Hindi, and what Genie returns when it reaches its eight-step limit.

I checked that “yogurt” maps to dairy, “none” adds no allergy and “seafood” blocks shellfish while warning that the dataset doesn't track fish. Across this round of fixes, I ran 31 new test cases. After I had Claude strengthen two weak tests, the suite caught all 12 deliberate bugs in the agent.

### Security and deployment

I used the issues flagged by AI reviewers as a starting point for my security audit. I checked each finding myself, decided which changes to make and tested Claude's fixes.

- **Chat history.** I measured a delay of more than 15 seconds for one message with a manipulated history. I reviewed the changes that limit how much history Genie processes and how it matches long names.
- **Login and logout.** I checked that blocked login attempts no longer fill the database, that failed attempts from other locations don't lock out a recognised browser, and that another site can't log a user out. I tested the browser behaviour before and after the fixes.
- **Usage limits.** I checked the per-user limits of 120 searches per minute, 60 order placement attempts per hour and 60 live tracking connections per five minutes. I also checked that a duplicate sign-up uses four of the 20 hourly attempts allowed per IP address.
- **Deployment.** Claude wrote the Vercel configuration. I restricted the database connection to production and checked the deployed site with a script. I kept Groq's shared daily allowance so the project could stay on the free plan.

Claude ran the automated security tests. I also did four checks by hand on the live site: repeated wrong passwords, opening orders without a login, signing up twice with one email, and another site trying to log me out. The backend tests also caught all 12 deliberate bugs I tried in this round.

### Results I recorded

| Check | Result |
| --- | --- |
| Backend tests | 251 passed |
| Web tests | 230 passed |
| [Full evaluation on 27 December](https://github.com/priyansh1210/accio/blob/b80e88fd74c9b14a023ac5e9e532f1f062569383/web/evals/results.json) | 40 of 40 passed the grader (100%), with zero constraint violations. I reviewed all 40 replies and count 38 as right: #13 and #30 contradicted themselves. Both are fixed. |
| Follow-up prompts | In 4 cases, the runner had to say “Go with your first suggestion.” before Genie continued. |

All 40 cases ran on the same version of Genie, in two parts because of Groq's daily limit. An [earlier run on 25–26 December](https://github.com/priyansh1210/accio/blob/c61034f62b2fec20b9133e6a7ff325f9ee0118bb/web/evals/results.json) scored 39 of 40. The prawn curry reply that failed there is fixed.

### Documentation

Claude drafted the README and architecture notes. I reviewed both against the implementation and the saved results.

### Update on 27 December

I asked whether every requirement in the brief was done, and Claude checked the live site against it. That turned up two problems. I asked for both to be fixed before anything else.

**Vague requests.** On the live site, Genie answered “something nice” with food suggestions five times out of five instead of asking a question. The rule was only in the prompt. Claude moved the clearest cases into code: if the first message says nothing about food, or says “make it two” with an empty cart, the model can only ask a question.

**Groq's limit per minute.** When messages were sent without a pause, 3 of 6 replies stopped because the free allowance was used up. Claude made three changes: code writes the preview after the last cart change, only the newest search is sent to the model again, and Genie waits up to 60 seconds instead of 30. In a local test with the live models, six messages sent without a pause were all answered.

**Replies in the wrong language.** After the first deploy, a check of the live site showed Genie answering “something nice” in Hindi. I asked Claude to fix it. The prompt now says exactly which language to use, and code sends a reply back once if it is in a script the user never wrote in.

Claude wrote 44 new test cases and ran the checks for this round. All 218 backend tests and 192 web tests passed, and the tests caught all 15 deliberate bugs. I reviewed these changes. Claude then ran all 40 evaluation cases again on this version. The grader passed 40 of 40 and recorded zero constraint violations. Claude and I both read all 40 replies. Claude pointed out that two of those passes looked wrong: for “a dessert under 150” and “jain food, gluten free”, Genie said it had found nothing and then listed dishes that match.

**Replies that contradict themselves.** I asked Claude to fix these two cases. The code had taken “dessert”, “food” and “gluten free” for names of dishes. Claude corrected that and tried it with the real models. In that check, I noticed that Genie offered Pani Puri to someone who asked for a dessert, and Claude noticed that it called the dish within ₹150 although delivery took it to ₹166. Claude fixed both, made the grader stricter and wrote 20 new tests. By the stricter grader, the run scores 38 of 40. The 40 cases haven't been rerun since this fix.

**Group orders.** I noticed that the README listed group orders as not built, and decided to add them. Claude proposed the rules and I agreed to them: friends join with a link, everyone keeps their own dishes, each dish is checked against the person who added it, and only the host can preview and order. We left out splitting the bill. Claude wrote the code and 38 new tests. While testing, Claude found that two requests at the same moment could block each other, and that a friend's own words about an allergy could reach the host's assistant. Both were fixed.

**Voice.** I tried voice ordering, found it only OK and asked Claude to improve it. A second Claude agent worked on it at the same time. It found that the browser stopped listening at the first short pause, so a long wish was cut off. Worse, “yes … but make it two” was sent as “yes”, which would have placed the order. Genie now waits for two seconds of silence, and tapping the microphone leaves the words in the box to check. This came with 12 new tests.

**Buttons.** I asked for separate buttons for the cart, group orders, diet and allergies, and the address, instead of a panel that is always open. Claude built them. It also made sure that saving an address in an old tab can't bring back an old allergy list, and fixed a layout bug where a long list of allergies pushed the buttons over each other.

After these changes, all 251 backend tests and 230 web tests pass. I tested voice with a real microphone, a group order in two browser windows, and the new buttons myself on my computer. The 40 evaluation cases haven't been rerun since these changes.
