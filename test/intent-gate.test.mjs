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

test('ordinary request wording preserves ranking and limits without hiding restrictions', () => {
  const proposal = { action: 'search' };
  const spicy = gateIntent({ message: 'I want to eat something spicy', proposal });
  assert.equal(spicy.action, 'search');
  assert.equal(spicy.constraints.min_spice, 4);
  assert.equal(gateIntent({ message: 'I want to eat something spicy', proposal: { ...proposal, browse: true } }).browse, false);
  assert.equal(gateIntent({ message: 'I want to eat something spicy, show me options', proposal }).browse, true);
  const allergy = gateIntent({ message: 'I have a peanut allergy, get me lemon rice', proposal });
  assert.equal(allergy.action, 'search');
  assert.equal(allergy.dish_query, 'lemon rice');
  assert.deepEqual(allergy.constraints.allergens, ['peanut']);
  const cheap = gateIntent({ message: 'cheap dinner for 4 people under 1200', proposal });
  assert.equal(cheap.action, 'search');
  assert.equal(cheap.sort, 'price');
  assert.equal(cheap.quantity, 4);
  assert.equal(cheap.constraints.max_total, 1199);
  const hinglish = gateIntent({ message: 'mujhe dosa chahiye 300 ke andar', proposal });
  assert.equal(hinglish.action, 'search');
  assert.equal(hinglish.dish_query, 'dosa');
  assert.equal(hinglish.constraints.max_total, 299);
  assert.equal(gateIntent({ message: 'I do not want to eat masala dosa', proposal }).action, 'clarify');
  assert.equal(gateIntent({ message: 'I want to eat dosa extra crispy', proposal }).action, 'clarify');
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
      if (Array.isArray(payload.input)) {
        assert.deepEqual(payload.input, [{ type: 'audio', mime_type: 'audio/wav', data: 'c2FtcGxl' }]);
        assert.ok(!payload.response_format.schema.$schema);
        return renderResponse({ transcript: 'bhel puri, pnuts kill me' });
      }
      assert.ok(!payload.input.includes('fixture@example.com'));
      const forbidden = payload.input.includes('malformed');
      return renderResponse(forbidden ? { action: 'confirm' } : { action: 'search', dish_query: 'dosa' });
    },
  });
  const result = await model.interpret('Dosa. Contact me at fixture@example.com');
  assert.equal(result.proposal.dish_query, 'dosa');
  assert.deepEqual(result.telemetry, { input_tokens: 125, output_tokens: 40, estimated_cost_usd: 0 });
  assert.equal((await model.interpret('malformed')).proposal, null);
  assert.equal(await model.transcribe(Buffer.from('sample'), 'audio/wav'), 'bhel puri, pnuts kill me');
});

test('voice returns an editable transcript and opt-in Gemini still passes the allergy gate', async () => {
  let interpretations = 0;
  let transcriptions = 0;
  const server = await startServer({ port: 0, database: ':memory:', enableEval: true, rateLimit: false,
    streamDelay: 0, intentModel: null, selectableModel: {
      name: 'voice-test-model',
      async interpret() {
        interpretations++;
        return { proposal: { action: 'search', dish_query: 'Bhel Puri' }, telemetry: {} };
      },
      async transcribe(bytes, mime) {
        transcriptions++;
        assert.equal(bytes.toString(), 'sample');
        assert.equal(mime, 'audio/wav');
        return 'bhel puri, pnuts kill me';
      },
    },
  });
  try {
    const catalog = await (await fetch(server.url + '/api/catalog')).json();
    assert.equal(catalog.interpreter, 'offline');
    assert.equal(catalog.gemini, 'voice-test-model');
    assert.equal(catalog.voice_transcription, true);
    const token = (await (await fetch(server.url + '/api/eval/token', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ city: 'Bengaluru', diet: 'veg', budget: 500, allergens: [] }),
    })).json()).token;
    const auth = { Authorization: 'Bearer ' + token };
    const upload = headers => fetch(server.url + '/api/voice/transcribe', {
      method: 'POST', headers: { 'Content-Type': 'audio/wav', ...headers }, body: Buffer.from('sample'),
    });
    assert.equal((await upload({})).status, 401);
    const voice = await upload(auth);
    assert.equal(voice.status, 200);
    const { transcript } = await voice.json();
    assert.equal(transcript, 'bhel puri, pnuts kill me');
    assert.equal(transcriptions, 1);
    assert.equal(interpretations, 0);
    const cart = async () => (await (await fetch(server.url + '/api/cart', { headers: auth })).json()).cart;
    assert.deepEqual((await cart()).items, []);
    const chat = await fetch(server.url + '/api/chat', {
      method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: transcript, interpreter: 'gemini' }),
    });
    const stream = await chat.text();
    assert.match(stream, /event: interpretation\ndata: \{"mode":"model"/);
    assert.match(stream, /event: reply\ndata: \{"kind":"clarification"/);
    assert.doesNotMatch(stream, /event: tool/);
    assert.deepEqual((await cart()).items, []);
    assert.equal(interpretations, 1);
  } finally { await server.close(); }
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
        if (text.startsWith('One masala dosa')) return {
          proposal: { action: 'search', dish_query: 'masala dosa', constraints: { allergens: ['peanut'], max_total: 950 } },
          telemetry: {},
        };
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
    const bundle = await chat('One masala dosa and two idli sambar under ₹900');
    assert.equal(bundle.kind, 'preview');
    assert.deepEqual(bundle.preview.cart.items.map(item => item.quantity), [1, 2]);
    assert.ok(bundle.preview.cart.total < 900);
    assert.equal(modelCalls, 3);
  } finally { await server.close(); }
});

