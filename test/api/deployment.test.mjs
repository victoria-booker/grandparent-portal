import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { openDatabase } from '../../server/access.mjs';
import { publicUrl, userAgent } from '../../server/public-url.mjs';
import { startApp } from '../helpers/server.mjs';

const backupScript = fileURLToPath(new URL('../../server/backup.mjs', import.meta.url));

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

  it('rejects addresses that are not plain https URLs', () => {
    for (const value of ['portal.example.com', 'http://portal.example.com', 'https://user:pw@portal.example.com', 'https://portal.example.com/?a=1']) {
      assert.throws(() => publicUrl({ BOOKERS_PUBLIC_URL: value }), /BOOKERS_PUBLIC_URL/, value);
    }
  });
});
