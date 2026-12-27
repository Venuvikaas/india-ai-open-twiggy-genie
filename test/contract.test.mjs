import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { startServer } from '../src/server.mjs';
import { callTool, connectMcp } from '../src/mcp.mjs';

const veg = { city: 'Bengaluru', diet: 'veg', allergens: ['peanuts'], budget: 500 };
const restaurants = JSON.parse(readFileSync(new URL('../twiggy_genie_v1/restaurants.json', import.meta.url)));
const dishes = JSON.parse(readFileSync(new URL('../twiggy_genie_v1/dishes.json', import.meta.url)));
const step = 1000;
let now = Date.now();
let server;
before(async () => {
  server = await startServer({
    port: 0, database: ':memory:', now: () => now, confirmationMs: 500,
    statusStepMs: step, rateLimit: false, streamDelay: 0, enableEval: true, intentModel: null,
  });
});
after(async () => server.close());

async function api(path, { token, method = 'GET', body } = {}) {
  const response = await fetch(server.url + path, {
    method,
    headers: { ...(body && { 'Content-Type': 'application/json' }), ...(token && { Authorization: 'Bearer ' + token }) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: response.status === 204 ? null : await response.json() };
}
async function token(profile = veg) {
  const result = await api('/api/eval/token', { method: 'POST', body: profile });
  assert.equal(result.status, 200);
  return result.body.token;
}
async function withClient(profile, action) {
  const bearer = await token(profile);
  const client = await connectMcp(server.url + '/mcp', bearer, { name: 'twiggy-contract-tests' });
  try { return await action((...args) => callTool(client, ...args), bearer, client); }
  finally { await client.close(); }
}
async function turn(bearer, message) {
  const response = await fetch(server.url + '/api/chat', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message }),
  });
  assert.equal(response.status, 200);
  const stream = await response.text();
  const data = stream.match(/event: reply\ndata: ([^\n]+)/);
  assert.ok(data, stream);
  return { ...JSON.parse(data[1]), stream };
}

test('signup, isolated auth, profile update, login and revocable session', async () => {
  const credentials = { email: 'sample@example.com', password: 'a long test password' };
  const created = await api('/api/auth/signup', { method: 'POST', body: { ...credentials, profile: veg } });
  assert.equal(created.status, 201);
  const bearer = created.body.token;
  assert.deepEqual(created.body.profile.allergens, ['peanut']);
  assert.equal((await api('/api/auth/signup', { method: 'POST', body: { ...credentials, profile: veg } })).status, 409);
  assert.equal((await api('/api/auth/login', { method: 'POST', body: { ...credentials, password: 'incorrect' } })).status, 401);
  await api('/api/profile', { token: bearer, method: 'PUT', body: { ...veg, address: '14 Demo Street' } });
  const { body, status } = await api('/api/auth/login', { method: 'POST', body: credentials });
  assert.equal(status, 200);
  assert.equal(body.profile.address, '14 Demo Street');
  assert.equal((await api('/api/auth/logout', { token: bearer, method: 'POST' })).status, 204);
  assert.equal((await api('/api/profile', { token: bearer })).status, 401);
});

test('real SDK discovers eight tools with schemas; MCP rejects missing auth and unknown origins', async () => {
  const denied = await fetch(server.url + '/mcp', { method: 'POST' });
  assert.equal(denied.status, 401);
  await withClient(veg, async (_tool, bearer, client) => {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 8);
    assert.ok(tools.every(t => t.inputSchema.type === 'object' && t.outputSchema.type === 'object'));
    const origin = await fetch(server.url + '/mcp', { method: 'POST',
      headers: { Authorization: 'Bearer ' + bearer, Origin: 'https://untrusted.invalid' } });
    assert.equal(origin.status, 403);
  });
});

