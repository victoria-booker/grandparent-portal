import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { chromePath, launchBrowser, sleep, viewports, waitFor } from '../helpers/browser.mjs';
import { fakeJpeg, fakeMp4, pairTablet, signInAdmin, startApp, uploadPhoto, uploadVideo } from '../helpers/server.mjs';

const photo = readFileSync(new URL('../../public/photos/beach.jpg', import.meta.url));

describe('the Family Album on the tablet', { skip: !chromePath && 'Chrome not found' }, () => {
  let app, browser, tablet;
  before(async () => {
    app = await startApp();
    const admin = await signInAdmin(app);
    // Oldest first, so the first spelling of an album name is the one that sticks.
    await uploadPhoto(app, admin, { caption: 'Sunset walk', album: 'Family adventures', bytes: photo });
    await uploadPhoto(app, admin, { caption: 'Pool splash', album: 'family adventures', bytes: photo });
    await uploadVideo(app, admin, { caption: 'Splash clip', album: 'Family adventures', bytes: fakeMp4(), thumb: fakeJpeg(300) });
    await uploadPhoto(app, admin, { caption: 'Our new place', album: 'Our Thailand home', bytes: photo });
    await uploadPhoto(app, admin, { caption: 'No album photo', bytes: photo });
    browser = await launchBrowser();
    tablet = await browser.newPage({ viewport: viewports.tablet, cookie: await pairTablet(app, admin, 'v') });
    await tablet.goto(app.url + '/', 'Life by the Bookers');
  });
  after(async () => {
    await browser?.close();
    await app?.stop();
  });

  const cards = () => tablet.ev(`[...document.querySelectorAll('.album-cards button')].map(b => b.innerText.replace(/\\s+/g, ' ').trim())`);
  const gridLabels = () => tablet.ev(`[...document.querySelectorAll('.album-grid button')].map(b => b.getAttribute('aria-label'))`);

  it('opens from the sidebar with a heading and an All memories card first', async () => {
    await tablet.click('Family Album');
    await tablet.waitForText('Our memories, together.');
    const list = await cards();
    assert.match(list[0], /^All memories \d+ photos & videos$/);
  });

  it('groups photos into albums, ignoring capitalisation, with correct counts', async () => {
    const list = await cards();
    assert.ok(list.includes('Family adventures 3 photos & videos'), JSON.stringify(list));
    assert.ok(list.includes('Our Thailand home 1 photo'), JSON.stringify(list));
    assert.equal(list.filter(card => /^family adventures/i.test(card)).length, 1, 'one album, not two');
  });

  it('shows an album as a grid with its count and a way back', async () => {
    await tablet.click('Family adventures 3 photos & videos');
    await tablet.waitForText('All albums');
    assert.equal(await tablet.ev(`document.querySelector('h1').innerText`), 'Family adventures');
    assert.ok((await tablet.text()).includes('3 photos & videos'));
    assert.equal((await gridLabels()).length, 3);
  });

  it('downloads selected photos and a full album as ZIP files', async () => {
    const directory = join(app.dir, 'downloads');
    mkdirSync(directory);
    await tablet.cdp('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: directory });

    async function download(label, filename, expected, excluded = []) {
      await tablet.click(label);
      const path = join(directory, filename);
      await waitFor(() => existsSync(path), { message: filename });
      const bytes = readFileSync(path);
      assert.equal(bytes.readUInt32LE(), 0x04034b50);
      assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50);
      assert.equal(bytes.readUInt16LE(bytes.length - 12), expected.length);
      for (const name of expected) assert(bytes.includes(Buffer.from(name)), name);
      for (const name of excluded) assert(!bytes.includes(Buffer.from(name)), name);
    }

    await tablet.click('Select photos');
    await tablet.click('Select photo: Pool splash');
    assert.equal(await tablet.ev("document.querySelector('[aria-label=\"Select photo: Pool splash\"]').getAttribute('aria-pressed')"), 'true');
    await download('Download selected (1)', 'Family adventures selected photos.zip',
      ['Pool splash.jpg'], ['Sunset walk.jpg', 'Splash clip.mp4']);
    await tablet.click('Cancel selection');
    await download('Download album', 'Family adventures.zip', ['Sunset walk.jpg', 'Pool splash.jpg', 'Splash clip.mp4']);
  });

  it('marks videos with a play badge', async () => {
    assert.equal(await tablet.ev(`document.querySelectorAll('.album-grid .play-badge').length`), 1);
    assert.ok((await gridLabels()).some(label => label.startsWith('Open video:')));
  });

  it('opens a photo full-screen with its details and focuses Back', async () => {
    await tablet.click('Open photo: Pool splash');
    assert(await tablet.hasButton('Download photo'));
    assert(await tablet.ev(`(() => {
      const download = document.querySelector('.viewer-download');
      return download.hasAttribute('download') && download.href === document.querySelector('.viewer-media img').src;
    })()`));
    await waitFor(() => tablet.ev(`document.querySelector('dialog.viewer').open`), { message: 'the viewer to open' });
    const viewer = await tablet.ev(`document.querySelector('dialog.viewer').innerText`);
    assert.match(viewer, /Pool splash/);
    assert.match(viewer, /Victoria/);
    assert.match(viewer, /\d of 3/);
    assert.equal(await tablet.ev(`document.activeElement?.innerText?.trim()`), 'Back to album');
    await tablet.waitForText('Ask your family to connect your phone.');
    assert(await tablet.ev("document.querySelector('.phone-send-button').disabled"));
    assert(await tablet.ev(`(() => {
      const send = document.querySelector('.phone-send-button').getBoundingClientRect();
      const download = document.querySelector('.viewer-download').getBoundingClientRect();
      const hint = document.querySelector('.phone-send-hint').getBoundingClientRect();
      return Math.abs(send.top - download.top) < 1 && hint.top >= Math.max(send.bottom, download.bottom);
    })()`));
  });

  it('steps with the buttons and the arrow keys, wrapping around', async () => {
    const caption = () => tablet.ev(`document.querySelector('.viewer footer strong').innerText`);
    const first = await caption();
    await tablet.click('Next photo or video');
    const second = await caption();
    assert.notEqual(second, first);
    await tablet.ev(`document.querySelector('dialog.viewer').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))`);
    assert.equal(await caption(), first);
    await tablet.click('Previous photo or video');
    await tablet.click('Next photo or video');
    assert.equal(await caption(), first);
  });

  it('shows a video player when the item is a video', async () => {
    await tablet.click('Back to album');
    await tablet.click('Open video: Splash clip');
    await waitFor(() => tablet.ev(`!!document.querySelector('.viewer video[controls]')`), { message: 'a video player' });
    assert.equal(await tablet.ev(`document.querySelectorAll('.viewer .viewer-media img').length`), 0);
  });

  it('keeps a photo that is opened right after the viewer closes', async () => {
    // Closing fires its event a moment later; it must not wipe a photo opened in between.
    await tablet.ev(`(() => {
      document.querySelector('dialog.viewer').close();
      document.querySelector('[aria-label^="Open photo:"]').click();
    })()`);
    await sleep(400);
    assert.equal(await tablet.ev(`document.querySelector('dialog.viewer').open`), true);
    assert.ok((await tablet.ev(`document.querySelector('dialog.viewer').innerText`)).includes('Back to album'));
  });

  it('closes the viewer back to the album grid', async () => {
    await tablet.click('Back to album');
    assert.equal(await tablet.ev(`document.querySelector('dialog.viewer').open`), false);
    await waitFor(() => tablet.ev(`document.querySelectorAll('.viewer video').length === 0`), { message: 'the video to be removed so it stops playing' });
    assert.ok((await tablet.text()).includes('All albums'));
  });

  it('goes back to all albums, to Home, and to the album from the Home link', async () => {
    await tablet.click('All albums');
    await tablet.waitForText('Our memories, together.');
    await tablet.click('Home');
    await tablet.waitForText('Life by the Bookers');
    await tablet.click('View family album');
    await tablet.waitForText('Our memories, together.');
  });

  it('keeps videos off the Home carousel', async () => {
    await tablet.click('Home');
    await tablet.waitForText('Life by the Bookers');
    assert.ok(!(await tablet.text()).includes('Splash clip'));
  });
});
