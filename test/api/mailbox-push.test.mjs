import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createMailboxPushRepository } from '../../server/db/mailbox-push-repo.mjs';
import { createMailboxPushController } from '../../server/controllers/mailbox-push-controller.mjs';
import { createMailboxPush } from '../../server/services/mailbox-push.mjs';

test('push is scoped to active paired recipients and sends a signed request without message content', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE sessions (hash TEXT PRIMARY KEY, role TEXT, subject TEXT, expires INTEGER)');
  const repository = createMailboxPushRepository(db);
  const push = createMailboxPush(repository, 'https://portal.example.com/');
  const handlePush = createMailboxPushController(repository, push, (_, status, data) => ({ status, data }));
  const request = (method, token, input) => Object.assign(Readable.from(input ? [JSON.stringify(input)] : []), {
    method, headers: { cookie: 'bookers_session=' + token, 'x-bookers-action': '1' },
  });
  const token = 'a'.repeat(64);
  const granny = { role: 'tablet', subject: '1' };
  const endpoint = 'https://fcm.googleapis.com/fcm/send/example';
  const auth = await handlePush(request('GET', token), null, granny);
  const rawKey = Buffer.from(auth.data.publicKey, 'base64url');
  assert.equal(rawKey.length, 65);
  const publicKey = createPublicKey({ format: 'jwk', key: {
    kty: 'EC', crv: 'P-256',
    x: rawKey.subarray(1, 33).toString('base64url'), y: rawKey.subarray(33).toString('base64url'),
  } });
  assert.equal((await handlePush(request('POST', token, { endpoint: 'https://localhost/secret' }), null, granny)).status, 400);
  assert.equal((await handlePush(request('POST', token, { endpoint }), null, { role: 'admin' })).status, 403);
  assert.equal((await handlePush(request('POST', token, { endpoint }), null, granny)).status, 200);
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run(
    createHash('sha256').update(token).digest('hex'), 'tablet', '1', Date.now() + 60_000,
  );
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  await push.notify(['2']);
  assert.equal(fetch.mock.callCount(), 0);
  await push.notify(['1']);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url.href, endpoint);
  assert.equal(options.body, undefined);
  const [, jwt, key] = options.headers.Authorization.match(/^vapid t=(.+), k=(.+)$/);
  assert.equal(key, auth.data.publicKey);
  const [header, claims, signature] = jwt.split('.');
  assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).aud, url.origin);
  assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).sub, 'https://portal.example.com/');
  assert.ok(verify('sha256', Buffer.from(header + '.' + claims), {
    key: publicKey, dsaEncoding: 'ieee-p1363',
  }, Buffer.from(signature, 'base64url')));
  db.exec('DELETE FROM sessions');
  await push.notify(['1']);
  assert.equal(fetch.mock.callCount(), 1);
});

test('without a contact address push is reported as off and sends nothing', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE sessions (hash TEXT PRIMARY KEY, role TEXT, subject TEXT, expires INTEGER)');
  const repository = createMailboxPushRepository(db);
  const push = createMailboxPush(repository, '');
  assert.equal(push.enabled, false);
  const handlePush = createMailboxPushController(repository, push, (_, status, data) => ({ status, data }));
  const token = 'b'.repeat(64);
  const request = method => Object.assign(Readable.from([]), { method, headers: { cookie: 'bookers_session=' + token, 'x-bookers-action': '1' } });
  const tablet = { role: 'tablet', subject: '1' };
  assert.equal((await handlePush(request('GET'), null, tablet)).status, 503);
  assert.equal((await handlePush(request('POST'), null, tablet)).status, 503);
  db.prepare('INSERT INTO mailbox_push_devices (endpoint, session_hash) VALUES (?, ?)').run('https://fcm.googleapis.com/fcm/send/x', 'h');
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run('h', 'tablet', '1', Date.now() + 60_000);
  assert.equal(repository.activeDevices(Date.now()).length, 1, 'an enabled push service would notify this device');
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  await push.notify(['1']);
  assert.equal(fetch.mock.callCount(), 0);
});
