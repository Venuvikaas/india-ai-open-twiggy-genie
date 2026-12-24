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
    statusStepMs: step, rateLimit: false, streamDelay: 0, enableEval: true,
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
