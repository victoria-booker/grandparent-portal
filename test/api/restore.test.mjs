// PR-M-05 / GP-OD-02: a backup bundle is checked before anything in the volume is touched.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { verifyBackup } from '../../server/verify-backup.mjs';
import { fakeJpeg, signInAdmin, startApp, uploadVideo } from '../helpers/server.mjs';

const script = name => fileURLToPath(new URL(`../../server/${name}`, import.meta.url));

async function sendSpecialDelivery(app, admin) {
  const root = '/api/admin/mailbox/uploads';
  const headers = { cookie: admin, 'x-bookers-action': '1', 'content-type': 'application/json' };
  const call = (path, body = {}) => fetch(app.url + path, { method: 'POST', headers, body: JSON.stringify(body) });
  const bytes = fakeJpeg(2000);
  const job = await (await call(root, { files: [{ name: 'special.jpg', size: bytes.length }] })).json();
  await fetch(`${app.url}${root}/${job.id}/chunk?index=0&offset=0`, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/octet-stream' }, body: bytes,
  });
  await call(`${root}/${job.id}/prepare`);
  for (let i = 0; i < 100 && (await (await call(`${root}/${job.id}/status`)).json()).state !== 'ready'; i++) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal((await call('/api/admin/mailbox', { sender: 'Z', audience: 'both', subject: 'Hi', message: '', uploadId: job.id })).status, 201);
}

describe('backup verification before restore', () => {
  let work, bundle;
  const copy = () => {
    const dir = mkdtempSync(join(work, 'case-'));
    cpSync(bundle, dir, { recursive: true });
    return dir;
  };
  const cli = dir => spawnSync(process.execPath, [script('verify-backup.mjs'), dir], { encoding: 'utf8' });

  before(async () => {
    work = mkdtempSync(join(tmpdir(), 'bookers-restore-'));
    bundle = join(work, 'bundle');
    const app = await startApp();
    try {
      const admin = await signInAdmin(app);
      await uploadVideo(app, admin, { caption: 'Beach clip', recipients: [1] });
      await sendSpecialDelivery(app, admin);
      // The bundle layout the guide produces: a backup.mjs snapshot plus the media directory.
      const snapshot = spawnSync(process.execPath, [script('backup.mjs'), join(work, 'photos.sqlite')], {
        env: { ...process.env, BOOKERS_PHOTO_DB: app.db }, encoding: 'utf8',
      });
      assert.equal(snapshot.status, 0, snapshot.stderr);
      cpSync(app.mediaDir, join(bundle, 'media'), { recursive: true });
      cpSync(join(work, 'photos.sqlite'), join(bundle, 'photos.sqlite'));
    } finally {
      await app.stop();
    }
  });
  after(() => rmSync(work, { recursive: true, force: true }));

  it('accepts a complete bundle and summarizes it', () => {
    const { problems, summary } = verifyBackup(bundle);
    assert.deepEqual(problems, []);
    assert.equal(summary.videos, 1);
    assert.equal(summary.mailboxAttachments, 1);
    const result = cli(bundle);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Backup is complete and readable/);
  });

  it('rejects a bundle without photos.sqlite', () => {
    const dir = copy();
    rmSync(join(dir, 'photos.sqlite'));
    assert.equal(cli(dir).status, 1);
    assert.match(cli(dir).stderr, /photos\.sqlite is missing/);
  });

  it('rejects a bundle nested one level too deep or with extra files', () => {
    const nested = mkdtempSync(join(work, 'nested-'));
    cpSync(bundle, join(nested, 'gp-restore'), { recursive: true });
    assert.match(cli(nested).stderr, /Unexpected entries.*gp-restore[\s\S]*photos\.sqlite is missing/);
    const extra = copy();
    writeFileSync(join(extra, 'notes.txt'), '');
    assert.equal(cli(extra).status, 1);
    assert.match(cli(extra).stderr, /Unexpected entries.*notes\.txt/);
  });

  it('rejects a bundle whose video or Special Delivery files are missing', () => {
    const dir = copy();
    const media = join(dir, 'media');
    const video = readdirSync(media).find(name => name !== 'mailbox');
    rmSync(join(media, video));
    rmSync(join(media, 'mailbox'), { recursive: true });
    const { problems } = verifyBackup(dir);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /2 media file\(s\)/);
    assert.equal(cli(dir).status, 1);
  });

  it("accepts a stopped server's -wal file and checks the data in it", () => {
    const dir = copy();
    const db = new DatabaseSync(join(dir, 'photos.sqlite'));
    db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0');
    db.exec("INSERT INTO family_members (name) VALUES ('Only in the WAL')");
    // Copy the files while the connection is still open, as a hard stop would leave them.
    const frozen = mkdtempSync(join(work, 'wal-'));
    for (const name of ['photos.sqlite', 'photos.sqlite-wal']) cpSync(join(dir, name), join(frozen, name));
    cpSync(join(dir, 'media'), join(frozen, 'media'), { recursive: true });
    db.close();
    const { problems, summary } = verifyBackup(frozen);
    assert.deepEqual(problems, []);
    assert.equal(summary.familyMembers, verifyBackup(bundle).summary.familyMembers + 1);
  });

  it('rejects a damaged or unrelated database', () => {
    const damaged = copy();
    writeFileSync(join(damaged, 'photos.sqlite'), 'not a database');
    assert.match(cli(damaged).stderr, /could not be read|integrity/);
    assert.equal(cli(damaged).status, 1);
  });
});
