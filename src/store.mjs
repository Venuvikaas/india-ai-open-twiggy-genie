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
      digest TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
    CREATE TABLE IF NOT EXISTS carts (
      user_id TEXT PRIMARY KEY REFERENCES users(id), revision INTEGER NOT NULL DEFAULT 0,
      items TEXT NOT NULL DEFAULT '[]', constraints TEXT NOT NULL DEFAULT '{}'
    ) STRICT;
    CREATE TABLE IF NOT EXISTS confirmations (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), revision INTEGER NOT NULL,
      expires INTEGER NOT NULL, stage INTEGER NOT NULL, acknowledged INTEGER NOT NULL DEFAULT 0,
      used INTEGER NOT NULL DEFAULT 0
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
  function session(id, days) {
    const token = randomBytes(32).toString('base64url');
    db.prepare('DELETE FROM sessions WHERE expires <= ?').run(now());
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(digest(token), id, now() + days * day);
    return token;
  }
  function create(input, email = null, password = null) {
    const id = randomUUID();
    const profile = normalize(input);
    return store.transaction(() => {
      db.prepare('INSERT INTO users VALUES (?, ?, ?, ?)').run(id, email, password, JSON.stringify(profile));
      db.prepare('INSERT INTO carts (user_id) VALUES (?)').run(id);
      return { token: session(id, email ? 7 : 1), profile };
    });
  }
  return {
    evalUser: create,
    async signUp({ email, password, profile }) {
      const salt = randomBytes(16).toString('hex');
      const key = await derive(password, salt, 64);
      if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
        throw new Problem('EMAIL_IN_USE', 'An account already uses this email.', 409);
      }
      return create(profile, email, salt + ':' + key.toString('hex'));
    },
    async login({ email, password }) {
      const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
      const [salt, hash] = user?.password.split(':') ?? ['unknown-account', '00'.repeat(64)];
      const key = await derive(password, salt, 64);
      if (!timingSafeEqual(key, Buffer.from(hash, 'hex')) || !user) {
        throw new Problem('BAD_LOGIN', 'Check your email and password.', 401);
      }
      return { token: session(user.id, 7), profile: JSON.parse(user.profile) };
    },
    authenticate(header) {
      const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header ?? '');
      const user = match && db.prepare('SELECT user_id FROM sessions WHERE digest = ? AND expires > ?')
        .get(digest(match[1]), now());
      if (!user) throw new Problem('UNAUTHORIZED', 'A valid Twiggy bearer token is required.', 401);
      return { userId: user.user_id, token: match[1] };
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
