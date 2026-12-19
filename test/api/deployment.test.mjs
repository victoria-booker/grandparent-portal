import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { openDatabase } from '../../server/access.mjs';
import { publicUrl, pushContact, userAgent } from '../../server/public-url.mjs';
import { startApp } from '../helpers/server.mjs';

const backupScript = fileURLToPath(new URL('../../server/backup.mjs', import.meta.url));
const startScript = fileURLToPath(new URL('../../server/start.mjs', import.meta.url));

// Runs the production server with only the given BOOKERS_* settings; returns its exit status and output.
function startWith(settings, t) {
  const dir = mkdtempSync(join(tmpdir(), 'bookers-start-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('BOOKERS_')));
  return spawnSync(process.execPath, [startScript], {
    env: { ...env, PORT: '0', BOOKERS_PHOTO_DB: join(dir, 'photos.sqlite'), ...settings }, encoding: 'utf8', timeout: 10000,
  });
}

describe('production configuration (GP-OD-03)', () => {
  it('refuses to start when reachable from other devices without BOOKERS_PUBLIC_URL', t => {
    const result = startWith({ BOOKERS_HOST: '0.0.0.0', BOOKERS_HTTPS: '1' }, t);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Set BOOKERS_PUBLIC_URL/);
  });

  it('refuses to start with a push subject alone, because the public URL is still required', t => {
    const result = startWith({ BOOKERS_HOST: '0.0.0.0', BOOKERS_HTTPS: '1', BOOKERS_PUSH_SUBJECT: 'mailto:family@example.com' }, t);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Set BOOKERS_PUBLIC_URL/);
  });

  it('refuses to start with a malformed public URL or push subject, even locally', t => {
    for (const settings of [
      { BOOKERS_PUBLIC_URL: 'http://portal.example.com' },
      { BOOKERS_PUBLIC_URL: 'https://portal.example.com', BOOKERS_PUSH_SUBJECT: 'family@example.com' },
      { BOOKERS_PUBLIC_URL: 'nonsense', BOOKERS_PUSH_SUBJECT: 'mailto:family@example.com' },
    ]) {
      const result = startWith({ BOOKERS_HOST: '127.0.0.1', BOOKERS_HTTPS: '0', ...settings }, t);
      assert.notEqual(result.status, 0, JSON.stringify(settings));
      assert.match(result.stderr, /Set BOOKERS_(PUBLIC_URL|PUSH_SUBJECT)/, JSON.stringify(settings));
    }
  });
});

describe('database snapshot script', () => {
  it('copies committed data into a standalone file and refuses to overwrite', t => {
    const dir = mkdtempSync(join(tmpdir(), 'bookers-backup-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const source = join(dir, 'photos.sqlite');
    const target = join(dir, 'snapshot.sqlite');
    const live = openDatabase(source);
    live.exec("CREATE TABLE backup_marker (value TEXT); INSERT INTO backup_marker VALUES ('kept')");

    const run = () => spawnSync(process.execPath, [backupScript, target], {
      env: { ...process.env, BOOKERS_PHOTO_DB: source }, encoding: 'utf8',
    });
    const first = run();
    live.close();
    assert.equal(first.status, 0, first.stderr);
    const copy = new DatabaseSync(target);
    try {
      assert.equal(copy.prepare('SELECT value FROM backup_marker').get()?.value, 'kept');
    } finally {
      copy.close();
    }
    const second = run();
    assert.equal(second.status, 1);
    assert.match(second.stderr, /already exists/);
  });
});

describe('health check', () => {
  let app;
  before(async () => { app = await startApp(); });
  after(() => app.stop());

  it('answers without a session once the database is reachable', async () => {
    const response = await fetch(app.url + '/health');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { status: 'ok' });
  });

  it('supports HEAD and rejects other methods', async () => {
    assert.equal((await fetch(app.url + '/health', { method: 'HEAD' })).status, 200);
    assert.equal((await fetch(app.url + '/health', { method: 'POST' })).status, 404);
  });
});

describe('public URL configuration', () => {
  it('is empty when unset, so local development needs no configuration', () => {
    assert.equal(publicUrl({}), '');
    assert.equal(userAgent({}), 'GrandparentPortal/1.0');
  });

  it('normalizes the configured address to end with a slash', () => {
    assert.equal(publicUrl({ BOOKERS_PUBLIC_URL: 'https://portal.example.com' }), 'https://portal.example.com/');
    assert.equal(publicUrl({ BOOKERS_PUBLIC_URL: ' https://example.com/family// ' }), 'https://example.com/family/');
    assert.equal(userAgent({ BOOKERS_PUBLIC_URL: 'https://portal.example.com' }), 'GrandparentPortal/1.0 (https://portal.example.com/)');
  });

  it('uses a valid push subject, otherwise the public URL, as the push contact', () => {
    assert.equal(pushContact({}), '');
    assert.equal(pushContact({ BOOKERS_PUBLIC_URL: 'https://portal.example.com' }), 'https://portal.example.com/');
    assert.equal(pushContact({ BOOKERS_PUBLIC_URL: 'https://portal.example.com', BOOKERS_PUSH_SUBJECT: 'mailto:family@example.com' }), 'mailto:family@example.com');
    assert.equal(pushContact({ BOOKERS_PUSH_SUBJECT: 'https://example.com/contact' }), 'https://example.com/contact');
    for (const bad of ['family@example.com', 'mailto:', 'mailto:nobody', 'http://example.com', 'ftp://example.com']) {
      assert.throws(() => pushContact({ BOOKERS_PUSH_SUBJECT: bad }), /BOOKERS_PUSH_SUBJECT/, bad);
    }
  });

  it('rejects addresses that are not plain https URLs', () => {
    for (const value of ['portal.example.com', 'http://portal.example.com', 'https://user:pw@portal.example.com', 'https://portal.example.com/?a=1']) {
      assert.throws(() => publicUrl({ BOOKERS_PUBLIC_URL: value }), /BOOKERS_PUBLIC_URL/, value);
    }
  });
});

describe('stopping the server', () => {
  // Windows cannot deliver SIGTERM to a Node process; the Linux CI job runs this.
  it('closes the database on SIGTERM, leaving no -wal file in the data directory', { skip: process.platform === 'win32' && 'needs POSIX signals' }, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'bookers-stop-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const db = join(dir, 'photos.sqlite');
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('BOOKERS_')));
    const child = spawn(process.execPath, [startScript], {
      env: { ...env, PORT: '0', BOOKERS_HOST: '127.0.0.1', BOOKERS_HTTPS: '0', BOOKERS_PHOTO_DB: db }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    for (const started = Date.now(); !output.includes('listening'); await new Promise(r => setTimeout(r, 50))) {
      if (Date.now() - started > 10000) throw new Error('Server did not start:\n' + output);
    }
    assert.ok(existsSync(db + '-wal'), 'the running server keeps a -wal file');
    const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
    child.kill('SIGTERM');
    assert.deepEqual(await exited, { code: 0, signal: null });
    assert.equal(existsSync(db + '-wal'), false);
  });
});
