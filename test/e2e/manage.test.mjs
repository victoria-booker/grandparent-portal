import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { chromePath, launchBrowser, viewports, waitFor } from '../helpers/browser.mjs';
import { fakeJpeg, fakeMp4, listAdmin, pairTablet, signInAdmin, startApp, uploadPhoto, uploadVideo } from '../helpers/server.mjs';

const photo = readFileSync(new URL('../../public/photos/beach.jpg', import.meta.url));

describe('managing shared memories', { skip: !chromePath && 'Chrome not found' }, () => {
  let app, browser, admin, cookie, tabletCookie, ids;
  before(async () => {
    app = await startApp();
    cookie = await signInAdmin(app);
    ids = {};
    // 23 photos: 1–8 "Pool days", 9–13 "Dallas trip", the rest no album; every 4th is in Dallas.
    for (let n = 1; n <= 23; n++) {
      const num = String(n).padStart(2, '0');
      const album = n <= 8 ? 'Pool days' : n <= 13 ? 'Dallas trip' : '';
      ids[n] = (await uploadPhoto(app, cookie, { caption: `Beach ${num}`, album, location: n % 4 === 0 ? 'Dallas' : 'Houston', bytes: photo })).id;
    }
    await uploadVideo(app, cookie, { caption: 'Splash clip', album: 'Pool days', thumb: fakeJpeg(300), bytes: fakeMp4() });
    await uploadVideo(app, cookie, { caption: 'Second clip', bytes: fakeMp4(), thumb: fakeJpeg(300) });
    browser = await launchBrowser();
    admin = await browser.newPage({ viewport: viewports.phone, cookie });
    tabletCookie = await pairTablet(app, cookie, 1);
    await admin.goto(`${app.url}/admin/manage`, 'Manage memories');
  });
  after(async () => {
    await browser?.close();
    await app?.stop();
  });

  const label = () => admin.ev(`document.querySelector('.library-bar span')?.innerText`);
  const rows = () => admin.ev(`document.querySelectorAll('.published ul li').length`);
  const search = value => admin.setValue('input[type=search]', value);
  async function choose(label, option) {
    await admin.click(label);
    assert.equal(await admin.ev(`(() => {
      const trigger = [...document.querySelectorAll('.admin-dropdown-trigger')]
        .find(button => button.getAttribute('aria-label') === ${JSON.stringify(label)});
      const menu = document.getElementById(trigger.getAttribute('aria-controls'));
      const choice = [...menu.querySelectorAll('button')]
        .find(button => button.innerText.trim() === ${JSON.stringify(option)});
      choice?.click();
      return Boolean(choice);
    })()`), true);
  }
  const total = async () => (await listAdmin(app, cookie)).length;
  const settle = ms => waitFor(async () => (await label()) !== undefined, { timeout: ms });

  describe('browsing', () => {
    it('shows 10 at a time with a count and a pager', async () => {
      assert.equal(await rows(), 10);
      assert.equal(await label(), '1–10 of 25 memories');
      assert.match(await admin.text(), /Page 1 of 3/);
      assert.equal(await admin.ev(`[...document.querySelectorAll('.pager button')].find(b => b.innerText === 'Previous').disabled`), true);
    });

    it('moves through the pages and back', async () => {
      await admin.click('Next');
      assert.equal(await label(), '11–20 of 25 memories');
      await admin.click('Next');
      assert.equal(await rows(), 5);
      assert.equal(await label(), '21–25 of 25 memories');
      assert.equal(await admin.ev(`[...document.querySelectorAll('.pager button')].find(b => b.innerText === 'Next').disabled`), true);
      await admin.click('Previous');
      assert.match(await admin.text(), /Page 2 of 3/);
    });

    it('searches captions and goes back to page 1', async () => {
      await search('beach 07');
      assert.equal(await label(), '1 match');
      assert.equal(await rows(), 1);
    });

    it('searches places and album names too', async () => {
      await search('dallas');
      assert.equal(await label(), '9 matches', 'five in Dallas plus five in the Dallas trip album, one in both');
    });

    it('says so when nothing matches, and clears the search', async () => {
      await search('zzz');
      await admin.waitForText('No memories match that search');
      await admin.click('Clear search');
      assert.equal(await label(), '1–10 of 25 memories');
    });

    it('filters by album, by no album, and by type', async () => {
      await choose('Filter by album', 'Dallas trip');
      assert.equal(await label(), '5 matches');
      await choose('Filter by album', 'No album');
      assert.match(await label(), /^(\d+ matches|1–10 of \d+ matches)$/);
      await choose('Filter by album', 'All albums');
      await choose('Filter by type', 'Videos only');
      assert.equal(await label(), '2 matches');
      assert.match(await admin.text(), /Video/);
      await choose('Filter by type', 'Photos only');
      assert.equal(await label(), '1–10 of 23 matches');
      await choose('Filter by type', 'Photos & videos');
    });

    it('changes a memory’s album through the same dropdown', async () => {
      const album = async () => (await listAdmin(app, cookie)).find(item => item.id === ids[23]).album;
      await choose('Album for Beach 23', 'Pool days');
      await waitFor(async () => (await album()) === 'Pool days', { message: 'the updated album' });
      await choose('Album for Beach 23', 'No album');
      await waitFor(async () => (await album()) === '', { message: 'the removed album' });
    });
  });

  describe('deleting', () => {
    it('does nothing when the confirmation is cancelled', async () => {
      await search('beach 07');
      admin.dialogAnswer = { accept: false, promptText: '' };
      await admin.click('Delete Beach 07');
      assert.match(admin.dialogs.at(-1).message, /Delete "Beach 07"\?.*can't be undone/);
      assert.equal(await total(), 25);
    });

    it('deletes one memory and says so', async () => {
      admin.dialogAnswer = { accept: true, promptText: '' };
      await admin.click('Delete Beach 07');
      await admin.waitForText('Deleted 1 memory.');
      assert.equal(await total(), 24);
      assert.ok(!(await listAdmin(app, cookie)).some(item => item.caption === 'Beach 07'));
      await search('');
      await waitFor(async () => (await label()) === '1–10 of 24 memories', { message: 'the list to update' });
    });

    it('shows checkboxes in select mode and hides the single Delete buttons', async () => {
      await admin.click('Select');
      assert.equal(await admin.ev(`document.querySelectorAll('.pick').length`), 10);
      assert.equal(await admin.ev(`document.querySelectorAll('.memory-delete').length`), 0);
      assert.equal(await admin.ev(`[...document.querySelectorAll('.library-bar button')].find(b => b.innerText.startsWith('Delete selected')).disabled`), true);
    });

    it('selects a whole page and keeps everything if the confirmation is cancelled', async () => {
      await admin.click('Select this page');
      await admin.waitForText('Delete selected (10)');
      admin.dialogAnswer = { accept: false, promptText: '' };
      await admin.click('Delete selected (10)');
      assert.match(admin.dialogs.at(-1).message, /Delete 10 memories\?/);
      assert.equal(await total(), 24);
    });

    it('deletes the selection', async () => {
      admin.dialogAnswer = { accept: true, promptText: '' };
      await admin.click('Delete selected (10)');
      await admin.waitForText('Deleted 10 memories.');
      assert.equal(await total(), 14);
      assert.ok((await admin.text()).includes('Delete selected (0)'), 'the selection is cleared');
    });

    it('steps back a page when the last page is emptied', async () => {
      await admin.click('Done');
      assert.match(await admin.text(), /Page 1 of 2/);
      await admin.click('Next');
      const onLastPage = await rows();
      await admin.click('Select');
      await admin.click('Select this page');
      await admin.click(`Delete selected (${onLastPage})`);
      await waitFor(async () => (await total()) === 14 - onLastPage, { message: 'the deletions to finish' });
      await waitFor(async () => (await rows()) > 0, { message: 'the list to show a valid page again' });
      assert.ok(!/Page 2 of/.test(await admin.text()));
    });
  });

  describe('on the tablet', () => {
    let tablet;
    before(async () => {
      tablet = await browser.newPage({ viewport: viewports.tablet, cookie: tabletCookie });
      await tablet.goto(app.url + '/', 'Life by the Bookers');
      await tablet.click('Family Album');
      await tablet.waitForText('Our memories, together.');
      await tablet.ev(`[...document.querySelectorAll('.album-cards button')].find(b => b.innerText.startsWith('All memories')).click()`);
      await tablet.waitForText('All albums');
    });

    it('closes the viewer by itself when the memory on screen is deleted', async () => {
      await tablet.ev(`document.querySelector('.album-grid button').click()`);
      await waitFor(() => tablet.ev(`document.querySelector('dialog.viewer').open`), { message: 'the viewer to open' });
      const caption = await tablet.ev(`document.querySelector('.viewer footer strong').innerText`);
      const target = (await listAdmin(app, cookie)).find(item => item.caption === caption);
      assert.ok(target, `"${caption}" is an uploaded memory`);
      await fetch(`${app.url}/api/admin/photos/${target.id}`, { method: 'DELETE', headers: { cookie, 'x-bookers-upload': '1' } });
      await waitFor(() => tablet.ev(`!document.querySelector('dialog.viewer').open`), { timeout: 20000, message: 'the viewer to close (feed refreshes every 10 s)' });
      const labels = await tablet.ev(`[...document.querySelectorAll('.album-grid button')].map(b => b.getAttribute('aria-label')).join('|')`);
      assert.ok(!labels.includes(caption), 'the deleted memory left the grid');
    });

    it('returns to the album list when the album it is viewing is emptied', async () => {
      const remaining = await listAdmin(app, cookie);
      const album = remaining.find(item => item.album)?.album;
      assert.ok(album, 'at least one album is left to empty');
      await tablet.click('All albums');
      await tablet.ev(`[...document.querySelectorAll('.album-cards button')].find(b => b.innerText.startsWith(${JSON.stringify(album)})).click()`);
      await waitFor(async () => (await tablet.ev(`document.querySelector('h1').innerText`)) === album, { message: `inside ${album}` });
      for (const item of remaining.filter(entry => entry.album === album)) {
        await fetch(`${app.url}/api/admin/photos/${item.id}`, { method: 'DELETE', headers: { cookie, 'x-bookers-upload': '1' } });
      }
      await tablet.waitForText('Our memories, together.', 20000);
    });
  });
});
