import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { after, before, describe, it } from 'node:test';
import { openDatabase } from '../../server/db/schema.mjs';

function tmpDb() {
  const dir = mkdtempSync(join(tmpdir(), 'bookers-schema-'));
  const path = join(dir, 'test.sqlite');
  return { dir, path };
}

describe('schema — fresh database', () => {
  let db, tmp;
  before(() => {
    tmp = tmpDb();
    db = openDatabase(tmp.path);
  });
  after(() => rmSync(tmp.dir, { recursive: true, force: true }));

  it('creates all expected tables', () => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map(r => r.name);
    assert.deepEqual(tables, [
      'access_codes', 'admin_accounts', 'album_cover_images', 'albums', 'family_members', 'family_settings',
      'frame_settings', 'mailbox_attachments', 'mailbox_notes', 'note_recipients',
      'photo_comments', 'photo_recipients', 'photos', 'schema_version', 'sessions', 'sqlite_sequence', 'themes',
      'travel_default', 'travel_geocode_cache', 'travel_places', 'travel_settings',
    ]);
  });

  it('seeds the default themes', () => {
    const themes = db.prepare('SELECT name FROM themes ORDER BY id').all().map(r => r.name);
    assert.deepEqual(themes, ['Blue', 'Purple', 'Green', 'Rose', 'Gold', 'Red']);
  });

  it('seeds each theme with colors', () => {
    const blue = db.prepare("SELECT * FROM themes WHERE name = 'Blue'").get();
    assert.equal(blue.primary_color, '#3b6fa0');
    assert.equal(blue.accent_color, '#5a9fd4');
    assert.equal(blue.background, '#eef4fa');
  });

  it('creates the family_settings singleton', () => {
    const settings = db.prepare('SELECT * FROM family_settings').get();
    assert.equal(settings.id, 1);
    assert.equal(settings.whatsapp, '');
    assert.equal(settings.timezone, 'America/Chicago');
    assert.equal(settings.family_name, 'Bookers');
  });

  it('seeds default family members on a fresh install', () => {
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM family_members').get().c, 2);
  });

  it('starts with no admin accounts on a fresh install', () => {
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM admin_accounts').get().c, 0);
  });

  it('enforces family_settings singleton constraint', () => {
    assert.throws(() => db.prepare('INSERT INTO family_settings (id) VALUES (2)').run());
  });

  it('enforces unique family member names', () => {
    db.prepare("INSERT INTO family_members (name) VALUES ('Aunt May')").run();
    assert.throws(() => db.prepare("INSERT INTO family_members (name) VALUES ('Aunt May')").run());
  });

  it('cascades photo_recipients on photo delete', () => {
    const memberId = db.prepare("INSERT INTO family_members (name) VALUES ('Uncle Ben') RETURNING id").get().id;
    db.prepare("INSERT INTO photos (id, mime, bytes, caption, sender, album, location, orientation, created) VALUES ('test-cascade', 'image/jpeg', X'FF', 'Test', 'Admin', '', '', 'landscape', '2026-01-01')").run();
    db.prepare('INSERT INTO photo_recipients (photo_id, member_id) VALUES (?, ?)').run('test-cascade', memberId);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM photo_recipients WHERE photo_id = 'test-cascade'").get().c, 1);
    db.prepare("DELETE FROM photos WHERE id = 'test-cascade'").run();
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM photo_recipients WHERE photo_id = 'test-cascade'").get().c, 0);
  });

  it('cascades note_recipients on note delete', () => {
    const memberId = db.prepare("SELECT id FROM family_members WHERE name = 'Uncle Ben'").get().id;
    const noteId = db.prepare("INSERT INTO mailbox_notes (sender, message, created) VALUES ('Admin', 'Test', '2026-01-01') RETURNING id").get().id;
    db.prepare('INSERT INTO note_recipients (note_id, member_id) VALUES (?, ?)').run(noteId, memberId);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM note_recipients WHERE note_id = ?').get(noteId).c, 1);
    db.prepare('DELETE FROM mailbox_notes WHERE id = ?').run(noteId);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM note_recipients WHERE note_id = ?').get(noteId).c, 0);
  });

  it('cascades frame_settings on member delete', () => {
    const memberId = db.prepare("SELECT id FROM family_members WHERE name = 'Uncle Ben'").get().id;
    db.prepare('INSERT INTO frame_settings (member_id) VALUES (?)').run(memberId);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM frame_settings WHERE member_id = ?').get(memberId).c, 1);
    db.prepare("DELETE FROM family_members WHERE name = 'Uncle Ben'").run();
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM frame_settings WHERE member_id = ?').get(memberId).c, 0);
  });

  it('sets theme_id to null when theme is deleted', () => {
    const themeId = db.prepare("INSERT INTO themes (name, primary_color, accent_color, background) VALUES ('Test', '#000', '#111', '#222') RETURNING id").get().id;
    const memberId = db.prepare("INSERT INTO family_members (name, theme_id) VALUES ('Theme Test', ?) RETURNING id").get(themeId).id;
    db.prepare('DELETE FROM themes WHERE id = ?').run(themeId);
    const member = db.prepare('SELECT theme_id FROM family_members WHERE id = ?').get(memberId);
    assert.equal(member.theme_id, null);
  });
});

