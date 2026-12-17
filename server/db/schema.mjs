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
  { name: 'Red',    primary_color: '#9c3038', accent_color: '#e66e76', background: '#fbecee' },
];

export function openDatabase(path) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');

  createTables(db);
  seedDefaults(db);
  runMigrations(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS album_cover_images (
      album_id INTEGER PRIMARY KEY REFERENCES albums(id) ON DELETE CASCADE,
      version TEXT NOT NULL,
      mime TEXT NOT NULL,
      bytes BLOB NOT NULL
    );
  `);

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
      phone_number TEXT NOT NULL DEFAULT '',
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

    CREATE TABLE IF NOT EXISTS albums (
      id INTEGER PRIMARY KEY,
      name_key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL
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

    CREATE TABLE IF NOT EXISTS photo_comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      photo_id TEXT NOT NULL,
      author_name TEXT NOT NULL,
      author_role TEXT NOT NULL DEFAULT 'tablet',
      body TEXT NOT NULL,
      created TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_comments_target ON photo_comments(photo_id);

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
    CREATE TABLE IF NOT EXISTS travel_default (
      id INTEGER PRIMARY KEY CHECK (id = 1), place_id TEXT NOT NULL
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

// --- Migrations ---
// Each migration runs once. The schema_version table tracks which have run.
// Add new migrations at the end of the array. Never remove or reorder them.
const migrations = [
  {
    name: 'photos_v1_to_v2_recipients',
    run(db) {
      const cols = db.prepare("PRAGMA table_info(photos)").all().map(c => c.name);
      if (!cols.includes('granny_v')) return;
      db.exec('ALTER TABLE photos RENAME TO photos_old');
      db.exec(`CREATE TABLE photos (
        id TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes BLOB NOT NULL,
        caption TEXT NOT NULL, sender TEXT NOT NULL, album TEXT NOT NULL,
        location TEXT NOT NULL, orientation TEXT NOT NULL, created TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'photo', thumb BLOB, place_id TEXT
      )`);
      db.exec(`INSERT INTO photos SELECT id,mime,bytes,caption,sender,album,location,orientation,created,kind,thumb,place_id FROM photos_old`);
      const rows = db.prepare('SELECT id, granny_v, granny_c FROM photos_old').all();
      const ins = db.prepare('INSERT INTO photo_recipients (photo_id, member_id) VALUES (?, ?)');
      for (const r of rows) {
        if (r.granny_v) ins.run(r.id, 1);
        if (r.granny_c) ins.run(r.id, 2);
      }
      db.exec('DROP TABLE photos_old');
    },
  },
  {
    name: 'fix_photo_recipients_fk',
    description: 'Rebuild photo_recipients FK after rename broke it',
    run(db) {
      // After renaming photos→photos_old, SQLite rewrote the FK in
      // photo_recipients to point at photos_old. Dropping photos_old
      // left a dangling reference. Rebuild the table with the correct FK.
      const rows = db.prepare('SELECT photo_id, member_id FROM photo_recipients').all();
      db.exec('DROP TABLE photo_recipients');
      db.exec(`CREATE TABLE photo_recipients (
        photo_id TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
        member_id INTEGER NOT NULL REFERENCES family_members(id) ON DELETE CASCADE,
        PRIMARY KEY (photo_id, member_id)
      )`);
      const ins = db.prepare('INSERT INTO photo_recipients (photo_id, member_id) VALUES (?, ?)');
      for (const r of rows) ins.run(r.photo_id, r.member_id);
    },
  },
  {
    name: 'mailbox_notes_v1_to_v2_recipients',
    run(db) {
      const cols = db.prepare("PRAGMA table_info(mailbox_notes)").all().map(c => c.name);
      if (!cols.includes('granny_v')) return;
      db.exec('ALTER TABLE mailbox_notes RENAME TO mailbox_notes_old');
      db.exec(`CREATE TABLE mailbox_notes (
        id INTEGER PRIMARY KEY, sender TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '',
        message TEXT NOT NULL, created TEXT NOT NULL
      )`);
      db.exec(`INSERT INTO mailbox_notes SELECT id, sender, subject, message, created FROM mailbox_notes_old`);
      // Also rebuild note_recipients to avoid the FK rename problem
      db.exec('DROP TABLE IF EXISTS note_recipients');
      db.exec(`CREATE TABLE note_recipients (
        note_id INTEGER NOT NULL REFERENCES mailbox_notes(id) ON DELETE CASCADE,
        member_id INTEGER NOT NULL REFERENCES family_members(id) ON DELETE CASCADE,
        read INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (note_id, member_id)
      )`);
      const rows = db.prepare('SELECT id, granny_v, granny_c, read_v, read_c FROM mailbox_notes_old').all();
      const ins = db.prepare('INSERT INTO note_recipients (note_id, member_id, read) VALUES (?, ?, ?)');
      for (const r of rows) {
        if (r.granny_v) ins.run(r.id, 1, r.read_v ?? 0);
        if (r.granny_c) ins.run(r.id, 2, r.read_c ?? 0);
      }
      // Rebuild mailbox_attachments FK too (same rename problem)
      const atts = db.prepare('SELECT id, note_id, name, mime, bytes, file_path FROM mailbox_attachments').all();
      db.exec('DROP TABLE mailbox_attachments');
      db.exec(`CREATE TABLE mailbox_attachments (
        id INTEGER PRIMARY KEY, note_id INTEGER NOT NULL REFERENCES mailbox_notes(id) ON DELETE CASCADE,
        name TEXT NOT NULL, mime TEXT NOT NULL, bytes BLOB NOT NULL, file_path TEXT
      )`);
      db.exec('CREATE INDEX mailbox_attachment_notes ON mailbox_attachments(note_id)');
      const insAtt = db.prepare('INSERT INTO mailbox_attachments (id, note_id, name, mime, bytes, file_path) VALUES (?, ?, ?, ?, ?, ?)');
      for (const a of atts) insAtt.run(a.id, a.note_id, a.name, a.mime, a.bytes, a.file_path);
      db.exec('DROP TABLE mailbox_notes_old');
    },
  },
  {
    name: 'member_phone_numbers',
    run(db) {
      const cols = db.prepare("PRAGMA table_info(family_members)").all().map(c => c.name);
      if (!cols.includes('phone_number')) {
        db.exec("ALTER TABLE family_members ADD COLUMN phone_number TEXT NOT NULL DEFAULT ''");
      }
    },
  },
  {
    name: 'albums_add_id',
    run(db) {
      const rows = db.prepare('SELECT name_key, name FROM albums ORDER BY rowid').all();
      db.exec('DROP TABLE albums');
      db.exec(`CREATE TABLE albums (
        id INTEGER PRIMARY KEY,
        name_key TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL
      )`);
      const ins = db.prepare('INSERT INTO albums (name_key, name) VALUES (?, ?)');
      for (const r of rows) ins.run(r.name_key, r.name);
      db.exec(`
        INSERT OR IGNORE INTO albums (name_key, name)
        SELECT LOWER(TRIM(album)), TRIM(album)
        FROM photos
        WHERE TRIM(album) != ''
        GROUP BY LOWER(TRIM(album))
      `);
    },
  },
  {
    name: 'sessions_add_device_info',
    run(db) {
      db.exec(`ALTER TABLE sessions ADD COLUMN device_name TEXT NOT NULL DEFAULT ''`);
      db.exec(`ALTER TABLE sessions ADD COLUMN device_type TEXT NOT NULL DEFAULT ''`);
      db.exec(`ALTER TABLE sessions ADD COLUMN created TEXT NOT NULL DEFAULT ''`);
    },
  },
  {
    name: 'sessions_add_custom_label',
    run(db) {
      db.exec(`ALTER TABLE sessions ADD COLUMN custom_label TEXT NOT NULL DEFAULT ''`);
    },
  },
  {
    name: 'albums_add_cover_photo',
    run(db) {
      db.exec('ALTER TABLE albums ADD COLUMN cover_photo_id TEXT REFERENCES photos(id) ON DELETE SET NULL');
    },
  },
  {
    name: 'albums_add_cover_position',
    run(db) {
      db.exec('ALTER TABLE albums ADD COLUMN cover_x INTEGER NOT NULL DEFAULT 50 CHECK (cover_x BETWEEN 0 AND 100)');
      db.exec('ALTER TABLE albums ADD COLUMN cover_y INTEGER NOT NULL DEFAULT 50 CHECK (cover_y BETWEEN 0 AND 100)');
    },
  },
  {
    name: 'family_settings_add_trip',
    run(db) {
      db.exec(`ALTER TABLE family_settings ADD COLUMN destination_name TEXT NOT NULL DEFAULT ''`);
      db.exec(`ALTER TABLE family_settings ADD COLUMN destination_timezone TEXT NOT NULL DEFAULT ''`);
      db.exec(`ALTER TABLE family_settings ADD COLUMN trip_cover BLOB`);
      db.exec(`ALTER TABLE family_settings ADD COLUMN trip_cover_mime TEXT NOT NULL DEFAULT ''`);
    },
  },
  {
    name: 'travel_places_add_timezone',
    run(db) {
      db.exec("ALTER TABLE travel_places ADD COLUMN timezone TEXT NOT NULL DEFAULT ''");
    },
  },
  {
    name: 'family_settings_add_destination_place',
    run(db) {
      db.exec('ALTER TABLE family_settings ADD COLUMN destination_place_id TEXT REFERENCES travel_places(id) ON DELETE SET NULL');
    },
  },
  {
    name: 'family_settings_add_call_z_photo',
    run(db) {
      db.exec('ALTER TABLE family_settings ADD COLUMN call_z_photo BLOB');
      db.exec('ALTER TABLE family_settings ADD COLUMN call_z_photo_version TEXT');
    },
  },
  {
    name: 'family_settings_add_call_z_photo_crop',
    run(db) {
      db.exec('ALTER TABLE family_settings ADD COLUMN call_z_photo_source BLOB');
      db.exec('ALTER TABLE family_settings ADD COLUMN call_z_photo_x INTEGER NOT NULL DEFAULT 50 CHECK(call_z_photo_x BETWEEN 0 AND 100)');
      db.exec('ALTER TABLE family_settings ADD COLUMN call_z_photo_y INTEGER NOT NULL DEFAULT 50 CHECK(call_z_photo_y BETWEEN 0 AND 100)');
    },
  },
  {
    name: 'photo_comments',
    run(db) {
      db.exec(`CREATE TABLE IF NOT EXISTS photo_comments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        photo_id TEXT NOT NULL,
        author_name TEXT NOT NULL,
        author_role TEXT NOT NULL DEFAULT 'tablet',
        body TEXT NOT NULL,
        created TEXT NOT NULL DEFAULT (datetime('now'))
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_comments_target ON photo_comments(photo_id)');
    },
  },
];

