import { timingSafeEqual } from 'node:crypto';
import { derive } from '../db/session-repo.mjs';
import { json } from '../http-utils.mjs';
import { clientAddress } from '../client-address.mjs';

const cookie = 'bookers_session';

function sessionToken(req) {
  return (req.headers.cookie ?? '').match(/(?:^|;\s*)bookers_session=([a-f0-9]{64})(?:;|$)/)?.[1];
}

function writeCookie(req, res, value, age, { https, cookiePath }) {
  const secure = https || req.socket.encrypted ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${cookie}=${value}; Path=${cookiePath}; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`);
}

async function readBody(req) {
  let text = '';
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    text += chunk;
    if (text.length > 4096) { req.resume(); return null; }
  }
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

function parseDevice(ua) {
  if (!ua) return { deviceName: 'Unknown', deviceType: 'unknown' };
  let type = 'unknown';
  if (/iPad/i.test(ua)) type = 'iPad';
  else if (/iPhone/i.test(ua)) type = 'iPhone';
  else if (/Android.*Mobile/i.test(ua)) type = 'Android phone';
  else if (/Android/i.test(ua)) type = 'Android tablet';
  else if (/Macintosh|Mac OS/i.test(ua)) type = 'Mac';
  else if (/Windows/i.test(ua)) type = 'Windows';
  else if (/Linux/i.test(ua)) type = 'Linux';
  const browser = /CriOS|Chrome/i.test(ua) ? 'Chrome'
    : /FxiOS|Firefox/i.test(ua) ? 'Firefox'
    : /Safari/i.test(ua) ? 'Safari'
    : '';
  const name = browser ? `${type} · ${browser}` : type;
  return { deviceName: name, deviceType: type };
}

export function createSessionController(repo, options) {
  const attempts = new Map();

  function getSession(req) {
    const token = sessionToken(req);
    const hash = repo.hashFromToken(token);
    return hash ? repo.getByHash(hash) : undefined;
  }

  function startSession(req, res, role, subject) {
    const token = repo.generateToken();
    const oldHash = repo.hashFromToken(sessionToken(req));
    if (oldHash) repo.delete(oldHash);
    const device = role === 'tablet' ? parseDevice(req.headers['user-agent']) : {};
    repo.create(repo.hashFromToken(token), role, subject, device);
    const tablet = role === 'tablet';
    writeCookie(req, res, token, tablet ? repo.tabletCookieSeconds : 30 * repo.day / 1000, options);
    return { role, subject };
  }

  return {
    json,
    getSession,

    async handle(req, res, pathname) {
      if (pathname === '/api/session' && req.method === 'GET') {
        const current = getSession(req);
        if (current?.role === 'tablet') writeCookie(req, res, sessionToken(req), repo.tabletCookieSeconds, options);
        return json(res, 200, current ?? null);
      }

      if (pathname === '/api/session/tablets' && req.method === 'GET') {
        if (getSession(req)?.role !== 'admin') return json(res, 403, { error: 'Sign in as an administrator first.' });
        return json(res, 200, repo.pairedTablets());
      }

      if (req.method !== 'POST' || req.headers['x-bookers-action'] !== '1' ||
          !req.headers['content-type']?.startsWith('application/json')) {
        return json(res, 405, { error: 'Use the Bookers sign-in page.' });
      }

      const input = await readBody(req);
      if (!input) return json(res, 400, { error: 'Check the information and try again.' });

      if (pathname === '/api/session/sign-out') {
        const hash = repo.hashFromToken(sessionToken(req));
        if (hash) repo.delete(hash);
        writeCookie(req, res, '', 0, options);
        return json(res, 200, {});
      }

      if (pathname === '/api/session/unpair') {
        if (getSession(req)?.role !== 'admin') return json(res, 403, { error: 'Sign in as an administrator first.' });
        if (input.sessionHash && typeof input.sessionHash === 'string') {
          repo.unpairDevice(input.sessionHash);
        } else {
          const memberId = Number(input.memberId);
          if (!memberId || !repo.getMemberById(memberId)) return json(res, 400, { error: 'Choose a tablet.' });
          repo.unpairAllDevices(memberId);
        }
        return json(res, 200, repo.pairedTablets());
      }

      if (pathname === '/api/session/rename-device') {
        if (getSession(req)?.role !== 'admin') return json(res, 403, { error: 'Sign in as an administrator first.' });
        const { sessionHash, label } = input;
        if (typeof sessionHash !== 'string' || !sessionHash) return json(res, 400, { error: 'Missing device.' });
        if (typeof label !== 'string' || label.length > 60) return json(res, 400, { error: 'Label must be 60 characters or fewer.' });
        repo.renameDevice(sessionHash, label.trim());
        return json(res, 200, repo.pairedTablets());
      }

      if (pathname === '/api/session/pair-code') {
        if (getSession(req)?.role !== 'admin') return json(res, 403, { error: 'Sign in as an administrator first.' });
        const memberId = Number(input.memberId);
        if (!memberId || !repo.getMemberById(memberId)) return json(res, 400, { error: 'Choose a tablet.' });
        const code = repo.createCode('tablet', String(memberId), 15 * 60 * 1000);
        return json(res, 200, { code });
      }

      if (!['/api/session/sign-in', '/api/session/activate', '/api/session/pair'].includes(pathname)) {
        return json(res, 404, { error: 'Page unavailable.' });
      }

      const now = Date.now();
      for (const [key, entry] of attempts) {
        if (entry.expires <= now) attempts.delete(key);
      }
      // Per visitor, not per proxy: see client-address.mjs and BOOKERS_CLIENT_IP_HEADER.
      const key = clientAddress(req, options.clientIpHeader);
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
        subject = validCode ? repo.redeemCode(code, role)?.subject : undefined;
        if (!subject) return json(res, 400, { error: 'That pairing code is invalid or expired.' });
      } else {
        if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
          return json(res, 400, { error: 'Enter a password between 12 and 128 characters.' });
        }
        if (pathname === '/api/session/activate') {
          const { randomBytes } = await import('node:crypto');
          const salt = randomBytes(16).toString('hex');
          const hash = (await derive(password, salt, 64)).toString('hex');
          subject = validCode ? (() => {
            const invite = repo.redeemCode(code, 'admin');
            if (!invite) return;
            const result = repo.createAdmin(invite.subject, salt, hash);
            return result.changes ? invite.subject : undefined;
          })() : undefined;
          if (!subject) return json(res, 400, { error: 'That setup code is invalid, expired, or already used.' });
        } else {
          const account = repo.getAdmin(name);
          const hash = await derive(password, account?.salt ?? '0'.repeat(32), 64);
          if (!account || !timingSafeEqual(hash, Buffer.from(account.password_hash, 'hex'))) {
            return json(res, 401, { error: 'The name or password does not match.' });
          }
          subject = account.name;
        }
      }
      attempts.delete(key);
      return json(res, 200, startSession(req, res, role, subject));
    },
  };
}
