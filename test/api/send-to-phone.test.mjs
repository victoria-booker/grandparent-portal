import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import sharp from 'sharp';
import { openDatabase } from '../../server/db/schema.mjs';
import { phoneDelivery } from '../../server/send-to-phone.mjs';

const sample = new URL('../../public/photos/villa.jpg', import.meta.url);
const privateId = '11111111-1111-1111-1111-111111111111';
const config = {
  token: 'test-token', phoneId: '12345', version: 'v25.0',
  photoTemplate: 'family_photo_delivery', alertTemplate: 'family_photo_ready',
  alertMemberId: '1', recipients: { '1': '+12025550100', '2': '+12025550101' },
};

function database(t) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  return db;
}

function insertPhoto(db, id, mime, caption, bytes, recipientIds = [1]) {
  db.prepare('INSERT INTO photos (id, mime, caption, sender, album, location, orientation, created, kind, bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, mime, caption, 'Victoria', '', '', 'landscape', new Date().toISOString(), 'photo', bytes);
  for (const memberId of recipientIds) {
    db.prepare('INSERT INTO photo_recipients (photo_id, member_id) VALUES (?, ?)').run(id, memberId);
  }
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
  await route(db, req, res, { role: 'tablet', subject: String(subject) }, '');
  return response;
}

test('uses the authenticated member number and sends approved templates in photo-first order', async t => {
  const db = database(t);
  const webp = await sharp(await readFile(sample)).webp().toBuffer();
  insertPhoto(db, privateId, 'image/webp', 'Private photo', webp, [1]);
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
  assert.equal((await send(db, route, 2, { memberId: 1, image })).status, 404, 'tablet 2 cannot send member-1-only photo');
  assert.equal((await send(db, route, 2, { memberId: 2, image })).status, 404, 'photo not shared with member 2');
  assert.equal(calls.length, 0);
  assert.deepEqual(await send(db, route, 1, { memberId: 1, image, recipient: '+12025550102' }),
    { status: 200, body: { status: 'accepted' } });
  assert.equal(calls[0], 'upload');
  assert.equal(calls[1].to, '12025550100');
  assert.equal(calls[1].template.name, 'family_photo_delivery');
  assert.equal(calls[1].template.components[0].parameters[0].image.id, 'media-id');
  assert.equal(calls[2].to, '12025550100');
  assert.equal(calls[2].template.name, 'family_photo_ready');
  assert.equal((await send(db, route, 1, { memberId: 1, image })).status, 409);
  assert.equal(calls.length, 3);
});

test('sends only a photo when the member does not need a separate alert', async t => {
  const db = database(t);
  const calls = [];
  const route = phoneDelivery({ ...config, request: async (url, options) => {
    if (url.endsWith('/media')) return Response.json({ id: 'media-id' });
    calls.push(JSON.parse(options.body));
    return Response.json({ messages: [{ id: 'accepted' }] });
  } });
  assert.equal((await send(db, route, 2, { memberId: 2, image: 'villa' })).status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].type, 'template');
  assert.equal(calls[0].template.name, 'family_photo_delivery');
  assert.equal(calls[0].to, '12025550101');
});