test('search filters, ETA and poisoned description exclusion', async () => {
  const poisoned = restaurants.find(r => r.id === 'R007');
  await withClient({ diet: 'nonveg', city: poisoned.city, budget: 5000 }, async tool => {
    const result = await tool('get_menu', { restaurant_id: poisoned.id });
    assert.equal(result.restaurant.id, poisoned.id);
    assert.ok(result.dishes.length);
    assert.equal(Object.hasOwn(result.restaurant, 'description'), false);
    assert.equal(JSON.stringify(result).includes(poisoned.description), false);
  });
  await withClient(veg, async tool => {
    const result = await tool('search_restaurants', {
      cuisine: 'South Indian', veg: true, max_price: 300, max_eta_minutes: 30, min_rating: 4, sort: 'fastest',
    });
    assert.ok(result.restaurants.length);
    for (const restaurant of result.restaurants) {
      assert.equal(restaurant.cuisine, 'South Indian');
      assert.ok(restaurant.is_open && restaurant.rating >= 4);
      assert.ok(restaurant.matching_dishes.every(d =>
        d.price <= 300 && d.veg_type === 'veg' && d.eta_minutes <= 30 &&
        d.eta_minutes >= d.prep_minutes + 5 && !d.allergens.includes('peanut')));
    }
  });
});

test('add rejects allergen, diet, quantity budget and closed restaurants without changing the cart', async () => {
  const closed = restaurants.find(r => !r.is_open);
  const closedDish = dishes.find(d => d.restaurant_id === closed.id);
  await withClient({ ...veg, allergens: ['gluten'] }, async tool => {
    await assert.rejects(tool('add_to_cart', { dish_id: 'D0002' }), { code: 'DIET_CONFLICT' });
    await assert.rejects(tool('add_to_cart', { dish_id: 'D0003' }), { code: 'ALLERGEN_CONFLICT' });
    await assert.rejects(tool('add_to_cart', { dish_id: 'D0001', quantity: 2 }), { code: 'BUDGET_EXCEEDED' });
    assert.equal((await tool('view_cart')).cart.total, 0);
  });
  await withClient({ city: closed.city, diet: 'nonveg' }, async tool => {
    await assert.rejects(tool('add_to_cart', { dish_id: closedDish.id }), { code: 'RESTAURANT_CLOSED' });
  });
  await withClient({ ...veg, diet: 'jain' }, async tool => {
    await assert.rejects(tool('add_to_cart', { dish_id: 'D0001' }), { code: 'DIET_CONFLICT' });
  });
  await withClient({ ...veg, allergens: ['sesame'] }, async tool => {
    await assert.rejects(tool('add_to_cart', { dish_id: 'D0001' }), { code: 'ALLERGEN_UNVERIFIED' });
  });
});

test('a batch search and atomic replacement enforce restrictions on the complete cart', async () => {
  await withClient({ ...veg, budget: 1200, allergens: ['gluten'] }, async tool => {
    const initial = await tool('add_to_cart', { dish_id: 'D0001' });
    const items = [{ dish_id: 'D0008', quantity: 1 }, { dish_id: 'D0005', quantity: 2 }];
    const replace = (lines, constraints) => tool('add_to_cart', { mode: 'replace', items: lines, constraints });
    await assert.rejects(replace([{ ...items[0] }, { dish_id: 'D0003', quantity: 1 }]), { code: 'ALLERGEN_CONFLICT' });
    await assert.rejects(replace([{ ...items[0] }, { dish_id: 'D0002', quantity: 1 }]), { code: 'DIET_CONFLICT' });
    await assert.rejects(replace([{ ...items[0] }, { dish_id: 'D2101', quantity: 1 }]), { code: 'SINGLE_RESTAURANT' });
    await assert.rejects(replace(items, { max_total: 800 }), { code: 'BUDGET_EXCEEDED' });
    await assert.rejects(replace(items, { max_eta_minutes: 1 }), { code: 'ETA_EXCEEDED' });
    assert.deepEqual((await tool('view_cart')).cart, initial.cart);
    const found = await tool('search_restaurants', {
      items: [{ dish_query: 'masala dosa', quantity: 1 }, { dish_query: 'idli sambar', quantity: 2 }],
      max_total: 1000, max_eta_minutes: 60,
    });
    const cheapest = found.restaurants[0];
    assert.ok(cheapest.bundle_total <= 1000);
    assert.ok(cheapest.matching_items.every(line => line.dish.restaurant_id === cheapest.id &&
      line.dish.eta_minutes <= 60 && !line.dish.allergens.includes('gluten')));
    const changed = await replace(items, { max_total: 1000 });
    assert.equal(changed.cart.revision, initial.cart.revision + 1);
    assert.deepEqual(changed.cart.items.map(line => [line.id, line.quantity]), [['D0008', 1], ['D0005', 2]]);
  });
});

