import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { allergenKeys, allergenList } from './schemas.mjs';
import { Problem } from './store.mjs';

const catalogPath = new URL('../twiggy_genie_v1/', import.meta.url);
const read = name => JSON.parse(readFileSync(new URL(name + '.json', catalogPath), 'utf8'));
const restaurants = new Map(read('restaurants').map(({ description, ...r }) => [r.id, r]));
const intrinsic = {
  shellfish: /\b(prawn|shrimp|crab|lobster|oyster|mussel)s?\b/i,
  dairy: /\b(paneer|cheese|butter|ice cream|milk|ghee|curd|yogurt|lassi)\b/i,
  egg: /\beggs?\b/i,
  soy: /\b(tofu|edamame|soy|soya)\b/i,
  peanut: /\b(peanut|groundnut)s?\b/i,
  tree_nut: /\b(cashew|almond|pistachio|walnut|pecan)s?\b/i,
};
const dishes = new Map(read('dishes').map(d => [d.id, {
  ...d,
  allergens: allergenList([
    ...d.allergens,
    ...Object.entries(intrinsic).filter(([, pattern]) => pattern.test(d.name)).map(([key]) => key),
    ...(d.veg_type === 'egg' ? ['egg'] : []),
  ]),
}]));
const menus = new Map([...restaurants.keys()].map(id => [id, []]));
for (const dish of dishes.values()) menus.get(dish.restaurant_id).push(dish);
export const catalogSize = { restaurants: restaurants.size, dishes: dishes.size };
export const cuisineNames = [...new Set([...restaurants.values()].map(r => r.cuisine))];
export const normalize = value => value?.normalize('NFKC').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim() ?? '';
const baseName = dish => normalize(dish.name.replace(/\s+\([^()]+\)$/, ''));
const dishNames = new Set([...dishes.values()].flatMap(dish => [normalize(dish.name), baseName(dish)]));
export const dishWords = new Set([...dishNames].flatMap(name => name.split(' ')));
const dishNamesPattern = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:` + [...dishNames]
  .sort((a, b) => b.length - a.length)
  .map(name => name.split(' ').map(RegExp.escape).join(String.raw`(?:\s+|\s*\(\s*)`))
  .join('|') + String.raw`)(?![\p{L}\p{N}])`, 'gu');
export const dishNameMentions = text => [...text.matchAll(dishNamesPattern)].map(([name]) => name);

function matchesDish(dish, query) {
  const name = normalize(dish.name);
  if (dishNames.has(query)) return name === query || baseName(dish) === query;
  return query.split(' ').every(word => name.split(' ').includes(word));
}
const normalizedIncludes = (value, query) => normalize(value).includes(normalize(query));
const radians = degrees => degrees * Math.PI / 180;

function distanceKm(from, to) {
  const lat = radians(to.lat - from.lat);
  const lng = radians(to.lng - from.lng);
  const a = Math.sin(lat / 2) ** 2 + Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) * Math.sin(lng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
}

function publicRestaurant(restaurant, user) {
  const { lat, lng, ...result } = restaurant;
  return { ...result, distance_km: Math.round(distanceKm(user, restaurant) * 10) / 10 };
}

function publicDish(dish, user) {
  const km = distanceKm(user, restaurants.get(dish.restaurant_id));
  return { ...dish, eta_minutes: dish.prep_minutes + 5 + Math.ceil(km * 2.4) };
}

function allowsDiet(dish, diet) {
  switch (diet) {
    case 'jain': return dish.veg_type === 'veg' && dish.jain_friendly;
    case 'veg': return dish.veg_type === 'veg';
    case 'eggetarian': return dish.veg_type !== 'nonveg';
    default: return true;
  }
}

function restrictions(input = {}) {
  const result = { ...input };
  if (input.allergens || input.exclude_allergens) {
    result.allergens = allergenList([...(input.allergens ?? []), ...(input.exclude_allergens ?? [])]);
  }
  const eta = [input.max_eta_minutes, input.max_delivery_minutes, input.max_eta].filter(Number.isFinite);
  if (eta.length) result.max_eta_minutes = Math.min(...eta);
  return result;
}

function mergeConstraints(previous, next) {
  const result = { ...previous, ...next };
  if (previous.allergens || next.allergens) {
    result.allergens = allergenList([...(previous.allergens ?? []), ...(next.allergens ?? [])]);
  }
  if (previous.diet && next.diet) {
    const strictness = ['jain', 'veg', 'eggetarian', 'nonveg'];
    result.diet = strictness.find(d => d === previous.diet || d === next.diet);
  }
  if (previous.max_total && next.max_total) result.max_total = Math.min(previous.max_total, next.max_total);
  if (previous.max_eta_minutes && next.max_eta_minutes) {
    result.max_eta_minutes = Math.min(previous.max_eta_minutes, next.max_eta_minutes);
  }
  return result;
}

function dishProblem(dish, user, input) {
  if (!allowsDiet(dish, user.diet) || !allowsDiet(dish, input.diet)) {
    return new Problem('DIET_CONFLICT', dish.name + ' conflicts with the active diet.');
  }
  const avoid = allergenList([...user.allergens, ...(input.allergens ?? [])]);
  const unknown = avoid.find(a => !allergenKeys.includes(a));
  if (unknown) return new Problem('ALLERGEN_UNVERIFIED', 'The catalog cannot verify ' + unknown + ' exclusions.');
  const conflict = avoid.find(a => dish.allergens.includes(a));
  if (conflict) return new Problem('ALLERGEN_CONFLICT', dish.name + ' is marked with ' + conflict.replaceAll('_', ' ') + '.',
    undefined, { allergen: conflict });
  if (dish.eta_minutes > (input.max_eta_minutes ?? Infinity)) {
    return new Problem('ETA_EXCEEDED', dish.name + ' is outside the requested delivery time.');
  }
  if (dish.spice_level < (input.min_spice ?? 0) || dish.spice_level > (input.max_spice ?? 5)) {
    return new Problem('SPICE_CONFLICT', dish.name + ' is outside the requested spice range.');
  }
}

function matchingDishes(restaurant, user, input, query, onBlocked) {
  const dishQuery = normalize(query);
  const priceCeiling = Math.min(input.max_price ?? Infinity, user.budget / (input.quantity ?? 1),
    (input.max_total ?? Infinity) / (input.quantity ?? 1));
  return menus.get(restaurant.id).filter(d =>
    (!dishQuery || matchesDish(d, dishQuery)) &&
    (!input.veg || d.veg_type === 'veg') &&
    (!input.veg_type || d.veg_type === input.veg_type) &&
    (!input.jain_friendly || d.jain_friendly) &&
    d.price <= priceCeiling
  ).map(d => publicDish(d, user)).filter(dish => {
    const problem = dishProblem(dish, user, input);
    if (problem) onBlocked?.(dish, problem);
    return !problem;
  });
}

const rankDish = sort => (a, b) => {
  if (sort === 'fastest') return a.eta_minutes - b.eta_minutes || b.rating - a.rating;
  if (sort === 'price') return a.price - b.price || b.rating - a.rating;
  if (sort === 'rating') return b.rating - a.rating || a.eta_minutes - b.eta_minutes;
  return b.rating - a.rating || a.eta_minutes - b.eta_minutes || a.price - b.price;
};

function searchBundle(user, input, candidates) {
  const availableQueries = new Set();
  const ceiling = Math.min(user.budget, input.max_total ?? Infinity);
  const offers = [];
  let minimum_total = Infinity;
  const catalogUser = { ...user, budget: Infinity };
  for (const restaurant of candidates) {
    const lines = new Map();
    let missing = false;
    for (const { dish_query, quantity } of input.items) {
      const [dish] = matchingDishes(restaurant, catalogUser, { ...input, max_total: undefined }, dish_query)
        .sort(rankDish('price'));
      if (!dish) {
        missing = true;
        continue;
      }
      availableQueries.add(dish_query);
      const previousQuantity = lines.get(dish.id)?.quantity ?? 0;
      lines.set(dish.id, { dish, quantity: previousQuantity + quantity });
    }
    if (missing) continue;
    const matching_items = [...lines.values()];
    if (matching_items.some(line => line.quantity > 50)) continue;
    const bundle_total = matching_items.reduce((sum, line) => sum + line.dish.price * line.quantity, 0);
    minimum_total = Math.min(minimum_total, bundle_total);
    if (bundle_total > ceiling) continue;
    const matching_dishes = matching_items.map(line => line.dish);
    offers.push({
      ...publicRestaurant(restaurant, user), matching_items, matching_dishes, bundle_total,
      matching_count: matching_items.length, eta_minutes: Math.max(...matching_dishes.map(dish => dish.eta_minutes)),
    });
  }
  offers.sort((a, b) => {
    if (input.sort === 'fastest') return a.eta_minutes - b.eta_minutes || a.bundle_total - b.bundle_total;
    if (input.sort === 'rating') return b.rating - a.rating || a.bundle_total - b.bundle_total;
    return a.bundle_total - b.bundle_total || a.eta_minutes - b.eta_minutes;
  });
  if (offers.length) return { restaurants: offers.slice(0, input.limit ?? 12) };
  if (Number.isFinite(minimum_total)) return { restaurants: [], bundle_budget: { minimum_total, ceiling } };
  return { restaurants: [], unavailable_items: input.items.map(item => item.dish_query).filter(query => !availableQueries.has(query)) };
}

export function commerce(store, identity, { now, confirmationMs, statusStepMs }) {
  const { db } = store;
  function row(userId) {
    const found = db.prepare('SELECT * FROM carts WHERE user_id = ?').get(userId);
    return { revision: found.revision, items: JSON.parse(found.items), constraints: JSON.parse(found.constraints) };
  }
  function cartView(current, user) {
    const items = current.items.map(line => {
      const dish = publicDish(dishes.get(line.dish_id), user);
      return { ...dish, quantity: line.quantity, line_total: dish.price * line.quantity };
    });
    const subtotal = items.reduce((total, line) => total + line.line_total, 0);
    return {
      items, currency: 'INR', subtotal, total: subtotal, budget: user.budget, revision: current.revision,
      restaurant: items.length ? publicRestaurant(restaurants.get(items[0].restaurant_id), user) : null,
      eta_minutes: items.length ? Math.max(...items.map(i => i.eta_minutes)) : null,
      requires_extra_confirmation: subtotal > 2000,
      constraints: current.constraints,
    };
  }
  function verify(cart, user) {
    if (!cart.items.length) return;
    if (cart.restaurant.city !== user.city) throw new Problem('WRONG_CITY', 'This restaurant is outside your delivery city.');
    if (!cart.restaurant.is_open) throw new Problem('RESTAURANT_CLOSED', 'This restaurant is closed.', 409);
    if (cart.items.some(d => d.restaurant_id !== cart.restaurant.id)) {
      throw new Problem('SINGLE_RESTAURANT', 'A cart can contain dishes from one restaurant at a time.', 409);
    }
    for (const dish of cart.items) {
      const conflict = dishProblem(dish, user, cart.constraints);
      if (conflict) throw conflict;
    }
    const cap = Math.min(user.budget, cart.constraints.max_total ?? Infinity);
    if (cart.total > cap) {
      throw new Problem('BUDGET_EXCEEDED', 'The cart would cost ₹' + cart.total + ', above the ₹' + cap + ' limit.', 422,
        { total: cart.total, budget: cap });
    }
  }
  function findConfirmation(userId, id, channel) {
    return db.prepare('SELECT * FROM confirmations WHERE id = ? AND user_id = ? AND channel = ?')
      .get(id, userId, channel);
  }
  function verifyConfirmation(record, revision) {
    if (!record || record.used || record.expires <= now() || record.revision !== revision) {
      throw new Problem('INVALID_CONFIRMATION', 'That preview expired, was used, or the cart changed. Preview the current cart again.', 409);
    }
  }
  function orderView(record) {
    const stages = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
    const step = Math.max(0, Math.min(stages.length - 1, Math.floor((now() - record.placed) / statusStepMs)));
    const status = record.cancelled !== null ? 'CANCELLED' : stages[step];
    return {
      order_id: record.id, status, cart: JSON.parse(record.snapshot), delivery_address: record.address,
      placed_at: new Date(record.placed).toISOString(), can_cancel: status === 'PLACED' || status === 'ACCEPTED',
    };
  }
  function ownedOrder(userId, orderId) {
    const record = db.prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?').get(orderId, userId);
    if (!record) throw new Problem('ORDER_NOT_FOUND', 'No such order in your account.', 404);
    return record;
  }
  function approvalView(record, cart, user) {
    return {
      confirmation_id: record.id, expires_at: new Date(record.expires).toISOString(),
      stage: record.stage, delivery_address: user.address || user.city, cart,
    };
  }
  function settle(userId, intent, cart, user) {
    const record = {
      id: randomUUID(), placed: now(), cancelled: null, snapshot: JSON.stringify(cart),
      address: user.address || user.city,
    };
    db.prepare('INSERT INTO orders (id, user_id, placed, snapshot, address) VALUES (?, ?, ?, ?, ?)')
      .run(record.id, userId, record.placed, record.snapshot, record.address);
    db.prepare("UPDATE confirmations SET used = 1, approval_state = 'APPROVED', order_id = ? WHERE id = ?")
      .run(record.id, intent.id);
    db.prepare("UPDATE carts SET revision = revision + 1, items = '[]', constraints = '{}' WHERE user_id = ?").run(userId);
    return { order: orderView(record) };
  }

  return {
    search(userId, raw) {
      const user = identity.profile(userId);
      const input = restrictions(raw);
      const city = input.city ?? user.city;
      if (city !== user.city) throw new Problem('WRONG_CITY', 'Update your delivery city to search there.');
      const candidates = [...restaurants.values()].filter(r =>
        r.city === city && r.is_open && r.rating >= (input.min_rating ?? 0) &&
        (!input.cuisine || normalizedIncludes(r.cuisine, input.cuisine)) &&
        (!input.restaurant_name || normalizedIncludes(r.name, input.restaurant_name)));
      if (input.items) return searchBundle(user, input, candidates);
      const results = [];
      let allergen_conflict;
      const requestDish = normalize(input.dish_query);
      function recordAllergenConflict(dish, problem) {
        if (!allergen_conflict && problem.code === 'ALLERGEN_CONFLICT' &&
            (baseName(dish) === requestDish || normalize(dish.name) === requestDish)) {
          allergen_conflict = { dish_name: dish.name.replace(/\s+\([^()]+\)$/, ''), allergen: problem.details.allergen };
        }
      }
      for (const r of candidates) {
        const general = input.query && (normalizedIncludes(r.name, input.query) || normalizedIncludes(r.cuisine, input.query));
        const matching = matchingDishes(r, user, input, input.dish_query || (general ? '' : input.query),
          requestDish ? recordAllergenConflict : undefined)
          .sort(rankDish(input.sort));
        if (!matching.length) continue;
        results.push({
          ...publicRestaurant(r, user), matching_dishes: matching.slice(0, 5),
          matching_count: matching.length, eta_minutes: Math.min(...matching.map(d => d.eta_minutes)),
        });
      }
      results.sort((a, b) => rankDish(input.sort)(a.matching_dishes[0], b.matching_dishes[0]) || b.rating - a.rating);
      return { restaurants: results.slice(0, input.limit ?? 12), ...(!results.length && allergen_conflict && { allergen_conflict }) };
    },
    menu(userId, raw) {
      const user = identity.profile(userId);
      const restaurant = restaurants.get(raw.restaurant_id);
      if (!restaurant || restaurant.city !== user.city) throw new Problem('RESTAURANT_NOT_FOUND', 'Restaurant not found in your delivery city.', 404);
      const dishes = matchingDishes(restaurant, user, restrictions(raw))
        .filter(d => d.rating >= (raw.min_rating ?? 0)).slice(0, raw.limit ?? 50);
      return { restaurant: publicRestaurant(restaurant, user), dishes };
    },
    view(userId) { return { cart: cartView(row(userId), identity.profile(userId)) }; },
    add(userId, input) {
      return store.transaction(() => {
        const user = identity.profile(userId);
        const current = row(userId);
        if ((!input.items && !input.dish_id) || (input.items &&
            (input.dish_id || input.replace_dish_id || input.mode !== 'replace'))) {
          throw new Problem('INVALID_CART_CHANGE', 'Provide a dish_id or use mode replace with a complete items list.');
        }
        const requested = input.items ?? [{ dish_id: input.dish_id, quantity: input.quantity }];
        const items = new Map(current.items.map(i => [i.dish_id, i.quantity]));
        if (input.mode === 'replace') items.clear();
        if (input.replace_dish_id && !items.delete(input.replace_dish_id)) {
          throw new Problem('LINE_NOT_FOUND', 'The item to replace is no longer in your cart.', 409);
        }
        for (const line of requested) {
          if (!dishes.has(line.dish_id)) throw new Problem('DISH_NOT_FOUND', 'Dish not found.', 404);
          const quantity = input.items || input.mode === 'add'
            ? (items.get(line.dish_id) ?? 0) + line.quantity : line.quantity;
          if (quantity > 50) throw new Problem('QUANTITY_LIMIT', 'Each dish is limited to 50 servings.');
          if (quantity) items.set(line.dish_id, quantity);
          else items.delete(line.dish_id);
        }
        const cart = {
          revision: current.revision + 1,
          items: [...items].map(([dish_id, quantity]) => ({ dish_id, quantity })),
          constraints: items.size ? mergeConstraints(current.constraints, restrictions(input.constraints)) : {},
        };
        const view = cartView(cart, user);
        verify(view, user);
        db.prepare('UPDATE carts SET revision = ?, items = ?, constraints = ? WHERE user_id = ?')
          .run(cart.revision, JSON.stringify(cart.items), JSON.stringify(cart.constraints), userId);
        return { cart: view };
      });
    },
    preview(userId, { prior_confirmation_id, constraints }, channel = 'direct') {
      return store.transaction(() => {
        const user = identity.profile(userId);
        const current = row(userId);
        const cart = cartView(current, user);
        if (!cart.items.length) throw new Problem('EMPTY_CART', 'Add a dish before previewing your order.');
        verify(constraints ? { ...cart, constraints: mergeConstraints(current.constraints, restrictions(constraints)) } : cart, user);
        let stage = 1;
        let expires = now() + confirmationMs;
        if (prior_confirmation_id) {
          if (channel === 'assistant') {
            throw new Problem('WEB_APPROVAL_REQUIRED', 'Complete approval stages in Genie’s Orders panel.', 409);
          }
          const prior = findConfirmation(userId, prior_confirmation_id, channel);
          verifyConfirmation(prior, cart.revision);
          if (!cart.requires_extra_confirmation || !prior.acknowledged || prior.stage !== 1) {
            throw new Problem('ACKNOWLEDGEMENT_REQUIRED', 'Acknowledge the first high-total preview before requesting another.');
          }
          stage = 2;
          expires = prior.expires;
          db.prepare('UPDATE confirmations SET used = 1 WHERE id = ?').run(prior.id);
        } else {
          db.prepare('DELETE FROM confirmations WHERE user_id = ? AND channel = ? AND (used = 0 OR expires <= ?)')
            .run(userId, channel, now());
        }
        const id = randomUUID();
        db.prepare('INSERT INTO confirmations (id, user_id, revision, expires, stage, channel) VALUES (?, ?, ?, ?, ?, ?)')
          .run(id, userId, cart.revision, expires, stage, channel);
        return {
          confirmation_id: id, expires_at: new Date(expires).toISOString(),
          confirmation_stage: stage, requires_extra_confirmation: cart.requires_extra_confirmation,
          delivery_address: user.address || user.city, cart,
        };
      });
    },
    place(userId, { confirmation_id }, channel = 'direct') {
      const result = store.transaction(() => {
        const user = identity.profile(userId);
        const cart = cartView(row(userId), user);
        const intent = findConfirmation(userId, confirmation_id, channel);
        if (channel === 'assistant' && intent?.expires > now()) {
          if (intent.order_id) return { order: orderView(ownedOrder(userId, intent.order_id)) };
          if (intent.approval_state === 'DECLINED') {
            throw new Problem('APPROVAL_DECLINED', 'The user declined this preview in Genie.', 409);
          }
        }
        verifyConfirmation(intent, cart.revision);
        verify(cart, user);
        if (channel === 'assistant') {
          db.prepare("UPDATE confirmations SET approval_state = 'PENDING' WHERE id = ?").run(intent.id);
          return { pending: approvalView(intent, cart, user) };
        }
        if (cart.requires_extra_confirmation && intent.stage === 1) {
          db.prepare('UPDATE confirmations SET acknowledged = 1 WHERE id = ?').run(intent.id);
          return null;
        }
        return settle(userId, intent, cart, user);
      });
      if (result?.pending) {
        const { confirmation_id, expires_at, stage } = result.pending;
        throw new Problem('WEB_APPROVAL_REQUIRED', 'Ask the user to approve this order in Genie’s Orders panel. Retry the same confirmation ID to check the result.', 409,
          { confirmation_id, expires_at, stage });
      }
      if (!result) {
        throw new Problem('HIGH_TOTAL_CONFIRMATION_REQUIRED',
          'This total exceeds ₹2,000. Request a second preview with prior_confirmation_id and obtain a second approval.', 409);
      }
      return result;
    },
    approvals(userId) {
      const user = identity.profile(userId);
      const cart = cartView(row(userId), user);
      const records = db.prepare("SELECT * FROM confirmations WHERE user_id = ? AND channel = 'assistant' AND approval_state = 'PENDING' AND used = 0 AND revision = ? AND expires > ?")
        .all(userId, cart.revision, now());
      return { approvals: records.map(record => approvalView(record, cart, user)) };
    },
    decideApproval(userId, { confirmation_id, decision, stage }) {
      return store.transaction(() => {
        const user = identity.profile(userId);
        const cart = cartView(row(userId), user);
        const intent = findConfirmation(userId, confirmation_id, 'assistant');
        if (intent?.order_id && decision === 'approve') return { order: orderView(ownedOrder(userId, intent.order_id)) };
        verifyConfirmation(intent, cart.revision);
        if (intent.approval_state !== 'PENDING' || intent.stage !== stage) {
          throw new Problem('APPROVAL_CHANGED', 'Reload Orders to see the current approval.', 409);
        }
        if (decision === 'decline') {
          db.prepare("UPDATE confirmations SET approval_state = 'DECLINED', used = 1 WHERE id = ?").run(intent.id);
          return { declined: true };
        }
        verify(cart, user);
        if (cart.requires_extra_confirmation && stage === 1) {
          db.prepare('UPDATE confirmations SET stage = 2 WHERE id = ?').run(intent.id);
          return { approval: approvalView({ ...intent, stage: 2 }, cart, user) };
        }
        return settle(userId, intent, cart, user);
      });
    },
    track(userId, { order_id }) { return { order: orderView(ownedOrder(userId, order_id)) }; },
    orders(userId) {
      const records = db.prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY placed DESC LIMIT 25').all(userId);
      return { orders: records.map(orderView) };
    },
    cancel(userId, { order_id }) {
      return store.transaction(() => {
        const order = ownedOrder(userId, order_id);
        const current = orderView(order);
        if (current.status === 'CANCELLED') return { order: current };
        if (!current.can_cancel) throw new Problem('CANNOT_CANCEL', 'Cancellation closes once the kitchen begins preparing.', 409);
        order.cancelled = now();
        db.prepare('UPDATE orders SET cancelled = ? WHERE id = ? AND user_id = ?').run(order.cancelled, order_id, userId);
        return { order: orderView(order) };
      });
    },
  };
}
