// Starts the real production server (server/start.mjs) on a free port with a throwaway database.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { adminInvite, openDatabase } from '../../server/access.mjs';

const root = new URL('../../', import.meta.url).pathname;
export const PASSWORD = 'correct horse battery staple';
export const day = 24 * 60 * 60 * 1000;

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/** Creates a database in the shape it had before videos and thumbnails existed. */
export function createOldSchemaDatabase(path, rows = []) {
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE photos (id TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes BLOB NOT NULL, caption TEXT NOT NULL,
    sender TEXT NOT NULL, album TEXT NOT NULL, location TEXT NOT NULL, orientation TEXT NOT NULL, created TEXT NOT NULL,
    granny_v INTEGER NOT NULL, granny_c INTEGER NOT NULL, CHECK (granny_v = 1 OR granny_c = 1))`);
  for (const row of rows) {
    db.prepare('INSERT INTO photos VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(
      row.id, 'image/jpeg', row.bytes ?? fakeJpeg(200), row.caption, 'Victoria', row.album ?? '', '', 'landscape', row.created, 1, 1);
  }
  db.close();
}

export async function startApp({ prepare } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bookers-test-'));
  const db = join(dir, 'photos.sqlite');
  prepare?.(db);
  const setup = openDatabase(db);
  const setupCode = adminInvite(setup, 'Victoria');
  setup.close();

  const port = await freePort();
  const child = spawn(process.execPath, [join(root, 'server/start.mjs')], {
    env: { ...process.env, PORT: String(port), BOOKERS_HOST: '127.0.0.1', BOOKERS_HTTPS: '0', BOOKERS_PHOTO_DB: db, BOOKERS_BASE_PATH: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const started = Date.now();
  while (!output.includes('listening')) {
    if (child.exitCode !== null || Date.now() - started > 10000) throw new Error('Server did not start:\n' + output);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return {
    url: `http://127.0.0.1:${port}`,
    dir,
    db,
    mediaDir: join(dir, 'media'),
    setupCode,
    async stop() {
      child.kill();
      await new Promise(resolve => (child.exitCode === null ? child.once('exit', resolve) : resolve()));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

// ---- tiny fixtures: the server only checks file signatures, so these stay small and need no binary files
export const fakeJpeg = (size = 2000) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(size)]);
export const fakeMp4 = (size = 5000) => Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), randomBytes(size)]);
export const fakeWebm = (size = 3000) => Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), randomBytes(size)]);

// ---- HTTP helpers
const jsonHeaders = { 'x-bookers-action': '1', 'content-type': 'application/json' };
export const cookieOf = response => 'bookers_session=' + response.headers.get('set-cookie').match(/bookers_session=([a-f0-9]{64})/)[1];

export async function post(app, path, body, cookie) {
  return fetch(app.url + path, { method: 'POST', headers: { ...jsonHeaders, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
}

/** Activates the pre-made Victoria invite and returns her session cookie. */
export async function signInAdmin(app) {
  const response = await post(app, '/api/session/activate', { name: 'Victoria', password: PASSWORD, code: app.setupCode });
  if (!response.ok) throw new Error('Admin activation failed: ' + await response.text());
  return cookieOf(response);
}

/** Pairs a tablet for profile 'v' or 'c' the same way the admin page does. */
export async function pairTablet(app, adminCookie, profile) {
  const { code } = await (await post(app, '/api/session/pair-code', { profile }, adminCookie)).json();
  const response = await post(app, '/api/session/pair', { code });
  if (!response.ok) throw new Error('Pairing failed: ' + await response.text());
  return cookieOf(response);
}

export const adminHeaders = cookie => ({ cookie, 'x-bookers-upload': '1' });

export async function uploadPhoto(app, cookie, { caption = 'A photo', album = '', location = '', recipients = ['v', 'c'], thumb, bytes = fakeJpeg() } = {}) {
  const form = new FormData();
  form.set('photo', new File([bytes], 'photo.jpg', { type: 'image/jpeg' }));
  if (thumb) form.set('thumb', new File([thumb], 'thumb.jpg', { type: 'image/jpeg' }));
  form.set('orientation', 'landscape');
  form.set('caption', caption);
  form.set('album', album);
  form.set('location', location);
  recipients.forEach(recipient => form.append('recipient', recipient));
  const response = await fetch(app.url + '/api/admin/photos', { method: 'POST', headers: adminHeaders(cookie), body: form });
  return { response, id: response.status === 201 ? (await response.json()).id : undefined };
}

export async function uploadVideo(app, cookie, { caption = 'A video', album = '', recipients = ['v', 'c'], bytes = fakeMp4(), thumb } = {}) {
  const query = new URLSearchParams({ caption, album, location: '', orientation: 'landscape' });
  recipients.forEach(recipient => query.append('recipient', recipient));
  const response = await fetch(`${app.url}/api/admin/videos?${query}`, { method: 'POST', headers: adminHeaders(cookie), body: bytes });
  const id = response.status === 201 ? (await response.json()).id : undefined;
  if (id && thumb) {
    await fetch(`${app.url}/api/admin/photos/${id}/thumb`, { method: 'POST', headers: adminHeaders(cookie), body: thumb });
  }
  return { response, id };
}

export const listAdmin = async (app, cookie) => (await fetch(app.url + '/api/admin/photos', { headers: adminHeaders(cookie) })).json();
export const feed = async (app, cookie, profile) => (await fetch(`${app.url}/api/photos?granny=${profile}`, { headers: { cookie } })).json();
export { mkdirSync };
