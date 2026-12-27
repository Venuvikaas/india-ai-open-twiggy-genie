import { normalize } from './commerce.mjs';
import { directCommand } from './intent.mjs';
import { planTurn, tightenRestrictions } from './intent-gate.mjs';
import { callTool, connectMcp } from './mcp.mjs';
import { Problem } from './store.mjs';

const rupees = value => '₹' + value.toLocaleString('en-IN');
const matchItem = (item, query) => normalize(item.name).includes(normalize(query));
const summary = cart => cart.items.map(i => i.quantity + ' × ' + i.name).join(', ')
  + ' from ' + cart.restaurant.name + ' · ' + rupees(cart.total) + ' · about ' + cart.eta_minutes + ' min';
const textAdvice = 'I need a dish, cuisine, or preference to search the menu. What would you like to order?';
const clarification = text => ({ kind: 'clarification', text });
const refusal = text => ({ kind: 'refusal', text });

function rememberedCart(orders, usual) {
  const carts = orders.filter(order => order.status !== 'CANCELLED' && order.cart.items.length).map(order => order.cart);
  if (!usual || !carts.length) return carts[0];
  const baskets = new Map();
  for (const cart of carts) {
    const key = JSON.stringify(cart.items.map(({ id, quantity }) => [id, quantity]).sort());
    const basket = baskets.get(key) ?? { cart, count: 0 };
    basket.count++;
    baskets.set(key, basket);
  }
  // Keys follow history order, so equally frequent baskets favor the latest order.
  return [...baskets.values()].sort((a, b) => b.count - a.count)[0].cart;
}

