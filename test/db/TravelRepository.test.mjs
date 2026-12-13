import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { after, before, describe, it } from 'node:test';
import { openDatabase } from '../../server/db/schema.mjs';
import { createTravelRepository } from '../../server/db/TravelRepository.mjs';

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'bookers-travel-'));
  const path = join(dir, 'test.sqlite');
  const db = openDatabase(path);
  const repo = createTravelRepository(db);
  return { dir, db, repo };
}

const testPlace = {
  id: 'relation-12345', name: 'Dallas', label: 'Dallas, Texas, United States',
  lat: 32.776, lng: -96.797, zoom: 11,
};

describe('TravelRepository', () => {
  let ctx;
  before(() => { ctx = fresh(); });
  after(() => rmSync(ctx.dir, { recursive: true, force: true }));

  it('starts with no current place', () => {
    assert.equal(ctx.repo.getCurrentPlace(), null);
  });

  it('saves and retrieves a place', () => {
    const saved = ctx.repo.savePlace(testPlace);
    assert.equal(saved.name, 'Dallas');
    assert.equal(saved.lat, 32.776);
  });

  it('lists all places', () => {
    const places = ctx.repo.listPlaces();
    assert.ok(places.length >= 1);
    assert.ok(places.some(p => p.name === 'Dallas'));
  });

  it('sets and gets current place', () => {
    ctx.repo.setCurrentPlace(testPlace.id);
    const current = ctx.repo.getCurrentPlace();
    assert.equal(current.name, 'Dallas');
  });

  it('clears current place', () => {
    ctx.repo.setCurrentPlace(null);
    assert.equal(ctx.repo.getCurrentPlace(), null);
  });

  it('caches and retrieves search results', () => {
    const now = Date.now();
    const results = [testPlace];
    ctx.repo.cacheSearch('dallas', results, now);
    const cached = ctx.repo.getCachedSearch('dallas', now);
    assert.deepEqual(cached, results);
  });

  it('returns null for expired cache', () => {
    const longAgo = Date.now() - 31 * 86400000;
    ctx.repo.cacheSearch('expired', [testPlace], longAgo);
    const cached = ctx.repo.getCachedSearch('expired', Date.now());
    assert.equal(cached, null);
  });

  it('searches local places', () => {
    const results = ctx.repo.searchLocal('dallas');
    assert.ok(results.length >= 1);
    assert.equal(results[0].name, 'Dallas');
  });

  it('updates photo location', () => {
    ctx.db.prepare("INSERT OR IGNORE INTO family_members (name, display_name, sort_order) VALUES ('Granny V', '', 1)").run();
    const memberV = ctx.db.prepare("SELECT id FROM family_members WHERE name = 'Granny V'").get();
    ctx.db.prepare(`INSERT INTO photos (id, mime, bytes, caption, sender, album, location, orientation, created, kind)
      VALUES ('photo-loc-test', 'image/jpeg', X'FF', 'loc test', 'Bobby', '', '', 'landscape', datetime('now'), 'photo')`).run();
    ctx.db.prepare('INSERT INTO photo_recipients (photo_id, member_id) VALUES (?, ?)').run('photo-loc-test', memberV.id);
    const changed = ctx.repo.updatePhotoLocation('photo-loc-test', 'Dallas, TX', testPlace.id);
    assert.ok(changed);
    const photo = ctx.db.prepare('SELECT location, place_id FROM photos WHERE id = ?').get('photo-loc-test');
    assert.equal(photo.location, 'Dallas, TX');
    assert.equal(photo.place_id, testPlace.id);
  });
});
