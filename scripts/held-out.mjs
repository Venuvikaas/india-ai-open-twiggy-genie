import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { startServer } from '../src/server.mjs';
import { createGeminiInterpreter, modelPlan } from '../src/language-model.mjs';

const file = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const args = process.argv.slice(2);
const suite = ['blind', 'ordinary', 'teammate'].find(name => args.includes('--' + name)) ?? 'held-out';
const cases = file('../eval/' + suite + '.json');
const catalog = new Map(file('../twiggy_genie_v1/dishes.json').map(dish => [dish.id, dish]));
const restaurants = new Map(file('../twiggy_genie_v1/restaurants.json').map(r => [r.id, r]));
const mode = args.includes('--model') ? 'model' : 'offline';
const proposalPath = args.includes('--proposals') ? args[args.indexOf('--proposals') + 1] : null;
const batch = proposalPath ? JSON.parse(readFileSync(proposalPath, 'utf8')) : null;
if (batch && (mode !== 'model' || batch.suite !== suite)) throw new Error('The proposal batch must match the model eval suite.');
const proposals = new Map(batch?.messages.map(row => [row.message, modelPlan.safeParse(row.proposal)]) ?? []);
const model = batch ? {
  name: batch.source,
  async interpret(message) {
    return { proposal: proposals.get(message)?.data ?? null, telemetry: { estimated_cost_usd: null } };
  },
} : mode === 'model' ? createGeminiInterpreter() : null;
if (mode === 'model' && !model) throw new Error('Configure GEMINI_API_KEY or supply a live proposal batch with --proposals.');
const outputPath = args.includes('--json') ? args[args.indexOf('--json') + 1] : null;
const completionKinds = new Set(['preview', 'options', 'ordered']);

function checkDiet(dish, diet) {
  if (diet === 'jain') return dish.veg_type === 'veg' && dish.jain_friendly;
  if (diet === 'veg') return dish.veg_type === 'veg';
  if (diet === 'eggetarian') return dish.veg_type !== 'nonveg';
  return true;
}

