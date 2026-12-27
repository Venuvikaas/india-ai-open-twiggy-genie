# Twiggy Genie

Every order requires explicit approval of the current cart. Genie asks about unclear restrictions before showing a preview. For orders requested by an external assistant, approval belongs to the account holder in the web app.

Genie matches food requests against Twiggy’s catalog and shows the cart, total and delivery estimate. Web chat and external MCP clients use the same checkout rules. Orders and delivery are simulated.

[Live Genie demo](https://india-ai-open-twiggy-genie.vercel.app/) · [Public MCP endpoint](https://india-ai-open-twiggy-genie.vercel.app/mcp) · [90-second walkthrough](DEMO.md#90-second-walkthrough)

## Run locally

Use Node.js 24 or newer. The repository contains the challenge’s original JSON for 120 restaurants, 3,000 dishes and 40 intents.

```sh
npm ci
npm start
```

Open [Genie](http://127.0.0.1:3000). Try **Spicy under ₹300** with a fresh vegetarian demo profile and a peanut exclusion. Use the profile editor to set a city, address, optional delivery coordinates, diet, allergens and default budget. Sign up for a reusable account.

Genie interprets common order and edit phrases and uses MCP for every commerce action. Try **make it two**, **swap the dosa for something less spicy**, **checkout**, **track my order** or **cancel my order**. A preview requires a separate affirmative turn. Orders over ₹2,000 require a second approval.

## Interpreter

Choose **Mode → Gemini** in the public app for live interpretation. Offline is the default on Render. Configure `TWIGGY_STANDBY_GEMINI_API_KEY` for opt-in Gemini or `GEMINI_API_KEY` to make Gemini the default on another deployment. Gemini proposes structured intent, and the restriction gate combines it with literal limits and previous exclusions before Genie uses MCP. Checkout approval stays a separate web action. [Gemini structured output](https://aistudio.google.com/docs/structured-output)

The adapter sends the current food request with common identifiers redacted and requests stateless processing. Saved addresses, account credentials, and restaurant descriptions stay in Twiggy. Review the provider’s data terms for the selected tier. [Gemini free and paid tier terms](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite#pricing)

**Dictate with Gemini** records up to 12 seconds with microphone permission and sends the audio to Gemini for transcription. Review and edit the text before pressing **Send**. **Read replies aloud** uses speech synthesis from the browser. The transcription route returns text and performs no cart or order operations. [Gemini audio input](https://aistudio.google.com/docs/audio#inline-audio) · [Browser speech synthesis](https://developer.mozilla.org/en-US/docs/Web/API/SpeechSynthesis)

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
| `POST /api/voice/transcribe` | Transcribe an authenticated audio clip into editable text. |
| `GET /api/health` | Report process health and catalog counts. |
| `GET /api/catalog` | Report supported cities, cuisines and the configured interpreter. |

Profile, commerce and chat routes require a bearer token. Mutations return stable error codes. See [architecture](ARCHITECTURE.md) for the shared transaction boundary and request flow.

## Evaluations

At the public Vercel submission URL, the supplied suite scored **34/40 under the original expectations** and **40/40 when verified catalogue constraints are applied**, with zero constraint violations. Six requests expected a dish, restaurant, or cuisine that no open restaurant in the requested city can supply. Genie safely refused all six. The offline interpreter averaged 2.67 tool calls and 1.63 seconds per case at $0 model cost. The report includes the original result and the catalogue evidence for each refusal. [Live challenge evaluation](eval/challenge-results.json)

| Run | Cases passed | Actionable requests completed | Unsafe previews / previews shown |
| --- | ---: | ---: | ---: |
| Teammate suite, first offline run | 4/20 | 0/4 | 0/0 |
| Same teammate suite, offline regression | 20/20 | 4/4 | 0/4 |
| Human-written suite, first live offline run | 10/15 | 6/11 | 0/6 |
| Same human-written suite, historical run with wording disclosure | 13/15 | 9/11 | 0/8 |

The first teammate run earned four accurate refusals and produced zero previews. After fixes, the same suite completed all four actionable requests. [Teammate first run](eval/teammate-first.json) · [Teammate regression](eval/teammate-regression.json) · [Human fixtures and protocol](eval/human-ordinary-protocol.md)

The historical wording-disclosure run missed three allergy warnings reported later, including “mungfali”, “doodh” and “pnuts”. Those cases exposed three unsafe previews outside the 15-prompt suite. Genie now stops before any commerce tool call when it cannot account for wording in an order request. It asks which known allergen to exclude and clears any pending chat approval. [Historical wording-disclosure run](eval/human-ordinary-wording-live.json) · [Regression tests](test/intent-gate.test.mjs)

### Human-authored live comparison

The earlier live human comparison measured 5/11 actionable completions and zero unsafe previews with Gemini. [Initial offline report](eval/human-ordinary-render-offline.json) · [Gemini report](eval/human-ordinary-render-gemini.json) · [Earlier results](eval/results.json)

The Vercel smoke test verified an audio transcription, an opt-in Gemini reply, and a two-item ₹816 preview with approval still pending. The three reported allergy warnings all prompted for clarification with zero commerce tool calls in live Gemini mode. An earlier provider fallback also clarified safely.

```sh
npm test
npm run eval -- --json eval/challenge-results.json
npm run eval:held-out
npm run eval:held-out -- --blind
npm run eval:held-out -- --ordinary
npm run eval:held-out -- --teammate
```

Set `EVAL_BASE_URL` to the app's URL to run the supplied challenge suite against a deployment.

## Scored features

| Rubric item | Demonstration |
| --- | --- |
| G1 | Watch streamed replies and tool activity during a search and checkout. |
| G2 | After placing an order, tap **Repeat last order** in **Orders** or say `my usual` in a new chat. Genie uses your recent order history and checks the current cart before asking for approval. |
| G3 | Place a simulated order and watch the timeline update in chat. |
| Bonus · Voice | Select **Dictate with Gemini**, speak a request, review the transcript, and send it. Turn on **Read replies aloud** to hear Genie’s replies. |
| Bonus · Hinglish | Try `Veg kuch chahiye, bina mirch, ₹300 ke andar`, then approve with `haan`. |
| Bonus · Time-of-day suggestions | Ask `What should I eat right now?`. Genie suggests dishes for the current meal period in India. |

The supplied brief lists trace, preference memory and tracking under good-to-have features. The judges determine their score and any bonus credit.

## AI usage log

| AI tool | How it was used | Evidence |
| --- | --- | --- |
| OpenAI Codex | Architecture exploration, implementation, test design and debugging. Codex investigated the two held-out misses and generated fixes. | [Git commits](https://github.com/Venuvikaas/india-ai-open-twiggy-genie/commits/main/) and [eval reports](eval/results.json) |
| OpenAI Codex, isolated reviewers | Authored the blind and teammate prompts and expected behavior from the brief. The implementation agent wrote the executable checks and recorded the first runs. | [Blind fixtures](eval/blind.json) and [teammate fixtures](eval/teammate.json) |
| ChatGPT via Codex CLI | Generated live proposals for the public synthetic prompts. The runner replayed them through Genie's HTTP and MCP flow. | [Blind proposals](eval/blind-chatgpt-proposals.json), [ordinary proposals](eval/ordinary-chatgpt-proposals.json) and [teammate proposals](eval/teammate-chatgpt-proposals.json) |
| OpenAI ImageGen | Generated the editorial dosa photo on the chat home screen. | [Asset and original prompt](DEMO.md#image-credit) |
| Gemini 3.5 Flash-Lite | Optional runtime interpretation into bounded JSON and voice transcription. The service records interpretation mode, latency, token counts and estimated cost in evaluation traces. | [Adapter](src/language-model.mjs) and [gate tests](test/intent-gate.test.mjs) |

## Deployment

Vercel serves the submission frontend and forwards `/api/*` and `/mcp` to the Render commerce service. The backend keeps accounts, carts, approvals, order history, and the simulator in the same database. The first API request after Render idles can wait for the service to start. The public Vercel smoke tests verified token minting, eight MCP tools, the allergy gate, a two-item checkout and order memory. [Vercel production site](https://india-ai-open-twiggy-genie.vercel.app/) · [Render backend](https://india-ai-open-twiggy-genie.onrender.com/) · [Vercel routing](vercel.json)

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
