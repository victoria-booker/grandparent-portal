// Writes a consistent single-file copy of the portal database, safe to take while the server is running.
// Usage: node server/backup.mjs <snapshot.sqlite>   (reads BOOKERS_PHOTO_DB, like the server)
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const source = process.env.BOOKERS_PHOTO_DB || '.bookers/photos.sqlite';
const target = process.argv[2];

try {
  if (!target) throw new Error('Usage: node server/backup.mjs <snapshot.sqlite>');
  if (!existsSync(source)) throw new Error(`No database found at ${source}.`);
  if (existsSync(target)) throw new Error(`${target} already exists. Choose a new file name.`);
  const db = new DatabaseSync(source);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.prepare('VACUUM INTO ?').run(target);
  } finally {
    db.close();
  }
  console.log(`Saved a consistent copy of ${source} to ${target}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
