import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const day = 24 * 60 * 60 * 1000;
// Tablets stay paired until an admin unpairs them. Browsers cap cookies near 400 days,
// so the cookie is renewed whenever the tablet checks in (see GET /api/session).
const neverExpires = 253402300799000;
const tabletCookieSeconds = 400 * day / 1000;
const cookie = 'bookers_session';
const admins = ['Victoria', 'Bobby'];
const digest = value => createHash('sha256').update(value).digest('hex');

export function openDatabase(path) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS admins (name TEXT PRIMARY KEY, salt TEXT NOT NULL, password TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS access_codes (hash TEXT PRIMARY KEY, role TEXT NOT NULL, subject TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, role TEXT NOT NULL, subject TEXT NOT NULL, expires INTEGER NOT NULL);
    UPDATE sessions SET expires = ${neverExpires} WHERE role = 'tablet';
  `);
  return db;
}

export function adminInvite(db, name) {
  if (!admins.includes(name)) throw new Error('Choose Victoria or Bobby.');
  if (db.prepare('SELECT 1 FROM admins WHERE name = ?').get(name)) throw new Error(name + ' already has an account.');
  return createCode(db, 'admin', name, day);
}

function createCode(db, role, subject, lifetime) {
  const code = randomBytes(role === 'admin' ? 18 : 6).toString('hex').toUpperCase();
  db.prepare('DELETE FROM access_codes WHERE expires <= ?').run(Date.now());
  db.prepare('INSERT INTO access_codes VALUES (?, ?, ?, ?)').run(digest(code), role, subject, Date.now() + lifetime);
  return code;
}

function transaction(db, run) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function redeem(db, code, role) {
  return db.prepare('DELETE FROM access_codes WHERE hash = ? AND role = ? AND expires > ? RETURNING subject')
    .get(digest(code.trim().toUpperCase()), role, Date.now());
}

export function pairedTablets(db) {
  const rows = db.prepare("SELECT DISTINCT subject FROM sessions WHERE role = 'tablet' AND expires > ?").all(Date.now());
  const paired = new Set(rows.map(row => row.subject));
  return { v: paired.has('v'), c: paired.has('c') };
}

function sessionToken(req) {
  return (req.headers.cookie ?? '').match(/(?:^|;\s*)bookers_session=([a-f0-9]{64})(?:;|$)/)?.[1];
}

function sessionHash(req) {
  const token = sessionToken(req);
  return token ? digest(token) : '';
}

export function getSession(db, req) {
  return db.prepare('SELECT role, subject FROM sessions WHERE hash = ? AND expires > ?').get(sessionHash(req), Date.now());
}

function writeCookie(req, res, value, age, { https, cookiePath }) {
  const secure = https || req.socket.encrypted ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${cookie}=${value}; Path=${cookiePath}; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`);
}

function startSession(db, req, res, role, subject, options) {
  const token = randomBytes(32).toString('hex');
  const tablet = role === 'tablet';
  db.prepare('DELETE FROM sessions WHERE hash = ? OR expires <= ?').run(sessionHash(req), Date.now());
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)')
    .run(digest(token), role, subject, tablet ? neverExpires : Date.now() + 30 * day);
  writeCookie(req, res, token, tablet ? tabletCookieSeconds : 30 * day / 1000, options);
  return { role, subject };
}

export function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function body(req) {
  let text = '';
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    text += chunk;
    if (text.length > 4096) {
      req.resume();
      return null;
    }
  }
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

