import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout } from 'node:timers/promises';
import { after, before, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { chromePath, launchBrowser, viewports, waitFor } from '../helpers/browser.mjs';
import { openDatabase } from '../../server/db/schema.mjs';
import { adminHeaders, feed, pairTablet, signInAdmin, startApp } from '../helpers/server.mjs';

const publicCities = {
  Texas: [{ name: 'Texas', display_name: 'Texas, United States', lat: '31.48', lon: '-99.33', addresstype: 'state', osm_type: 'relation', osm_id: 114690 }],
  'Cape Town': [{ name: 'Cape Town', display_name: 'Cape Town, South Africa', lat: '-33.9258', lon: '18.4232', addresstype: 'city', osm_type: 'node', osm_id: 100 }],
  Lisbon: [{ name: 'Lisbon', display_name: 'Lisbon, Portugal', lat: '38.7223', lon: '-9.1393', addresstype: 'city', osm_type: 'node', osm_id: 200 }],
};
const oldId = '11111111-1111-1111-1111-111111111111';
const blankTile = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X+Z8AAAAASUVORK5CYII=', 'base64');

describe('world travel map and saved places', { skip: !chromePath && 'Chrome not found' }, () => {
  let app, admin, viewerC, viewerV, browser, provider, adminCookie;
  const queries = [];
  const customHeaders = () => ({ ...adminHeaders(adminCookie), 'content-type': 'application/json' });
  const travelPost = (path, body) => fetch(app.url + path, {
    method: 'POST', headers: customHeaders(), body: JSON.stringify(body),
  });

  before(async () => {
    provider = createServer((req, res) => {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/tiles/')) {
        return res.writeHead(200, { 'Content-Type': 'image/png' }).end(blankTile);
      }
      const query = url.searchParams.get('q');
      queries.push(query);
      assert.match(req.headers['user-agent'], /GrandparentPortal/);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(publicCities[query] ?? []));
    });
    await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
    process.env.BOOKERS_GEOCODER_URL = `http://127.0.0.1:${provider.address().port}/search`;
    process.env.BOOKERS_MAP_TILES = `http://127.0.0.1:${provider.address().port}/tiles/{z}/{x}/{y}.png`;
    app = await startApp({
      prepare: path => {
        const db = openDatabase(path);
        db.prepare(`INSERT INTO photos (id, mime, bytes, caption, sender, album, location, orientation, created, kind)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
          oldId, 'image/jpeg', Buffer.alloc(100), 'Older Cape Town memory', 'Victoria', '', 'Cape Town', 'landscape', '2026-12-01T00:00:00Z', 'photo');
        db.prepare('INSERT INTO photo_recipients (photo_id, member_id) VALUES (?, ?)').run(oldId, 2);
        db.close();
      },
    });
    adminCookie = await signInAdmin(app);
    const c = await pairTablet(app, adminCookie, 2);
    const v = await pairTablet(app, adminCookie, 1);
    viewerC = { cookie: c };
    viewerV = { cookie: v };
    browser = await launchBrowser();
    admin = await browser.newPage({ viewport: viewports.phone, cookie: adminCookie });
  });

  after(async () => {
    await browser?.close();
    await app?.stop();
    if (provider) {
      provider.closeAllConnections();
      await new Promise(resolve => provider.close(resolve));
    }
    delete process.env.BOOKERS_GEOCODER_URL;
    delete process.env.BOOKERS_MAP_TILES;
  });

  it('keeps a legacy label until confirmed and keeps place search admin-only', async () => {
    const [legacy] = await feed(app, viewerC.cookie, 2);
    assert.equal(legacy.location, 'Cape Town');
    assert.equal(legacy.place, null);
    const deny = await fetch(app.url + '/api/admin/travel/search', {
      method: 'POST', headers: { ...customHeaders(), cookie: viewerV.cookie }, body: JSON.stringify({ query: 'Texas' }),
    });
    assert.equal(deny.status, 403);
    assert.deepEqual(queries, []);
    await admin.goto(`${app.url}/admin/manage`, 'Older Cape Town memory');
    await admin.click('Edit location for Older Cape Town memory');
    await admin.click('Memory location');
    await admin.waitForText('No saved places yet.');
    await admin.fill('City or region', 'Cape Town');
    await admin.click('Search places');
    await admin.click('Cape Town, South Africa');
    await admin.click('Save location');
    await waitFor(async () => (await feed(app, viewerC.cookie, 2))[0].place?.name === 'Cape Town', { message: 'confirmed legacy place' });
    assert.equal((await feed(app, viewerV.cookie, 1)).length, 0);
  });

  async function savePlace(query) {
    await setTimeout(1150);
    const result = await travelPost('/api/admin/travel/search', { query });
    assert.equal(result.status, 200);
    const [match] = await result.json();
    const response = await travelPost('/api/admin/travel/places', { id: match.id, query });
    assert.equal(response.status, 200);
    return response.json();
  }

  it('accepts a confirmed place with an upload and reuses it without another lookup', async () => {
    const texas = await savePlace('Texas');
    await admin.goto(`${app.url}/admin/share`, 'Share a memory');
    await admin.chooseFile(new URL('../../public/photos/beach.jpg', import.meta.url).pathname);
    await admin.fill('Caption', 'Texas picnic');
    await admin.click('Location (optional)');
    const savedLabels = () => admin.ev(`[...document.querySelectorAll('dialog[open] .place-results button')].map(button => button.innerText.trim())`);
    await admin.waitForText('Cape Town, South Africa');
    assert.deepEqual(await savedLabels(), [texas.label, 'Cape Town, South Africa']);
    await admin.fill('City or region', 'tex');
    assert.deepEqual(await savedLabels(), [texas.label]);
    await admin.fill('City or region', '');
    assert.deepEqual(await savedLabels(), [texas.label, 'Cape Town, South Africa']);
    await admin.fill('City or region', 'tex');
    await admin.click(texas.label);
    await admin.click('Share memory');
    await admin.waitForText('Memory shared with');
    assert.equal((await feed(app, viewerC.cookie, 2)).find(item => item.caption === 'Texas picnic').place.id, texas.id);
    assert.equal(queries.filter(query => query === 'Texas').length, 1);
  });

  it('uses global saved pins and an independently set current location', async () => {
    const lisbon = await savePlace('Lisbon');
    const current = await travelPost('/api/admin/travel/current', { placeId: lisbon.id });
    assert.equal(current.status, 200);
    const c = await browser.newPage({ viewport: viewports.tablet, cookie: viewerC.cookie });
    await c.goto(app.url, 'bookers.');
    await c.click('Our Travels');
    await waitFor(() => c.ev('document.querySelectorAll(".world-map-pin").length === 3'), { message: 'the Texas, Cape Town and Lisbon pins' });
    await c.click('Find us now');
    await c.waitForText('Lisbon, Portugal');
    await c.waitForText('Where we are now');
    assert(await c.ev('Boolean(document.querySelector(".world-map-pin[title=Lisbon]"))'));
    assert(await c.ev('document.documentElement.scrollHeight === innerHeight'));
    const v = await browser.newPage({ viewport: viewports.phone, cookie: viewerV.cookie });
    await v.goto(app.url, 'bookers.');
    await v.click('Our Travels');
    await waitFor(() => v.ev('document.querySelectorAll(".world-map-pin").length === 2'), { message: 'the shared Texas pin and Lisbon current location' });
    assert.equal(await v.ev('Boolean(document.querySelector(".world-map-pin[title=\'Cape Town\']"))'), false);
    assert(await v.ev('document.documentElement.scrollWidth === innerWidth'));
  });

  it('reloads the saved family location when returning through browser history', async () => {
    await admin.goto(`${app.url}/admin`, 'Family administration');
    await admin.click('Manage Device Content');
    await admin.click('Update location');
    await admin.waitForText('Lisbon, Portugal');
    await admin.ev('history.back()');
    await admin.waitForText('Manage Device Content');

    const change = await travelPost('/api/admin/travel/current', { placeId: null });
    assert.equal(change.status, 200);
    await admin.ev('history.forward()');
    await admin.waitForText('Set the family\'s current location');
    await waitFor(() => admin.ev(
      '/^(Dallas|Hua Hin)$/.test(document.querySelector(\'button[aria-label="Current city or region"]\')?.innerText.trim())',
    ), { message: 'the built-in default after clearing the location' });
    await admin.click('Current city or region');
    await admin.click('Lisbon, Portugal');
    await admin.click('Update location');
    await admin.waitForText('Family location updated.');
    await admin.click('Clear');
    await admin.waitForText('Using the default family location.');
    const settings = await (await fetch(app.url + '/api/travel', { headers: { cookie: adminCookie } })).json();
    assert.equal(settings.current, null);
  });

  it('can save a memory label without putting a pin on the travel map', async () => {
    await admin.goto(`${app.url}/admin/manage`, 'Older Cape Town memory');
    await admin.click('Edit location for Older Cape Town memory');
    await admin.click('Memory location');
    await admin.fill('City or region', 'Sunday lunch');
    await admin.click('Use text only (no map pin)');
    await admin.click('Save location');
    await waitFor(async () => {
      const item = (await feed(app, viewerC.cookie, 2)).find(memory => memory.id === oldId);
      return item?.location === 'Sunday lunch' && item.place === null;
    }, { message: 'the label without a pin' });
  });

  it('keeps the selected default when clearing the current location', async () => {
    await admin.goto(`${app.url}/admin/location`, 'Update location');
    await admin.click('Current city or region');
    await admin.click('Cape Town, South Africa');
    await admin.click('Set default');
    await admin.waitForText('Default location updated.');
    await admin.click('Current city or region');
    await admin.click('Lisbon, Portugal');
    await admin.click('Update location');
    await admin.waitForText('Family location updated.');

    const tablet = await browser.newPage({ viewport: viewports.tablet, cookie: viewerC.cookie });
    await tablet.goto(app.url, 'bookers.');
    await tablet.click('Our Travels');
    await tablet.click('Find us now');
    await tablet.waitForText('Lisbon, Portugal');

    await admin.click('Clear');
    await admin.waitForText('Using the default family location.');
    await admin.goto(`${app.url}/admin/location`, 'Update location');
    await admin.waitForText('Cape Town, South Africa');
    assert.equal(await admin.ev('document.querySelector(\'button[aria-label="Current city or region"]\').innerText.trim()'), 'Cape Town');
    await tablet.click('Find us now');
    await waitFor(() => tablet.ev('document.querySelector(".travel-place-heading")?.innerText.includes("Cape Town")'),
      { message: 'the saved default on the tablet' });
  });

  it('shows the latest six places and finds older places by typing', async () => {
    const db = new DatabaseSync(app.db);
    try {
      const insert = db.prepare('INSERT INTO travel_places (id, name, label, lat, lng, zoom) VALUES (?, ?, ?, 0, 0, 11)');
      for (let index = 1; index <= 7; index++) {
        const name = `Test place ${index}`;
        insert.run(`test-place-${index}`, name, name);
      }
      insert.run('test-dallas', 'Dallas', 'Dallas, Dallas County, Texas, 75201, United States');
      insert.run('test-hua-hin', 'Hua Hin City Municipality', 'Hua Hin City Municipality, Hua Hin District, Prachuap Khiri Khan Province, 77110, Thailand');
    } finally {
      db.close();
    }
    const lookups = queries.length;
    await admin.goto(`${app.url}/admin/location`, 'Update location');
    await admin.click('Current city or region');
    await admin.waitForText('Type to search saved locations.');
    const labels = () => admin.ev(`[...document.querySelectorAll('dialog[open] .place-results button')].map(button => button.innerText.trim())`);
    assert.deepEqual(await labels(), ['Hua Hin, Thailand', 'Dallas, Texas', ...[7, 6, 5, 4].map(index => `Test place ${index}`)]);
    await admin.fill('City or region', 'Dallas County');
    assert.deepEqual(await labels(), ['Dallas, Texas']);
    await admin.fill('City or region', 'Test place 1');
    assert.deepEqual(await labels(), ['Test place 1']);
    assert.equal(queries.length, lookups);
  });
});
