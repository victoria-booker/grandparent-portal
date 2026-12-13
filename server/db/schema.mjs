import { createHash, randomBytes, scrypt } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const digest = value => createHash('sha256').update(value).digest('hex');

const neverExpires = 253402300799000;

const defaultThemes = [
  { name: 'Blue',   primary_color: '#3b6fa0', accent_color: '#5a9fd4', background: '#eef4fa' },
  { name: 'Purple', primary_color: '#6b4c9a', accent_color: '#9b7ec8', background: '#f3eefa' },
  { name: 'Green',  primary_color: '#3a7d44', accent_color: '#5aad60', background: '#eef7ef' },
  { name: 'Rose',   primary_color: '#a0526b', accent_color: '#d47a9b', background: '#faeef3' },
  { name: 'Gold',   primary_color: '#8a6d3b', accent_color: '#c4a265', background: '#faf5ee' },
];

export function openDatabase(path) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');

  createTables(db);
  seedDefaults(db);
  migrateFromLegacy(db);

  return db;
}

function createTables(db) {
  db.exec(`
    -- Themes (must precede family_members for the FK)
    CREATE TABLE IF NOT EXISTS themes (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      primary_color TEXT NOT NULL,
      accent_color TEXT NOT NULL,
      background TEXT NOT NULL
    );

    -- Family members (replaces hardcoded 'v'/'c' profiles)
    CREATE TABLE IF NOT EXISTS family_members (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL DEFAULT '',
      theme_id INTEGER REFERENCES themes(id) ON DELETE SET NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Admin accounts (replaces legacy 'admins' table)
    CREATE TABLE IF NOT EXISTS admin_accounts (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      salt TEXT NOT NULL,
      password_hash TEXT NOT NULL
    );

    -- Auth codes and sessions
    CREATE TABLE IF NOT EXISTS access_codes (
      hash TEXT PRIMARY KEY,
      role TEXT NOT NULL,
      subject TEXT NOT NULL,
      expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      hash TEXT PRIMARY KEY,
      role TEXT NOT NULL,
      subject TEXT NOT NULL,
      expires INTEGER NOT NULL
    );

    -- Photos
    CREATE TABLE IF NOT EXISTS photos (
      id TEXT PRIMARY KEY,
      mime TEXT NOT NULL,
      bytes BLOB NOT NULL,
      caption TEXT NOT NULL,
      sender TEXT NOT NULL,
      album TEXT NOT NULL,
      location TEXT NOT NULL,
      orientation TEXT NOT NULL,
      created TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'photo',
      thumb BLOB,
      place_id TEXT
    );
    CREATE TABLE IF NOT EXISTS photo_recipients (
      photo_id TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
      member_id INTEGER NOT NULL REFERENCES family_members(id) ON DELETE CASCADE,
      PRIMARY KEY (photo_id, member_id)
    );

    -- Mailbox
    CREATE TABLE IF NOT EXISTS mailbox_notes (
      id INTEGER PRIMARY KEY,
      sender TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL,
      created TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mailbox_attachments (
      id INTEGER PRIMARY KEY,
      note_id INTEGER NOT NULL REFERENCES mailbox_notes(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      mime TEXT NOT NULL,
      bytes BLOB NOT NULL,
      file_path TEXT
    );
    CREATE INDEX IF NOT EXISTS mailbox_attachment_notes ON mailbox_attachments(note_id);
    CREATE TABLE IF NOT EXISTS note_recipients (
      note_id INTEGER NOT NULL REFERENCES mailbox_notes(id) ON DELETE CASCADE,
      member_id INTEGER NOT NULL REFERENCES family_members(id) ON DELETE CASCADE,
      read INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (note_id, member_id)
    );

    -- Travel
    CREATE TABLE IF NOT EXISTS travel_places (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      label TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      zoom INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS travel_geocode_cache (
      query TEXT PRIMARY KEY,
      results TEXT NOT NULL,
      expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS travel_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      place_id TEXT NOT NULL
    );

    -- Family-wide settings (singleton row)
    CREATE TABLE IF NOT EXISTS family_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      whatsapp TEXT NOT NULL DEFAULT '',
      timezone TEXT NOT NULL DEFAULT 'America/Chicago',
      departure_date TEXT NOT NULL DEFAULT '',
      family_name TEXT NOT NULL DEFAULT 'Bookers'
    );

    -- Per-member picture frame settings
    CREATE TABLE IF NOT EXISTS frame_settings (
      member_id INTEGER PRIMARY KEY REFERENCES family_members(id) ON DELETE CASCADE,
      activate_after INTEGER NOT NULL DEFAULT 300,
      time_per_photo INTEGER NOT NULL DEFAULT 8,
      photo_source TEXT NOT NULL DEFAULT 'all',
      transition TEXT NOT NULL DEFAULT 'crossfade'
    );
  `);
}

function seedDefaults(db) {
  const hasThemes = db.prepare('SELECT COUNT(*) AS count FROM themes').get().count;
  if (!hasThemes) {
    const insert = db.prepare('INSERT INTO themes (name, primary_color, accent_color, background) VALUES (?, ?, ?, ?)');
    for (const theme of defaultThemes) {
      insert.run(theme.name, theme.primary_color, theme.accent_color, theme.background);
    }
  }
  const hasSettings = db.prepare('SELECT COUNT(*) AS count FROM family_settings').get().count;
  if (!hasSettings) {
    db.prepare('INSERT INTO family_settings (id) VALUES (1)').run();
  }
}