describe('schema — seed defaults', () => {
  let db, tmp;

  before(() => {
    tmp = tmpDb();
    db = openDatabase(tmp.path);
  });
  after(() => rmSync(tmp.dir, { recursive: true, force: true }));

  it('seeds Granny V and Granny C as default members', () => {
    const members = db.prepare('SELECT name, display_name, sort_order FROM family_members ORDER BY sort_order').all();
    assert.equal(members.length, 2);
    assert.equal(members[0].name, 'Granny V');
    assert.equal(members[0].display_name, 'Granny V');
    assert.equal(members[1].name, 'Granny C');
    assert.equal(members[1].display_name, 'Granny C');
  });

  it('assigns Blue theme to Granny V and Purple to Granny C', () => {
    const v = db.prepare("SELECT t.name AS theme FROM family_members m JOIN themes t ON t.id = m.theme_id WHERE m.name = 'Granny V'").get();
    const c = db.prepare("SELECT t.name AS theme FROM family_members m JOIN themes t ON t.id = m.theme_id WHERE m.name = 'Granny C'").get();
    assert.equal(v.theme, 'Blue');
    assert.equal(c.theme, 'Purple');
  });

  it('seeds family_settings singleton', () => {
    const settings = db.prepare('SELECT * FROM family_settings WHERE id = 1').get();
    assert.ok(settings);
    assert.equal(settings.timezone, 'America/Chicago');
    assert.equal(settings.family_name, 'Bookers');
  });

  it('is idempotent — running again changes nothing', () => {
    const before = {
      members: db.prepare('SELECT COUNT(*) AS c FROM family_members').get().c,
      themes: db.prepare('SELECT COUNT(*) AS c FROM themes').get().c,
    };
    openDatabase(tmp.path);
    const after = {
      members: db.prepare('SELECT COUNT(*) AS c FROM family_members').get().c,
      themes: db.prepare('SELECT COUNT(*) AS c FROM themes').get().c,
    };
    assert.deepEqual(before, after);
  });
});

describe('schema — frame_settings defaults', () => {
  let db, tmp;
  before(() => {
    tmp = tmpDb();
    db = openDatabase(tmp.path);
    db.prepare("INSERT INTO family_members (name) VALUES ('Test')").run();
    const memberId = db.prepare("SELECT id FROM family_members WHERE name = 'Test'").get().id;
    db.prepare('INSERT INTO frame_settings (member_id) VALUES (?)').run(memberId);
  });
  after(() => rmSync(tmp.dir, { recursive: true, force: true }));

  it('applies sensible defaults', () => {
    const memberId = db.prepare("SELECT id FROM family_members WHERE name = 'Test'").get().id;
    const frame = db.prepare('SELECT * FROM frame_settings WHERE member_id = ?').get(memberId);
    assert.equal(frame.activate_after, 300);
    assert.equal(frame.time_per_photo, 8);
    assert.equal(frame.photo_source, 'all');
    assert.equal(frame.transition, 'crossfade');
  });
});