export function accessRoutes(options) {
  const attempts = new Map();
  return async (db, req, res, pathname) => {
    if (pathname === '/api/session' && req.method === 'GET') {
      const current = getSession(db, req);
      if (current?.role === 'tablet') writeCookie(req, res, sessionToken(req), tabletCookieSeconds, options);
      return json(res, 200, current ?? null);
    }
    if (pathname === '/api/session/tablets' && req.method === 'GET') {
      if (getSession(db, req)?.role !== 'admin') return json(res, 403, { error: 'Sign in as an administrator first.' });
      return json(res, 200, pairedTablets(db));
    }
    if (req.method !== 'POST' || req.headers['x-bookers-action'] !== '1' ||
        !req.headers['content-type']?.startsWith('application/json')) {
      return json(res, 405, { error: 'Use the Bookers sign-in page.' });
    }

    const input = await body(req);
    if (!input) return json(res, 400, { error: 'Check the information and try again.' });
    if (pathname === '/api/session/sign-out') {
      db.prepare('DELETE FROM sessions WHERE hash = ?').run(sessionHash(req));
      writeCookie(req, res, '', 0, options);
      return json(res, 200, {});
    }

    if (pathname === '/api/session/unpair') {
      if (getSession(db, req)?.role !== 'admin') return json(res, 403, { error: 'Sign in as an administrator first.' });
      if (!['v', 'c'].includes(input.profile)) return json(res, 400, { error: 'Choose a tablet.' });
      db.prepare("DELETE FROM sessions WHERE role = 'tablet' AND subject = ?").run(input.profile);
      return json(res, 200, pairedTablets(db));
    }

    if (pathname === '/api/session/pair-code') {
      if (getSession(db, req)?.role !== 'admin') return json(res, 403, { error: 'Sign in as an administrator first.' });
      if (!['v', 'c'].includes(input.profile)) return json(res, 400, { error: 'Choose a tablet.' });
      const code = createCode(db, 'tablet', input.profile, 15 * 60 * 1000);
      return json(res, 200, { code });
    }

    if (!['/api/session/sign-in', '/api/session/activate', '/api/session/pair'].includes(pathname)) {
      return json(res, 404, { error: 'Page unavailable.' });
    }
    const now = Date.now();
    for (const [key, entry] of attempts) {
      if (entry.expires <= now) attempts.delete(key);
    }
    const key = req.socket.remoteAddress ?? 'local';
    const entry = attempts.get(key) ?? { count: 0, expires: now + 10 * 60 * 1000 };
    if (entry.count >= 12) return json(res, 429, { error: 'Too many attempts. Try again in a few minutes.' });
    entry.count++;
    attempts.set(key, entry);
    const { name, password, code } = input;
    const validCode = typeof code === 'string' && code.length <= 40;
    let subject;
    let role = 'admin';

    if (pathname === '/api/session/pair') {
      role = 'tablet';
      subject = validCode ? redeem(db, code, role)?.subject : undefined;
      if (!subject) return json(res, 400, { error: 'That pairing code is invalid or expired.' });
    } else {
      if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
        return json(res, 400, { error: 'Enter a password between 12 and 128 characters.' });
      }
      if (pathname === '/api/session/activate') {
        const salt = randomBytes(16).toString('hex');
        const key = (await derive(password, salt, 64)).toString('hex');
        subject = validCode ? transaction(db, () => {
          const invite = redeem(db, code, 'admin');
          if (!invite) return;
          const inserted = db.prepare('INSERT OR IGNORE INTO admins VALUES (?, ?, ?)').run(invite.subject, salt, key);
          if (inserted.changes) return invite.subject;
        }) : undefined;
        if (!subject) return json(res, 400, { error: 'That setup code is invalid, expired, or already used.' });
      } else {
        const account = admins.includes(name) ? db.prepare('SELECT * FROM admins WHERE name = ?').get(name) : undefined;
        const hash = await derive(password, account?.salt ?? '0'.repeat(32), 64);
        if (!account || !timingSafeEqual(hash, Buffer.from(account.password, 'hex'))) {
          return json(res, 401, { error: 'The name or password does not match.' });
        }
        subject = account.name;
      }
    }
    attempts.delete(key);
    return json(res, 200, startSession(db, req, res, role, subject, options));
  };
}
