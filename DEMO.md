# Twiggy Genie demo

## Four-minute walkthrough

1. **0:00–0:35 · Approval and restrictions.** Open with “Every order requires approval of the current cart. Genie asks about unclear restrictions before showing a preview. When an external assistant requests an order, the person confirms it in Genie.”
2. **0:35–1:20 · Show the clarification.** Use a fresh Bengaluru vegetarian demo profile with a ₹1,000 budget and no saved allergens. Type **Peanuts make me ill, get Bhel Puri**. Say “Genie noticed peanuts and stopped before it searched or touched the cart. My first ‘yes’ means exclude peanuts.” Then ask **One masala dosa and two idli sambar** and show the ₹816 preview, the two quantities and the tool trace.
3. **1:20–2:30 · Show external approval.** Use a separate web demo profile and its external assistant token in MCP Inspector. Add `D0001`, preview, and call `place_order`. Show the approval request under **Orders**. Say “The assistant can request this checkout. Approval comes from the web account.” Approve in Genie and show the order timeline.
4. **2:30–3:15 · Verify the boundary.** Return to the first preview. Type **Masala dosa, but deliver after 8pm**. Say “Genie can quote the current ETA and asks if immediate delivery is acceptable.” Answer **yes** and show the new preview. A separate **yes** approves that cart.
5. **3:15–4:00 · Show evidence.** Show the first teammate run, **4/20** with zero previews, then the offline regression, **20/20** with all four actionable requests previewed and zero unsafe previews. Explain that the other cases assessed specific handling of unavailable requests. Show the deployed interpreter comparison in the README.

The signature moment is approving a preview after a conflicting or stale action fails in an independent client. Keep the same flow ready on localhost. The bundled dataset and intent interpreter work offline after dependency installation.

The live rehearsal verified that the allergy clarification blocked tool calls, the scheduling reply required a fresh preview, and an assistant token could queue an order but received a scope error attempting to approve it. The web account approved the simulated order once and the live status stream delivered its update.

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
