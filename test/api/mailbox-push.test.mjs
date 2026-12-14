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
  const push = createMailboxPush(repository);
  const handlePush = createMailboxPushController(repository, push, (_, status, data) => ({ status, data }));
  const request = (method, token, input) => Object.assign(Readable.from(input ? [JSON.stringify(input)] : []), {
    method, headers: { cookie: 'bookers_session=' + token, 'x-bookers-action': '1' },
  });
  const token = 'a'.repeat(64);
  const granny = { role: 'tablet', subject: 'v' };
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
    createHash('sha256').update(token).digest('hex'), 'tablet', 'v', Date.now() + 60_000,
  );
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 201 }));
  await push.notify(['c']);
  assert.equal(fetch.mock.callCount(), 0);
  await push.notify(['v']);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url.href, endpoint);
  assert.equal(options.body, undefined);
  const [, jwt, key] = options.headers.Authorization.match(/^vapid t=(.+), k=(.+)$/);
  assert.equal(key, auth.data.publicKey);
  const [header, claims, signature] = jwt.split('.');
  assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).aud, url.origin);
  assert.ok(verify('sha256', Buffer.from(header + '.' + claims), {
    key: publicKey, dsaEncoding: 'ieee-p1363',
  }, Buffer.from(signature, 'base64url')));
  db.exec('DELETE FROM sessions');
  await push.notify(['v']);
  assert.equal(fetch.mock.callCount(), 1);
});
