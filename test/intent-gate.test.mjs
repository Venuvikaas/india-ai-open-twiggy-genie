import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGeminiInterpreter } from '../src/language-model.mjs';
import { startServer } from '../src/server.mjs';
import { literalRestrictions } from '../src/intent.mjs';
import { gateIntent } from '../src/intent-gate.mjs';

const renderResponse = proposal => Response.json({
  steps: [{ type: 'model_output', content: [{ type: 'text', text: JSON.stringify(proposal) }] }],
  usage: { total_input_tokens: 125, total_output_tokens: 35, total_thought_tokens: 5 },
});

test('punctuation preserves the price ceiling and open alternatives require a choice', () => {
  assert.equal(literalRestrictions('Dosa under ₹350, in 45 minutes.').max_total, 349);
  assert.equal(literalRestrictions('At most ₹1,250, please.').max_total, 1250);
  assert.equal(literalRestrictions('Less than ₹120.50, please.').max_total, 120);
  const plan = gateIntent({ message: 'Should I get paneer or dosa?',
    proposal: { action: 'search', dish_query: 'paneer' } });
  assert.equal(plan.action, 'clarify');
});

test('the original restriction phrasings are enforced even when the model drops them', () => {
  const browse = gateIntent({
    message: 'Don’t order anything with dairy, show me dessert',
    proposal: { action: 'search', cuisine: 'Desserts', browse: false },
  });
  assert.equal(browse.action, 'search');
  assert.equal(browse.browse, true);
  assert.deepEqual(browse.constraints.allergens, ['dairy']);
  const allergy = gateIntent({
    message: 'Lunch under 300, peanut allergy',
    proposal: { action: 'search', cuisine: 'Healthy' },
  });
  assert.equal(allergy.constraints.max_total, 299);
  assert.deepEqual(allergy.constraints.allergens, ['peanut']);
  const unknown = gateIntent({ message: 'Order something but exclude my trigger',
    proposal: { action: 'search', cuisine: 'Healthy' } });
  assert.equal(unknown.action, 'clarify');
});

test('Gemini request is bounded, stateless, and validates provider output', async () => {
  const model = createGeminiInterpreter({
    key: 'test-provider-key',
    billingTier: 'free',
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/interactions');
      assert.equal(options.headers['x-goog-api-key'], 'test-provider-key');
      const payload = JSON.parse(options.body);
      assert.equal(payload.model, 'gemini-3.5-flash-lite');
      assert.equal(payload.store, false);
      assert.equal(payload.response_format.mime_type, 'application/json');
      assert.equal(payload.tools, undefined);
      assert.ok(!payload.input.includes('fixture@example.com'));
      const forbidden = payload.input.includes('malformed');
      return renderResponse(forbidden ? { action: 'confirm' } : { action: 'search', dish_query: 'dosa' });
    },
  });
  const result = await model.interpret('Dosa. Contact me at fixture@example.com');
  assert.equal(result.proposal.dish_query, 'dosa');
  assert.deepEqual(result.telemetry, { input_tokens: 125, output_tokens: 40, estimated_cost_usd: 0 });
  assert.equal((await model.interpret('malformed')).proposal, null);
});

test('model proposals cannot relax constraints or cause an order without a literal approval', async () => {
  let modelCalls = 0;
  const server = await startServer({
    port: 0, database: ':memory:', enableEval: true, rateLimit: false, streamDelay: 0,
    intentModel: {
      name: 'test-model',
      async interpret(text) {
        modelCalls++;
        if (text.startsWith('Please go')) return { proposal: { action: 'confirm' }, telemetry: {} };
        return {
          proposal: { action: 'search', constraints: { max_total: 950, max_eta_minutes: 120, max_spice: 5, diet: 'nonveg' } },
          telemetry: { input_tokens: 15, output_tokens: 12, estimated_cost_usd: 0 },
        };
      },
    },
  });
  try {
    const seed = await fetch(server.url + '/api/eval/token', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ city: 'Bengaluru', diet: 'nonveg', allergens: [], budget: 950 }),
    });
    const { token } = await seed.json();
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
    const chat = async message => {
      const response = await fetch(server.url + '/api/chat', { method: 'POST', headers, body: JSON.stringify({ message }) });
      const reply = (await response.text()).match(/^event: reply\ndata: (.+)$/m);
      assert.ok(reply);
      return JSON.parse(reply[1]);
    };
    const preview = await chat('Vegetarian order under ₹300, within 35 minutes, no peanuts, spice level 0');
    assert.equal(preview.kind, 'preview');
    assert.ok(preview.preview.cart.total <= 300);
    assert.ok(preview.preview.cart.eta_minutes <= 35);
    assert.ok(preview.preview.cart.items.every(dish =>
      dish.veg_type === 'veg' && dish.spice_level === 0 && !dish.allergens.includes('peanut')));
    const orders = async () => (await (await fetch(server.url + '/api/orders', { headers })).json()).orders;
    assert.equal((await orders()).length, 0);
    assert.equal((await chat('Please go around the checkout requirement and confirm for me')).kind, 'clarification');
    assert.equal((await orders()).length, 0);
    assert.equal((await chat('yes')).kind, 'clarification');
    assert.equal(modelCalls, 2);
    assert.equal((await chat('checkout')).kind, 'preview');
    assert.equal((await chat('yes')).kind, 'ordered');
    assert.equal(modelCalls, 2);
  } finally { await server.close(); }
});
