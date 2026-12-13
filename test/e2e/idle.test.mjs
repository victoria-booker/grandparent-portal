import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { chromePath, launchBrowser, sleep, waitFor } from '../helpers/browser.mjs';
import { fakeJpeg, pairTablet, signInAdmin, startApp, uploadPhoto } from '../helpers/server.mjs';

const enterIdle = page => page.ev(`window.__bookers_enterIdle()`);
const exitIdle = page => page.ev(`window.__bookers_exitIdle()`);
const hasFrame = page => page.ev(`!!document.querySelector('.idle-frame')`);
const tapFrame = page => page.ev(`document.querySelector('.idle-frame').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);

describe('Idle picture frame', () => {
  let app, chrome, tablet;

  before(async () => {
    app = await startApp();
    const adminCookie = await signInAdmin(app, app.code);
    const tabletCookie = await pairTablet(app, adminCookie, 'v');
    await uploadPhoto(app, adminCookie, { caption: 'Pool party', album: 'Fun', location: 'Hua Hin', recipients: ['v'] });
    await uploadPhoto(app, adminCookie, { caption: 'Sunset view', album: 'Fun', location: 'Bangkok', recipients: ['v'] });
    chrome = await launchBrowser();
    tablet = await chrome.newPage({ cookie: tabletCookie, url: app.url + '/' });
    await tablet.waitForText('Life by the Bookers', 15000);
  });

  after(async () => {
    chrome?.close();
    app?.stop();
  });

  it('shows the dashboard with no idle frame initially', async () => {
    assert.equal(await hasFrame(tablet), false);
    assert.ok((await tablet.text()).includes('Life by the Bookers'));
  });

  it('enters idle mode via the test hook', async () => {
    await enterIdle(tablet);
    await sleep(400);
    assert.equal(await hasFrame(tablet), true, 'idle frame should appear');
  });

  it('displays a photo caption and a tap hint', async () => {
    const caption = await tablet.ev(`document.querySelector('.frame-caption strong')?.innerText`);
    const hint = await tablet.ev(`document.querySelector('.frame-caption small')?.innerText`);
    assert.ok(caption?.length > 0, 'should have a caption');
    assert.match(hint, /tap/i, 'should show tap-to-return hint');
  });

  it('covers the full viewport', async () => {
    const rect = await tablet.ev(`JSON.parse(JSON.stringify(document.querySelector('.idle-frame').getBoundingClientRect()))`);
    assert.equal(rect.x, 0);
    assert.equal(rect.y, 0);
    assert.ok(rect.width > 400, `width ${rect.width} should be large`);
    assert.ok(rect.height > 300, `height ${rect.height} should be large`);
  });

  it('exits idle on a tap and returns to Home without triggering controls', async () => {
    await tapFrame(tablet);
    await sleep(400);
    assert.equal(await hasFrame(tablet), false, 'frame should disappear');
    assert.ok((await tablet.text()).includes('Life by the Bookers'), 'should be on Home');
    assert.equal(await tablet.ev(`!!document.querySelector('.album-page')`), false, 'no album page');
    assert.equal(await tablet.ev(`document.querySelector('dialog.viewer')?.open`), false, 'no viewer open');
  });

  it('can re-enter and exit idle repeatedly', async () => {
    for (let i = 0; i < 3; i++) {
      await enterIdle(tablet);
      await sleep(200);
      assert.equal(await hasFrame(tablet), true, `round ${i + 1}: should be idle`);
      await tapFrame(tablet);
      await sleep(300);
      assert.equal(await hasFrame(tablet), false, `round ${i + 1}: should exit`);
    }
  });

  it('does not show videos in the frame', async () => {
    await enterIdle(tablet);
    await sleep(200);
    assert.equal(await tablet.ev(`!!document.querySelector('.idle-frame video')`), false, 'no video element');
    await tapFrame(tablet);
    await sleep(200);
  });

  it('stays on the current page after exiting idle from Family Album', async () => {
    await tablet.click('Family Album');
    await tablet.waitForText('Our memories, together.');
    await enterIdle(tablet);
    await sleep(300);
    assert.equal(await hasFrame(tablet), true);
    await tapFrame(tablet);
    await sleep(400);
    assert.equal(await hasFrame(tablet), false);
    assert.ok((await tablet.text()).includes('Our memories, together.'), 'should still be on Family Album');
    await tablet.click('Home');
    await tablet.waitForText('Life by the Bookers');
  });
});