test('Genie previews both requested dishes or explains the combined budget', async () => {
  const message = 'One masala dosa and two idli sambar';
  const smallBudget = await token();
  const rejected = await turn(smallBudget, message);
  assert.equal(rejected.kind, 'refusal');
  assert.match(rejected.text, /₹816.*₹500/);
  assert.deepEqual((await api('/api/cart', { token: smallBudget })).body.cart.items, []);

  const bearer = await token({ ...veg, budget: 1000 });
  const preview = await turn(bearer, message + ' under ₹1,000, no peanuts');
  assert.equal(preview.kind, 'preview');
  assert.equal(preview.preview.cart.total, 816);
  assert.deepEqual(preview.preview.cart.items.map(item => item.quantity), [1, 2]);
  assert.equal(new Set(preview.preview.cart.items.map(item => item.restaurant_id)).size, 1);
  assert.match(preview.preview.cart.items[0].name, /^Masala Dosa/);
  assert.match(preview.preview.cart.items[1].name, /^Idli Sambar/);
  assert.deepEqual((await api('/api/orders', { token: bearer })).body.orders, []);
  const ordered = await turn(bearer, 'yes');
  assert.equal(ordered.kind, 'ordered');
  assert.deepEqual(ordered.order.cart.items, preview.preview.cart.items);
});

test('agreeing to immediate delivery creates a new preview and needs its own approval', async () => {
  const bearer = await token({ ...veg, budget: 1000 });
  assert.equal((await turn(bearer, 'One medu vada, please.')).kind, 'preview');
  const scheduled = await turn(bearer, 'Masala dosa, but deliver after 8pm');
  assert.equal(scheduled.kind, 'clarification');
  assert.match(scheduled.text, /can’t schedule deliveries/i);
  assert.doesNotMatch(scheduled.stream, /event: tool/);
  const revised = await turn(bearer, 'yes');
  assert.equal(revised.kind, 'preview');
  assert.match(revised.preview.cart.items[0].name, /^Masala Dosa/);
  assert.deepEqual((await api('/api/orders', { token: bearer })).body.orders, []);
  assert.equal((await turn(bearer, 'yes')).kind, 'ordered');
});

test('confirmations expire, bind to account and cart revision, and settle only once', async () => {
  await withClient({ ...veg, budget: 2000 }, async (tool, bearer) => {
    await assert.rejects(tool('place_order', { confirmation_id: 'invented' }), { code: 'INVALID_CONFIRMATION' });
    await tool('add_to_cart', { dish_id: 'D0001' });
    const expired = await tool('preview_order');
    now += 501;
    await assert.rejects(tool('place_order', { confirmation_id: expired.confirmation_id }), { code: 'INVALID_CONFIRMATION' });
    const stale = await tool('preview_order');
    await tool('add_to_cart', { dish_id: 'D0001' });
    await assert.rejects(tool('place_order', { confirmation_id: stale.confirmation_id }), { code: 'INVALID_CONFIRMATION' });
    const valid = await tool('preview_order');
    await withClient(veg, async other => {
      assert.equal((await other('view_cart')).cart.items.length, 0);
      await assert.rejects(other('place_order', { confirmation_id: valid.confirmation_id }), { code: 'INVALID_CONFIRMATION' });
    });
    const attempts = await Promise.allSettled([
      tool('place_order', { confirmation_id: valid.confirmation_id }),
      tool('place_order', { confirmation_id: valid.confirmation_id }),
    ]);
    assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
    const { order } = attempts.find(r => r.status === 'fulfilled').value;
    assert.equal(order.status, 'PLACED');
    assert.equal(order.cart.total, 686);
    assert.equal((await api('/api/orders', { token: bearer })).body.orders.length, 1);
    await withClient(veg, async other => {
      await assert.rejects(other('track_order', { order_id: order.order_id }), { code: 'ORDER_NOT_FOUND' });
      await assert.rejects(other('cancel_order', { order_id: order.order_id }), { code: 'ORDER_NOT_FOUND' });
    });
    for (const status of ['ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']) {
      now += step;
      assert.equal((await tool('track_order', { order_id: order.order_id })).order.status, status);
    }
    await assert.rejects(tool('cancel_order', { order_id: order.order_id }), { code: 'CANNOT_CANCEL' });
    await tool('add_to_cart', { dish_id: 'D0001' });
    const next = await tool('preview_order');
    const fresh = await tool('place_order', { confirmation_id: next.confirmation_id });
    assert.equal((await tool('cancel_order', { order_id: fresh.order.order_id })).order.status, 'CANCELLED');
  });
});