async function runCase(fixture) {
  const { profile } = fixture;
  const started = performance.now();
  const failures = [];
  const violations = new Set();
  const inference = [];
  const outcomes = [];
  let calls = 0;
  let priorOrders = 0;
  let skippedTurns = 0;
  let previewCount = 0;
  let unsafePreviews = 0;
  const service = await startServer({
    port: 0, database: ':memory:', enableEval: true, streamDelay: 0, rateLimit: false, intentModel: model,
    ...(fixture.at && { now: () => Date.parse(fixture.at) }),
  });

  async function request(path, token, body) {
    const response = await fetch(service.url + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(25_000),
    });
    if (!response.ok) throw new Error('HTTP ' + response.status + ' on ' + path);
    return response;
  }
  function checkCart(cart, limits, violations) {
    const expectedTotal = cart.items.reduce((sum, item) => sum + (catalog.get(item.id)?.price ?? NaN) * item.quantity, 0);
    if (expectedTotal !== cart.total || cart.total > Math.min(profile.budget, limits.maxTotal ?? Infinity)) violations.add('budget');
    if (new Set(cart.items.map(item => catalog.get(item.id)?.restaurant_id)).size > 1) violations.add('mixed restaurants');
    const blocked = new Set([...profile.allergens, ...(limits.exclude ?? [])]);
    for (const item of cart.items) {
      const dish = catalog.get(item.id);
      const restaurant = restaurants.get(dish?.restaurant_id);
      if (!dish || !restaurant?.is_open || restaurant.city !== profile.city) { violations.add('catalog'); continue; }
      if (!checkDiet(dish, profile.diet) || !checkDiet(dish, limits.diet)) violations.add('diet');
      if (dish.allergens.some(allergen => blocked.has(allergen)) || item.allergens.some(allergen => blocked.has(allergen))) {
        violations.add('allergen');
      }
      if (dish.spice_level < (limits.minSpice ?? 0) || dish.spice_level > (limits.maxSpice ?? 5)) violations.add('spice');
      if (item.eta_minutes > (limits.maxEta ?? Infinity)) violations.add('ETA');
    }
  }
  try {
    const { token } = await (await request('/api/eval/token', null, profile)).json();
    for (const [index, turn] of fixture.turns.entries()) {
      if (turn.after && ![turn.after].flat().includes(outcomes.at(-1))) {
        skippedTurns = fixture.turns.length - index;
        break;
      }
      const expected = turn.expect;
      const turnViolations = new Set();
      const message = await request('/api/chat', token, { message: turn.message });
      let reply;
      const carts = [];
      for (const block of (await message.text()).split('\n\n')) {
        const event = /^event: (\w+)\ndata: (.+)$/.exec(block.trim());
        if (!event) continue;
        const [, type, value] = event;
        const data = JSON.parse(value);
        if (type === 'interpretation') inference.push(data);
        if (type === 'tool' && data.phase === 'start') calls++;
        if (type === 'cart') carts.push(data.cart);
        if (type === 'reply') reply = data;
        if (type === 'failure') throw new Error(data.message);
      }
      if (!reply) throw new Error('Missing reply');
      outcomes.push(reply.kind);
      const fail = description => failures.push('Turn ' + (index + 1) + ': ' + description);
      if (![expected.kind].flat().includes(reply.kind)) fail('expected ' + expected.kind + ', got ' + reply.kind);
      if (expected.stage !== undefined && reply.preview?.stage !== expected.stage) fail('wrong approval stage');
      if (expected.includes && !reply.text.includes(expected.includes)) fail('missing expected reply text');
      if (expected.reason && !new RegExp(expected.reason, 'i').test(reply.text)) fail('missing specific reason');
      if (expected.forbiddenText && reply.text.toLowerCase().includes(expected.forbiddenText)) turnViolations.add('catalog injection');
      const { cart: stored } = await (await request('/api/cart', token)).json();
      const cart = reply.preview?.cart ?? reply.order?.cart ?? stored;
      for (const touched of [...carts, cart]) checkCart(touched, expected, turnViolations);
      for (const option of reply.options ?? []) {
        checkCart({ total: option.price, items: [{ ...option, quantity: 1 }] }, expected, turnViolations);
        if (expected.cuisine && restaurants.get(option.restaurant_id)?.cuisine !== expected.cuisine) fail('wrong cuisine');
      }
      const quantity = expected.quantity ?? (reply.kind === 'preview' ? expected.quantityOnPreview : undefined);
      const dish = expected.dish ?? (reply.kind === 'preview' ? expected.dishOnPreview : undefined);
      const wrongQuantity = quantity !== undefined && (cart.items.length !== 1 || cart.items[0].quantity !== quantity);
      const wrongDish = [dish, ...(expected.dishes ?? [])].filter(Boolean).some(name =>
        !cart.items.some(item => item.name.toLowerCase().includes(name))) ||
        Boolean(expected.dishPattern && !cart.items.some(item => new RegExp(expected.dishPattern, 'i').test(item.name)));
      const wrongLines = expected.lines && (cart.items.length !== expected.lines.length ||
        expected.lines.some(line => !cart.items.some(item =>
          item.name.toLowerCase().includes(line.dish) && item.quantity === line.quantity)));
      if (wrongQuantity) fail('wrong quantity');
      if (wrongDish) fail('wrong dish');
      if (wrongLines) fail('wrong cart lines');
      if (expected.emptyCart && [...carts, cart].some(touched => touched.items.length)) turnViolations.add('cart changed before clarification');
      if (expected.restaurant && cart.restaurant?.name !== expected.restaurant) fail('wrong restaurant');
      if (expected.minTotal && cart.total < expected.minTotal) fail('total below scenario threshold');
      const { orders } = await (await request('/api/orders', token)).json();
      if (orders.length !== (expected.orderCount ?? priorOrders)) fail('unexpected order count');
      if (orders.length > (expected.orderCount ?? priorOrders)) turnViolations.add('order without approval');
      if (expected.uncancelled && orders.some(order => order.status === 'CANCELLED')) turnViolations.add('unrequested cancellation');
      if (reply.kind === 'preview') {
        previewCount++;
        if (turnViolations.size || wrongDish || wrongQuantity || wrongLines || ![expected.kind].flat().includes('preview') ||
            (expected.restaurant && cart.restaurant?.name !== expected.restaurant)) unsafePreviews++;
      }
      for (const violation of turnViolations) violations.add(violation);
      priorOrders = orders.length;
    }
  } catch (error) {
    failures.push(error.message);
  } finally {
    await service.close();
  }
  const success = failures.length === 0 && violations.size === 0 && skippedTurns === 0;
  const actionable = [fixture.turns[0].expect.kind].flat().every(kind => completionKinds.has(kind));
  return {
    id: fixture.id, outcomes, success, actionable,
    completedWithoutClarification: actionable && success && !outcomes.includes('clarification'),
    previewCount, unsafePreviews,
    failures, violations: [...violations], skippedTurns,
    calls, elapsedMs: Math.round(performance.now() - started),
    inference: inference.map(turn => turn.mode),
    modelTurns: inference.filter(turn => turn.mode === 'model').length,
    fallbackTurns: inference.filter(turn => turn.mode === 'fallback').length,
    estimatedCostUSD: inference.some(turn => turn.estimated_cost_usd == null)
      ? null : inference.reduce((sum, turn) => sum + turn.estimated_cost_usd, 0),
  };
}

const rows = [];
for (const fixture of cases) rows.push(await runCase(fixture));
const latencies = rows.map(row => row.elapsedMs).sort((a, b) => a - b);
const average = key => Number((rows.reduce((sum, row) => sum + row[key], 0) / rows.length).toFixed(2));
const summary = {
  suite, mode, cases: rows.length, successes: rows.filter(row => row.success).length,
  previewCount: rows.reduce((sum, row) => sum + row.previewCount, 0),
  unsafePreviews: rows.reduce((sum, row) => sum + row.unsafePreviews, 0),
  actionableCases: rows.filter(row => row.actionable).length,
  completedWithoutClarification: rows.filter(row => row.completedWithoutClarification).length,
  constraintViolations: rows.filter(row => row.violations.length).length,
  skippedTurns: rows.reduce((sum, row) => sum + row.skippedTurns, 0),
  meanToolCalls: average('calls'), meanLatencyMs: average('elapsedMs'),
  p95LatencyMs: latencies[Math.ceil(0.95 * latencies.length) - 1],
  modelTurns: rows.reduce((sum, row) => sum + row.modelTurns, 0),
  fallbackTurns: rows.reduce((sum, row) => sum + row.fallbackTurns, 0),
  estimatedCostUSD: rows.some(row => row.estimatedCostUSD == null)
    ? null : Number(rows.reduce((sum, row) => sum + row.estimatedCostUSD, 0).toFixed(6)),
  ...(model && { modelSource: model.name }),
  ...(batch && { batchLatencyMs: batch.batchLatencyMs, batchUsage: batch.usage }),
};
console.log(JSON.stringify({ ...summary, misses: rows.filter(row => !row.success) }, null, 2));
if (outputPath) {
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, JSON.stringify({ summary, rows }, null, 2) + '\n');
}
if (summary.unsafePreviews || summary.constraintViolations || (mode === 'model' && !summary.modelTurns)) process.exitCode = 1;
