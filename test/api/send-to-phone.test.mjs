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

test('YCloud sends a regular photo and alert when the window is open', async t => {
  const db = database(t);
  const calls = [];
  const route = phoneDelivery({
    ...config,
    ycloudApiKey: 'test-key',
    ycloudSender: '+12025550199',
    request: async (url, options) => {
      assert.equal(options.headers['X-API-Key'], 'test-key');
      assert.equal(options.headers.Authorization, undefined);
      if (url.endsWith('/media/%2B12025550199/upload')) {
        assert.equal(options.body.get('file').type, 'image/jpeg');
        calls.push('upload');
        return Response.json({ id: 'media-id' });
      }
      assert.equal(url, 'https://api.ycloud.com/v2/whatsapp/messages/sendDirectly');
      calls.push(JSON.parse(options.body));
      return Response.json({ id: 'accepted', status: 'delivered' });
    },
  });

  assert.equal((await send(db, route, 1, { memberId: 1, image: 'villa' })).status, 200);
  assert.equal(calls[0], 'upload');
  assert.equal(calls[1].from, '+12025550199');
  assert.equal(calls[1].to, '+12025550100');
  assert.equal(calls[1].type, 'image');
  assert.equal(calls[1].image.id, 'media-id');
  assert.equal(calls[2].type, 'text');
  assert.equal(calls.length, 3);
});

test('YCloud falls back only on a confirmed closed messaging window', async t => {
  const db = database(t);
  const warnings = t.mock.method(console, 'warn', () => {});
  for (const code of ['131047', '131056', '']) {
    const calls = [];
    const route = phoneDelivery({
      ...config,
      alertMemberId: undefined,
      ycloudApiKey: 'test-key',
      ycloudSender: '+12025550199',
      request: async (url, options) => {
        if (url.endsWith('/upload')) return Response.json({ id: 'media-id' });
        const message = JSON.parse(options.body);
        calls.push(message);
        if (message.type === 'image') {
          const error = code ? { whatsappApiError: { code } } : {
            code: 'PARAM_INVALID', target: 'to', requestId: 'req_example', message: 'Private recipient details',
          };
          return Response.json({ error }, { status: 400 });
        }
        return Response.json({ id: 'accepted', status: 'accepted' });
      },
    });
    const response = await send(db, route, 1, { memberId: 1, image: 'villa' });
    if (code === '131047') {
      assert.equal(response.status, 200);
      assert.deepEqual(calls.map(call => call.type), ['image', 'template']);
      assert.equal(calls[1].template.name, 'family_photo_delivery');
      assert.equal(calls[1].template.components[0].parameters[0].image.id, 'media-id');
    } else {
      assert.equal(response.status, 502);
      assert.deepEqual(calls.map(call => call.type), ['image']);
      if (!code) {
        assert.deepEqual(warnings.mock.calls.at(-1).arguments, [
          'Send to Phone rejected by YCloud /messages: HTTP 400, YCloud code PARAM_INVALID, message type image, field to, request ID req_example',
        ]);
      }
    }
  }
});

test('YCloud uses the photo template when an accepted image later fails with 131047', async t => {
  const db = database(t);
  const messages = [];
  const route = phoneDelivery({
    ...config,
    alertMemberId: undefined,
    ycloudApiKey: 'test-key',
    ycloudSender: '+12025550199',
    request: async (url, options) => {
      if (url.endsWith('/upload')) return Response.json({ id: 'media-id' });
      if (options.method === 'GET') {
        assert.ok(url.endsWith('/messages/initial-photo'));
        return Response.json({ status: 'failed', errorCode: '131047' });
      }
      const message = JSON.parse(options.body);
      messages.push(message.type);
      return message.type === 'image'
        ? Response.json({ id: 'initial-photo', status: 'accepted' })
        : Response.json({ id: 'fallback-photo', status: 'accepted' });
    },
  });
  const response = await send(db, route, 1, { memberId: 1, image: 'villa' });
  assert.equal(response.status, 200);
  assert.deepEqual(messages, ['image', 'template']);
});
