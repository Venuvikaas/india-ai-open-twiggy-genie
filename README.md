# Twiggy Genie

Genie matches a food request against Twiggy’s catalog, then shows the cart, total and delivery estimate for approval. The web chat and external MCP clients use the same checkout rules. Orders and delivery are simulated.

[Live Genie demo](https://india-ai-open-twiggy-genie.onrender.com/) · [Public MCP endpoint](https://india-ai-open-twiggy-genie.onrender.com/mcp)

## Run locally

Use Node.js 24 or newer. The repository contains the challenge’s original JSON for 120 restaurants, 3,000 dishes and 40 intents.

```sh
npm ci
npm start
```

Open [Genie](http://127.0.0.1:3000). Try **Spicy under ₹300** with a fresh vegetarian demo profile and a peanut exclusion. Use the profile editor to set a city, address, optional delivery coordinates, diet, allergens and default budget. Sign up for a reusable account.

Genie interprets common order and edit phrases and uses MCP for every commerce action. Try **make it two**, **swap the dosa for something less spicy**, **checkout**, **track my order** or **cancel my order**. A preview requires a separate affirmative turn. Orders over ₹2,000 require a second approval. No model key is required.

## MCP connection

Use Streamable HTTP at `/mcp` with the `Authorization: Bearer <token>` header. MCP Inspector and Cursor support custom headers.

For a real account, sign in to Genie and open **My profile → Connect an external assistant**. Copy the seven-day token to the assistant. This token can use MCP commerce tools. Profile edits, token management and browser approvals require the web session.

After the assistant previews the cart, calling `place_order` queues a request and returns `WEB_APPROVAL_REQUIRED`. The account holder can review the cart, address, price and ETA under **Orders**. For totals above ₹2,000, the browser asks for two separate approvals. The assistant can retry the original confirmation ID after approval to retrieve the order. A cart or profile change invalidates the request.

`POST /api/eval/token` takes a JSON profile and returns `{"token":"..."}` for a new account. A test token lasts 24 hours. Diet values are `veg`, `jain`, `eggetarian` and `nonveg`. Budget defaults to ₹500. With city alone, ETA uses city-center coordinates.

Eval tokens retain the direct MCP confirmation flow for the challenge and are isolated from real accounts.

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

Profile, commerce and chat routes require a bearer token. Mutations return stable error codes. See [architecture](ARCHITECTURE.md) for the shared transaction boundary and request flow.

## Evaluations

```sh
npm test
npm run eval -- --baseline
```

Add `--json .var/eval.json` after creating `.var` to save the per-intent report. The eval starts an isolated service and exercises HTTP chat, the MCP transport, explicit approval and order history. Set `EVAL_BASE_URL` to run against a deployed server with test-token minting enabled. Latency includes token creation, requests and approvals. Inference cost excludes infrastructure.

| Local run on Windows and Node 24 | Cases | Success | Constraint violations | Mean tool calls | Mean latency | p95 latency | Inference cost |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Genie | 40 | 34/40 | 0 | 2.67 | 239 ms | 473 ms | $0 |
| Profile-only MCP baseline | 40 | 16/40 | 4 | 4.00 | 139 ms | 203 ms | $0 |

The baseline chooses the highest-ranked profile-compatible item and asks for approval. Constraint violations count cases with at least one mismatch against the fixture profile, dish metadata, totals, requested ETA or spice.

Six Genie cases missed the strict ordering outcome. Pune has no Paneer Biryani at an open restaurant for case 5. The catalog has no Spice House 7 for case 6. Delhi and Pune have no Chicken Biryani for cases 15 and 29. Mumbai and Hyderabad have no dish at or below ₹150 at a dessert restaurant for cases 20 and 34. All six returned refusals with no order. Separate contract tests exercise a ₹2,058 cart and an actual catalog record containing injected text.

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
- The dataset supplies an opening snapshot and ingredient labels. The service declines unverified allergen exclusions. The catalog has no kitchen cross-contact data.
- The price is the sum of the line items. The demo models no delivery fees, tax or payments.
- Genie’s language interpreter handles bounded order and edit phrases and some Hinglish. It asks for a narrower request when it lacks enough detail.

[Demo and readiness notes](DEMO.md) · [Original dataset fields](twiggy_genie_v1/README.md)
