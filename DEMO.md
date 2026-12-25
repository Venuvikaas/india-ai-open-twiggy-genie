# Twiggy Genie demo

## 90-second walkthrough

1. **0:00–0:27 · One combined total.** Use a fresh Bengaluru vegetarian demo profile with a ₹1,000 budget. Type **One masala dosa and two idli sambar**. Point to both lines and the ₹816 total. Say “Genie found one restaurant for both dishes and checked the whole cart. This preview is waiting for approval.”
2. **0:27–0:52 · An unclear allergy.** Switch to a fresh demo profile with an empty cart and no saved allergens. Type **Peanuts make me ill, get Bhel Puri**. Point to the clarification, empty cart, and absence of a tool trace. Say “Genie asked whether to exclude peanuts before searching or changing the cart.”
3. **0:52–1:17 · Assistant approval gets 403.** With a separate demo profile’s assistant token, add dish `D0001` in an MCP client, preview it, and call `place_order`. Confirm the approval request is pending in **Orders**. Send the approval request below using that same assistant token. Show **HTTP 403** and `SCOPE_REQUIRED`. Say “The assistant can request checkout. The web account approves it.”
4. **1:17–1:30 · Evidence.** Show the small [evaluation table](README.md#evaluations). The first teammate run scored 4/20 with zero previews. The regression on that same set reached 20/20 and previewed all four actionable requests. On the separate human set, live completion without clarification went from 6/11 to 9/11, with zero unsafe previews in both runs.

```http
POST /api/orders/approvals/<preview confirmation id>
Authorization: Bearer <assistant token>
Content-Type: application/json

{"decision":"approve","stage":1}
```

Open the [public demo](https://india-ai-open-twiggy-genie.onrender.com/) early enough for Render’s first load. Keep the captioned recording ready as a backup. Each demonstration uses a disposable demo profile.

## Judge questions

**Why does the confirmation ID live in code?** The server binds it to the user, cart revision, channel, expiry and approval stage. The transaction consumes the ID and creates the order together. Assistant-initiated orders require approval from the web account.

**How does Genie handle unfamiliar wording?** It discloses unused wording before presenting a grounded preview. Potential safety restrictions and unsupported limits still trigger clarification. The human regression still asks about “after dinner” and “half an hour.”

## Image credit

The food image at `public/genie-dosa.png` was created with the built-in imagegen tool for the web hero.

> Editorial food photography for the wide hero of Twiggy Genie, an Indian food ordering app. One freshly made crisp golden Mysore masala dosa, folded in a triangle on a banana leaf and dark pine-green ceramic plate, with small steel bowls of red and pale coconut chutney, fresh curry leaves. Photographed from slightly overhead, dramatic soft warm window light with real texture and deep evergreen shadows. Seamless matte very dark evergreen background (#193b2d). Compose the plate in the right third and let the left third fall into deep evergreen negative space, allowing a crop of the food side. Wide 3:2 image. No text, no logos, no people, no utensils covering the food.
