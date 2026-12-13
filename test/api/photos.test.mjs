import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { request } from 'node:http';
import { after, before, describe, it } from 'node:test';
import {
  adminHeaders, createOldSchemaDatabase, fakeJpeg, fakeMp4, fakeWebm, feed, listAdmin, pairTablet,
  signInAdmin, startApp, uploadPhoto, uploadVideo,
} from '../helpers/server.mjs';

const get = (app, path, cookie, headers = {}) => fetch(app.url + path, { headers: { ...(cookie ? { cookie } : {}), ...headers } });
const del = (app, id, headers) => fetch(`${app.url}/api/admin/photos/${id}`, { method: 'DELETE', headers });
const postSettings = (app, cookie, body) => fetch(`${app.url}/api/admin/settings`, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-bookers-upload': '1', cookie },
  body: JSON.stringify(body),
});

/** Sends a request whose body is smaller than its Content-Length, so we can test size limits without a huge upload. */
function claimLength(app, path, cookie, length) {
  return new Promise((resolve, reject) => {
    const req = request(app.url + path, { method: 'POST', headers: { ...adminHeaders(cookie), 'content-length': String(length) } }, res => {
      res.resume();
      resolve(res.statusCode);
      req.destroy();
    });
    req.on('error', error => (error.code === 'ECONNRESET' ? undefined : reject(error)));
    req.write(Buffer.alloc(10));
  });
}

describe('photos', () => {
  let app, admin, tabV, tabC;
  before(async () => {
    app = await startApp();
    admin = await signInAdmin(app);
    tabV = await pairTablet(app, admin, 'v');
    tabC = await pairTablet(app, admin, 'c');
  });
  after(() => app.stop());

  it('stores a photo and serves the same bytes to the intended tablet', async () => {
    const bytes = fakeJpeg(3000);
    const { response, id } = await uploadPhoto(app, admin, { caption: 'Sunset', album: 'Pool days', location: 'Hua Hin', bytes });
    assert.equal(response.status, 201);
    const item = (await feed(app, tabV, 'v')).find(entry => entry.id === id);
    assert.equal(item.caption, 'Sunset');
    assert.equal(item.album, 'Pool days');
    assert.equal(item.location, 'Hua Hin');
    assert.equal(item.kind, 'photo');
    assert.equal(item.thumb, undefined, 'no thumbnail unless one was uploaded');
    const image = await get(app, item.image, tabV);
    assert.equal(image.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), bytes);
  });

  it('rejects uploads that are not real photos or have no audience', async () => {
    const noOne = await uploadPhoto(app, admin, { recipients: [] });
    assert.equal(noOne.response.status, 400);
    const badRecipient = await uploadPhoto(app, admin, { recipients: ['v', 'z'] });
    assert.equal(badRecipient.response.status, 400);
    const notAPhoto = await uploadPhoto(app, admin, { bytes: Buffer.from('definitely not an image') });
    assert.equal(notAPhoto.response.status, 415);
    const tooBig = await uploadPhoto(app, admin, { bytes: fakeJpeg(13 * 1024 * 1024) });
    assert.ok([400, 413].includes(tooBig.response.status), `got ${tooBig.response.status}`);
  });

  it('keeps an uploaded thumbnail and ignores a bad one', async () => {
    const thumb = fakeJpeg(500);
    const good = await uploadPhoto(app, admin, { caption: 'With thumb', thumb });
    const bad = await uploadPhoto(app, admin, { caption: 'Bad thumb', thumb: Buffer.from('not a jpeg') });
    assert.equal(good.response.status, 201);
    assert.equal(bad.response.status, 201, 'a bad thumbnail never blocks the share');
    const list = await listAdmin(app, admin);
    assert.equal(list.find(item => item.id === good.id).has_thumb, 1);
    assert.equal(list.find(item => item.id === bad.id).has_thumb, 0);
    const served = await get(app, `/api/photos/${good.id}/thumb?granny=v`, tabV);
    assert.equal(served.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual(Buffer.from(await served.arrayBuffer()), thumb);
  });

  it('only shows each tablet the memories sent to it', async () => {
    const onlyC = await uploadPhoto(app, admin, { caption: 'Only for C', recipients: ['c'] });
    assert.ok(!(await feed(app, tabV, 'v')).some(item => item.id === onlyC.id));
    assert.ok((await feed(app, tabC, 'c')).some(item => item.id === onlyC.id));
    assert.equal((await get(app, `/api/photos/${onlyC.id}?granny=v`, tabV)).status, 404, 'cannot fetch it by guessing the URL');
  });

  it('blocks access without a session or across profiles', async () => {
    assert.equal((await get(app, '/api/photos?granny=v')).status, 401);
    assert.equal((await get(app, '/api/photos?granny=c', tabV)).status, 403);
    assert.equal((await get(app, '/api/admin/photos', tabV)).status, 403);
    assert.equal((await get(app, '/api/photos?granny=x', admin)).status, 400);
  });

  it('lets only admins upload', async () => {
    const response = await fetch(app.url + '/api/admin/photos', { method: 'POST', headers: adminHeaders(tabV), body: new FormData() });
    assert.equal(response.status, 403);
  });

  describe('thumbnails', () => {
    let id;
    before(async () => { id = (await uploadPhoto(app, admin, { caption: 'Needs a thumb' })).id; });

    it('can be attached later (used to back-fill old photos)', async () => {
      const response = await fetch(`${app.url}/api/admin/photos/${id}/thumb`, { method: 'POST', headers: adminHeaders(admin), body: fakeJpeg(300) });
      assert.equal(response.status, 200);
      assert.equal((await listAdmin(app, admin)).find(item => item.id === id).has_thumb, 1);
    });

    it('must be small JPEGs from an admin', async () => {
      const send = (body, cookie = admin, headers) => fetch(`${app.url}/api/admin/photos/${id}/thumb`, { method: 'POST', headers: headers ?? adminHeaders(cookie), body });
      assert.equal((await send(Buffer.from('nope'))).status, 415);
      assert.equal((await send(fakeJpeg(600 * 1024))).status, 413);
      assert.equal((await send(fakeJpeg(100), tabV)).status, 403);
      assert.equal((await send(fakeJpeg(100), admin, { cookie: admin })).status, 415, 'needs the upload header');
      const unknown = await fetch(`${app.url}/api/admin/photos/00000000-0000-0000-0000-000000000000/thumb`, { method: 'POST', headers: adminHeaders(admin), body: fakeJpeg(100) });
      assert.equal(unknown.status, 404);
    });

    it('are only served to the right profile', async () => {
      const onlyC = await uploadPhoto(app, admin, { recipients: ['c'], thumb: fakeJpeg(100) });
      assert.equal((await get(app, `/api/photos/${onlyC.id}/thumb?granny=v`, tabV)).status, 404);
      assert.equal((await get(app, `/api/photos/${onlyC.id}/thumb?granny=c`, tabC)).status, 200);
    });
  });
});

