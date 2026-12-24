import { randomBytes, randomUUID, createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { allergenList, cities } from './schemas.mjs';

const derive = promisify(scrypt);
const digest = token => createHash('sha256').update(token).digest('hex');
const day = 24 * 60 * 60 * 1000;

export class Problem extends Error {
  constructor(code, message, status = 422, details) {
    super(message);
    Object.assign(this, { code, status, details });
  }
}

export function openStore(filename) {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000');
  db.exec(String.raw`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, email TEXT UNIQUE, password TEXT, profile TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      digest TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL,
      scope TEXT NOT NULL CHECK (scope IN ('web', 'assistant', 'eval', 'genie'))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
    CREATE TABLE IF NOT EXISTS carts (
      user_id TEXT PRIMARY KEY REFERENCES users(id), revision INTEGER NOT NULL DEFAULT 0,
      items TEXT NOT NULL DEFAULT '[]', constraints TEXT NOT NULL DEFAULT '{}'
    ) STRICT;
    CREATE TABLE IF NOT EXISTS confirmations (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), revision INTEGER NOT NULL,
      expires INTEGER NOT NULL, stage INTEGER NOT NULL, acknowledged INTEGER NOT NULL DEFAULT 0,
      used INTEGER NOT NULL DEFAULT 0, channel TEXT NOT NULL DEFAULT 'direct',
      approval_state TEXT, order_id TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS confirmations_user ON confirmations(user_id);
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), placed INTEGER NOT NULL,
      cancelled INTEGER, snapshot TEXT NOT NULL, address TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS orders_user ON orders(user_id, placed DESC);
    CREATE TABLE IF NOT EXISTS conversations (
      user_id TEXT PRIMARY KEY REFERENCES users(id), state TEXT NOT NULL
    ) STRICT;
  `);
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare('PRAGMA table_info(sessions)').all().some(column => column.name === 'scope')) {
      db.exec("ALTER TABLE sessions ADD COLUMN scope TEXT NOT NULL DEFAULT 'eval' CHECK (scope IN ('web', 'assistant', 'eval', 'genie'))");
      // Account credentials issued before scopes may already have been shared with assistants.
      db.exec('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email IS NOT NULL)');
    }
    if (!db.prepare('PRAGMA table_info(confirmations)').all().some(column => column.name === 'channel')) {
      db.exec("ALTER TABLE confirmations ADD COLUMN channel TEXT NOT NULL DEFAULT 'direct'");
      db.exec('ALTER TABLE confirmations ADD COLUMN approval_state TEXT');
      db.exec('ALTER TABLE confirmations ADD COLUMN order_id TEXT');
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }
  return {
    db,
    transaction(work) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = work();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close() { db.close(); },
  };
}

export function identity(store, now) {
  const { db } = store;
  function normalize(input) {
    const [lat, lng] = cities[input.city];
    return {
      ...input, allergens: allergenList(input.allergens), lat: input.lat ?? lat, lng: input.lng ?? lng,
      coordinate_source: input.lat === undefined ? 'city_center' : 'address',
    };
  }
  function session(id, scope, durationMs) {
    const token = randomBytes(32).toString('base64url');
    const at = now();
    const expires = at + durationMs;
    db.prepare('DELETE FROM sessions WHERE expires <= ?').run(at);
    db.prepare('INSERT INTO sessions (digest, user_id, expires, scope) VALUES (?, ?, ?, ?)')
      .run(digest(token), id, expires, scope);
    return { token, expires_at: new Date(expires).toISOString(), scope };
  }
  function create(input, scope, email = null, password = null) {
    const id = randomUUID();
    const profile = normalize(input);
    return store.transaction(() => {
      db.prepare('INSERT INTO users VALUES (?, ?, ?, ?)').run(id, email, password, JSON.stringify(profile));
      db.prepare('INSERT INTO carts (user_id) VALUES (?)').run(id);
      return { ...session(id, scope, email ? 7 * day : day), profile };
    });
  }
  return {
    evalUser(input) { return create(input, 'eval'); },
    demoUser(input) { return create(input, 'web'); },
    assistantSession(id) { return session(id, 'assistant', 7 * day); },
    genieSession(id) { return session(id, 'genie', 120_000); },
    revokeAssistants(id) {
      db.prepare("DELETE FROM sessions WHERE user_id = ? AND scope = 'assistant'").run(id);
    },
    async signUp({ email, password, profile }) {
      const salt = randomBytes(16).toString('hex');
      const key = await derive(password, salt, 64);
      if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
        throw new Problem('EMAIL_IN_USE', 'An account already uses this email.', 409);
      }
      return create(profile, 'web', email, salt + ':' + key.toString('hex'));
    },
    async login({ email, password }) {
      const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
      const [salt, hash] = user?.password.split(':') ?? ['unknown-account', '00'.repeat(64)];
      const key = await derive(password, salt, 64);
      if (!timingSafeEqual(key, Buffer.from(hash, 'hex')) || !user) {
        throw new Problem('BAD_LOGIN', 'Check your email and password.', 401);
      }
      return { ...session(user.id, 'web', 7 * day), profile: JSON.parse(user.profile) };
    },
    authenticate(header) {
      const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header ?? '');
      const user = match && db.prepare('SELECT user_id, scope FROM sessions WHERE digest = ? AND expires > ?')
        .get(digest(match[1]), now());
      if (!user) throw new Problem('UNAUTHORIZED', 'A valid Twiggy bearer token is required.', 401);
      return { userId: user.user_id, token: match[1], scope: user.scope };
    },
    logout(token) { db.prepare('DELETE FROM sessions WHERE digest = ?').run(digest(token)); },
    profile(id) { return JSON.parse(db.prepare('SELECT profile FROM users WHERE id = ?').get(id).profile); },
    update(id, input) {
      const profile = normalize(input);
      store.transaction(() => {
        const prior = this.profile(id);
        db.prepare('UPDATE users SET profile = ? WHERE id = ?').run(JSON.stringify(profile), id);
        const changedPolicy = prior.city !== profile.city || prior.diet !== profile.diet || prior.budget !== profile.budget ||
          prior.lat !== profile.lat || prior.lng !== profile.lng || JSON.stringify(prior.allergens) !== JSON.stringify(profile.allergens);
        if (changedPolicy) {
          db.prepare("UPDATE carts SET revision = revision + 1, items = '[]', constraints = '{}' WHERE user_id = ?").run(id);
        } else {
          db.prepare('UPDATE carts SET revision = revision + 1 WHERE user_id = ?').run(id);
        }
        db.prepare('DELETE FROM conversations WHERE user_id = ?').run(id);
      });
      return profile;
    },
  };
}