function runMigrations(db) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (name TEXT PRIMARY KEY, applied TEXT NOT NULL)');
  const applied = new Set(db.prepare('SELECT name FROM schema_version').all().map(r => r.name));
  for (const m of migrations) {
    if (applied.has(m.name)) continue;
    // PRAGMA foreign_keys must be set outside a transaction
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    try {
      m.run(db);
      db.prepare('INSERT INTO schema_version (name, applied) VALUES (?, ?)').run(m.name, new Date().toISOString());
      db.exec('COMMIT');
      console.log(`Migration applied: ${m.name}`);
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`Migration "${m.name}" failed: ${err.message}`);
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
  }
}

function seedDefaults(db) {
  const insert = db.prepare('INSERT OR IGNORE INTO themes (name, primary_color, accent_color, background) VALUES (?, ?, ?, ?)');
  for (const theme of defaultThemes) {
    insert.run(theme.name, theme.primary_color, theme.accent_color, theme.background);
  }

  const hasMembers = db.prepare('SELECT COUNT(*) AS count FROM family_members').get().count;
  if (!hasMembers) {
    const blue = db.prepare("SELECT id FROM themes WHERE name = 'Blue'").get();
    const purple = db.prepare("SELECT id FROM themes WHERE name = 'Purple'").get();
    db.prepare('INSERT INTO family_members (name, display_name, theme_id, sort_order) VALUES (?, ?, ?, ?)')
      .run('Granny V', 'Granny V', blue?.id ?? null, 1);
    db.prepare('INSERT INTO family_members (name, display_name, theme_id, sort_order) VALUES (?, ?, ?, ?)')
      .run('Granny C', 'Granny C', purple?.id ?? null, 2);
  }

  const hasSettings = db.prepare('SELECT COUNT(*) AS count FROM family_settings').get().count;
  if (!hasSettings) {
    db.prepare('INSERT INTO family_settings (id) VALUES (1)').run();
  }
}

export { derive, digest, neverExpires };

