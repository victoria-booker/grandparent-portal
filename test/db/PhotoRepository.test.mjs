import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { after, before, describe, it } from 'node:test';
import { openDatabase } from '../../server/db/schema.mjs';
import { createPhotoRepository } from '../../server/db/PhotoRepository.mjs';

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'bookers-photo-'));
  const path = join(dir, 'test.sqlite');
  const db = openDatabase(path);
  const mediaDir = join(dir, 'media');
  const repo = createPhotoRepository(db, mediaDir);
  return { dir, db, repo };
}

const jpegHeader = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 16, 74, 70, 73, 70, 0, 1]);

describe('PhotoRepository', () => {
  let ctx, memberV, memberC;
  before(() => {
    ctx = fresh();
    ctx.db.prepare("INSERT OR IGNORE INTO family_members (name, display_name, sort_order) VALUES ('Granny V', '', 1)").run();
    ctx.db.prepare("INSERT OR IGNORE INTO family_members (name, display_name, sort_order) VALUES ('Granny C', '', 2)").run();
    memberV = ctx.db.prepare("SELECT id FROM family_members WHERE name = 'Granny V'").get();
    memberC = ctx.db.prepare("SELECT id FROM family_members WHERE name = 'Granny C'").get();
  });
  after(() => rmSync(ctx.dir, { recursive: true, force: true }));

  it('inserts a photo with recipients', () => {
    const id = ctx.repo.insertPhoto({
      mime: 'image/jpeg', bytes: jpegHeader, caption: 'Test photo',
      sender: 'Bobby', album: 'Family', location: 'Home',
      orientation: 'landscape', thumb: null, placeId: null,
      recipientIds: [memberV.id, memberC.id],
    });
    assert.equal(typeof id, 'string');
    assert.equal(id.length, 36);
  });

  it('lists photos for a member via junction table', () => {
    const photos = ctx.repo.listForMember(memberV.id);
    assert.ok(photos.length >= 1);
    assert.equal(photos[0].caption, 'Test photo');
  });

  it('gets full photo for authorized member', () => {
    const photos = ctx.repo.listForMember(memberV.id);
    const full = ctx.repo.getForMember(photos[0].id, memberV.id);
    assert.ok(full);
    assert.equal(full.mime, 'image/jpeg');
  });

  it('denies photo for non-recipient member', () => {
    const onlyForV = ctx.repo.insertPhoto({
      mime: 'image/jpeg', bytes: jpegHeader, caption: 'V only',
      sender: 'Bobby', album: 'Private', location: '', orientation: 'portrait',
      thumb: null, placeId: null, recipientIds: [memberV.id],
    });
    const result = ctx.repo.getForMember(onlyForV, memberC.id);
    assert.equal(result, undefined);
  });

  it('lists photos for admin with recipient info', () => {
    const list = ctx.repo.listForAdmin();
    assert.ok(list.length >= 2);
    const first = list[0];
    assert.ok(Array.isArray(first.recipients));
    assert.ok(first.recipients.length >= 1);
    assert.equal(typeof first.recipients[0].name, 'string');
  });

  it('changes album', () => {
    const photos = ctx.repo.listForMember(memberV.id);
    const changed = ctx.repo.changeAlbum(photos[0].id, 'New Album');
    assert.ok(changed);
    const updated = ctx.repo.listForMember(memberV.id);
    assert.ok(updated.some(p => p.album === 'New Album'));
  });

  it('deletes a photo', async () => {
    const id = ctx.repo.insertPhoto({
      mime: 'image/jpeg', bytes: jpegHeader, caption: 'To delete',
      sender: 'Bobby', album: 'Trash', location: '', orientation: 'portrait',
      thumb: null, placeId: null, recipientIds: [memberV.id],
    });
    const deleted = await ctx.repo.deletePhoto(id);
    assert.ok(deleted);
    assert.equal(ctx.repo.getForMember(id, memberV.id), undefined);
  });

  it('sets and retrieves thumbnails', () => {
    const photos = ctx.repo.listForMember(memberV.id);
    const id = photos[0].id;
    ctx.repo.setThumb(id, Buffer.from('fakethumb'));
    const thumb = ctx.repo.getThumbForMember(id, memberV.id);
    assert.ok(thumb);
  });
});