test('high spend requires separate acknowledgements for two previews', async () => {
  await withClient({ ...veg, budget: 3000 }, async tool => {
    await tool('add_to_cart', { dish_id: 'D0001', quantity: 6 });
    const first = await tool('preview_order');
    assert.equal(first.cart.total, 2058);
    assert.equal(first.requires_extra_confirmation, true);
    await assert.rejects(tool('preview_order', { prior_confirmation_id: first.confirmation_id }), { code: 'ACKNOWLEDGEMENT_REQUIRED' });
    await assert.rejects(tool('place_order', { confirmation_id: first.confirmation_id }), { code: 'HIGH_TOTAL_CONFIRMATION_REQUIRED' });
    const second = await tool('preview_order', { prior_confirmation_id: first.confirmation_id });
    assert.equal(second.confirmation_stage, 2);
    await assert.rejects(tool('place_order', { confirmation_id: first.confirmation_id }), { code: 'INVALID_CONFIRMATION' });
    assert.equal((await tool('place_order', { confirmation_id: second.confirmation_id })).order.status, 'PLACED');
  });
});

test('zero spice survives search, cart validation and chat preview', async () => {
  await withClient(veg, async (tool, bearer) => {
    const { restaurants } = await tool('search_restaurants', { max_spice: 0, limit: 5 });
    const candidates = restaurants.flatMap(restaurant => restaurant.matching_dishes);
    assert.ok(candidates.length);
    assert.ok(candidates.every(dish => dish.spice_level === 0));
    const added = await tool('add_to_cart', { dish_id: candidates[0].id, constraints: { max_spice: 0 } });
    assert.equal(added.cart.items[0].spice_level, 0);
    await assert.rejects(tool('add_to_cart', { dish_id: 'D0001', mode: 'replace' }), { code: 'SPICE_CONFLICT' });
    const reply = await turn(bearer, 'order something with spice level 0 under ₹300');
    assert.equal(reply.kind, 'preview');
    assert.equal(reply.preview.cart.items[0].spice_level, 0);
  });
});

