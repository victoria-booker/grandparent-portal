import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../server/access.mjs';
import { PASSWORD, cookieOf, day, pairTablet, post, signInAdmin, startApp } from '../helpers/server.mjs';

const session = async (app, cookie) => (await fetch(app.url + '/api/session', { headers: cookie ? { cookie } : {} })).json();
const tablets = async (app, cookie) => fetch(app.url + '/api/session/tablets', { headers: { cookie } });
const sql = (app, query, ...args) => {
  const db = new DatabaseSync(app.db);
  try { return db.prepare(query).all(...args); } finally { db.close(); }
};

describe('sessions and tablet pairing', () => {
  let app, admin;
  before(async () => {
    app = await startApp();
    admin = await signInAdmin(app);
  });
  after(() => app.stop());

  it('reports no session when signed out', async () => {
    assert.equal(await session(app), null);
  });

  it('identifies the signed-in admin', async () => {
    assert.deepEqual(await session(app, admin), { role: 'admin', subject: 'Victoria' });
  });

  it('rejects a wrong password', async () => {
    const response = await post(app, '/api/session/sign-in', { name: 'Victoria', password: 'not the right password' });
    assert.equal(response.status, 401);
  });

  it('signs in with the right password', async () => {
    const response = await post(app, '/api/session/sign-in', { name: 'Victoria', password: PASSWORD });
    assert.equal(response.status, 200);
  });

  it('only lets an admin create pairing codes', async () => {
    assert.equal((await post(app, '/api/session/pair-code', { profile: 'v' })).status, 403);
    const tablet = await pairTablet(app, admin, 'c');
    assert.equal((await post(app, '/api/session/pair-code', { profile: 'v' }, tablet)).status, 403);
    assert.equal((await post(app, '/api/session/pair-code', { profile: 'x' }, admin)).status, 400);
  });

  it('pairs a tablet once per code', async () => {
    const { code } = await (await post(app, '/api/session/pair-code', { profile: 'v' }, admin)).json();
    const first = await post(app, '/api/session/pair', { code });
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { role: 'tablet', subject: 'v' });
    assert.equal((await post(app, '/api/session/pair', { code })).status, 400, 'a code cannot be reused');
  });

  it('rejects codes that are expired or invented', async () => {
    assert.equal((await post(app, '/api/session/pair', { code: 'NOTACODE' })).status, 400);
    const { code } = await (await post(app, '/api/session/pair-code', { profile: 'v' }, admin)).json();
    const db = new DatabaseSync(app.db);
    db.prepare("UPDATE access_codes SET expires = ? WHERE role = 'tablet'").run(Date.now() - 1000);
    db.close();
    assert.equal((await post(app, '/api/session/pair', { code })).status, 400);
  });

  it('pairing codes last 15 minutes', async () => {
    await post(app, '/api/session/pair-code', { profile: 'c' }, admin);
    const [{ expires }] = sql(app, "SELECT expires FROM access_codes WHERE role = 'tablet' ORDER BY expires DESC LIMIT 1");
    const minutes = (expires - Date.now()) / 60000;
    assert.ok(minutes > 14 && minutes <= 15, `expected about 15 minutes, got ${minutes}`);
  });

  it('shows which tablets are paired, to admins only', async () => {
    const fresh = await startApp();
    try {
      const adminCookie = await signInAdmin(fresh);
      assert.deepEqual(await (await tablets(fresh, adminCookie)).json(), { v: false, c: false });
      const tablet = await pairTablet(fresh, adminCookie, 'v');
      assert.deepEqual(await (await tablets(fresh, adminCookie)).json(), { v: true, c: false });
      assert.equal((await tablets(fresh, tablet)).status, 403);
      assert.equal((await tablets(fresh, '')).status, 403);
    } finally {
      await fresh.stop();
    }
  });

  it('unpairing signs the tablet out and updates the status', async () => {
    const fresh = await startApp();
    try {
      const adminCookie = await signInAdmin(fresh);
      const tablet = await pairTablet(fresh, adminCookie, 'v');
      const other = await pairTablet(fresh, adminCookie, 'c');
      assert.equal((await post(fresh, '/api/session/unpair', { profile: 'v' }, tablet)).status, 403, 'tablets cannot unpair');
      assert.equal((await post(fresh, '/api/session/unpair', { profile: 'x' }, adminCookie)).status, 400);
      const result = await (await post(fresh, '/api/session/unpair', { profile: 'v' }, adminCookie)).json();
      assert.deepEqual(result, { v: false, c: true });
      assert.equal(await session(fresh, tablet), null, 'the unpaired tablet has no session');
      assert.deepEqual(await session(fresh, other), { role: 'tablet', subject: 'c' }, 'the other tablet is untouched');
      const feed = await fetch(`${fresh.url}/api/photos?granny=v`, { headers: { cookie: tablet } });
      assert.equal(feed.status, 401, 'an unpaired tablet cannot load photos');
    } finally {
      await fresh.stop();
    }
  });

  it('lets a tablet sign itself out', async () => {
    const tablet = await pairTablet(app, admin, 'v');
    assert.equal((await post(app, '/api/session/sign-out', {}, tablet)).status, 200);
    assert.equal(await session(app, tablet), null);
  });

  it('keeps tablets paired indefinitely and renews their cookie', async () => {
    const tablet = await pairTablet(app, admin, 'v');
    const token = tablet.split('=')[1];
    const rows = sql(app, "SELECT expires FROM sessions WHERE role = 'tablet'");
    assert.ok(rows.length > 0 && rows.every(row => row.expires > Date.now() + 1000 * 365 * day), 'tablet sessions never expire');

    const response = await fetch(app.url + '/api/session', { headers: { cookie: tablet } });
    const cookie = response.headers.get('set-cookie');
    assert.match(cookie, new RegExp(`bookers_session=${token}`));
    assert.equal(Number(cookie.match(/Max-Age=(\d+)/)[1]) / 86400, 400, 'cookie is renewed for 400 days (the browser maximum)');
    assert.match(cookie, /HttpOnly/);

    const adminResponse = await fetch(app.url + '/api/session', { headers: { cookie: admin } });
    assert.equal(adminResponse.headers.get('set-cookie'), null, 'admin checks do not rewrite the admin cookie');
  });

  it('admin sessions last 30 days', () => {
    const [row] = sql(app, "SELECT expires FROM sessions WHERE role = 'admin' ORDER BY expires DESC LIMIT 1");
    const days = (row.expires - Date.now()) / day;
    assert.ok(days > 29 && days <= 30, `expected about 30 days, got ${days}`);
  });

  it('requires the Bookers headers on state-changing requests', async () => {
    const response = await fetch(app.url + '/api/session/sign-in', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Victoria', password: PASSWORD }),
    });
    assert.equal(response.status, 405);
  });
});

