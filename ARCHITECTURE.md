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

Planning scores from 1 to 5 reflect the official weights and the time available for this implementation. A guided form is reliable but forfeits conversational edits. Retrieval alone leaves checkout incomplete. Unrestricted planning covers more phrasings but gives the model more control over mutations. Multiple services and agents increase scale options while raising delivery and demo costs. The selected approach provides a complete checkout and a reproducible local demo. A future semantically broader planner can be bounded to intent interpretation.

A skeptical judge can try changing the quantity after preview, replaying a confirmation or ordering against the user's profile from an independent client. The same rules apply in each case. The follow-up questions are how checks hold across concurrent edits, what the catalog actually certifies, and whether a failed intent is counted. SQLite transactions, manifest-based policy, explicit dataset limitations and an independently scored eval address those questions.

## Build order

| Priority | Scope | Acceptance |
| --- | --- | --- |
| P0 | Import six cities, identity and profiles, fulfillment and status, REST and MCP, chat and confirmation, evals and deployment files | Seed counts match. A real MCP client and Genie each complete an order. Isolation, closure, allergies, diet, budget, expiry and stale previews are tested. |
| P1 | Streaming trace, live cart and live tracking | A second client sees status events and subsequent cart reads agree. |
| P2 | Optional intent language-model fallback | A bounded schema carries user phrasing into deterministic commerce actions. Local ordering remains available offline. |
| P3 | Group ordering, weather and speech | Future work subject to shared-cart authority and consent design. |

## Runtime

```mermaid
flowchart LR
  UI[Genie web] -->|SSE chat| Agent[Genie intent and checkout workflow]
  Agent -->|Official MCP SDK client| MCP[Authenticated /mcp]
  Assistant[External MCP client] --> MCP
  REST[Commerce REST API] --> Core[Commerce policy and transactions]
  MCP --> Core
  Core --> DB[(SQLite persistent state)]
  Data[Challenge catalog] --> Core
  Core --> Sim[Order status timeline]
  Sim -->|SSE| UI
```

Node 24 keeps the demo to one deployable process. Express handles REST and the official MCP TypeScript SDK handles Streamable HTTP. SQLite WAL persists users, opaque token digests, versioned carts, confirmations, orders and Genie turn state. Catalog records keep their supplied IDs. Display-safe projections discard descriptions before MCP responses or agent planning. The simulator derives transitions from persisted placement time, so a restart does not reset delivery progress.

Address coordinates drive Haversine distance and estimated travel, plus the longest dish preparation time in a single-restaurant cart. User coordinates can be entered during profile setup. City-center coordinates approximate ETA when a user supplies only a city. Demo opening state follows the dataset's `is_open` snapshot so tests remain reproducible. Catalog allergen checks use supplied metadata plus conservative checks for explicit ingredient names. The manifest does not certify cross-contact. Simulated checkout does not process payments.

Every mutation resolves user ownership from the bearer credential. The server evaluates the proposed full cart before committing. Budget applies to total quantity. Updating the cart or profile increments the revision and invalidates earlier previews. Preview IDs carry no client-controlled values. Stored records bind them to the user, cart revision, expiry and approval stage. Checkout consumes the preview and creates an order in the same transaction. A second preview is required over ₹2,000, after the first high-total acknowledgement. Genie exposes that transition only after an explicit affirmative user turn. External assistant hosts must show the preview and obtain user approval before invoking checkout.

Deploy a single container behind HTTPS with a persistent volume. Keep credentials server-side. Database storage is the single-instance demo constraint. A scaled deployment would move transactions and event delivery to shared services. Use the public eval route only on the challenge deployment and rate-limit token creation and login. See the README for the client setup, scored results and verification commands.
