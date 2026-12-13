import { randomUUID } from 'node:crypto';
import { accessRoutes, getSession, json, openDatabase } from './access.mjs';

const maxPhotoBytes = 12 * 1024 * 1024;
const profiles = ['v', 'c'];

function photoMime(bytes) {
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
}

export function photoApi(path, { https = false, cookiePath = '/' } = {}) {
  let db;
  const access = accessRoutes({ https, cookiePath });
  function connection() {
    if (db) return db;
    db = openDatabase(path);
    db.exec(`
    CREATE TABLE IF NOT EXISTS photos (
      id TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes BLOB NOT NULL,
      caption TEXT NOT NULL, sender TEXT NOT NULL, album TEXT NOT NULL,
      location TEXT NOT NULL, orientation TEXT NOT NULL, created TEXT NOT NULL,
      granny_v INTEGER NOT NULL, granny_c INTEGER NOT NULL,
      CHECK (granny_v = 1 OR granny_c = 1)
    );
    `);
    return db;
  }
  async function handle(req, res, url) {
    if (url.pathname === '/api/session' || url.pathname.startsWith('/api/session/')) {
      return access(connection(), req, res, url.pathname);
    }
    const session = getSession(connection(), req);
    if (!session) return json(res, 401, { error: 'Sign in or pair this tablet first.' });
    const profile = url.searchParams.get('granny');
    if (url.pathname === '/api/photos' || url.pathname.startsWith('/api/photos/')) {
      if (session.role !== 'admin' && (session.role !== 'tablet' || session.subject !== profile)) {
        return json(res, 403, { error: 'This tablet cannot access that profile.' });
      }
    }
    const column = profile === 'v' ? 'granny_v' : 'granny_c';
    if (url.pathname === '/api/photos' && req.method === 'GET') {
      if (!profiles.includes(profile)) return json(res, 400, { error: 'Choose a tablet profile.' });
      const rows = connection().prepare(`SELECT id, caption, sender, orientation, created FROM photos
        WHERE ${column} = 1 ORDER BY created DESC, rowid DESC`).all();
      return json(res, 200, rows.map(row => ({ ...row, image: `/api/photos/${row.id}?granny=${profile}`, alt: row.caption })));
    }

    const image = url.pathname.match(/^\/api\/photos\/([a-f0-9-]{36})$/);
    if (image && req.method === 'GET') {
      if (!profiles.includes(profile)) return json(res, 400, { error: 'Choose a tablet profile.' });
      const row = connection().prepare(`SELECT bytes, mime FROM photos WHERE id = ? AND ${column} = 1`).get(image[1]);
      if (!row) return json(res, 404, { error: 'Photo unavailable.' });
      res.writeHead(200, { 'Content-Type': row.mime, 'Content-Length': row.bytes.length,
        'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(row.bytes);
    }

    if (url.pathname !== '/api/admin/photos') return json(res, 404, { error: 'Page unavailable.' });
    if (session.role !== 'admin') return json(res, 403, { error: 'Administrator access required.' });
    if (req.method === 'GET') {
      const rows = connection().prepare(`SELECT id, caption, sender, album, location, created, granny_v, granny_c
        FROM photos ORDER BY created DESC, rowid DESC`).all();
      return json(res, 200, rows);
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'Method unavailable.' });
    if (req.headers['x-bookers-upload'] !== '1' || !req.headers['content-type']?.startsWith('multipart/form-data;')) {
      return json(res, 415, { error: 'Upload a photo from the admin form.' });
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > maxPhotoBytes + 65536) {
        req.resume();
        return json(res, 413, { error: 'Choose a photo under 12 MB.' });
      }
      chunks.push(chunk);
    }
    let form;
    try {
      form = await new Request('http://localhost/upload', {
        method: 'POST', body: Buffer.concat(chunks), headers: { 'Content-Type': req.headers['content-type'] },
      }).formData();
    } catch {
      return json(res, 400, { error: 'Could not read the upload.' });
    }
    const file = form.get('photo');
    if (!(file instanceof File) || file.size === 0 || file.size > maxPhotoBytes) {
      return json(res, 400, { error: 'Choose a photo under 12 MB.' });
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    const mime = photoMime(bytes);
    if (!mime || file.type !== mime) return json(res, 415, { error: 'Choose a JPEG, PNG, or WebP photo.' });
    const recipients = form.getAll('recipient');
    const v = recipients.includes('v');
    const c = recipients.includes('c');
    if (!v && !c || recipients.some(recipient => !profiles.includes(recipient))) {
      return json(res, 400, { error: 'Choose who should receive the photo.' });
    }
    const text = (name, limit) => String(form.get(name) ?? '').trim().slice(0, limit);
    const sender = form.get('sender') === 'Z' ? 'Z' : session.subject;
    const id = randomUUID();
    connection().prepare('INSERT INTO photos VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      id, mime, bytes, text('caption', 240) || 'Family memory', sender, text('album', 100),
      text('location', 100), form.get('orientation') === 'portrait' ? 'portrait' : 'landscape',
      new Date().toISOString(), Number(v), Number(c),
    );
    return json(res, 201, { id });
  }

  return (req, res, next) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/')) return next();
    return handle(req, res, url).catch(error => {
      console.error('Bookers photo request failed:', error);
      if (!res.headersSent) json(res, 500, { error: 'Photo storage is unavailable. Try again.' });
      else res.end();
    });
  };
}
