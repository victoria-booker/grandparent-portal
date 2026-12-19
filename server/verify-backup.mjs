// Checks a backup bundle before it is restored (GP-OD-02), and the data directory after a restore.
// Usage: node server/verify-backup.mjs <directory holding photos.sqlite and media/>
// Read-only: it never changes the directory. Exits 1 and lists every problem if the bundle is unusable.
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

export function verifyBackup(dir) {
  const problems = [];
  const database = join(dir, 'photos.sqlite');
  const media = join(dir, 'media');

  if (!existsSync(dir) || !statSync(dir).isDirectory()) return { problems: [`${dir} is not a directory.`] };
  // -wal/-shm appear beside photos.sqlite in a copy of a stopped server's /data (e.g. the pre-restore archive).
  const allowed = new Set(['photos.sqlite', 'photos.sqlite-wal', 'photos.sqlite-shm', 'media']);
  const unexpected = readdirSync(dir).filter(name => !allowed.has(name));
  if (unexpected.length) problems.push(`Unexpected entries at the top level: ${unexpected.join(', ')}. Expected only photos.sqlite (with optional -wal/-shm) and media/.`);
  if (!existsSync(database) || !statSync(database).isFile()) return { problems: [...problems, 'photos.sqlite is missing.'] };
  if (existsSync(media) && !statSync(media).isDirectory()) problems.push('media exists but is not a directory.');

  // Check a throwaway copy: opening the original could need to create -shm/-wal files beside it,
  // which fails on a read-only mount and would change the bundle being checked.
  const scratch = mkdtempSync(join(tmpdir(), 'verify-backup-'));
  let db;
  try {
    copyFileSync(database, join(scratch, 'photos.sqlite'));
    if (existsSync(database + '-wal')) copyFileSync(database + '-wal', join(scratch, 'photos.sqlite-wal'));
    db = new DatabaseSync(join(scratch, 'photos.sqlite'));
    const integrity = db.prepare('PRAGMA integrity_check').all().map(row => Object.values(row)[0]);
    if (integrity.join() !== 'ok') return { problems: [...problems, `photos.sqlite failed its integrity check: ${integrity.slice(0, 5).join('; ')}`] };
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name));
    const required = ['schema_version', 'family_members', 'photos', 'mailbox_attachments'];
    const missingTables = required.filter(name => !tables.has(name));
    if (missingTables.length) return { problems: [...problems, `photos.sqlite is not a portal database (missing ${missingTables.join(', ')}).`] };

    // Files stored beside the database: videos as media/<photo id>, Special Delivery files under media/mailbox/.
    const missingFiles = [];
    const inside = (base, relative) => {
      const path = resolve(base, relative);
      return path.startsWith(resolve(base) + sep) ? path : null;
    };
    for (const { id } of db.prepare("SELECT id FROM photos WHERE kind = 'video'").all()) {
      const path = inside(media, String(id));
      if (!path || !existsSync(path)) missingFiles.push(`media/${id}`);
    }
    for (const { file_path } of db.prepare("SELECT file_path FROM mailbox_attachments WHERE file_path IS NOT NULL AND file_path != ''").all()) {
      const path = inside(join(media, 'mailbox'), file_path);
      if (!path || !existsSync(path)) missingFiles.push(`media/mailbox/${file_path}`);
    }
    if (missingFiles.length) problems.push(`${missingFiles.length} media file(s) the database refers to are missing: ${missingFiles.slice(0, 10).join(', ')}${missingFiles.length > 10 ? ', …' : ''}`);

    const count = table => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
    return {
      problems,
      summary: {
        familyMembers: count('family_members'),
        photos: db.prepare("SELECT COUNT(*) AS n FROM photos WHERE kind != 'video'").get().n,
        videos: db.prepare("SELECT COUNT(*) AS n FROM photos WHERE kind = 'video'").get().n,
        mailboxMessages: tables.has('mailbox_notes') ? count('mailbox_notes') : 0,
        mailboxAttachments: count('mailbox_attachments'),
        comments: tables.has('photo_comments') ? count('photo_comments') : 0,
        migrations: count('schema_version'),
      },
    };
  } catch (error) {
    return { problems: [...problems, `photos.sqlite could not be read: ${error.message}`] };
  } finally {
    db?.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) {
    console.error('Usage: node server/verify-backup.mjs <directory holding photos.sqlite and media/>');
    process.exit(1);
  }
  const { problems, summary } = verifyBackup(dir);
  if (summary) console.log(JSON.stringify(summary));
  if (problems.length) {
    for (const problem of problems) console.error(`✗ ${problem}`);
    process.exit(1);
  }
  console.log('✓ Backup is complete and readable.');
}
