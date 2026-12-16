import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import sharp from 'sharp';
import { createServer } from 'node:http';
import { photoApi } from '../../server/photos.mjs';
import { pairTablet, signInAdmin, startApp } from '../helpers/server.mjs';

describe('Call Z profile photo', () => {
  let app, admin, tablet1, tablet2;
  const endpoint = '/api/admin/settings/profile-photo';
  const imagePath = '/api/settings/profile-photo';
  const upload = (cookie, body, mime = 'image/png', action = true, query = '') =>
    fetch(app.url + endpoint + query, { method: 'POST', headers: {
      ...(cookie ? { cookie } : {}), 'Content-Type': mime, ...(action ? { 'X-Bookers-Upload': '1' } : {}),
    }, body });
  const get = (path, cookie) => fetch(app.url + path, { headers: cookie ? { cookie } : {} });
  const settings = async cookie => (await (await get('/api/settings', cookie)).json()).callZPhotoVersion;
  const remove = cookie => fetch(app.url + endpoint, { method: 'DELETE', headers: { cookie, 'X-Bookers-Upload': '1' } });
  const image = color => sharp({ create: { width: 900, height: 750, channels: 3, background: color } }).png().toBuffer();

  before(async () => {
    app = await startApp();
    admin = await signInAdmin(app);
    tablet1 = await pairTablet(app, admin, 1);
    tablet2 = await pairTablet(app, admin, 2);
  });
  after(async () => { await app?.stop(); });

  it('defaults to no custom photo and restricts access', async () => {
    assert.equal(await settings(tablet1), null);
    assert.equal((await get(imagePath, tablet1)).status, 404);
    assert.equal((await get(imagePath)).status, 401);
    assert.equal((await upload(tablet1, await image('red'))).status, 403);
    assert.equal((await upload(admin, await image('red'), 'image/png', false)).status, 400);
    assert.equal((await remove(tablet1)).status, 403);
  });

  it('uploads a private resized image and updates both tablets', async () => {
    const response = await upload(admin, await image('red'));
    assert.equal(response.status, 200);
    const { callZPhotoVersion } = await response.json();
    assert.match(callZPhotoVersion, /^[a-f0-9]{64}$/);
    assert.equal(await settings(tablet1), callZPhotoVersion);
    assert.equal(await settings(tablet2), callZPhotoVersion);
    assert.equal((await (await get('/api/admin/settings', admin)).json()).callZPhotoVersion, callZPhotoVersion);
    const served = await get(imagePath, tablet2);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('content-type'), 'image/jpeg');
    assert.match(served.headers.get('cache-control'), /no-store/);
    const metadata = await sharp(Buffer.from(await served.arrayBuffer())).metadata();
    assert.equal(metadata.width, 640);
    assert.equal(metadata.height, 640);
    assert.equal((await get(imagePath)).status, 401);
  });

  it('saves the selected crop, allows subsequent repositioning, and protects the uncropped source', async () => {
    const sourcePath = endpoint + '/source';
    const source = await sharp({ create: { width: 800, height: 1600, channels: 3, background: '#ff0000' } })
      .composite([{ input: { create: { width: 800, height: 800, channels: 3, background: '#0000ff' } }, top: 800, left: 0 }])
      .png().toBuffer();
    const uploaded = await upload(admin, source, 'image/png', true, '?x=50&y=0');
    assert.equal(uploaded.status, 200);
    const first = await uploaded.json();
    assert.deepEqual(first.callZPhotoCrop, { adjustable: true, x: 50, y: 0 });
    const readPixel = async () => {
      const image = await get(imagePath, tablet1);
      return sharp(Buffer.from(await image.arrayBuffer())).extract({ left: 320, top: 320, width: 1, height: 1 }).raw().toBuffer();
    };
    let pixel = await readPixel();
    assert(pixel[0] > 240 && pixel[2] < 20, 'top crop contains the red portion');
    const original = await get(sourcePath, admin);
    assert.equal(original.status, 200);
    const meta = await sharp(Buffer.from(await original.arrayBuffer())).metadata();
    assert.equal(meta.width, 800);
    assert.equal(meta.height, 1600);
    assert.equal((await get(sourcePath, tablet1)).status, 403);
    const adjust = (cookie, query, action = true) => fetch(app.url + endpoint + query, { method: 'PATCH', headers: { cookie, ...(action ? { 'X-Bookers-Upload': '1' } : {}) } });
    assert.equal((await adjust(tablet1, '?y=100&version=' + first.callZPhotoVersion)).status, 403);
    assert.equal((await adjust(admin, '?y=100&version=' + first.callZPhotoVersion, false)).status, 400);
    assert.equal((await adjust(admin, '?y=101&version=' + first.callZPhotoVersion)).status, 400);
    assert.equal((await adjust(admin, '?y=100&version=stale')).status, 409);
    const changed = await adjust(admin, '?x=50&y=100&version=' + first.callZPhotoVersion);
    assert.equal(changed.status, 200);
    const second = await changed.json();
    assert.deepEqual(second.callZPhotoCrop, { adjustable: true, x: 50, y: 100 });
    assert.notEqual(second.callZPhotoVersion, first.callZPhotoVersion);
    pixel = await readPixel();
    assert(pixel[2] > 240 && pixel[0] < 20, 'bottom crop contains the blue portion');
    assert.equal(await settings(tablet2), second.callZPhotoVersion);
    assert.deepEqual((await (await get('/api/admin/settings', admin)).json()).callZPhotoCrop, second.callZPhotoCrop);
  });

  it('rejects bad uploads without replacing the current photo', async () => {
    const version = await settings(tablet1);
    assert.equal((await upload(admin, Buffer.from('<svg/>'), 'image/svg+xml')).status, 400);
    assert.equal((await upload(admin, Buffer.from('not an image'))).status, 400);
    assert.equal((await upload(admin, Buffer.alloc(12 * 1024 * 1024 + 1))).status, 413);
    assert.equal(await settings(tablet1), version);
  });

  it('replaces the photo with a new version and restores the default', async () => {
    const old = await settings(tablet1);
    const response = await upload(admin, await image('blue'));
    assert.equal(response.status, 200);
    const { callZPhotoVersion } = await response.json();
    assert.notEqual(callZPhotoVersion, old);
    assert.equal(await settings(tablet1), callZPhotoVersion);
    assert.equal((await remove(admin)).status, 200);
    assert.equal(await settings(tablet1), null);
    assert.equal(await settings(tablet2), null);
    assert.equal((await get(imagePath, tablet1)).status, 404);
    assert.equal((await get(endpoint + '/source', admin)).status, 404);
  });
  it('serves uploaded portraits through the Vite development middleware too', async () => {
    const middleware = photoApi(app.db);
    const server = createServer((req, res) => middleware(req, res, () => res.writeHead(404).end()));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + server.address().port;
    try {
      const response = await fetch(url + endpoint, {
        method: 'POST', headers: { cookie: admin, 'Content-Type': 'image/png', 'X-Bookers-Upload': '1' },
        body: await image('green'),
      });
      assert.equal(response.status, 200);
      const served = await fetch(url + imagePath, { headers: { cookie: tablet1 } });
      assert.equal(served.status, 200);
      assert.equal(served.headers.get('content-type'), 'image/jpeg');
      assert.equal((await fetch(url + imagePath)).status, 401);
      assert.equal((await fetch(url + endpoint, { method: 'DELETE', headers: { cookie: admin, 'X-Bookers-Upload': '1' } })).status, 200);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });

});