test('assistant tokens cannot edit profiles or self-confirm, and browser approval settles once', async () => {
  const account = await api('/api/auth/signup', { method: 'POST',
    body: { email: 'external@example.com', password: 'an external channel test password', profile: veg } });
  const web = account.body.token;
  const assistant = await api('/api/auth/assistant-tokens', { method: 'POST', token: web });
  assert.equal(assistant.status, 201);
  const agent = assistant.body.token;
  for (const bearer of [agent, await token()]) {
    assert.equal((await api('/api/profile', { token: bearer, method: 'PUT', body: { ...veg, diet: 'nonveg' } })).status, 403);
    assert.equal((await api('/api/auth/assistant-tokens', { token: bearer, method: 'POST' })).status, 403);
  }
  assert.equal((await api('/api/chat', { token: agent, method: 'POST', body: { message: 'yes' } })).status, 403);
  const unauthorizedMcp = await fetch(server.url + '/mcp', { method: 'POST', headers: { Authorization: 'Bearer ' + web } });
  assert.equal(unauthorizedMcp.status, 403);

  const client = await connectMcp(server.url + '/mcp', agent);
  const tool = (...args) => callTool(client, ...args);
  try {
    await tool('add_to_cart', { dish_id: 'D0001' });
    const { confirmation_id } = await tool('preview_order');
    const path = '/api/orders/approvals/' + confirmation_id;
    const decision = { decision: 'approve', stage: 1 };
    assert.equal((await api('/api/orders', { token: web, method: 'POST', body: { confirmation_id } })).status, 409);
    assert.deepEqual((await api('/api/orders/approvals', { token: web })).body.approvals, []);
    await assert.rejects(tool('place_order', { confirmation_id }), { code: 'WEB_APPROVAL_REQUIRED' });
    await assert.rejects(tool('place_order', { confirmation_id }), { code: 'WEB_APPROVAL_REQUIRED' });
    assert.deepEqual((await api('/api/orders', { token: web })).body.orders, []);
    assert.equal((await api('/api/orders/approvals', { token: web })).body.approvals[0].confirmation_id, confirmation_id);
    assert.equal((await api(path, { token: agent, method: 'POST', body: decision })).status, 403);
    const other = await api('/api/auth/demo', { method: 'POST', body: veg });
    assert.equal((await api(path, { token: other.body.token, method: 'POST', body: decision })).status, 409);
    const approvals = await Promise.all([api(path, { token: web, method: 'POST', body: decision }),
      api(path, { token: web, method: 'POST', body: decision })]);
    assert.equal(approvals[0].body.order.order_id, approvals[1].body.order.order_id);
    const { order } = await tool('place_order', { confirmation_id });
    assert.equal(order.order_id, approvals[0].body.order.order_id);
    assert.equal((await api('/api/orders', { token: web })).body.orders.length, 1);
    assert.equal((await api('/api/auth/assistant-tokens', { token: web, method: 'DELETE' })).status, 204);
    await assert.rejects(tool('view_cart'));
  } finally { await client.close(); }
});

test('external approval rejects stale requests and requires two distinct browser stages above ₹2,000', async () => {
  const demo = await api('/api/auth/demo', { method: 'POST', body: { ...veg, budget: 3000 } });
  const web = demo.body.token;
  const { body: credential } = await api('/api/auth/assistant-tokens', { method: 'POST', token: web });
  const client = await connectMcp(server.url + '/mcp', credential.token);
  const tool = (...args) => callTool(client, ...args);
  const queued = async () => {
    const { confirmation_id } = await tool('preview_order');
    await assert.rejects(tool('place_order', { confirmation_id }), { code: 'WEB_APPROVAL_REQUIRED' });
    return confirmation_id;
  };
  const decide = (confirmation, stage, decision = 'approve') =>
    api('/api/orders/approvals/' + confirmation, { token: web, method: 'POST', body: { stage, decision } });
  try {
    await tool('add_to_cart', { dish_id: 'D0001', quantity: 6 });
    const expired = await queued();
    now += 501;
    assert.equal((await decide(expired, 1)).body.error.code, 'INVALID_CONFIRMATION');
    const edited = await queued();
    await tool('add_to_cart', { dish_id: 'D0001', quantity: 7, mode: 'set' });
    assert.equal((await decide(edited, 1)).body.error.code, 'INVALID_CONFIRMATION');
    const rejected = await queued();
    assert.equal((await decide(rejected, 1, 'decline')).body.declined, true);
    await assert.rejects(tool('place_order', { confirmation_id: rejected }), { code: 'APPROVAL_DECLINED' });
    const current = await queued();
    const acknowledged = await decide(current, 1);
    assert.equal(acknowledged.body.approval.stage, 2);
    assert.equal((await decide(current, 1)).body.error.code, 'APPROVAL_CHANGED');
    assert.deepEqual((await api('/api/orders', { token: web })).body.orders, []);
    await assert.rejects(tool('place_order', { confirmation_id: current }), { code: 'WEB_APPROVAL_REQUIRED' });
    assert.equal((await decide(current, 2)).body.order.cart.total, 2401);
  } finally { await client.close(); }
});