describe('abuse protection', () => {
  it('slows down repeated wrong pairing codes', async () => {
    const app = await startApp();
    try {
      const statuses = [];
      for (let attempt = 0; attempt < 14; attempt++) statuses.push((await post(app, '/api/session/pair', { code: 'WRONG' + attempt })).status);
      assert.deepEqual(statuses.slice(0, 12), Array(12).fill(400));
      assert.equal(statuses[12], 429);
    } finally {
      await app.stop();
    }
  });
});

describe('database upgrades', () => {
  it('converts tablet sessions created under the old 365-day rule to non-expiring', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bookers-upgrade-'));
    const path = join(dir, 'photos.sqlite');
    try {
      let db = openDatabase(path);
      db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run('tablet-hash', 'tablet', 'v', Date.now() + 5 * day);
      db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run('admin-hash', 'admin', 'Victoria', Date.now() + 5 * day);
      db.close();
      db = openDatabase(path);
      const rows = Object.fromEntries(db.prepare('SELECT role, expires FROM sessions').all().map(row => [row.role, row.expires]));
      db.close();
      assert.ok(rows.tablet > Date.now() + 1000 * 365 * day, 'tablet session no longer expires');
      assert.ok(rows.admin < Date.now() + 10 * day, 'admin session keeps its normal expiry');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