function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some(col => col.name === column);
}

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function migrateFromLegacy(db) {
  const legacyAdmins = hasTable(db, 'admins');
  const legacyProfiles = hasTable(db, 'profile_settings');
  const legacyAppSettings = hasTable(db, 'app_settings');
  const photosHaveGrannyColumns = hasTable(db, 'photos') && hasColumn(db, 'photos', 'granny_v');
  const notesHaveGrannyColumns = hasTable(db, 'mailbox_notes') && hasColumn(db, 'mailbox_notes', 'granny_v');

  const needsMigration = legacyAdmins || photosHaveGrannyColumns;
  if (!needsMigration) return;

  db.exec('BEGIN IMMEDIATE');
  try {
    migrateAdminAccounts(db, legacyAdmins);
    migrateFamilyMembers(db, legacyProfiles);
    migratePhotoRecipients(db, photosHaveGrannyColumns);
    migrateNoteRecipients(db, notesHaveGrannyColumns);
    migrateFamilySettings(db, legacyAppSettings);
    migrateTabletSessions(db);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function migrateAdminAccounts(db, legacyAdmins) {
  if (!legacyAdmins) return;
  const existing = db.prepare('SELECT COUNT(*) AS count FROM admin_accounts').get().count;
  if (existing) return;

  const rows = db.prepare('SELECT name, salt, password FROM admins').all();
  const insert = db.prepare('INSERT OR IGNORE INTO admin_accounts (name, salt, password_hash) VALUES (?, ?, ?)');
  for (const row of rows) {
    insert.run(row.name, row.salt, row.password);
  }
}

function migrateFamilyMembers(db, legacyProfiles) {
  const existing = db.prepare('SELECT COUNT(*) AS count FROM family_members').get().count;
  if (existing) return;

  const blue = db.prepare("SELECT id FROM themes WHERE name = 'Blue'").get();
  const purple = db.prepare("SELECT id FROM themes WHERE name = 'Purple'").get();

  let displayV = '';
  let displayC = '';
  if (legacyProfiles) {
    const profV = db.prepare("SELECT display_name FROM profile_settings WHERE profile = 'v'").get();
    const profC = db.prepare("SELECT display_name FROM profile_settings WHERE profile = 'c'").get();
    displayV = profV?.display_name ?? '';
    displayC = profC?.display_name ?? '';
  }

  db.prepare('INSERT INTO family_members (name, display_name, theme_id, sort_order) VALUES (?, ?, ?, ?)')
    .run('Granny V', displayV, blue?.id ?? null, 1);
  db.prepare('INSERT INTO family_members (name, display_name, theme_id, sort_order) VALUES (?, ?, ?, ?)')
    .run('Granny C', displayC, purple?.id ?? null, 2);
}

function migratePhotoRecipients(db, photosHaveGrannyColumns) {
  if (!photosHaveGrannyColumns) return;
  const existing = db.prepare('SELECT COUNT(*) AS count FROM photo_recipients').get().count;
  if (existing) return;

  const memberV = db.prepare("SELECT id FROM family_members WHERE name = 'Granny V'").get();
  const memberC = db.prepare("SELECT id FROM family_members WHERE name = 'Granny C'").get();
  if (!memberV || !memberC) return;

  const photos = db.prepare('SELECT id, granny_v, granny_c FROM photos').all();
  const insert = db.prepare('INSERT OR IGNORE INTO photo_recipients (photo_id, member_id) VALUES (?, ?)');
  for (const photo of photos) {
    if (photo.granny_v) insert.run(photo.id, memberV.id);
    if (photo.granny_c) insert.run(photo.id, memberC.id);
  }
}

function migrateNoteRecipients(db, notesHaveGrannyColumns) {
  if (!notesHaveGrannyColumns) return;
  const existing = db.prepare('SELECT COUNT(*) AS count FROM note_recipients').get().count;
  if (existing) return;

  const memberV = db.prepare("SELECT id FROM family_members WHERE name = 'Granny V'").get();
  const memberC = db.prepare("SELECT id FROM family_members WHERE name = 'Granny C'").get();
  if (!memberV || !memberC) return;

  const notes = db.prepare('SELECT id, granny_v, granny_c, read_v, read_c FROM mailbox_notes').all();
  const insert = db.prepare('INSERT OR IGNORE INTO note_recipients (note_id, member_id, read) VALUES (?, ?, ?)');
  for (const note of notes) {
    if (note.granny_v) insert.run(note.id, memberV.id, note.read_v);
    if (note.granny_c) insert.run(note.id, memberC.id, note.read_c);
  }
}

function migrateFamilySettings(db, legacyAppSettings) {
  if (!legacyAppSettings) return;
  const whatsapp = db.prepare("SELECT value FROM app_settings WHERE key = 'whatsapp'").get();
  if (whatsapp?.value) {
    db.prepare('UPDATE family_settings SET whatsapp = ? WHERE id = 1').run(whatsapp.value);
  }
}

function migrateTabletSessions(db) {
  const memberV = db.prepare("SELECT id FROM family_members WHERE name = 'Granny V'").get();
  const memberC = db.prepare("SELECT id FROM family_members WHERE name = 'Granny C'").get();
  if (!memberV || !memberC) return;

  db.prepare("UPDATE sessions SET subject = ? WHERE role = 'tablet' AND subject = 'v'")
    .run(String(memberV.id));
  db.prepare("UPDATE sessions SET subject = ? WHERE role = 'tablet' AND subject = 'c'")
    .run(String(memberC.id));

  db.prepare("UPDATE sessions SET expires = ? WHERE role = 'tablet'").run(neverExpires);
}

export { derive, digest, neverExpires };
