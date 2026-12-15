import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { chromePath, launchBrowser, sleep, viewports, waitFor } from '../helpers/browser.mjs';
import { listAdmin, pairTablet, signInAdmin, startApp } from '../helpers/server.mjs';
import { openDatabase } from '../../server/db/schema.mjs';

const photos = name => new URL(`../../public/photos/${name}`, import.meta.url).pathname;
const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const skipBrowser = !chromePath && 'Chrome not found';
const skipVideo = skipBrowser || (!hasFfmpeg && 'ffmpeg not installed (needed to make real test videos)');

describe('sharing photos and videos from the admin page', { skip: skipBrowser }, () => {
  let app, browser, admin, cookie, clips;
  before(async () => {
    app = await startApp({
      prepare: path => {
        const db = openDatabase(path);
        db.prepare('UPDATE family_members SET display_name = ? WHERE id = 1').run('Nana');
        db.prepare(`INSERT INTO photos (id, mime, bytes, caption, sender, album, location, orientation, created, kind)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
          '11111111-1111-1111-1111-111111111111', 'image/jpeg', readFileSync(photos('dinner.jpg')),
          'Christmas Fun!', 'Victoria', 'Old album', '', 'landscape', '2026-12-01T00:00:00Z', 'photo');
        db.prepare('INSERT INTO photo_recipients (photo_id, member_id) VALUES (?, ?)').run('11111111-1111-1111-1111-111111111111', 1);
        db.prepare('INSERT INTO photo_recipients (photo_id, member_id) VALUES (?, ?)').run('11111111-1111-1111-1111-111111111111', 2);
        db.close();
      },
    });
    cookie = await signInAdmin(app);
    browser = await launchBrowser();
    admin = await browser.newPage({ viewport: viewports.phone, cookie });
    if (hasFfmpeg) {
      clips = mkdtempSync(join(tmpdir(), 'bookers-clips-'));
      const make = (name, size, codec) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc=size=${size}:rate=24`,
        '-t', '3', ...codec, join(clips, name)]);
      make('landscape.webm', '640x360', ['-c:v', 'libvpx', '-b:v', '300k']);
      make('portrait.webm', '360x640', ['-c:v', 'libvpx', '-b:v', '300k']);
    }
  });
  after(async () => {
    await browser?.close();
    await app?.stop();
    if (clips) rmSync(clips, { recursive: true, force: true });
  });

  const options = () => admin.ev(`[...document.querySelectorAll('.share-form [aria-label="Album (optional)"].admin-dropdown-options button')].map(o => o.textContent.trim())`);
  // The album list loads in the background after the page appears, so wait for it.
  const expectOptions = async expected => {
    await waitFor(async () => JSON.stringify(await options()) === JSON.stringify(expected),
      { message: `the album dropdown to list ${expected.join(', ')} (saw ${JSON.stringify(await options())})` });
  };
  const finishedChecking = () => waitFor(async () => !(await admin.text()).includes('Checking…'), { timeout: 20000, message: 'the file to be checked' });

  it('uses the family name throughout Admin when the tablet greeting has a different name', async () => {
    await admin.goto(`${app.url}/admin/share`, 'Share a memory');
    await admin.click('To Everyone');
    await admin.waitForText('Granny V');
    assert.doesNotMatch(await admin.text(), /Nana/);
    await admin.click('Granny V');
    assert.ok(await admin.hasButton('To Granny V'));

    await admin.goto(`${app.url}/admin/note`, 'Send a special delivery');
    await admin.click('To Everyone');
    await admin.waitForText('Granny V');
    assert.doesNotMatch(await admin.text(), /Nana/);

    await admin.goto(`${app.url}/admin/tablets`, 'Tablet settings');
    await admin.waitForText('Pair Granny V');
    assert.ok(await admin.hasButton('Preview Granny V'));
    assert.doesNotMatch(await admin.text(), /Nana/);
  });

  async function share({ file, caption, album, newAlbum }) {
    await admin.goto(`${app.url}/admin/share`, 'Share a memory');
    await admin.chooseFile(file);
    await finishedChecking();
    await admin.fill('Caption', caption);
    if (album) {
      await admin.click('Album (optional)');
      await admin.click(album === '__new__' ? 'Add a new album…' : album);
    }
    if (newAlbum) {
      await admin.fill('Album name', newAlbum);
      await admin.click('Create album');
      await admin.waitForText(newAlbum);
    }
    await admin.click('Share memory');
    await admin.waitForText('Memory shared with', 30000);
  }
  const find = async caption => (await listAdmin(app, cookie)).find(item => item.caption === caption);

  it('applies the selected theme to the admin preview and the paired tablet', async () => {
    await admin.goto(`${app.url}/admin/family`, 'Family profiles');
    await admin.click('Granny V');
    await admin.waitForText('Profile and tablet settings');
    const green = await admin.ev(`[...document.querySelectorAll('select option')].find(option => option.text === 'Green').value`);
    await admin.fill('Theme', green);
    await admin.waitForText('Saved.');
    const preview = await browser.newPage({ viewport: viewports.tablet, cookie });
    await preview.goto(app.url + '/?memberId=1', 'Life by the Bookers');
    const tablet = await browser.newPage({ viewport: viewports.tablet, cookie: await pairTablet(app, cookie, 1) });
    await tablet.goto(app.url, 'Life by the Bookers');
    for (const page of [preview, tablet]) {
      await waitFor(() => page.ev(`document.querySelector('.dashboard.family-theme')?.style.getPropertyValue('--family-primary') === '#3a7d44'`),
        { message: 'the saved Green theme' });
    }
    await admin.fill('Theme', '');
    await waitFor(async () => {
      const latest = await (await fetch(app.url + '/api/admin/settings', { headers: { cookie } })).json();
      return latest.members.find(member => member.id === 1).theme_id === null;
    }, { message: 'the theme to be cleared' });
  });

  it('gives photos shared before thumbnails existed a thumbnail automatically', async () => {
    await admin.goto(`${app.url}/admin/manage`, 'Manage memories');
    await admin.waitForText('Christmas Fun!');
    await waitFor(async () => (await listAdmin(app, cookie))[0].has_thumb === 1, { message: 'the old photo to get a thumbnail' });
  });

  it('offers existing albums plus "Add a new album…" in a dropdown', async () => {
    await admin.goto(`${app.url}/admin/share`, 'Share a memory');
    await expectOptions(['Select or create an album', 'Old album', 'Add a new album…']);
  });

  it('opens a dialog for a new album and allows cancellation', async () => {
    await admin.click('Album (optional)');
    await admin.click('Add a new album…');
    await admin.waitForText('Album name');
    assert.equal(await admin.ev(`document.querySelector('dialog[open] button[type="submit"]').disabled`), true);
    await admin.ev(`document.querySelector('dialog[open] button[type="button"]').click()`);
    assert.equal(await admin.ev(`Boolean(document.querySelector('dialog[open]'))`), false);
  });

  it('shares a photo into a brand-new album, with a small thumbnail made in the browser', async () => {
    await share({ file: photos('beach.jpg'), caption: 'Sunset walk', album: '__new__', newAlbum: 'Pool days' });
    const item = await find('Sunset walk');
    assert.equal(item.album, 'Pool days');
    assert.equal(item.kind, 'photo');
    assert.equal(item.has_thumb, 1);
  });

  it('lists the new album once, most recent first', async () => {
    await admin.goto(`${app.url}/admin/share`, 'Share a memory');
    await expectOptions(['Select or create an album', 'Pool days', 'Old album', 'Add a new album…']);
  });

  it('creates an empty album from Manage albums and keeps it after navigating away', async () => {
    await admin.goto(`${app.url}/admin/albums`, 'Manage albums');
    await admin.click('New album');
    await admin.fill('Album name', 'Upcoming trip');
    await admin.click('Create album');
    await admin.goto(`${app.url}/admin/share`, 'Share a memory');
    await expectOptions(['Select or create an album', 'Pool days', 'Old album', 'Upcoming trip', 'Add a new album…']);
  });

  it('shares a video into an existing album with a poster frame', { skip: skipVideo }, async () => {
    await share({ file: join(clips, 'landscape.webm'), caption: 'Splash video', album: 'Pool days' });
    const item = await find('Splash video');
    assert.equal(item.kind, 'video');
    assert.equal(item.album, 'Pool days');
    assert.equal(item.has_thumb, 1, 'the poster frame was captured');
  });

  it('records a portrait video as portrait', { skip: skipVideo }, async () => {
    await share({ file: join(clips, 'portrait.webm'), caption: 'Portrait clip' });
    const tabletCookie = await pairTablet(app, cookie, 1);
    const feed = await (await fetch(`${app.url}/api/photos?memberId=1`, { headers: { cookie: tabletCookie } })).json();
    assert.equal(feed.find(item => item.caption === 'Portrait clip').orientation, 'portrait');
    assert.equal(feed.find(item => item.caption === 'Splash video').orientation, 'landscape');
  });

  it('refuses files that are not photos or videos', async () => {
    await admin.goto(`${app.url}/admin/share`, 'Share a memory');
    await admin.chooseFile(new URL('../../package.json', import.meta.url).pathname);
    await admin.waitForText('Choose a JPEG, PNG, or WebP photo, or an MP4, MOV, or WebM video.');
    assert.equal(await admin.ev(`document.body.innerText.includes('package.json')`), false, 'the bad file is not kept');
  });

  it('refuses a photo over 12 MB before uploading it', async () => {
    const big = join(mkdtempSync(join(tmpdir(), 'bookers-big-')), 'huge.jpg');
    writeFileSync(big, Buffer.alloc(13 * 1024 * 1024, 1));
    await admin.goto(`${app.url}/admin/share`, 'Share a memory');
    await admin.chooseFile(big);
    await admin.waitForText('Choose a photo under 12 MB.');
    rmSync(join(big, '..'), { recursive: true, force: true });
  });

  it('marks videos in the library list', { skip: skipVideo }, async () => {
    await admin.goto(`${app.url}/admin/manage`, 'Manage memories');
    await admin.waitForText('Splash video');
    assert.match(await admin.text(), /Video · /);
  });

  describe('on the tablet', { skip: skipVideo }, () => {
    let tablet;
    before(async () => {
      tablet = await browser.newPage({ viewport: viewports.tablet, cookie: await pairTablet(app, cookie, 1) });
      await tablet.goto(app.url + '/', 'Life by the Bookers');
    });

    it('uses small thumbnails on the Home strip', async () => {
      const sources = await tablet.ev(`[...document.querySelectorAll('.photos img')].map(i => i.getAttribute('src')).filter(s => s.includes('/api/'))`);
      assert.ok(sources.length >= 2);
      assert.ok(sources.every(src => src.includes('/thumb?memberId=1')), JSON.stringify(sources));
    });

    it('counts photos and videos together in an album', async () => {
      await tablet.click('Family Album');
      await tablet.waitForText('Our memories, together.');
      assert.match(await tablet.text(), /Pool days\s*2 photos & videos/);
    });

    it('uses thumbnails in the album grid and shows play badges on videos', async () => {
      await tablet.ev(`[...document.querySelectorAll('.album-cards button')].find(b => b.innerText.startsWith('All memories')).click()`);
      await tablet.waitForText('All albums');
      const sources = await tablet.ev(`[...document.querySelectorAll('.album-grid img')].map(i => i.getAttribute('src')).filter(s => s.includes('/api/'))`);
      assert.ok(sources.length >= 4 && sources.every(src => src.includes('/thumb?memberId=1')));
      assert.equal(await tablet.ev(`document.querySelectorAll('.album-grid .play-badge').length`), 2);
    });

    it('plays a video, with controls and a poster, and lets you seek', async () => {
      await tablet.click('Open video: Splash video');
      const info = await waitFor(() => tablet.ev(`(() => { const v = document.querySelector('.viewer video');
        return v && v.readyState >= 1 ? { duration: v.duration, controls: v.controls, poster: !!v.poster } : null; })()`), { message: 'the video to load' });
      assert.ok(Math.abs(info.duration - 3) < 0.5, `duration ${info.duration}`);
      assert.ok(info.controls && info.poster);
      await tablet.ev(`document.querySelector('.viewer video').play()`);
      await waitFor(() => tablet.ev(`document.querySelector('.viewer video').currentTime > 0.3`), { message: 'playback to advance' });
      await tablet.ev(`document.querySelector('.viewer video').currentTime = 2.2`);
      await waitFor(() => tablet.ev(`document.querySelector('.viewer video').currentTime >= 2.2 && !document.querySelector('.viewer video').error`), { message: 'seeking to work' });
    });

    it('shows a retry when a video fails, and recovers', async () => {
      await tablet.ev(`document.querySelector('.viewer video').dispatchEvent(new Event('error'))`);
      await tablet.waitForText('This video couldn’t play.');
      await tablet.click('Try again');
      await tablet.waitForNoText('This video couldn’t play.');
      await waitFor(() => tablet.ev(`document.querySelector('.viewer video')?.readyState >= 1`), { message: 'the video to reload' });
    });

    it('stops the video when you step to another memory', async () => {
      await tablet.ev(`document.querySelector('.viewer video').play()`);
      await tablet.click('Next photo or video');
      await sleep(300);
      assert.equal(await tablet.ev(`[...document.querySelectorAll('video')].some(v => !v.paused)`), false);
    });
  });
});