export function genie(store, endpoint, { model, now, orders }) {
  const { db } = store;
  return async ({ userId, token, profileAllergens }, message, emit) => {
    const row = db.prepare('SELECT state FROM conversations WHERE user_id = ?').get(userId);
    const state = row ? JSON.parse(row.state) : {};
    const retryNow = state.immediateRequest && (directCommand(message)?.action === 'confirm' ||
      ['order now', 'deliver now'].includes(normalize(message)));
    const requestMessage = retryNow ? state.immediateRequest : message;
    delete state.immediateRequest;
    const plan = await planTurn(requestMessage, { model, now: now(), previous: state.restrictions,
      unconfirmedAllergens: state.unconfirmedAllergens, profileAllergens, emit });
    state.restrictions = plan.protectedPreferences;
    state.unconfirmedAllergens = plan.unconfirmedAllergens;
    if (plan.language) state.language = plan.language;
    const inHinglish = state.language === 'hinglish';
    let client;
    async function tool(name, args = {}) {
      const start = performance.now();
      const { confirmation_id, prior_confirmation_id, ...safeArgs } = args;
      emit('tool', { phase: 'start', name, input: safeArgs });
      try {
        client ??= await connectMcp(endpoint(), token);
        const result = await callTool(client, name, args);
        const resultSummary = result.restaurants ? result.restaurants.length + ' matching restaurants'
          : result.dishes ? result.dishes.length + ' matching dishes'
            : result.order ? result.order.status : result.cart.items.length + ' cart items';
        emit('tool', { phase: 'success', name, duration_ms: Math.round(performance.now() - start), summary: resultSummary });
        if (result.cart) emit('cart', { cart: result.cart });
        if (result.order) emit('order', { order: result.order });
        return result;
      } catch (error) {
        emit('tool', { phase: 'error', name, duration_ms: Math.round(performance.now() - start),
          summary: error instanceof Problem ? error.message : 'The tool could not complete.' });
        throw error;
      }
    }

    async function makePreview(prior_confirmation_id) {
      const result = await tool('preview_order', {
        ...(prior_confirmation_id ? { prior_confirmation_id } : {}),
        ...(Object.keys(state.restrictions).length ? { constraints: state.restrictions } : {}),
      });
      state.pending = result.confirmation_id;
      const spend = result.cart.requires_extra_confirmation && result.confirmation_stage === 1
        ? ' This total exceeds ₹2,000 and requires two approvals.'
        : result.confirmation_stage === 2 ? ' This is the final approval for a total above ₹2,000.' : '';
      const firstHighApproval = result.confirmation_stage === 1 && Boolean(spend);
      const consent = inHinglish
        ? (firstHighApproval ? ' Total approve karne ke liye “haan” boliye.' : ' Order place karne ke liye “haan” boliye.')
        : ' Say “yes” to ' + (firstHighApproval ? 'acknowledge this total.' : 'place the order.');
      return {
        kind: 'preview',
        text: summary(result.cart) + '. Delivery to ' + result.delivery_address + '.' + spend + consent,
        preview: {
          cart: result.cart, stage: result.confirmation_stage,
          delivery_address: result.delivery_address, expires_at: result.expires_at,
        },
      };
    }

    async function confirm() {
      if (!state.pending) return clarification('Which cart would you like me to preview first?');
      const confirmation_id = state.pending;
      state.pending = null;
      try {
        const { order } = await tool('place_order', { confirmation_id });
        state.lastOrder = order.order_id;
        state.restrictions = {};
        state.options = null;
        await tool('view_cart');
        return { kind: 'ordered', text: (inHinglish ? 'Order place ho gaya. ' : 'Order placed. ') + summary(order.cart) + '.', order };
      } catch (error) {
        if (error.code === 'HIGH_TOTAL_CONFIRMATION_REQUIRED') return makePreview(confirmation_id);
        if (error.code === 'INVALID_CONFIRMATION') {
          const { cart } = await tool('view_cart');
          if (cart.items.length) return makePreview();
          return clarification('The cart changed since the preview. What would you like to order?');
        }
        throw error;
      }
    }

    async function discover(request, edit = {}) {
      const { dish_query, cuisine, restaurant_name, city, quantity, constraints, sort } = request;
      if (!dish_query && !cuisine && !restaurant_name && !Object.keys(constraints).length) {
        return clarification(textAdvice);
      }
      const filters = {
        ...(dish_query ? { dish_query } : {}),
        ...(restaurant_name ? { restaurant_name } : {}),
        ...(cuisine ? { cuisine } : {}),
        ...(city ? { city } : {}),
        ...constraints,
        quantity, sort,
      };
      let result = await tool('search_restaurants', filters);
      if (!result.restaurants.length && request.fallbackDish && request.fallbackDish !== dish_query) {
        result = await tool('search_restaurants', { ...filters, dish_query: request.fallbackDish });
      }
      const { restaurants, allergen_conflict } = result;
      if (!restaurants.length) {
        if (allergen_conflict) {
          const { dish_name, allergen } = allergen_conflict;
          return refusal('The ' + dish_name + ' I found is listed with ' + allergen.replaceAll('_', ' ')
            + ', so I’ll keep it out of your cart. Would you like something else?');
        }
        const target = [dish_query, request.fallbackDish].filter(Boolean).join(' or ') || restaurant_name || cuisine || 'a dish';
        return refusal('I couldn’t find ' + target + ' that fits your diet, exclusions, budget and delivery filters. Would you like to try another dish or restaurant?');
      }
      state.options = restaurants.slice(0, 3).map(r => ({ restaurant: r.name, ...r.matching_dishes[0] }));
      state.request = { constraints, quantity };
      if (request.browse) {
        return {
          kind: 'options', options: state.options,
          text: (request.meal ? 'Options for ' + request.meal + ' in your delivery city.\n' : '')
            + state.options.map((dish, i) => (i + 1) + '. ' + dish.name + ' from ' + dish.restaurant + ' · '
            + rupees(dish.price * quantity) + ' · ' + dish.eta_minutes + ' min').join('\n')
            + '\nWhich option would you like to add?',
        };
      }
      const restaurant = restaurants[0];
      const best = restaurant.matching_dishes.find(d => d.id !== edit.replace_dish_id)
        ?? restaurants.flatMap(r => r.matching_dishes).find(d => d.id !== edit.replace_dish_id);
      if (!best) return refusal('I couldn’t find a different dish that fits the current cart constraints.');
      await tool('add_to_cart', { dish_id: best.id, mode: edit.replace_dish_id ? 'set' : 'replace', quantity, constraints, ...edit });
      const preview = await makePreview();
      if (constraints.allergens?.length) {
        preview.text = 'This matches your ' + constraints.allergens.map(a => a.replaceAll('_', ' ')).join(', ')
          + ' exclusions in the catalog. ' + preview.text;
      }
      return preview;
    }

    async function discoverBundle(request) {
      const { items, city, cuisine, restaurant_name, constraints, sort, browse } = request;
      const { restaurants, bundle_budget, unavailable_items } = await tool('search_restaurants', {
        items, city, cuisine, restaurant_name, ...constraints, sort,
      });
      if (!restaurants.length) {
        const requested = items.map(item => item.dish_query).join(' and ');
        if (bundle_budget) {
          return refusal('The cheapest cart with ' + requested + ' is ' + rupees(bundle_budget.minimum_total)
            + ', above your ' + rupees(bundle_budget.ceiling) + ' limit. Would you like to change the quantities?');
        }
        if (unavailable_items?.length) {
          return refusal('I couldn’t find ' + unavailable_items.join(' and ')
            + ' that meets your restrictions at an open restaurant. Would you like to change those items?');
        }
        return refusal('No open restaurant can fulfill ' + requested
          + ' together under your filters. Would you like to change the combination?');
      }
      const offers = restaurants.slice(0, 3).map(restaurant => ({
        restaurant: restaurant.name, total: restaurant.bundle_total, eta: restaurant.eta_minutes,
        items: restaurant.matching_items.map(({ dish, quantity }) => ({ dish_id: dish.id, quantity })),
      }));
      if (browse) {
        state.options = offers;
        state.request = { constraints };
        return {
          kind: 'options',
          text: offers.map((offer, index) => (index + 1) + '. ' + offer.restaurant + ' · '
            + rupees(offer.total) + ' · ' + offer.eta + ' min').join('\n') + '\nWhich restaurant should I preview?',
        };
      }
      await tool('add_to_cart', { mode: 'replace', items: offers[0].items, constraints });
      return makePreview();
    }

    async function editCart(edit) {
      const { cart } = await tool('view_cart');
      if (!cart.items.length) return clarification('Your cart is empty. What would you like to add first?');
      const matches = edit.target ? cart.items.filter(item => matchItem(item, edit.target)) : cart.items;
      if (matches.length !== 1) return clarification('The cart contains ' + cart.items.map(item => item.name).join(' and ')
        + '. Which item should I change?');
      const item = matches[0];
      if (edit.action === 'swap') {
        const constraints = tightenRestrictions(cart.constraints, edit.replacement.constraints, edit.constraints);
        if (edit.less_spicy) {
          if (item.spice_level === 0) return refusal(item.name + ' is already at the mildest spice level.');
          constraints.min_spice = 0;
          constraints.max_spice = Math.min(constraints.max_spice ?? 5, item.spice_level - 1);
        }
        return discover({
          ...edit.replacement, browse: false, quantity: item.quantity, constraints,
          restaurant_name: cart.items.length > 1 ? cart.restaurant.name : edit.replacement.restaurant_name,
        }, { replace_dish_id: item.id });
      }
      const quantity = edit.action === 'remove' ? 0 : edit.quantity;
      const updated = await tool('add_to_cart', { dish_id: item.id, mode: 'set', quantity, constraints: edit.constraints });
      return updated.cart.items.length ? makePreview() : { kind: 'info', text: 'Your cart is empty.' };
    }

    async function reorder() {
      state.pending = null;
      state.options = null;
      const past = rememberedCart(orders(userId).orders, plan.usual);
      if (!past) return clarification('I couldn’t find an earlier order in your account. What would you like to order?');
      if (past.items.length > 12) return refusal('That order has more than 12 different dishes. Which items would you like to repeat?');
      const items = past.items.map(({ id, quantity }) => ({ dish_id: id, quantity }));
      const constraints = tightenRestrictions(plan.constraints, { allergens: past.constraints?.allergens });
      await tool('add_to_cart', { mode: 'replace', items, constraints });
      const preview = await makePreview();
      preview.text = 'From your order history. ' + preview.text;
      return preview;
    }

    async function run() {
      switch (plan.action) {
        case 'clarify':
          state.pending = null;
          state.options = null;
          if (plan.immediateRequest) state.immediateRequest = plan.immediateRequest;
          return clarification(plan.text ?? (inHinglish ? 'Aapko kaunsi dish, cuisine ya budget chahiye?' : textAdvice));
        case 'refuse':
          state.pending = null;
          state.options = null;
          return refusal(plan.text);
        case 'confirm': return confirm();
        case 'decline':
          state.pending = null;
          return { kind: 'info', text: 'Checkout paused. Your cart is still here.' };
        case 'track':
        case 'cancel': {
          const order_id = plan.order_id ?? state.lastOrder;
          if (!order_id) return clarification('Which order should I ' + plan.action + '?');
          const { order } = await tool(plan.action === 'track' ? 'track_order' : 'cancel_order', { order_id });
          return { kind: 'order_status', text: 'Your order is ' + order.status.toLowerCase().replaceAll('_', ' ') + '.', order };
        }
        case 'cart': {
          const { cart } = await tool('view_cart');
          return { kind: 'info', text: cart.items.length ? summary(cart) + '.' : 'Your cart is empty.' };
        }
        case 'preview': return makePreview();
        case 'reorder': return reorder();
        case 'quantity':
        case 'swap':
        case 'remove':
          state.pending = null;
          return editCart(plan);
        case 'option': {
          state.pending = null;
          const option = state.options?.[plan.index - 1];
          if (!option) return clarification('Which dish or cuisine should I look for?');
          await tool('add_to_cart', { ...(option.items ? { items: option.items } : { dish_id: option.id }), mode: 'replace', ...state.request,
            constraints: tightenRestrictions(state.request.constraints, plan.constraints) });
          return makePreview();
        }
        case 'bundle':
          state.pending = null;
          state.options = null;
          return discoverBundle(plan);
        default:
          state.pending = null;
          state.options = null;
          return discover(plan);
      }
    }

    try {
      return await run();
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      if (error.code === 'BUDGET_EXCEEDED' && error.details?.total > 2000) {
        return { kind: 'high_budget_question', text: error.message + ' This also exceeds ₹2,000. What budget would you like to set in your profile?' };
      }
      return refusal(error.message);
    } finally {
      db.prepare('INSERT INTO conversations VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET state = excluded.state')
        .run(userId, JSON.stringify(state));
      if (client) await client.close();
    }
  };
}
