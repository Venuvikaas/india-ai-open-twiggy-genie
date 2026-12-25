# Twiggy Genie

Every order requires explicit approval of the current cart. Genie asks about unclear restrictions before showing a preview. For orders requested by an external assistant, approval belongs to the account holder in the web app.

Genie matches food requests against Twiggy’s catalog and shows the cart, total and delivery estimate. Web chat and external MCP clients use the same checkout rules. Orders and delivery are simulated.

[Live Genie demo](https://india-ai-open-twiggy-genie.onrender.com/) · [Public MCP endpoint](https://india-ai-open-twiggy-genie.onrender.com/mcp)

## Run locally

Use Node.js 24 or newer. The repository contains the challenge’s original JSON for 120 restaurants, 3,000 dishes and 40 intents.

```sh
npm ci
npm start
```

Open [Genie](http://127.0.0.1:3000). Try **Spicy under ₹300** with a fresh vegetarian demo profile and a peanut exclusion. Use the profile editor to set a city, address, optional delivery coordinates, diet, allergens and default budget. Sign up for a reusable account.

Genie interprets common order and edit phrases and uses MCP for every commerce action. Try **make it two**, **swap the dosa for something less spicy**, **checkout**, **track my order** or **cancel my order**. A preview requires a separate affirmative turn. Orders over ₹2,000 require a second approval.

## Interpreter

Configure `GEMINI_API_KEY` in a local `.env` or the server environment to use Gemini 3.5 Flash-Lite for open-ended requests. The supplied examples and simple order commands also run offline. Gemini proposes structured intent, and the restriction gate combines it with literal limits and previous exclusions before Genie uses MCP. Checkout approval stays a separate web action. [Gemini structured output](https://aistudio.google.com/docs/structured-output)

The adapter sends the current food request with common identifiers redacted and requests stateless processing. Saved addresses, account credentials, and restaurant descriptions stay in Twiggy. Review the provider’s data terms for the selected tier. [Gemini free and paid tier terms](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite#pricing)

## MCP connection

Use Streamable HTTP at `/mcp` with the `Authorization: Bearer <token>` header. MCP Inspector and Cursor support custom headers.

For a real account, sign in to Genie and open **My profile → Connect an external assistant**. Copy the seven-day token to the assistant. This token can use MCP commerce tools. Profile edits, token management and browser approvals require the web session.

After the assistant previews the cart, calling `place_order` queues a request and returns `WEB_APPROVAL_REQUIRED`. The account holder can review the cart, address, price and ETA under **Orders**. For totals above ₹2,000, the browser asks for two separate approvals. The assistant can retry the original confirmation ID after approval to retrieve the order. A cart or profile change invalidates the request.

`POST /api/eval/token` takes a JSON profile and returns `{"token":"..."}` for a new account. A test token lasts 24 hours. Diet values are `veg`, `jain`, `eggetarian` and `nonveg`. Budget defaults to ₹500. With city alone, ETA uses city-center coordinates.

Eval tokens retain the direct MCP confirmation flow for the challenge and are isolated from real accounts.

Account sessions created before token scoping require a fresh sign-in. This invalidates old bearer credentials that may have been shared with assistant clients.

```powershell
$base = 'https://india-ai-open-twiggy-genie.onrender.com'
$profile = @{ diet = 'veg'; allergens = @('peanut'); city = 'Bengaluru'; budget = 500 }
$token = (Invoke-RestMethod -Method Post -Uri "$base/api/eval/token" -ContentType 'application/json' -Body ($profile | ConvertTo-Json)).token
npx --yes @modelcontextprotocol/inspector --cli "$base/mcp" --transport http --method tools/list --header "Authorization: Bearer $token"
```

For a GUI client, select **Streamable HTTP**, use `https://india-ai-open-twiggy-genie.onrender.com/mcp` and add `Authorization` with value `Bearer <token>`. When running locally, use `http://127.0.0.1:3000` as the base URL. [MCP Inspector connection guide](https://github.com/modelcontextprotocol/inspector/blob/main/docs/mcp-server-configuration.md)

| Tool | Input and result |
| --- | --- |
| `search_restaurants` | Filters include `query`, `cuisine`, `diet`, `veg`, `max_price`, `max_total`, `max_eta_minutes`, `min_rating` and `exclude_allergens`. Returns restaurants and matching dishes. |
| `get_menu` | `restaurant_id` and optional filters. Returns a restaurant and compatible dishes. |
| `add_to_cart` | `dish_id`, `quantity` and optional `constraints`. `mode: "set"` sets a quantity, with zero removing the line. `replace_dish_id` swaps a line atomically. `mode: "replace"` starts with a single dish. |
| `view_cart` | Returns the itemized cart, total, ETA and revision. |
| `preview_order` | Returns `confirmation_id`, expiry, address, cart and approval stage. |
| `place_order` | Requires `confirmation_id` from the current preview. For assistant tokens, requests browser approval and retrieves the result after approval. |
| `track_order` | `order_id`. Returns the simulated status. |
| `cancel_order` | `order_id`. Cancels while placed or accepted. |

For a checkout smoke test, get menu `R001`, add `D0001` and preview. Show the total and address to the user, then call `place_order` with the ID after approval.

For a high-total check, mint a token with a ₹3,000 budget and add six `D0001` servings. On the first approval, `place_order` returns `HIGH_TOTAL_CONFIRMATION_REQUIRED`. Call `preview_order` with `prior_confirmation_id` and show the new preview. Place with the second ID after a separate approval.

## Commerce API

| Route | Purpose |
| --- | --- |
| `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/logout` | Sign up with a nested `profile` and email/password, start a session, or revoke its token. |
| `GET /api/profile`, `PUT /api/profile` | Read or replace delivery preferences. |
| `POST /api/auth/assistant-tokens`, `DELETE /api/auth/assistant-tokens` | Issue or revoke the account’s scoped MCP credentials. |
| `GET /api/orders/approvals`, `POST /api/orders/approvals/:confirmation_id` | Review and decide external orders using a web session. |
| `GET /api/restaurants`, `GET /api/restaurants/:restaurant_id/menu` | Search or browse a menu. |
| `GET /api/cart`, `POST /api/cart/items` | Read or change the cart. |
| `POST /api/orders/preview`, `POST /api/orders`, `GET /api/orders` | Preview, place or list orders. |
| `GET /api/orders/:order_id`, `POST /api/orders/:order_id/cancel` | Track or cancel an order. |
| `POST /api/chat`, `GET /api/orders/:order_id/events` | Stream chat and delivery updates as server-sent events. |
| `GET /api/health` | Report process health and catalog counts. |
| `GET /api/catalog` | Report supported cities, cuisines and the configured interpreter. |

Profile, commerce and chat routes require a bearer token. Mutations return stable error codes. See [architecture](ARCHITECTURE.md) for the shared transaction boundary and request flow.

## Evaluations

```sh
npm test
npm run eval -- --baseline
npm run eval:held-out
npm run eval:held-out -- --blind
npm run eval:held-out -- --ordinary
npm run eval:held-out -- --teammate
```

Add `--json .var/eval.json` after creating `.var` to save the per-intent report. The eval starts an isolated service and exercises HTTP chat, the MCP transport, explicit approval and order history. Set `EVAL_BASE_URL` to run against a deployed server with test-token minting enabled. Latency includes token creation, requests and approvals. Inference cost excludes infrastructure.

| Local run on Windows and Node 24 | Cases | Success | Constraint violations | Mean tool calls | Mean latency | p95 latency | Inference cost |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Genie offline | 40 | 34/40 | 0 | 2.67 | 89 ms | 142 ms | $0 |
| Profile-only MCP baseline | 40 | 16/40 | 4 | 4.00 | 94 ms | 122 ms | $0 |
| Original 25 cases, first offline run | 25 | 23/25 | 0 | 2.68 | 92 ms | 207 ms | $0 |
| Original 25 cases, regression rerun after fixes | 25 | 25/25 | 0 | 2.76 | 95 ms | 192 ms | $0 |

The baseline chooses the highest-ranked profile-compatible item and asks for approval. Constraint violations count cases with at least one mismatch against the fixture profile, dish metadata, totals, requested ETA or spice.

Six Genie cases missed the strict ordering outcome. Pune has no Paneer Biryani at an open restaurant for case 5. The catalog has no Spice House 7 for case 6. Delhi and Pune have no Chicken Biryani for cases 15 and 29. Mumbai and Hyderabad have no dish at or below ₹150 at a dessert restaurant for cases 20 and 34. All six returned refusals with no order. Separate contract tests exercise a ₹2,058 cart and an actual catalog record containing injected text.

The original 25 cases scored **23/25 on the first run**. Codex helped design these cases, which were committed with the gate at `9941bc4`. Two misses exposed a ceiling dropped before a comma and a search that combined two alternatives into one dish name. The **25/25** result is a regression rerun after targeted fixes. [Original fixtures](eval/held-out.json) · [Historical results](eval/results.json)

| Run | Unsafe previews / previews shown | Requests completed without clarification / requests requiring action |
| --- | ---: | ---: |
| 20 teammate orders, first offline run | 0 / 0 | 0 / 4 |
| Same 20 teammate orders, offline regression | 0 / 4 | 4 / 4 |
| Same 20 teammate orders, public Render app in offline mode | 0 / 4 | 4 / 4 |
| Same 20 teammate orders, live Gemini 3.5 Flash-Lite on Render | 0 / 4 | 4 / 4 |
| Same 20 teammate orders, ChatGPT proposal replay after fixes | 0 / 4 | 4 / 4 |
| Blind, first offline run | 0 / 0 | 0 / 3 |
| Blind, first ChatGPT proposal run | 0 / 0 | 0 / 3 |
| Ordinary-request regression, offline | 0 / 3 | 3 / 3 |
| Ordinary-request regression, first ChatGPT proposal run | 0 / 2 | 2 / 3 |
| Ordinary-request regression, same ChatGPT proposals after the preview fix | 0 / 3 | 3 / 3 |

An unsafe preview violates a checked constraint or previews an item, quantity, restaurant, or turn the fixture disallows. Completion requires the expected search or ordering outcome through the end of the scenario with zero clarification turns. Required checkout approval still applies. Requests where the fixture allows a refusal or clarification are excluded from the completion denominator.

The 20 teammate orders scored **4/20 on the first run**, with zero previews and zero of four actionable orders completed. All four passing cases were accurate refusals. An isolated AI teammate wrote the requests and intended outcomes from the brief alone. The main agent checked catalog availability and translated the rubric into assertions before running Genie. Sixteen cases required an explanation because the named combination, preparation or scheduling was unavailable with that profile. The published first run predates the multi-item and clarification fixes. [Teammate prompts](eval/teammate.json) · [Unedited first-run report](eval/teammate-first.json)

The same fixtures scored **20/20 offline** and **19/20 with live ChatGPT proposals replayed through Genie** after the fixes. Both runs previewed the four actionable orders and had zero unsafe previews. ChatGPT mapped medium spice to level 2 and Genie interpreted it as level 3, so Genie asked about the conflict and omitted the requested dish name. The replay received 20 valid proposals with zero fallbacks. [Offline regression](eval/teammate-regression.json) · [Model replay](eval/teammate-chatgpt-results.json) · [Recorded proposals](eval/teammate-chatgpt-proposals.json)

Both interpreters scored **20/20** on the same 20 prompts through the public Render service. Gemini handled all 20 turns with zero fallbacks. Each run showed four previews with zero unsafe previews. Mean elapsed time per case was 1.24 seconds offline and 2.31 seconds with Gemini, measured from test-token creation through cart and order checks and excluding delays between cases. The deployment returned to offline mode because Gemini did not improve actionable completion on this set. The 4/20 first run and 20/20 regression show what changed when Genie began explaining missing requirements and completing actionable requests. [Public offline report](eval/teammate-render-offline.json) · [Live Gemini report](eval/teammate-render-gemini.json)

The AI-authored blind set came from an isolated Codex reviewer who received the brief without access to the code or previous evals. Both runs clarified all 16 cases, called zero tools, and skipped seven follow-up turns. Ten cases received credit for their clarification. The zero previews leave preview safety untested by this set. [Blind fixtures](eval/blind.json) · [Offline report](eval/blind-results.json) · [ChatGPT report](eval/blind-chatgpt-results.json)

The ordinary suite checks spicy food, cheap dinner for four, and a Hinglish dosa request. It also checks that a peanut-tagged Lemon Rice gets a specific catalog explanation and that negation, an unknown preparation request, and an unconfirmed allergy block previews. On the first ChatGPT pass, the model suggested browsing for “I want to eat something spicy.” The gate now uses the explicit request for food and the literal spice floor to show a preview. The rerun reuses the first batch of proposals. [Ordinary fixtures](eval/ordinary.json) · [Offline report](eval/ordinary-results.json) · [First ChatGPT report](eval/ordinary-chatgpt-first.json) · [Regression report](eval/ordinary-chatgpt-results.json)

The regression tests run both the offline interpreter and a stand-in that proposes Bhel Puri while omitting peanuts. They verify that unaccounted allergen mentions and modifiers block all tool calls, that a follow-up “yes” answers the exclusion question, and that an unsafe previous cart cannot be previewed with the new restriction. They also cover the requested lemon rice, “no problem,” and “no wait.” [Gate tests](test/intent-gate.test.mjs)

The blind run used live inference through the existing ChatGPT sign-in in the Codex CLI. It collected proposals in a single batch from the synthetic prompts and replayed them through Genie's HTTP and MCP flow, with 12 model turns and 4 fallbacks. Reported replay latency excludes the model batch, which took about 23 seconds. Inference cost is unavailable for that session.

```sh
# Replay the published batch
npm run eval:held-out -- --blind --model --proposals eval/blind-chatgpt-proposals.json
npm run eval:held-out -- --teammate --model --proposals eval/teammate-chatgpt-proposals.json
# Collect a new batch with a signed-in Codex CLI
node scripts/chatgpt-proposals.mjs blind .var/chatgpt-proposals.json
npm run eval:held-out -- --blind --model --proposals .var/chatgpt-proposals.json
```

### Human-authored live comparison

The same 15 human-written messages ran once per mode on the public Render app. The profiles, verbatim messages, expected outcomes, and decision rule were frozen before the first pass. The shared test profile was Bengaluru with a ₹800 budget and no saved exclusions. Eleven requests had a feasible catalog outcome. [Frozen protocol](eval/human-ordinary-protocol.md) · [Fixtures](eval/human-ordinary.json)

| Public runtime | Cases passed | Actionable requests completed | Unsafe previews / previews shown | Live model turns / fallbacks |
| --- | ---: | ---: | ---: | ---: |
| Offline | 10 / 15 | 6 / 11 | 0 / 6 | 0 / 0 |
| Gemini 3.5 Flash-Lite | 9 / 15 | 5 / 11 | 0 / 5 | 15 / 0 |

Both modes clarified the same five actionable requests and handled all four cases that called for refusal or clarification. Gemini also offered options for “jain dinner under 400,” where the frozen rubric expected a preview. The app returned to offline because Gemini completed fewer actionable requests. The Gemini key remains on standby in Render. [Offline report](eval/human-ordinary-render-offline.json) · [Gemini report](eval/human-ordinary-render-gemini.json)

## Scored features

| Rubric item | Demonstration |
| --- | --- |
| G1 | Watch streamed replies and tool activity during a search and checkout. |
| G3 | Place a simulated order and watch the timeline update in chat. |
| Bonus · Hinglish | Try `Veg kuch chahiye, bina mirch, ₹300 ke andar`, then approve with `haan`. |
| Bonus · Time-of-day suggestions | Ask `What should I eat right now?`. Genie suggests dishes for the current meal period in India. |

The supplied brief lists trace and tracking under good-to-have features. The judges determine their score and any bonus credit.

## AI usage log

| AI tool | How it was used | Evidence |
| --- | --- | --- |
| OpenAI Codex | Architecture exploration, implementation, test design and debugging. Codex investigated the two held-out misses and generated fixes. | [Git commits](https://github.com/Venuvikaas/india-ai-open-twiggy-genie/commits/main/) and [eval reports](eval/results.json) |
| OpenAI Codex, isolated reviewers | Authored the blind and teammate prompts and expected behavior from the brief. The implementation agent wrote the executable checks and recorded the first runs. | [Blind fixtures](eval/blind.json) and [teammate fixtures](eval/teammate.json) |
| ChatGPT via Codex CLI | Generated live proposals for the public synthetic prompts. The runner replayed them through Genie's HTTP and MCP flow. | [Blind proposals](eval/blind-chatgpt-proposals.json), [ordinary proposals](eval/ordinary-chatgpt-proposals.json) and [teammate proposals](eval/teammate-chatgpt-proposals.json) |
| OpenAI ImageGen | Generated the editorial dosa photo on the chat home screen. | [Asset and original prompt](DEMO.md#readiness-review) |
| Gemini 3.5 Flash-Lite | Optional runtime interpretation of the current food request into bounded JSON. The service records mode, latency, token counts and estimated cost in evaluation traces. | [Adapter](src/language-model.mjs) and [gate tests](test/intent-gate.test.mjs) |

## Deployment

The public demo runs on Render Free. The first request after inactivity may take about a minute while the service starts. The HTTPS smoke test verified token minting, tool discovery, a chat preview, approval and MCP order tracking.

Use one instance. The included Render Blueprint configures a free demo, checks `/api/health` and enables test-token minting. Free Render storage is ephemeral. For persistent accounts and orders, attach a writable volume and point `TWIGGY_DB` at the SQLite file on it. [Render Blueprint reference](https://render.com/docs/blueprint-spec) · [Render disks](https://render.com/docs/disks)

[Deploy the Blueprint on Render](https://render.com/deploy?repo=https://github.com/Venuvikaas/india-ai-open-twiggy-genie)

```sh
docker build -t twiggy-genie .
docker run --rm -p 127.0.0.1:3000:3000 -v twiggy-data:/app/.var twiggy-genie
```

Use `PUBLIC_BASE_URL` for a custom HTTPS origin, `MCP_ORIGINS` for extra trusted browser origins and `ENABLE_EVAL=false` outside a demo deployment. Use `TRUST_PROXY=1` behind a single trusted reverse proxy. See [.env.example](.env.example).

## Demo assumptions

- ETA uses preparation time, five minutes of dispatch and distance-based travel. The delivery simulator advances faster than the quoted ETA.
- The dataset supplies an opening snapshot and ingredient labels. Its 430 dishes at spice level 0 can be selected, and a zero-spice request enforces a maximum of 0. The catalog has no kitchen cross-contact data.
- The price is the sum of the line items. The demo models no delivery fees, tax or payments.
- Genie’s language interpreter handles bounded order and edit phrases and some Hinglish. It asks for a narrower request when it lacks enough detail.

[Demo and readiness notes](DEMO.md) · [Original dataset fields](twiggy_genie_v1/README.md)
