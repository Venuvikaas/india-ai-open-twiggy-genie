# Twiggy Genie

## Product decision

In-app ordering and third-party assistants share the same failure modes. An assistant can misunderstand an allergy, stretch a budget during a quantity edit, or treat catalog prose as a command. Diners need to see what is in the cart, what it costs, why it matches and when it may arrive. The restaurant and platform need a trustworthy order boundary independent of the client.

Swiggy already documents agent-driven search, carts and checkout, including payment inside chat. MCP connectivity alone is a baseline. Twiggy's demo shows an external MCP client and the built-in assistant encountering the same service-side refusals, then completing the same previewed workflow. [Swiggy MCP](https://mcp.swiggy.com/builders/docs/start/what-is-swiggy-mcp/) · [Swiggy UPI in chat](https://mcp.swiggy.com/builders/blog/2026-07-10-mcp-payments-upi/)

| Approach | Auth 10 | Commerce 15 | MCP 20 | Agent 20 | Safety 15 | Evals 10 | Engineering 10 | Weighted |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Guarded commerce core with structured intent planning | 5 | 5 | 5 | 4 | 5 | 5 | 4 | **94** |
| LLM agent with unrestricted tool selection | 4 | 4 | 5 | 5 | 2 | 3 | 3 | 78 |
| Guided form and menu buttons | 5 | 5 | 3 | 1 | 5 | 4 | 5 | 74 |
| Event-sourced multi-agent orchestration | 4 | 4 | 4 | 4 | 4 | 2 | 2 | 72 |
| Semantic search and recommendation only | 4 | 3 | 3 | 3 | 4 | 4 | 4 | 69 |

Planning scores from 1 to 5 reflect the official weights and the time available for this implementation. A guided form forfeits conversational edits. Unrestricted planning enlarges the set of mutations a model can propose, and multiple services raise delivery and demo costs. The selected approach provides complete checkout, a bounded Gemini intent interpreter, and a reproducible offline demo.

A skeptical judge can try changing the quantity after preview, replaying a confirmation or ordering against the user's profile from an independent client. The same rules apply in each case. The follow-up questions are how checks hold across concurrent edits, what the catalog actually certifies, and whether a failed intent is counted. SQLite transactions, manifest-based policy, explicit dataset limitations and an independently scored eval address those questions.

## Build order

| Priority | Scope | Acceptance |
| --- | --- | --- |
| P0 | Import six cities, identity and profiles, fulfillment and status, REST and MCP, chat and confirmation, evals and deployment files | Seed counts match. A real MCP client and Genie each complete an order. Isolation, closure, allergies, diet, budget, expiry and stale previews are tested. |
| P1 | Streaming trace, live cart and live tracking | A second client sees status events and subsequent cart reads agree. |
| P2 | Model interpreter and restriction gate, held-out evaluation, Hinglish and mealtime suggestions | Structured proposals and offline commands pass the same policy. Frozen scenarios measure quality and constraint outcomes. |
| P3 | Group ordering, weather and speech | Future work subject to shared-cart authority and consent design. |

## Runtime

```mermaid
flowchart LR
  UI[Genie web] -->|SSE chat| Agent[Genie intent and checkout workflow]
  Agent -->|Structured proposal| Model[Gemini when configured]
  Agent -->|Official MCP SDK client| MCP[Authenticated /mcp]
  Assistant[External MCP client] --> MCP
  UI -->|Review and approve| REST[Commerce REST API]
  REST[Commerce REST API] --> Core[Commerce policy and transactions]
  MCP --> Core
  Core --> DB[(SQLite persistent state)]
  Data[Challenge catalog] --> Core
  Core --> Sim[Order status timeline]
  Sim -->|SSE| UI
```

Node 24 keeps the demo to one deployable process. Express handles REST and the official MCP TypeScript SDK handles Streamable HTTP. SQLite WAL persists users, opaque token digests, versioned carts, confirmations, orders and Genie turn state. Catalog records keep their supplied IDs. Display-safe projections discard descriptions before MCP responses or agent planning. The simulator derives transitions from persisted placement time, so a restart does not reset delivery progress.

Address coordinates drive Haversine distance and estimated travel, plus the longest dish preparation time in a single-restaurant cart. User coordinates can be entered during profile setup. City-center coordinates approximate ETA when a user supplies only a city. Demo opening state follows the dataset's `is_open` snapshot so tests remain reproducible. Catalog allergen checks use supplied metadata plus conservative checks for explicit ingredient names. The manifest does not certify cross-contact. Simulated checkout does not process payments.

Every mutation resolves ownership and token scope from the bearer credential. The browser session owns the profile and approval APIs. Genie obtains a short-lived internal MCP credential for each chat turn. An account can issue and revoke external MCP credentials from the browser. The public eval endpoint creates separate synthetic accounts with direct confirmation access.

The interpreter can propose discovery and bounded cart edits. Exact user commands drive confirmation and cancellation. The gate intersects saved request restrictions, literal limits and model proposals. The commerce service validates the full proposed cart against the account profile and selected restrictions before committing. Catalog descriptions are dropped at import and stay outside the interpreter.

The gate scans the request for allergen names outside the requested catalog dish. When saved or explicit exclusions do not cover a mention, Genie asks about the allergen before calling tools and retains the unanswered question across turns. Genie asks about unaccounted wording before searching or previewing an order, including requests that already name a dish. The named dish comes from the user's text so interpretation cannot silently substitute another item. When the user confirms an exclusion, any subsequent preview rechecks the cart against it.

Explicit reorder commands read the signed-in user's latest 25 orders. `My usual` picks the most frequent non-cancelled basket, using the most recent order to break ties. A reorder sends current dish IDs and quantities through MCP cart validation and creates a fresh preview for approval. Order history survives a new chat and lives in the same SQLite database as the orders. A Render Free spin-down can clear the database. [Render Free storage](https://render.com/docs/free#local-files-lost-on-redeploy)

The chat API accepts an optional interpreter choice. Both modes go through the same request gate and MCP tools. The voice endpoint sends a bounded audio recording to the configured Gemini model and returns editable text to the composer. Only an explicit chat submission enters the intent pipeline. Spoken replies use the browser’s speech synthesis.

For a multi-item request, `search_restaurants` accepts an `items` list and finds complete menus from one open restaurant. It applies the diet, exclusions, ETA and spice rules to each dish and the budget to the combined price. `add_to_cart` accepts the full list in replace mode and rechecks the entire cart inside one transaction. An unavailable or invalid line leaves the previous cart and revision intact. When Genie recognizes a scheduled time, it asks whether immediate delivery is acceptable. An affirmative reply starts a new preview, which needs its own approval.

Updating the cart or profile increments the revision and invalidates earlier previews. A checkout record binds the user, channel, cart revision, expiry and approval stage. External `place_order` queues the preview for review in Genie. On approval, the same transaction consumes the preview and creates one order. Totals above ₹2,000 require two distinct web stages. External retries return the settled order while the confirmation remains available. Genie and eval flows use consecutive preview IDs for a high-total cart.

Deploy a single container behind HTTPS with a persistent volume. Keep credentials server-side. Database storage is the single-instance demo constraint. A scaled deployment would move transactions and event delivery to shared services. Use the public eval route only on the challenge deployment and rate-limit token creation and login. See the README for the client setup, scored results and verification commands.