describe('videos', () => {
  let app, admin, tabV, tabC;
  before(async () => {
    app = await startApp();
    admin = await signInAdmin(app);
    tabV = await pairTablet(app, admin, 'v');
    tabC = await pairTablet(app, admin, 'c');
  });
  after(() => app.stop());

  it('accepts MP4, MOV-style and WebM files', async () => {
    assert.equal((await uploadVideo(app, admin, { bytes: fakeMp4() })).response.status, 201);
    assert.equal((await uploadVideo(app, admin, { bytes: fakeWebm() })).response.status, 201);
    const mov = Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from('ftypqt  '), Buffer.alloc(100)]);
    const { id } = await uploadVideo(app, admin, { bytes: mov, recipients: ['v'] });
    const [item] = (await feed(app, tabV, 'v')).filter(entry => entry.id === id);
    assert.equal((await get(app, item.image, tabV)).headers.get('content-type'), 'video/quicktime');
  });

  it('rejects things that are not videos, or have no audience, without leaving files behind', async () => {
    const before = existsSync(app.mediaDir) ? readdirSync(app.mediaDir).length : 0;
    assert.equal((await uploadVideo(app, admin, { bytes: Buffer.from('this is not a video at all') })).response.status, 415);
    assert.equal((await uploadVideo(app, admin, { recipients: [] })).response.status, 400);
    assert.equal((await uploadVideo(app, admin, { bytes: Buffer.alloc(0) })).response.status, 400);
    const noHeader = await fetch(app.url + '/api/admin/videos?recipient=v', { method: 'POST', headers: { cookie: admin }, body: fakeMp4() });
    assert.equal(noHeader.status, 415);
    const byTablet = await fetch(app.url + '/api/admin/videos?recipient=v', { method: 'POST', headers: adminHeaders(tabV), body: fakeMp4() });
    assert.equal(byTablet.status, 403);
    const after = existsSync(app.mediaDir) ? readdirSync(app.mediaDir).length : 0;
    assert.equal(after, before, 'rejected uploads leave no stray files');
  });

  it('refuses videos that claim to be over 150 MB', async () => {
    assert.equal(await claimLength(app, '/api/admin/videos?recipient=v', admin, 200 * 1024 * 1024), 413);
  });

  describe('playback', () => {
    const bytes = fakeMp4(10000);
    let item;
    before(async () => {
      const { id } = await uploadVideo(app, admin, { caption: 'Splash', album: 'Pool', bytes, thumb: fakeJpeg(200), recipients: ['v'] });
      item = (await feed(app, tabV, 'v')).find(entry => entry.id === id);
    });

    it('is listed as a video with a thumbnail', () => {
      assert.equal(item.kind, 'video');
      assert.match(item.thumb, /\/thumb\?granny=v$/);
    });

    it('streams the whole file', async () => {
      const response = await get(app, item.image, tabV);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('accept-ranges'), 'bytes');
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    });

    it('supports range requests so players can seek', async () => {
      const slice = async range => get(app, item.image, tabV, { range });
      const middle = await slice('bytes=100-199');
      assert.equal(middle.status, 206);
      assert.equal(middle.headers.get('content-range'), `bytes 100-199/${bytes.length}`);
      assert.deepEqual(Buffer.from(await middle.arrayBuffer()), bytes.subarray(100, 200));
      const tail = await slice(`bytes=${bytes.length - 50}-`);
      assert.deepEqual(Buffer.from(await tail.arrayBuffer()), bytes.subarray(bytes.length - 50));
      const suffix = await slice('bytes=-30');
      assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), bytes.subarray(bytes.length - 30));
      assert.equal((await slice(`bytes=${bytes.length + 10}-`)).status, 416);
    });

    it('is private to its audience', async () => {
      assert.equal((await get(app, item.image)).status, 401);
      assert.equal((await get(app, `/api/photos/${item.id}?granny=c`, tabV)).status, 403);
      assert.equal((await get(app, `/api/photos/${item.id}?granny=c`, tabC)).status, 404, 'not sent to Granny C');
      assert.ok(!(await feed(app, tabC, 'c')).some(entry => entry.id === item.id));
    });
  });
});

