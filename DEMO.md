# Twiggy Genie demo

## Four-minute walkthrough

1. **0:00–0:35 · The request.** In a Bengaluru test profile, type **I have a peanut allergy, get me lemon rice** and show the catalog refusal. Choose **Spicy under ₹300** to combine delivery time, price, diet and the allergen exclusion.
2. **0:35–1:25 · Inspect the result.** Expand the trace. Follow search, cart mutation and preview. Show the quantity, total, ETA and confirmation control. Type **make it two** to show the budget refusal. Type **checkout** to preview the cart again.
3. **1:25–2:20 · Compare clients.** In MCP Inspector, use a separate Bengaluru vegetarian token with budget ₹1,000. Try adding `D0002` and show the diet refusal. Add `D0001`, preview, then add a second serving. Attempt placement with the original ID and show the stale-preview refusal.
4. **2:20–3:15 · Finish the order.** Return to Genie and click **Yes, place order**. Show the cleared cart and live timeline. Explain that checkout consumes approval and creates the order inside one transaction.
5. **3:15–4:05 · Show evidence.** Present unsafe previews and requests completed without clarification. The ordinary regression previews all three actionable requests. The blind ChatGPT run completed zero of three and produced zero previews. If time permits, run the separate ₹2,058 order flow with available inventory.

The signature moment is approving a preview after a conflicting or stale action fails in an independent client. Keep the same flow ready on localhost. The bundled dataset and intent interpreter work offline after dependency installation.

For a multi-item demonstration, use a Bengaluru vegetarian profile with a ₹1,000 budget. Ask **One masala dosa and two idli sambar** and show the single ₹816 cart. Then ask **Masala dosa, but deliver after 8pm**. The first **yes** accepts a preview for immediate delivery. A second **yes** approves that preview.

## Judge questions

**Why does the confirmation ID live in code?** The server binds it to the user, exact cart revision, channel, expiry and approval stage. The transaction consumes the ID and creates the order together. A real account's external assistant queues a request for approval in Genie's Orders dialog. Synthetic eval accounts retain the direct flow.

To show the external approval separately, connect a token from **My profile → Connect an external assistant**. Preview and call placement in MCP Inspector, then show that the order appears only after the account holder approves in Genie. A ₹2,058 cart demonstrates the two distinct browser approvals.

**How does Genie decide whether to ask?** A specific dish, restaurant, cuisine or measurable constraint gives Genie enough information to search. It asks one narrowing question when the request is vague or an edit could affect several items. Placement needs a separate affirmative turn for the current preview.

**What happened in the large-order sample?** The requested Paneer Biryani was absent in Pune. We exercised the two-stage flow with six available dosas totaling ₹2,058 and retained the fixture miss in the score.

## Readiness review

| Perspective | Verified behavior or decision |
| --- | --- |
| Judge | All 40 sample intents run through HTTP. Both eval paths use the same commerce service. |
| Engineer | Concurrent checkout commits once. Cart and profile changes invalidate old confirmations. |
| Food domain | The rules check city, closure, ETA and quantity. Unverified allergen exclusions fail closed. |
| First-time diner | Shortcuts, trace, preview controls and profile editing support the demo flow. |
| Security reviewer | Tests cover authentication, ownership, origin filtering, stale approvals and safe catalog projection. |
| Competitor | Shared server-side enforcement is demonstrable across clients. The interpreter works offline and supports a bounded set of phrases. |

The food image at `public/genie-dosa.png` was created with the built-in imagegen tool for the web hero.

> Editorial food photography for the wide hero of Twiggy Genie, an Indian food ordering app. One freshly made crisp golden Mysore masala dosa, folded in a triangle on a banana leaf and dark pine-green ceramic plate, with small steel bowls of red and pale coconut chutney, fresh curry leaves. Photographed from slightly overhead, dramatic soft warm window light with real texture and deep evergreen shadows. Seamless matte very dark evergreen background (#193b2d). Compose the plate in the right third and let the left third fall into deep evergreen negative space, allowing a crop of the food side. Wide 3:2 image. No text, no logos, no people, no utensils covering the food.
