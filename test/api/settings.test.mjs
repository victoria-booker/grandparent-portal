import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { pairTablet, signInAdmin, startApp } from '../helpers/server.mjs';

const adminJson = cookie => ({ cookie, 'x-bookers-upload': '1', 'content-type': 'application/json' });

describe('admin member and picture-frame writes', () => {
  let app, admin, tablet;
  const frameUrl = id => `${app.url}/api/admin/members/${id}/frame`;
  const getFrame = async id => (await fetch(frameUrl(id), { headers: { cookie: admin } })).json();
  const postFrame = (id, body, headers = adminJson(admin)) =>
    fetch(frameUrl(id), { method: 'POST', headers, body: JSON.stringify(body) });

  before(async () => {
    app = await startApp();
    admin = await signInAdmin(app);
    tablet = await pairTablet(app, admin, 1);
  });
  after(() => app.stop());

  it('rejects cross-origin-style member writes without the admin form header or a JSON body', async () => {
    const body = JSON.stringify({ name: 'Uninvited' });
    const plain = await fetch(app.url + '/api/admin/members', { method: 'POST', headers: { cookie: admin, 'content-type': 'text/plain' }, body });
    assert.equal(plain.status, 400);
    const noHeader = await fetch(app.url + '/api/admin/members', { method: 'POST', headers: { cookie: admin, 'content-type': 'application/json' }, body });
    assert.equal(noHeader.status, 400);
    const wrongType = await fetch(app.url + '/api/admin/members', { method: 'POST', headers: { cookie: admin, 'x-bookers-upload': '1', 'content-type': 'text/plain' }, body });
    assert.equal(wrongType.status, 400);
    const settings = await (await fetch(app.url + '/api/admin/settings', { headers: { cookie: admin } })).json();
    assert.ok(!settings.members.some(member => member.name === 'Uninvited'));
  });

  it('adds a member from the admin form', async () => {
    const response = await fetch(app.url + '/api/admin/members', { method: 'POST', headers: adminJson(admin), body: JSON.stringify({ name: 'Cousin Z' }) });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).name, 'Cousin Z');
  });

  it('rejects frame writes without the admin form header or a JSON body', async () => {
    const before = await getFrame(1);
    assert.equal((await postFrame(1, { time_per_photo: 20 }, { cookie: admin, 'content-type': 'text/plain' })).status, 400);
    assert.equal((await postFrame(1, { time_per_photo: 20 }, { cookie: admin, 'content-type': 'application/json' })).status, 400);
    assert.deepEqual(await getFrame(1), before);
  });

  it('saves the values the admin page sends and returns them', async () => {
    const response = await postFrame(1, { activate_after: 60, time_per_photo: 5, photo_source: 'special', transition: 'slide' });
    assert.equal(response.status, 200);
    const expected = { activate_after: 60, time_per_photo: 5, photo_source: 'special', transition: 'slide' };
    assert.deepEqual(await response.json(), expected);
    assert.deepEqual(await getFrame(1), expected);
  });

  it('rejects out-of-range or unknown values and keeps the saved settings', async () => {
    const saved = await getFrame(1);
    for (const bad of [
      { activate_after: 10 }, { activate_after: 4000 }, { activate_after: 45.5 }, { time_per_photo: 2 },
      { time_per_photo: 61 }, { time_per_photo: 'soon' }, { photo_source: 'everything' }, { transition: 'spin' },
    ]) {
      const response = await postFrame(1, bad);
      assert.equal(response.status, 400, JSON.stringify(bad));
    }
    assert.deepEqual(await getFrame(1), saved);
  });

  it('returns 404 for an unknown member', async () => {
    assert.equal((await fetch(frameUrl(999), { headers: { cookie: admin } })).status, 404);
    assert.equal((await postFrame(999, { time_per_photo: 5 })).status, 404);
  });

  it("sends each tablet its own member's frame settings", async () => {
    await postFrame(2, { activate_after: 600, time_per_photo: 15, photo_source: 'all', transition: 'none' });
    const settings = await (await fetch(app.url + '/api/settings', { headers: { cookie: tablet } })).json();
    assert.deepEqual(settings.frame, { activate_after: 60, time_per_photo: 5, photo_source: 'special', transition: 'slide' });
  });
});