describe('managing memories', () => {
  let app, admin, tabV;
  before(async () => {
    app = await startApp();
    admin = await signInAdmin(app);
    tabV = await pairTablet(app, admin, 'v');
  });
  after(() => app.stop());

  const albumRequest = (id, body, headers = adminHeaders(admin)) =>
    fetch(`${app.url}/api/admin/photos/${id}/album`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body });

  it('changes and clears an album, trimming and limiting the name', async () => {
    const { id } = await uploadPhoto(app, admin, { caption: 'Movable' });
    const albumOf = async () => (await listAdmin(app, admin)).find(item => item.id === id).album;
    assert.equal((await albumRequest(id, JSON.stringify({ album: '  Dallas trip  ' }))).status, 200);
    assert.equal(await albumOf(), 'Dallas trip');
    assert.equal((await albumRequest(id, JSON.stringify({ album: 'x'.repeat(300) }))).status, 200);
    assert.equal((await albumOf()).length, 100);
    assert.equal((await albumRequest(id, JSON.stringify({ album: '' }))).status, 200);
    assert.equal(await albumOf(), '');
  });

  it('refuses bad album requests', async () => {
    const { id } = await uploadPhoto(app, admin);
    assert.equal((await albumRequest(id, '{nope')).status, 400);
    assert.equal((await albumRequest(id, JSON.stringify({ album: 5 }))).status, 400);
    assert.equal((await albumRequest('00000000-0000-0000-0000-000000000000', JSON.stringify({ album: 'x' }))).status, 404);
    assert.equal((await albumRequest(id, JSON.stringify({ album: 'x' }), { cookie: admin })).status, 415);
    assert.equal((await albumRequest(id, JSON.stringify({ album: 'x' }), adminHeaders(tabV))).status, 403);
  });

  it('deletes a photo so it disappears everywhere', async () => {
    const { id } = await uploadPhoto(app, admin, { caption: 'Mistake', thumb: fakeJpeg(100) });
    assert.equal((await del(app, id, adminHeaders(admin))).status, 200);
    assert.ok(!(await listAdmin(app, admin)).some(item => item.id === id));
    assert.ok(!(await feed(app, tabV, 'v')).some(item => item.id === id));
    assert.equal((await get(app, `/api/photos/${id}?granny=v`, tabV)).status, 404);
    assert.equal((await get(app, `/api/photos/${id}/thumb?granny=v`, tabV)).status, 404);
    assert.equal((await del(app, id, adminHeaders(admin))).status, 404, 'deleting twice reports not found');
  });

  it('deletes a video and its file on disk', async () => {
    const { id } = await uploadVideo(app, admin, { caption: 'Old clip' });
    assert.ok(existsSync(`${app.mediaDir}/${id}`), 'the video file exists before deleting');
    assert.equal((await del(app, id, adminHeaders(admin))).status, 200);
    assert.ok(!existsSync(`${app.mediaDir}/${id}`), 'the video file is removed');
    assert.equal((await get(app, `/api/photos/${id}?granny=v`, tabV)).status, 404);
  });

  it('only lets admins delete, and only on purpose', async () => {
    const { id } = await uploadPhoto(app, admin);
    assert.equal((await del(app, id, adminHeaders(tabV))).status, 403);
    assert.equal((await del(app, id, { cookie: admin })).status, 415, 'needs the upload header');
    assert.equal((await del(app, '00000000-0000-0000-0000-000000000000', adminHeaders(admin))).status, 404);
    assert.equal((await get(app, `/api/admin/photos/${id}`, admin, { 'x-bookers-upload': '1' })).status, 405);
    assert.ok((await listAdmin(app, admin)).some(item => item.id === id), 'nothing was deleted by the refused attempts');
  });
});