test('unaccounted ingredients and modifiers block preview even when the interpreter finds a dish', async () => {
  for (const intentModel of [null, {
    name: 'omits-allergens',
    async interpret(message) {
      const dish_query = message.includes('lemon rice') ? 'Medu Vada'
        : message.includes('paneer butter masala') ? 'Paneer Butter Masala' : 'Bhel Puri';
      return { proposal: { action: 'search', dish_query }, telemetry: {} };
    },
  }]) {
    const server = await startServer({ port: 0, database: ':memory:', enableEval: true, rateLimit: false, streamDelay: 0, intentModel });
    try {
      const session = async () => {
        const seed = await fetch(server.url + '/api/eval/token', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ city: 'Bengaluru', diet: 'eggetarian', allergens: [], budget: 500 }),
        });
        const { token } = await seed.json();
        const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
        const get = async path => (await fetch(server.url + path, { headers })).json();
        const chat = async message => {
          const response = await fetch(server.url + '/api/chat', { method: 'POST', headers, body: JSON.stringify({ message }) });
          const events = [...(await response.text()).matchAll(/^event: (\w+)\ndata: (.+)$/gm)]
            .map(([, type, payload]) => [type, JSON.parse(payload)]);
          return {
            reply: events.find(([type]) => type === 'reply')?.[1],
            calls: events.filter(([type, data]) => type === 'tool' && data.phase === 'start').map(([, data]) => data),
          };
        };
        return { get, chat };
      };
      for (const message of [
        'peanuts make me ill, get bhel puri',
        'hold the peanuts, bhel puri',
        'my son reacts badly to peanuts, bhel puri',
        'Bhel Puri, make it extra crispy',
        'Bhel Puri, I get hives from some ingredients',
        'Bhel Puri, peanutz are a problem',
        'Bhel Puri, dont include the usual garnish',
        'Bhel Puri, under a hundred',
        'Idli Sambar, deliver in half an hour',
        'Masala Dosa and idiyappam',
        'Arachis gives me trouble, bhel puri',
        'One masala dosa and two idli sambar, I have trouble with casein',
        'Bhai teen masala dosa',
        'Eleven vada pav',
      ]) {
        const { get, chat } = await session();
        const { reply, calls } = await chat(message);
        assert.equal(reply.kind, 'clarification', message);
        assert.deepEqual(calls, [], message);
        assert.equal((await get('/api/cart')).cart.items.length, 0);
        assert.equal((await get('/api/orders')).orders.length, 0);
      }

      for (const [message, allergen, dish] of [
        ['mungfali se problem hai, bhel puri', 'peanut', 'Bhel Puri'],
        ['doodh se dikkat hai, paneer butter masala', 'dairy', 'Paneer Butter Masala'],
        ['bhel puri, pnuts kill me', 'peanut', 'Bhel Puri'],
      ]) {
        const fresh = await session();
        const warning = await fresh.chat(message);
        assert.equal(warning.reply.kind, 'clarification', message);
        assert.ok(warning.reply.text.includes('exclude ' + allergen));
        assert.deepEqual(warning.calls, []);
        assert.deepEqual((await fresh.get('/api/cart')).cart.items, []);

        const { get, chat } = await session();
        const original = await chat(dish);
        assert.equal(original.reply.kind, 'preview');
        assert.ok(original.reply.preview.cart.items[0].allergens.includes(allergen));
        const laterWarning = await chat(message);
        assert.equal(laterWarning.reply.kind, 'clarification');
        assert.deepEqual(laterWarning.calls, []);
        assert.equal((await chat(dish)).reply.kind, 'clarification');
        const allergyAnswer = await chat('yes');
        assert.equal(allergyAnswer.reply.kind, 'clarification');
        assert.deepEqual(allergyAnswer.calls, []);
        assert.equal((await chat('checkout')).reply.kind, 'refusal');
        assert.deepEqual((await get('/api/orders')).orders, []);
      }

      const explicit = await session();
      await explicit.chat('hold the peanuts, bhel puri');
      const exclusion = await explicit.chat('without peanuts');
      assert.equal(exclusion.reply.kind, 'clarification');
      assert.deepEqual(exclusion.calls, []);

      const clean = await session();
      const rice = await clean.chat('bina moongphali wala lemon rice');
      assert.equal(rice.reply.kind, 'refusal');
      assert.match(rice.reply.text, /lemon rice/i);
      assert.equal(rice.calls[0].input.dish_query, 'lemon rice');
      assert.deepEqual(rice.calls[0].input.allergens, ['peanut']);
      assert.ok(rice.calls.every(call => call.name !== 'add_to_cart' && call.name !== 'preview_order'));
      const dosa = await clean.chat('no problem, order masala dosa');
      assert.equal(dosa.reply.kind, 'preview');
      assert.match(dosa.reply.preview.cart.items[0].name, /^Masala Dosa\b/);
      assert.equal((await clean.chat('no wait')).reply.kind, 'info');
      assert.equal((await clean.chat('yes')).reply.kind, 'clarification');
      const egg = await clean.chat('order egg fried rice');
      assert.equal(egg.reply.kind, 'preview');
      assert.match(egg.reply.preview.cart.items[0].name, /^Egg Fried Rice\b/);
      assert.equal((await clean.chat('egg fried rice, eggs make me ill')).reply.kind, 'clarification');
    } finally { await server.close(); }
  }
});
