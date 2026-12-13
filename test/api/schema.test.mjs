import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { after, before, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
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

  it('creates all 15 tables', () => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map(r => r.name);
    assert.deepEqual(tables, [
      'access_codes', 'admin_accounts', 'family_members', 'family_settings',
      'frame_settings', 'mailbox_attachments', 'mailbox_notes', 'note_recipients',
      'photo_recipients', 'photos', 'sessions', 'themes',
      'travel_geocode_cache', 'travel_places', 'travel_settings',
    ]);
  });

  it('seeds 5 default themes', () => {
    const themes = db.prepare('SELECT name FROM themes ORDER BY id').all().map(r => r.name);
    assert.deepEqual(themes, ['Blue', 'Purple', 'Green', 'Rose', 'Gold']);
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

  it('starts with no family members on a fresh install', () => {
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM family_members').get().c, 0);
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

describe('schema — migration from legacy database', () => {
  let db, tmp;

  before(() => {
    tmp = tmpDb();
    const legacy = new DatabaseSync(tmp.path);
    legacy.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE admins (name TEXT PRIMARY KEY, salt TEXT NOT NULL, password TEXT NOT NULL);
      INSERT INTO admins VALUES ('Victoria', 'salt1', 'hash1');
      INSERT INTO admins VALUES ('Bobby', 'salt2', 'hash2');

      CREATE TABLE photos (
        id TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes BLOB NOT NULL,
        caption TEXT NOT NULL, sender TEXT NOT NULL, album TEXT NOT NULL,
        location TEXT NOT NULL, orientation TEXT NOT NULL, created TEXT NOT NULL,
        granny_v INTEGER NOT NULL, granny_c INTEGER NOT NULL,
        kind TEXT NOT NULL DEFAULT 'photo', thumb BLOB, place_id TEXT,
        CHECK (granny_v = 1 OR granny_c = 1)
      );
      INSERT INTO photos VALUES ('photo-1', 'image/jpeg', X'FF', 'Both grannies', 'Victoria', 'Holiday', 'Texas', 'landscape', '2026-12-01', 1, 1, 'photo', NULL, NULL);
      INSERT INTO photos VALUES ('photo-2', 'image/jpeg', X'FF', 'Only V', 'Bobby', '', 'Thailand', 'portrait', '2026-12-02', 1, 0, 'photo', NULL, NULL);

      CREATE TABLE access_codes (hash TEXT PRIMARY KEY, role TEXT NOT NULL, subject TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE sessions (hash TEXT PRIMARY KEY, role TEXT NOT NULL, subject TEXT NOT NULL, expires INTEGER NOT NULL);
      INSERT INTO sessions VALUES ('admin-hash', 'admin', 'Victoria', 9999999999999);
      INSERT INTO sessions VALUES ('tablet-hash', 'tablet', 'v', 253402300799000);

      CREATE TABLE mailbox_notes (
        id INTEGER PRIMARY KEY, sender TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '', message TEXT NOT NULL, created TEXT NOT NULL,
        granny_v INTEGER NOT NULL, granny_c INTEGER NOT NULL,
        read_v INTEGER NOT NULL DEFAULT 0, read_c INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO mailbox_notes VALUES (1, 'Victoria', 'Hello', 'Hi Granny!', '2026-12-01', 1, 1, 1, 0);
      INSERT INTO mailbox_notes VALUES (2, 'Bobby', 'Update', 'News', '2026-12-02', 0, 1, 0, 1);

      CREATE TABLE mailbox_attachments (
        id INTEGER PRIMARY KEY, note_id INTEGER NOT NULL REFERENCES mailbox_notes(id) ON DELETE CASCADE,
        name TEXT NOT NULL, mime TEXT NOT NULL, bytes BLOB NOT NULL, file_path TEXT
      );
      CREATE INDEX mailbox_attachment_notes ON mailbox_attachments(note_id);

      CREATE TABLE profile_settings (
        profile TEXT PRIMARY KEY CHECK (profile IN ('v', 'c')),
        whatsapp TEXT NOT NULL DEFAULT '',
        display_name TEXT NOT NULL DEFAULT ''
      );
      INSERT INTO profile_settings VALUES ('v', '', 'Nana V');
      INSERT INTO profile_settings VALUES ('c', '', '');

      CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');
      INSERT INTO app_settings VALUES ('whatsapp', '15551234567');

      CREATE TABLE travel_places (id TEXT PRIMARY KEY, name TEXT NOT NULL, label TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, zoom INTEGER NOT NULL);
      CREATE TABLE travel_geocode_cache (query TEXT PRIMARY KEY, results TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE travel_settings (id INTEGER PRIMARY KEY CHECK (id = 1), place_id TEXT NOT NULL);
    `);
    legacy.close();

    db = openDatabase(tmp.path);
  });
  after(() => rmSync(tmp.dir, { recursive: true, force: true }));

  it('migrates admin accounts with password_hash column', () => {
    const admins = db.prepare('SELECT name, salt, password_hash FROM admin_accounts ORDER BY name').all();
    assert.equal(admins.length, 2);
    assert.equal(admins[1].name, 'Victoria');
    assert.equal(admins[1].salt, 'salt1');
    assert.equal(admins[1].password_hash, 'hash1');
  });

  it('creates family members from legacy profiles', () => {
    const members = db.prepare('SELECT name, display_name, sort_order FROM family_members ORDER BY sort_order').all();
    assert.equal(members.length, 2);
    assert.equal(members[0].name, 'Granny V');
    assert.equal(members[0].display_name, 'Nana V');
    assert.equal(members[1].name, 'Granny C');
    assert.equal(members[1].display_name, '');
  });

  it('assigns Blue theme to Granny V and Purple to Granny C', () => {
    const v = db.prepare("SELECT t.name AS theme FROM family_members m JOIN themes t ON t.id = m.theme_id WHERE m.name = 'Granny V'").get();
    const c = db.prepare("SELECT t.name AS theme FROM family_members m JOIN themes t ON t.id = m.theme_id WHERE m.name = 'Granny C'").get();
    assert.equal(v.theme, 'Blue');
    assert.equal(c.theme, 'Purple');
  });

  it('migrates photo recipients from granny_v/granny_c columns', () => {
    const memberV = db.prepare("SELECT id FROM family_members WHERE name = 'Granny V'").get();
    const memberC = db.prepare("SELECT id FROM family_members WHERE name = 'Granny C'").get();

    const photo1 = db.prepare('SELECT member_id FROM photo_recipients WHERE photo_id = ? ORDER BY member_id').all('photo-1');
    assert.equal(photo1.length, 2);
    assert.deepEqual(photo1.map(r => r.member_id), [memberV.id, memberC.id]);

    const photo2 = db.prepare('SELECT member_id FROM photo_recipients WHERE photo_id = ?').all('photo-2');
    assert.equal(photo2.length, 1);
    assert.equal(photo2[0].member_id, memberV.id);
  });

  it('migrates note recipients with read status', () => {
    const memberV = db.prepare("SELECT id FROM family_members WHERE name = 'Granny V'").get();
    const memberC = db.prepare("SELECT id FROM family_members WHERE name = 'Granny C'").get();

    const note1 = db.prepare('SELECT member_id, read FROM note_recipients WHERE note_id = 1 ORDER BY member_id').all();
    assert.equal(note1.length, 2);
    assert.equal(note1.find(r => r.member_id === memberV.id).read, 1);
    assert.equal(note1.find(r => r.member_id === memberC.id).read, 0);

    const note2 = db.prepare('SELECT member_id, read FROM note_recipients WHERE note_id = 2 ORDER BY member_id').all();
    assert.equal(note2.length, 1);
    assert.equal(note2[0].member_id, memberC.id);
    assert.equal(note2[0].read, 1);
  });

  it('migrates WhatsApp number to family_settings', () => {
    const settings = db.prepare('SELECT whatsapp FROM family_settings WHERE id = 1').get();
    assert.equal(settings.whatsapp, '15551234567');
  });

  it('updates tablet session subjects to member IDs', () => {
    const memberV = db.prepare("SELECT id FROM family_members WHERE name = 'Granny V'").get();
    const tablet = db.prepare("SELECT subject FROM sessions WHERE hash = 'tablet-hash'").get();
    assert.equal(tablet.subject, String(memberV.id));
  });

  it('leaves admin sessions unchanged', () => {
    const admin = db.prepare("SELECT subject FROM sessions WHERE hash = 'admin-hash'").get();
    assert.equal(admin.subject, 'Victoria');
  });

  it('is idempotent — running again changes nothing', () => {
    const before = {
      members: db.prepare('SELECT COUNT(*) AS c FROM family_members').get().c,
      admins: db.prepare('SELECT COUNT(*) AS c FROM admin_accounts').get().c,
      photoRecip: db.prepare('SELECT COUNT(*) AS c FROM photo_recipients').get().c,
      noteRecip: db.prepare('SELECT COUNT(*) AS c FROM note_recipients').get().c,
      themes: db.prepare('SELECT COUNT(*) AS c FROM themes').get().c,
    };
    openDatabase(tmp.path);
    const after = {
      members: db.prepare('SELECT COUNT(*) AS c FROM family_members').get().c,
      admins: db.prepare('SELECT COUNT(*) AS c FROM admin_accounts').get().c,
      photoRecip: db.prepare('SELECT COUNT(*) AS c FROM photo_recipients').get().c,
      noteRecip: db.prepare('SELECT COUNT(*) AS c FROM note_recipients').get().c,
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