describe('upgrading an older database', () => {
  let app, admin;
  before(async () => {
    app = await startApp({
      prepare: path => createOldSchemaDatabase(path, [
        { id: '11111111-1111-1111-1111-111111111111', caption: 'Christmas Fun!', album: 'Old album', created: '2026-12-01T00:00:00Z' },
      ]),
    });
    admin = await signInAdmin(app);
  });
  after(() => app.stop());

  it('keeps existing photos, marking them as photos without thumbnails', async () => {
    const [item] = await listAdmin(app, admin);
    assert.equal(item.caption, 'Christmas Fun!');
    assert.equal(item.album, 'Old album');
    assert.equal(item.kind, 'photo');
    assert.equal(item.has_thumb, 0);
  });

  it('still serves old photos to tablets and accepts new uploads alongside them', async () => {
    const tab = await pairTablet(app, admin, 'v');
    await uploadPhoto(app, admin, { caption: 'New one' });
    const captions = (await feed(app, tab, 'v')).map(item => item.caption).sort();
    assert.deepEqual(captions, ['Christmas Fun!', 'New one']);
  });
});

describe('Family settings', () => {
  let app, adminCookie, tabletCookie;

  before(async () => {
    app = await startApp();
    adminCookie = await signInAdmin(app, app.code);
    tabletCookie = await pairTablet(app, adminCookie, 'v');
  });
  after(() => app?.stop());

  it('returns empty settings by default', async () => {
    const response = await fetch(`${app.url}/api/admin/settings`, { headers: adminHeaders(adminCookie) });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.whatsapp, '');
    assert.equal(data.profiles.length, 2);
    assert.equal(data.profiles.find(p => p.profile === 'v').display_name, '');
  });

  it('saves a whatsapp number', async () => {
    const response = await postSettings(app, adminCookie, { whatsapp: '+15551234567' });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.whatsapp, '+15551234567');
  });

  it('strips non-numeric characters except +', async () => {
    const response = await postSettings(app, adminCookie, { whatsapp: '(555) 987-6543' });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.whatsapp, '5559876543');
  });

  it('saves a display name for a profile', async () => {
    const response = await postSettings(app, adminCookie, { profile: 'v', displayName: 'Nana V' });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.profiles.find(p => p.profile === 'v').display_name, 'Nana V');
  });

  it('rejects an invalid profile for display name', async () => {
    const response = await postSettings(app, adminCookie, { profile: 'x', displayName: 'Test' });
    assert.equal(response.status, 400);
  });

  it('denies tablet access to admin settings', async () => {
    const response = await fetch(`${app.url}/api/admin/settings`, { headers: { cookie: tabletCookie } });
    assert.equal(response.status, 403);
  });

  it('serves settings to the paired tablet', async () => {
    await postSettings(app, adminCookie, { whatsapp: '+15551234567' });
    const response = await fetch(`${app.url}/api/settings`, { headers: { cookie: tabletCookie } });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.whatsapp, '+15551234567');
    assert.equal(data.displayName, 'Nana V');
  });

  it('clears the number when empty string is saved', async () => {
    await postSettings(app, adminCookie, { whatsapp: '' });
    const response = await fetch(`${app.url}/api/settings`, { headers: { cookie: tabletCookie } });
    const data = await response.json();
    assert.equal(data.whatsapp, '');
  });
});
