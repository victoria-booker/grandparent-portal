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
  const upload = (cookie, body, mime = 'image/png', action = true) =>
    fetch(app.url + endpoint, { method: 'POST', headers: {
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

