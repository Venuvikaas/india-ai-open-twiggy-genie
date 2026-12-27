import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import express from 'express';
import { ZodError } from 'zod';
import * as s from './schemas.mjs';
import { Problem, identity, openStore } from './store.mjs';
import { catalogSize, commerce, cuisineNames } from './commerce.mjs';
import { mcpHandler } from './mcp.mjs';
import { genie } from './genie.mjs';
import { createGeminiInterpreter } from './language-model.mjs';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const audioMime = new Map([['audio/webm', 'audio/webm'], ['audio/ogg', 'audio/ogg'],
  ['audio/mp4', 'audio/m4a'], ['audio/wav', 'audio/wav']]);

export function startServer({
  port = Number(process.env.PORT ?? 3000),
  host = process.env.HOST ?? '0.0.0.0',
  database = process.env.TWIGGY_DB ?? resolve('.var/twiggy.sqlite'),
  now = Date.now,
  confirmationMs = Number(process.env.CONFIRMATION_MS ?? 300_000),
  statusStepMs = Number(process.env.STATUS_STEP_MS ?? 14_000),
  enableEval = process.env.ENABLE_EVAL !== 'false',
  rateLimit = true,
  streamDelay = 12,
  intentModel = createGeminiInterpreter(),
  selectableModel = intentModel ?? createGeminiInterpreter({ key: process.env.TWIGGY_STANDBY_GEMINI_API_KEY ?? '' }),
} = {}) {
  if (!(confirmationMs >= 100 && statusStepMs >= 100)) throw new Error('Invalid confirmation or simulator timing.');
  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
  const store = openStore(database);
  const users = identity(store, now);
  const service = commerce(store, users, { now, confirmationMs, statusStepMs });
  const originConfig = [process.env.PUBLIC_BASE_URL, process.env.RENDER_EXTERNAL_URL, ...(process.env.MCP_ORIGINS ?? '').split(',')]
    .filter(Boolean).map(url => new URL(url.trim()).origin);
  const traffic = new Map();
  const busy = new Set();
  const agent = genie(store, () => localUrl + '/mcp', { now, orders: service.orders });
  let localUrl;

  app.use((request, response, next) => {
    response.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    });
    if (request.path.startsWith('/api') || request.path === '/mcp') response.set('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '32kb' }));

  function throttle(key, max, windowMs = 60_000) {
    if (!rateLimit) return;
    const at = Date.now();
    if (traffic.size >= 1000) {
      for (const [k, record] of traffic) if (record.until <= at) traffic.delete(k);
      if (traffic.size >= 10_000 && !traffic.has(key)) throw new Problem('RATE_LIMIT', 'Please try again in a minute.', 429);
    }
    const record = traffic.get(key);
    if (!record || record.until <= at) {
      traffic.set(key, { hits: 1, until: at + windowMs });
    } else if (++record.hits > max) {
      throw new Problem('RATE_LIMIT', 'Please try again in a minute.', 429);
    }
  }

  const scopedAuth = (...scopes) => (request, _response, next) => {
    request.auth = users.authenticate(request.get('authorization'));
    if (!scopes.includes(request.auth.scope)) {
      throw new Problem('SCOPE_REQUIRED', 'This token does not have access to that action.', 403);
    }
    throttle('api:' + request.auth.userId, 240);
    next();
  };
  const auth = scopedAuth('web', 'eval');
  const webAuth = scopedAuth('web');
  const mcpAuth = scopedAuth('assistant', 'eval', 'genie');
  if (enableEval) {
    app.post('/api/eval/token', (request, response) => {
      throttle('eval:' + request.ip, 100);
      const { token } = users.evalUser(s.profile.parse(request.body));
      response.json({ token });
    });
    app.post('/api/auth/demo', (request, response) => {
      throttle('demo:' + request.ip, 50);
      response.json(users.demoUser(s.profile.parse(request.body)));
    });
  }
  app.post('/api/auth/signup', async (request, response) => {
    throttle('auth:' + request.ip, 12);
    response.status(201).json(await users.signUp(s.signUp.parse(request.body)));
  });
  app.post('/api/auth/login', async (request, response) => {
    throttle('auth:' + request.ip, 12);
    response.json(await users.login(s.credentials.parse(request.body)));
  });
  app.post('/api/auth/logout', auth, (request, response) => {
    users.logout(request.auth.token);
    response.status(204).end();
  });
  app.post('/api/auth/assistant-tokens', webAuth, (request, response) => {
    throttle('assistant-token:' + request.auth.userId, 10);
    response.status(201).json(users.assistantSession(request.auth.userId));
  });
  app.delete('/api/auth/assistant-tokens', webAuth, (request, response) => {
    users.revokeAssistants(request.auth.userId);
    response.status(204).end();
  });

  app.get('/api/health', (_request, response) => response.json({ status: 'ok', catalog: catalogSize }));
  app.get('/api/catalog', (_request, response) => response.json({
    cities: Object.keys(s.cities), cuisines: cuisineNames, eval_enabled: enableEval,
    interpreter: intentModel?.name ?? 'offline', gemini: selectableModel?.name ?? null,
    voice_transcription: typeof selectableModel?.transcribe === 'function',
  }));
  app.get('/api/profile', auth, (request, response) =>
    response.json({ profile: users.profile(request.auth.userId), scope: request.auth.scope }));
  app.put('/api/profile', webAuth, (request, response) => {
    if (busy.has(request.auth.userId)) throw new Problem('TURN_IN_PROGRESS', 'Wait for the current chat turn to finish.', 409);
    response.json({ profile: users.update(request.auth.userId, s.profile.parse(request.body)) });
  });

  function fromQuery(query) {
    const numeric = new Set(['max_total', 'max_price', 'min_rating', 'max_eta_minutes', 'max_eta',
      'max_delivery_minutes', 'min_spice', 'max_spice', 'limit', 'quantity']);
    return Object.fromEntries(Object.entries(query).map(([key, value]) => {
      if (numeric.has(key)) return [key, Number(value)];
      if (key === 'veg' || key === 'jain_friendly') {
        if (!['true', 'false'].includes(value)) throw new Problem('INVALID_INPUT', key + ' must be true or false.', 400);
        return [key, value === 'true'];
      }
      if (key === 'allergens' || key === 'exclude_allergens') return [key, String(value).split(',')];
      return [key, value];
    }));
  }
  const read = (schema, method) => (request, response) => {
    const input = schema.parse({ ...fromQuery(request.query), ...request.params });
    response.json(service[method](request.auth.userId, input));
  };
  const write = (schema, method, status = 200) => (request, response) => {
    const input = schema.parse({ ...(request.body ?? {}), ...request.params });
    response.status(status).json(service[method](request.auth.userId, input));
  };

  app.get('/api/restaurants', auth, read(s.search, 'search'));
  app.get('/api/restaurants/:restaurant_id/menu', auth, read(s.menu, 'menu'));
  app.get('/api/cart', auth, read(s.empty, 'view'));
  app.post('/api/cart/items', auth, write(s.add, 'add'));
  app.post('/api/orders/preview', auth, write(s.preview, 'preview'));
  app.post('/api/orders', auth, write(s.place, 'place', 201));
  app.get('/api/orders', auth, read(s.empty, 'orders'));
  app.get('/api/orders/approvals', webAuth, read(s.empty, 'approvals'));
  app.post('/api/orders/approvals/:confirmation_id', webAuth, write(s.decideApproval, 'decideApproval'));
  app.get('/api/orders/:order_id', auth, read(s.orderId, 'track'));
  app.post('/api/orders/:order_id/cancel', auth, write(s.orderId, 'cancel'));

  function stream(response) {
    response.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
    response.flushHeaders();
    return (kind, data) => {
      if (!response.destroyed && !response.writableEnded) {
        response.write('event: ' + kind + '\ndata: ' + JSON.stringify(data) + '\n\n');
      }
    };
  }

  app.get('/api/orders/:order_id/events', auth, (request, response) => {
    const input = s.orderId.parse(request.params);
    const userId = request.auth.userId;
    const initial = service.track(userId, input);
    const emit = stream(response);
    let lastStatus;
    const tick = result => {
      if (result.order.status === lastStatus) return;
      lastStatus = result.order.status;
      emit('order', result);
      if (lastStatus === 'DELIVERED' || lastStatus === 'CANCELLED') response.end();
    };
    const timer = setInterval(() => {
      try {
        users.authenticate(request.get('authorization'));
        tick(service.track(userId, input));
      } catch {
        response.end();
      }
    }, Math.min(1000, statusStepMs));
    response.once('close', () => clearInterval(timer));
    tick(initial);
  });

  app.delete('/api/chat', auth, (request, response) => {
    const userId = request.auth.userId;
    if (busy.has(userId)) throw new Problem('TURN_IN_PROGRESS', 'Wait for the current chat turn to finish.', 409);
    store.db.prepare('DELETE FROM conversations WHERE user_id = ?').run(userId);
    response.status(204).end();
  });

  app.post('/api/voice/transcribe', auth, express.raw({ type: 'audio/*', limit: '256kb', inflate: false }), async (request, response) => {
    if (!selectableModel?.transcribe) throw new Problem('VOICE_UNAVAILABLE', 'Voice input is unavailable here. Type your message instead.', 503);
    const mimeType = audioMime.get(request.get('content-type')?.split(';')[0]?.trim().toLowerCase());
    if (!mimeType || !Buffer.isBuffer(request.body) || !request.body.length) {
      throw new Problem('VOICE_INVALID_AUDIO', 'Record a short message in a supported audio format.', 415);
    }
    throttle('gemini:' + request.ip, 30);
    let transcript;
    try { transcript = await selectableModel.transcribe(request.body, mimeType); }
    catch { throw new Problem('VOICE_TRANSCRIPTION_FAILED', 'I couldn’t transcribe that recording. Try again or type your message.', 502); }
    if (!transcript) throw new Problem('VOICE_NO_SPEECH', 'I couldn’t hear any speech. Try again or type your message.');
    response.json({ transcript });
  });

  app.post('/api/chat', auth, async (request, response) => {
    const { message, interpreter } = s.chat.parse(request.body);
    const model = interpreter === 'gemini' ? selectableModel : interpreter === 'offline' ? null : intentModel;
    if (interpreter === 'gemini' && !model) throw new Problem('MODEL_UNAVAILABLE', 'Gemini is unavailable here. Select Offline to continue.', 503);
    const userId = request.auth.userId;
    if (busy.has(userId)) throw new Problem('TURN_IN_PROGRESS', 'Wait for the current chat turn to finish.', 409);
    throttle('chat:' + userId, 25);
    if (model) throttle('gemini:' + request.ip, 30);
    busy.add(userId);
    const emit = stream(response);
    let genieToken;
    try {
      genieToken = users.genieSession(userId).token;
      const result = await agent({ userId, token: genieToken, profileAllergens: users.profile(userId).allergens }, message, emit, model);
      const pieces = result.text.match(/(?:\S+\s*){1,5}/g) ?? [];
      for (const piece of pieces) {
        if (response.destroyed) break;
        emit('delta', { text: piece });
        if (streamDelay) await pause(streamDelay);
      }
      emit('reply', result);
    } catch (error) {
      console.error('Genie turn failed', error);
      emit('failure', { message: 'Genie couldn’t complete this turn. View your cart or orders before retrying.' });
    } finally {
      if (genieToken) users.logout(genieToken);
      busy.delete(userId);
      response.end();
    }
  });

  app.all('/mcp', mcpAuth, (request, response) =>
    mcpHandler(service, [...originConfig, localUrl, localUrl.replace('127.0.0.1', 'localhost')])(request, response));
  app.use(express.static(publicDir, { maxAge: 0 }));
  app.use((_request, response) => response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found.' } }));
  app.use((error, _request, response, next) => {
    if (response.headersSent) return next(error);
    if (error instanceof ZodError) {
      return response.status(400).json({ error: { code: 'INVALID_INPUT',
        message: error.issues.map(issue => (issue.path.join('.') || 'input') + ' · ' + issue.message).join(', ') } });
    }
    if (error instanceof Problem) {
      if (error.status === 401) response.set('WWW-Authenticate', 'Bearer realm="Twiggy"');
      return response.status(error.status).json({ error: { code: error.code, message: error.message, details: error.details } });
    }
    if (error.type === 'entity.parse.failed' || error.type === 'entity.too.large') {
      return response.status(error.status).json({ error: { code: 'INVALID_JSON', message: 'Check the request body.' } });
    }
    console.error(error);
    response.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Twiggy couldn’t complete this request.' } });
  });

  return new Promise((ready, reject) => {
    const server = app.listen(port, host);
    server.once('error', error => { store.close(); reject(error); });
    server.once('listening', () => {
      localUrl = 'http://127.0.0.1:' + server.address().port;
      ready({
        url: localUrl,
        close: () => new Promise(resolveClose => {
          server.close(() => { store.close(); resolveClose(); });
          server.closeAllConnections();
        }),
      });
    });
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const server = await startServer();
  console.log('Twiggy Genie listening at ' + server.url + ' (MCP at /mcp)');
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void server.close(); });
}
