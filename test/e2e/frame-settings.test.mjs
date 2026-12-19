// PR-M-01: the per-member Photo Frame settings in Admin must be saved and must drive the tablet's idle frame.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { chromePath, launchBrowser, waitFor } from '../helpers/browser.mjs';
import { fakeJpeg, pairTablet, signInAdmin, startApp, uploadPhoto } from '../helpers/server.mjs';

const json = (cookie, header) => ({ cookie, [header]: '1', 'content-type': 'application/json' });
const frameSrc = page => page.ev(`document.querySelector('.idle-frame img')?.getAttribute('src') ?? null`);
const hasFrame = page => page.ev(`!!document.querySelector('.idle-frame')`);

async function sendSpecialDelivery(app, admin) {
  const root = '/api/admin/mailbox/uploads';
  const bytes = fakeJpeg(2000);
  const call = (path, body) => fetch(app.url + path, { method: 'POST', headers: json(admin, 'x-bookers-action'), body: JSON.stringify(body) });
  const job = await (await call(root, { files: [{ name: 'special.jpg', size: bytes.length }] })).json();
  const chunk = await fetch(`${app.url}${root}/${job.id}/chunk?index=0&offset=0`, {
    method: 'POST', headers: { cookie: admin, 'x-bookers-action': '1', 'content-type': 'application/octet-stream' }, body: bytes,
  });
  assert.equal(chunk.status, 200);
  assert.equal((await call(`${root}/${job.id}/prepare`, {})).status, 202);
  await waitFor(async () => (await (await call(`${root}/${job.id}/status`, {})).json()).state === 'ready', { message: 'delivery to be ready' });
  const sent = await call('/api/admin/mailbox', { sender: 'Z', audience: 'both', subject: 'Special one', message: '', uploadId: job.id });
  assert.equal(sent.status, 201);
}

describe('Photo Frame settings', { skip: !chromePath && 'Chrome not found' }, () => {
  let app, admin, chrome, tablet, adminPage;
  const setFrame = body => fetch(`${app.url}/api/admin/members/1/frame`, { method: 'POST', headers: json(admin, 'x-bookers-upload'), body: JSON.stringify(body) });
  const getFrame = async () => (await fetch(`${app.url}/api/admin/members/1/frame`, { headers: { cookie: admin } })).json();

  before(async () => {
    app = await startApp();
    admin = await signInAdmin(app);
    const tabletCookie = await pairTablet(app, admin, 1);
    await uploadPhoto(app, admin, { caption: 'Pool party', recipients: [1] });
    await uploadPhoto(app, admin, { caption: 'Sunset view', recipients: [1] });
    assert.equal((await setFrame({ activate_after: 30, time_per_photo: 3, photo_source: 'all', transition: 'slide' })).status, 200);
    chrome = await launchBrowser();
    tablet = await chrome.newPage({ cookie: tabletCookie, url: app.url + '/' });
    await tablet.waitForText('Life by the Bookers', 15000);
  });

  after(async () => {
    chrome?.close();
    await app?.stop();
  });

  it('starts the picture frame after the configured idle delay, not the old five minutes', async () => {
    const started = Date.now();
    assert.equal(await hasFrame(tablet), false);
    await waitFor(() => hasFrame(tablet), { timeout: 45000, interval: 250, message: 'the idle frame' });
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 40000, `frame appeared after ${elapsed} ms; expected about 30 s`);
  });

  it('uses the configured transition and time per photo', async () => {
    const animation = () => tablet.ev(`getComputedStyle(document.querySelector('.idle-frame img')).animationName`);
    const motion = value => tablet.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
    assert.equal(await tablet.ev(`document.querySelector('.idle-frame').dataset.transition`), 'slide');
    await motion('no-preference');
    assert.equal(await animation(), 'frame-photo-slide');
    await motion('reduce');
    assert.equal(await animation(), 'frame-photo-in', 'reduced motion falls back to the gentle fade');
    await motion('');
    let current = await frameSrc(tablet);
    const changes = [];
    for (let i = 0; i < 2; i++) {
      await waitFor(async () => (await frameSrc(tablet)) !== current, { timeout: 8000, interval: 100, message: 'the next photo' });
      current = await frameSrc(tablet);
      changes.push(Date.now());
    }
    const gap = changes[1] - changes[0];
    assert.ok(gap > 2400 && gap < 4500, `photos changed ${gap} ms apart; expected about 3 s`);
  });

  it('shows only Special Delivery photos when that source is chosen, with no transition', async () => {
    await sendSpecialDelivery(app, admin);
    assert.equal((await setFrame({ photo_source: 'special', transition: 'none' })).status, 200);
    await tablet.goto(app.url + '/', 'Life by the Bookers');
    await tablet.ev(`window.__bookers_enterIdle()`);
    await waitFor(async () => (await frameSrc(tablet))?.includes('/api/mailbox/attachments/'), { message: 'a Special Delivery photo in the frame' });
    assert.equal(await tablet.ev(`document.querySelector('.idle-frame').dataset.transition`), 'none');
    assert.equal(await tablet.ev(`getComputedStyle(document.querySelector('.idle-frame img')).animationName`), 'none');
  });

  it('saves Admin edits and shows an error, with the saved value restored, when a save is rejected', async () => {
    adminPage = await chrome.newPage({ cookie: admin, url: app.url + '/admin' });
    await adminPage.click('Family Profiles');
    await adminPage.click('Granny V');
    await adminPage.click('Photo Frame');
    await adminPage.waitForText('Time per photo');

    await adminPage.fill('Time per photo', '7');
    await waitFor(async () => (await getFrame()).time_per_photo === 7, { message: 'the Admin edit to be saved' });

    await adminPage.fill('Activate after', '5');
    await adminPage.waitForText('Choose picture frame settings within the allowed ranges.');
    const shown = () => adminPage.ev(`[...document.querySelectorAll('label')].find(l => l.innerText.includes('Activate after')).querySelector('input').value`);
    await waitFor(async () => (await shown()) === '30', { message: 'the saved value to be shown again' });
    assert.equal((await getFrame()).activate_after, 30);
  });
});
