import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import sharp from 'sharp';
import { chromePath, launchBrowser, viewports, waitFor } from '../helpers/browser.mjs';
import { pairTablet, signInAdmin, startApp } from '../helpers/server.mjs';

describe('configuring the Call Z portrait', { skip: !chromePath && 'Chrome not found' }, () => {
  let app, browser, admin, tablet, file;
  before(async () => {
    app = await startApp();
    const cookie = await signInAdmin(app);
    const tabletCookie = await pairTablet(app, cookie, 1);
    file = join(app.dir, 'portrait.png');
    await sharp({ create: { width: 800, height: 600, channels: 3, background: '#3269a8' } }).png().toFile(file);
    browser = await launchBrowser();
    admin = await browser.newPage({ viewport: viewports.phone, cookie });
    tablet = await browser.newPage({ viewport: viewports.tablet, cookie: tabletCookie });
    await admin.goto(app.url + '/admin/content', 'Manage Device Content');
    await admin.click('Call Z profile photo');
    await admin.waitForText('Shown above Call Z on every family tablet.');
    await tablet.goto(app.url + '/', 'Call Z');
  });
  after(async () => { await browser?.close(); await app?.stop(); });

  const source = () => tablet.ev("document.querySelector('.call-station img')?.getAttribute('src')");
  const loaded = () => tablet.ev("document.querySelector('.call-station img')?.naturalWidth > 0");

  it('lets an admin upload a picture and resets the tablet without changing the Call Z action', async () => {
    assert.match(await source(), /photos\/z\.jpg$/);
    assert(await admin.ev("getComputedStyle(document.querySelector('.call-z-mini-preview')).borderTopLeftRadius !== '0px'"));
    assert.equal(await admin.ev("getComputedStyle(document.querySelector('.call-z-mini-preview .call-station')).borderTopWidth"), '0px');
    await admin.chooseFile(file);
    await admin.waitForText('Your new photo is not saved yet.');
    assert.match(await source(), /photos\/z\.jpg$/);
    const previewSource = () => admin.ev("document.querySelector('.call-z-mini-preview img').getAttribute('src')");
    assert.match(await previewSource(), /^blob:/);
    assert.equal(await admin.ev("document.querySelector('.call-z-mini-preview .call-station-preview-button').innerText.trim()"), 'Call Z');
    await waitFor(async () => (await admin.ev("document.querySelector('.call-z-mini-preview img').naturalWidth")) === 800,
      { message: 'selected image to render in the inline preview' });
    await admin.ev("document.querySelector('.call-z-mini-preview img').dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowLeft', bubbles:true}))");
    assert.equal(await admin.ev("document.querySelector('.call-z-mini-preview img').style.objectPosition"), '55% 50%');
    await admin.click('Center');
    assert.equal(await admin.ev("document.querySelector('.call-z-mini-preview img').style.objectPosition"), '50% 50%');
    await admin.click('Cancel');
    assert.match(await previewSource(), /photos\/z\.jpg$/);
    assert.match(await source(), /photos\/z\.jpg$/);
    await admin.chooseFile(file);
    await admin.waitForText('Your new photo is not saved yet.');
    await admin.click('Save photo');
    await admin.waitForText('Profile photo updated.');
    await waitFor(async () => /api\/settings\/profile-photo\?v=/.test(await source()) && await loaded(),
      { timeout: 45000, message: 'new portrait on the paired tablet' });
    assert.ok((await tablet.text()).includes('Call Z'));
    await admin.click('Adjust photo');
    await admin.waitForText('Your adjustments are not saved yet.');
    assert.match(await previewSource(), /profile-photo\/source/);
    await admin.click('Cancel');
    await admin.click('Restore default photo');
    await admin.waitForText('Default photo restored.');
    await waitFor(async () => /photos\/z\.jpg$/.test(await source()) && await loaded(),
      { timeout: 45000, message: 'default portrait restored on paired tablet' });
  });
});


