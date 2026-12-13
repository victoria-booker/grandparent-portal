import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import sharp from 'sharp';
import { initMailbox } from '../../server/mailbox.mjs';
import { phoneDelivery } from '../../server/send-to-phone.mjs';

const sample = new URL('../../public/photos/villa.jpg', import.meta.url);
const privateId = '11111111-1111-1111-1111-111111111111';
const config = {
  token: 'test-token', phoneId: '12345', version: 'v25.0',
  photoTemplate: 'family_photo_delivery', alertTemplate: 'family_photo_ready',
  alertProfile: 'v', recipients: { v: '+12025550100', c: '+12025550101' },
};

function database(t) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE photos (id TEXT, mime TEXT, caption TEXT, kind TEXT, granny_v INTEGER, granny_c INTEGER, bytes BLOB)');
  initMailbox(db);
  t.after(() => db.close());
  return db;
}

async function send(db, route, subject, body) {
  const req = Readable.from([JSON.stringify(body)]);
  req.method = 'POST';
  req.headers = { 'content-type': 'application/json', 'x-bookers-action': '1' };
  const response = {};
  const res = {
    writeHead(status) { response.status = status; },
    end(body) { response.body = JSON.parse(body); },
  };
  await route(db, req, res, { role: 'tablet', subject }, '');
  return response;
}

test('uses the authenticated Granny number and sends approved templates in photo-first order', async t => {
  const db = database(t);
  const webp = await sharp(await readFile(sample)).webp().toBuffer();
  db.prepare('INSERT INTO photos VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    privateId, 'image/webp', 'Private photo', 'photo', 1, 0, webp,
  );
  const calls = [];
  const route = phoneDelivery({ ...config, request: async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer test-token');
    if (url.endsWith('/media')) {
      const file = options.body.get('file');
      assert.equal(file.type, 'image/jpeg');
      const metadata = await sharp(Buffer.from(await file.arrayBuffer())).metadata();
      assert.equal(metadata.format, 'jpeg');
      calls.push('upload');
      return Response.json({ id: 'media-id' });
    }
    calls.push(JSON.parse(options.body));
    return Response.json({ messages: [{ id: 'accepted' }] });
  } });
  const image = '/api/photos/' + privateId;
  assert.equal((await send(db, route, 'c', { profile: 'v', image })).status, 403);
  assert.equal((await send(db, route, 'c', { profile: 'c', image })).status, 404);
  assert.equal(calls.length, 0);
  assert.deepEqual(await send(db, route, 'v', { profile: 'v', image, recipient: '+12025550102' }),
    { status: 200, body: { status: 'accepted' } });
  assert.equal(calls[0], 'upload');
  assert.equal(calls[1].to, '12025550100');
  assert.equal(calls[1].template.name, 'family_photo_delivery');
  assert.equal(calls[1].template.components[0].parameters[0].image.id, 'media-id');
  assert.equal(calls[2].to, '12025550100');
  assert.equal(calls[2].template.name, 'family_photo_ready');
  assert.equal((await send(db, route, 'v', { profile: 'v', image })).status, 409);
  assert.equal(calls.length, 3);
});

test('sends only a photo when the Granny does not need a separate alert', async t => {
  const db = database(t);
  const calls = [];
  const route = phoneDelivery({ ...config, request: async (url, options) => {
    if (url.endsWith('/media')) return Response.json({ id: 'media-id' });
    calls.push(JSON.parse(options.body));
    return Response.json({ messages: [{ id: 'accepted' }] });
  } });
  assert.equal((await send(db, route, 'c', { profile: 'c', image: 'villa' })).status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].type, 'template');
  assert.equal(calls[0].template.name, 'family_photo_delivery');
  assert.equal(calls[0].to, '12025550101');
});