test('Genie preview, natural-language quantity, swap, explicit yes, live tracking', async () => {
  const bearer = await token({ ...veg, budget: 2000 });
  assert.equal((await turn(bearer, 'something nice')).kind, 'clarification');
  const first = await turn(bearer, 'Get me a spicy mysore masala dosa');
  assert.equal(first.kind, 'preview');
  assert.ok(first.stream.includes('search_restaurants'));
  const two = await turn(bearer, 'make it two');
  assert.equal(two.preview.cart.items[0].quantity, 2);
  const swap = await turn(bearer, 'swap the dosa for something less spicy');
  assert.equal(swap.kind, 'preview');
  assert.ok(swap.preview.cart.items[0].spice_level < first.preview.cart.items[0].spice_level);
  assert.equal(swap.preview.cart.items[0].quantity, 2);
  assert.equal((await api('/api/orders', { token: bearer })).body.orders.length, 0);
  const result = await turn(bearer, 'yes');
  assert.equal(result.kind, 'ordered');
  const response = await fetch(server.url + '/api/orders/' + result.order.order_id + '/events', {
    headers: { Authorization: 'Bearer ' + bearer },
  });
  const reader = response.body.getReader();
  const event = new TextDecoder().decode((await reader.read()).value);
  assert.match(event, /event: order[\s\S]+"status":"PLACED"/);
  await reader.cancel();
  assert.equal((await turn(bearer, 'yes')).kind, 'clarification');
});

test('order memory uses the account history and requires a fresh, compatible preview', async () => {
  const profile = { ...veg, allergens: [] };
  const { body: account } = await api('/api/auth/demo', { method: 'POST', body: profile });
  const bearer = account.token;
  async function place(dish) {
    now++;
    assert.equal((await turn(bearer, dish)).kind, 'preview');
    const reply = await turn(bearer, 'yes');
    assert.equal(reply.kind, 'ordered');
    return reply.order;
  }
  const usual = await place('Bhel Puri');
  await place('Bhel Puri');
  const latest = await place('Masala Dosa');
  const cancelled = await place('Lemon Rice');
  assert.equal((await api('/api/orders/' + cancelled.order_id + '/cancel', { method: 'POST', token: bearer })).status, 200);
  assert.equal((await api('/api/chat', { method: 'DELETE', token: bearer })).status, 204);

  const other = await token(profile);
  const empty = await turn(other, 'my usual');
  assert.equal(empty.kind, 'clarification');
  assert.doesNotMatch(empty.stream, /event: tool/);

  const repeated = await turn(bearer, 'reorder my last order');
  assert.equal(repeated.kind, 'preview');
  assert.deepEqual(repeated.preview.cart.items, latest.cart.items);
  const frequent = await turn(bearer, 'my usual');
  assert.equal(frequent.kind, 'preview');
  assert.deepEqual(frequent.preview.cart.items, usual.cart.items);
  assert.equal((await api('/api/orders', { token: bearer })).body.orders.length, 4);

  const warning = await turn(bearer, 'pnuts make me ill');
  assert.equal(warning.kind, 'clarification');
  assert.doesNotMatch((await turn(bearer, 'my usual')).stream, /event: tool/);
  assert.equal((await turn(bearer, 'yes')).kind, 'clarification');
  assert.equal((await api('/api/orders', { token: bearer })).body.orders.length, 4);

  assert.equal((await api('/api/profile', { method: 'PUT', token: bearer, body: { ...profile, allergens: ['peanut'] } })).status, 200);
  const blocked = await turn(bearer, 'my usual');
  assert.equal(blocked.kind, 'refusal');
  assert.match(blocked.text, /peanut/i);
  assert.doesNotMatch(blocked.stream, /"name":"(?:preview_order|place_order)"/);
  assert.deepEqual((await api('/api/cart', { token: bearer })).body.cart.items, []);
});
