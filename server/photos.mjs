import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, mkdirSync } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { once } from 'node:events';
import { dirname, join } from 'node:path';
import { albumDownload } from './album-download.mjs';
import { accessRoutes, getSession, json, openDatabase } from './access.mjs';
import { isJpeg, photoMime, videoMime } from './media-types.mjs';
import { createMailboxPushRepository } from './db/mailbox-push-repo.mjs';
import { createMailboxPushController } from './controllers/mailbox-push-controller.mjs';
import { createMailboxPush } from './services/mailbox-push.mjs';
import { initMailbox, mailboxRoute } from './mailbox.mjs';
import { phoneDelivery } from './send-to-phone.mjs';
import { initTravel, savedPlace, travelRoutes } from './travel.mjs';

const maxPhotoBytes = 12 * 1024 * 1024;
const maxVideoBytes = 150 * 1024 * 1024;
const maxThumbBytes = 512 * 1024;
const profiles = ['v', 'c'];
const mediaId = /^[a-f0-9-]{36}$/;

class Rejected extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function photoApi(path, { https = false, cookiePath = '/', whatsapp, ...mapOptions } = {}) {
  let db;
  const access = accessRoutes({ https, cookiePath });
  const travel = travelRoutes(mapOptions);
  const sendToPhone = phoneDelivery(whatsapp);
  let mailboxPush;
  let mailboxPushCtrl;
  function connection() {
    if (db) return db;
    db = openDatabase(path);
    db.exec(`
    CREATE TABLE IF NOT EXISTS photos (
      id TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes BLOB NOT NULL,
      caption TEXT NOT NULL, sender TEXT NOT NULL, album TEXT NOT NULL,
      location TEXT NOT NULL, orientation TEXT NOT NULL, created TEXT NOT NULL,
      granny_v INTEGER NOT NULL, granny_c INTEGER NOT NULL,
      kind TEXT NOT NULL DEFAULT 'photo', thumb BLOB,
      CHECK (granny_v = 1 OR granny_c = 1)
    );
    `);
    const columns = db.prepare('PRAGMA table_info(photos)').all().map(column => column.name);
    if (!columns.includes('kind')) db.exec("ALTER TABLE photos ADD COLUMN kind TEXT NOT NULL DEFAULT 'photo'");
    if (!columns.includes('thumb')) db.exec('ALTER TABLE photos ADD COLUMN thumb BLOB');
    if (!columns.includes('place_id')) db.exec('ALTER TABLE photos ADD COLUMN place_id TEXT');
    const profileCols = db.prepare('PRAGMA table_info(profile_settings)').all().map(c => c.name);
    if (profileCols.length && !profileCols.includes('display_name')) {
      db.exec("ALTER TABLE profile_settings ADD COLUMN display_name TEXT NOT NULL DEFAULT ''");
    }
    db.exec(`
    CREATE TABLE IF NOT EXISTS profile_settings (
      profile TEXT PRIMARY KEY CHECK (profile IN ('v', 'c')),
      whatsapp TEXT NOT NULL DEFAULT '',
      display_name TEXT NOT NULL DEFAULT ''
    );
    INSERT OR IGNORE INTO profile_settings (profile) VALUES ('v'), ('c');
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT ''
    );
    INSERT OR IGNORE INTO app_settings (key) VALUES ('whatsapp');
    `);
    initTravel(db);
    initMailbox(db);
    const mailboxPushRepo = createMailboxPushRepository(db);
    mailboxPush = createMailboxPush(mailboxPushRepo);
    mailboxPushCtrl = createMailboxPushController(mailboxPushRepo, mailboxPush, json);
    return db;
  }
  // Videos are too large to hold in memory, so they live as files beside the database.
  const mediaDir = join(dirname(path), 'media');
  const text = (source, name, limit) => String(source.get(name) ?? '').trim().slice(0, limit);

  async function sendVideo(req, res, id, mime) {
    const info = await stat(join(mediaDir, id)).catch(() => null);
    if (!info) return json(res, 404, { error: 'Video unavailable.' });
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    let start = 0;
    let end = info.size - 1;
    let status = 200;
    if (range && (range[1] || range[2])) {
      if (range[1]) {
        start = Number(range[1]);
        if (range[2]) end = Math.min(end, Number(range[2]));
      } else {
        start = Math.max(0, info.size - Number(range[2]));
      }
      if (start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${info.size}` });
        return res.end();
      }
      status = 206;
    }
    const headers = {
      'Content-Type': mime, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
    };
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
    res.writeHead(status, headers);
    const stream = createReadStream(join(mediaDir, id), { start, end });
    res.on('close', () => stream.destroy());
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }

  async function receiveVideo(req, res, url, session) {
    if (req.headers['x-bookers-upload'] !== '1') return json(res, 415, { error: 'Upload a video from the admin form.' });
    if (Number(req.headers['content-length'] ?? 0) > maxVideoBytes) {
      req.resume();
      return json(res, 413, { error: 'Choose a video under 150 MB.' });
    }
    const recipients = url.searchParams.getAll('recipient');
    if (!recipients.length || recipients.some(recipient => !profiles.includes(recipient))) {
      req.resume();
      return json(res, 400, { error: 'Choose who should receive the video.' });
    }
    const placeId = url.searchParams.get('placeId');
    const place = savedPlace(connection(), placeId);
    if (placeId && !place) {
      req.resume();
      return json(res, 400, { error: 'Choose a saved location before sharing.' });
    }
    const id = randomUUID();
    mkdirSync(mediaDir, { recursive: true, mode: 0o700 });
    const target = join(mediaDir, id);
    let out; // opened only once the first chunk proves this is a video, so rejected uploads never touch the disk
    let mime;
    let size = 0;
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        if (!mime) {
          mime = videoMime(chunk);
          if (!mime) throw new Rejected(415, 'Choose an MP4, MOV, or WebM video.');
          out = createWriteStream(target, { mode: 0o600 });
        }
        size += chunk.length;
        if (size > maxVideoBytes) throw new Rejected(413, 'Choose a video under 150 MB.');
        if (!out.write(chunk)) await once(out, 'drain');
      }
      if (!out) throw new Rejected(400, 'Choose a video to share.');
      out.end();
      await once(out, 'finish');
    } catch (error) {
      if (out) {
        out.destroy();
        // Wait for the file to finish opening and closing, or the cleanup below can run too early.
        if (!out.closed) await once(out, 'close').catch(() => undefined);
      }
      await rm(target, { force: true });
      req.resume();
      if (error instanceof Rejected) return json(res, error.status, { error: error.message });
      throw error;
    }
    const sender = url.searchParams.get('sender') === 'Z' ? 'Z' : session.subject;
    const query = url.searchParams;
    connection().prepare(`INSERT INTO photos (id, mime, bytes, caption, sender, album, location, orientation, created,
        granny_v, granny_c, kind, place_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'video', ?)`).run(
      id, mime, Buffer.alloc(0), text(query, 'caption', 240) || 'Family memory', sender, text(query, 'album', 100),
      place?.label ?? text(query, 'location', 100), query.get('orientation') === 'portrait' ? 'portrait' : 'landscape',
      new Date().toISOString(), Number(recipients.includes('v')), Number(recipients.includes('c')), place?.id ?? null,
    );
    return json(res, 201, { id });
  }

  async function deleteMemory(req, res, id) {
    if (req.headers['x-bookers-upload'] !== '1') return json(res, 415, { error: 'Delete memories from the admin page.' });
    const row = connection().prepare('SELECT kind FROM photos WHERE id = ?').get(id);
    if (!row) return json(res, 404, { error: 'Memory not found.' });
    connection().prepare('DELETE FROM photos WHERE id = ?').run(id);
    if (row.kind === 'video') await rm(join(mediaDir, id), { force: true });
    return json(res, 200, {});
  }

  async function changeAlbum(req, res, id) {
    if (req.headers['x-bookers-upload'] !== '1') return json(res, 415, { error: 'Change albums from the admin page.' });
    let text = '';
    let tooLong = false;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      text += chunk;
      if (text.length > 4096) {
        tooLong = true;
        break;
      }
    }
    if (tooLong) {
      req.resume();
      return json(res, 413, { error: 'That album name is too long.' });
    }
    let input;
    try {
      input = JSON.parse(text);
    } catch {
      return json(res, 400, { error: 'Check the album name and try again.' });
    }
    if (typeof input?.album !== 'string') return json(res, 400, { error: 'Check the album name and try again.' });
    const changed = connection().prepare('UPDATE photos SET album = ? WHERE id = ?').run(input.album.trim().slice(0, 100), id).changes;
    return changed ? json(res, 200, {}) : json(res, 404, { error: 'Memory not found.' });
  }

  async function receiveThumb(req, res, id) {
    if (req.headers['x-bookers-upload'] !== '1') return json(res, 415, { error: 'Upload a thumbnail from the admin page.' });
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > maxThumbBytes) {
        tooLarge = true;
        break;
      }
      chunks.push(chunk);
    }
    if (tooLarge) {
      req.resume(); // drain the rest only after leaving the read loop, or the connection stalls
      return json(res, 413, { error: 'That thumbnail is too large.' });
    }
    const bytes = Buffer.concat(chunks);
    if (!isJpeg(bytes)) return json(res, 415, { error: 'Thumbnails must be JPEG images.' });
    const changed = connection().prepare('UPDATE photos SET thumb = ? WHERE id = ?').run(bytes, id).changes;
    return changed ? json(res, 200, {}) : json(res, 404, { error: 'Memory not found.' });
  }
  async function handle(req, res, url) {
    if (url.pathname === '/api/session' || url.pathname.startsWith('/api/session/')) {
      return access(connection(), req, res, url.pathname);
    }
    const session = getSession(connection(), req);
    if (!session) return json(res, 401, { error: 'Sign in or pair this tablet first.' });
    if (url.pathname === '/api/send-to-phone') {
      return sendToPhone(connection(), req, res, session, mediaDir);
    }
    if (url.pathname === '/api/album-download') {
      return albumDownload(connection(), req, res, session, mediaDir);
    }
    if (url.pathname === '/api/travel' || url.pathname.startsWith('/api/admin/travel/')) {
      return travel(connection(), req, res, url, session);
    }
    if (url.pathname === '/api/mailbox/push') return mailboxPushCtrl(req, res, session);
    if (url.pathname === '/api/mailbox' || url.pathname.startsWith('/api/mailbox/') || url.pathname === '/api/admin/mailbox') {
      return mailboxRoute(connection(), req, res, url, session, join(mediaDir, 'mailbox'), mailboxPush.notify);
    }

    // Family settings
    if (url.pathname === '/api/settings' && req.method === 'GET') {
      if (session.role !== 'tablet') return json(res, 403, { error: 'Tablet access only.' });
      const db = connection();
      const wa = db.prepare("SELECT value FROM app_settings WHERE key = 'whatsapp'").get();
      const profile = db.prepare('SELECT display_name FROM profile_settings WHERE profile = ?').get(session.subject);
      return json(res, 200, { whatsapp: wa?.value || '', displayName: profile?.display_name || '' });
    }
    if (url.pathname === '/api/admin/settings' && req.method === 'GET') {
      if (session.role !== 'admin') return json(res, 403, { error: 'Administrator access required.' });
      const db = connection();
      const wa = db.prepare("SELECT value FROM app_settings WHERE key = 'whatsapp'").get();
      const profiles = db.prepare('SELECT profile, display_name FROM profile_settings ORDER BY profile').all();
      return json(res, 200, { whatsapp: wa?.value || '', profiles });
    }
    if (url.pathname === '/api/admin/settings' && req.method === 'POST') {
      if (session.role !== 'admin') return json(res, 403, { error: 'Administrator access required.' });
      if (req.headers['x-bookers-upload'] !== '1' || !req.headers['content-type']?.startsWith('application/json')) {
        return json(res, 400, { error: 'Use the admin settings form.' });
      }
      let body = '';
      let overflow = false;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        body += chunk;
        if (body.length > 4096) { overflow = true; break; }
      }
      if (overflow) { req.resume(); return json(res, 413, { error: 'Request too large.' }); }
      let input;
      try { input = JSON.parse(body); } catch { return json(res, 400, { error: 'Invalid request.' }); }
      const db = connection();
      if (input?.whatsapp !== undefined) {
        const whatsapp = String(input.whatsapp).replace(/[^0-9+]/g, '').slice(0, 20);
        db.prepare("UPDATE app_settings SET value = ? WHERE key = 'whatsapp'").run(whatsapp);
      }
      if (input?.profile && input?.displayName !== undefined) {
        const p = input.profile;
        if (!['v', 'c'].includes(p)) return json(res, 400, { error: 'Invalid profile.' });
        const displayName = String(input.displayName).trim().slice(0, 40);
        db.prepare('UPDATE profile_settings SET display_name = ? WHERE profile = ?').run(displayName, p);
      }
      const wa = db.prepare("SELECT value FROM app_settings WHERE key = 'whatsapp'").get();
      const profs = db.prepare('SELECT profile, display_name FROM profile_settings ORDER BY profile').all();
      return json(res, 200, { whatsapp: wa?.value || '', profiles: profs });
    }

    const profile = url.searchParams.get('granny');
    if (url.pathname === '/api/photos' || url.pathname.startsWith('/api/photos/')) {
      if (session.role !== 'admin' && (session.role !== 'tablet' || session.subject !== profile)) {
        return json(res, 403, { error: 'This tablet cannot access that profile.' });
      }
    }
    const column = profile === 'v' ? 'granny_v' : 'granny_c';
    if (url.pathname === '/api/photos' && req.method === 'GET') {
      if (!profiles.includes(profile)) return json(res, 400, { error: 'Choose a tablet profile.' });
      const rows = connection().prepare(`SELECT id, caption, sender, orientation, created, album, location, kind, place_id,
        thumb IS NOT NULL AS has_thumb FROM photos WHERE ${column} = 1 ORDER BY created DESC, rowid DESC`).all();
      return json(res, 200, rows.map(({ has_thumb: hasThumb, place_id: placeId, ...row }) => ({
        ...row, place: savedPlace(connection(), placeId), image: `/api/photos/${row.id}?granny=${profile}`, alt: row.caption,
        thumb: hasThumb ? `/api/photos/${row.id}/thumb?granny=${profile}` : undefined,
      })));
    }

    const thumbRoute = url.pathname.match(/^\/api\/photos\/([a-f0-9-]{36})\/thumb$/);
    if (thumbRoute && req.method === 'GET') {
      if (!profiles.includes(profile)) return json(res, 400, { error: 'Choose a tablet profile.' });
      const row = connection().prepare(`SELECT thumb FROM photos WHERE id = ? AND ${column} = 1 AND thumb IS NOT NULL`).get(thumbRoute[1]);
      if (!row) return json(res, 404, { error: 'Thumbnail unavailable.' });
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': row.thumb.length,
        'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(row.thumb);
    }

    const image = url.pathname.match(/^\/api\/photos\/([a-f0-9-]{36})$/);
    if (image && req.method === 'GET') {
      if (!profiles.includes(profile)) return json(res, 400, { error: 'Choose a tablet profile.' });
      const row = connection().prepare(`SELECT bytes, mime, kind FROM photos WHERE id = ? AND ${column} = 1`).get(image[1]);
      if (!row) return json(res, 404, { error: 'Photo unavailable.' });
      if (row.kind === 'video') return sendVideo(req, res, image[1], row.mime);
      res.writeHead(200, { 'Content-Type': row.mime, 'Content-Length': row.bytes.length,
        'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(row.bytes);
    }

    const adminThumb = url.pathname.match(/^\/api\/admin\/photos\/([a-f0-9-]{36})\/thumb$/);
    const adminAlbum = url.pathname.match(/^\/api\/admin\/photos\/([a-f0-9-]{36})\/album$/);
    const adminItem = url.pathname.match(/^\/api\/admin\/photos\/([a-f0-9-]{36})$/);
    if (url.pathname !== '/api/admin/photos' && url.pathname !== '/api/admin/videos' && !adminThumb && !adminAlbum && !adminItem) {
      return json(res, 404, { error: 'Page unavailable.' });
    }
    if (session.role !== 'admin') return json(res, 403, { error: 'Administrator access required.' });
    if (adminItem) {
      if (req.method !== 'DELETE') return json(res, 405, { error: 'Method unavailable.' });
      return deleteMemory(req, res, adminItem[1]);
    }
    if (adminAlbum) {
      if (req.method !== 'POST') return json(res, 405, { error: 'Method unavailable.' });
      return changeAlbum(req, res, adminAlbum[1]);
    }
    if (adminThumb) {
      if (req.method !== 'POST') return json(res, 405, { error: 'Method unavailable.' });
      return receiveThumb(req, res, adminThumb[1]);
    }
    if (url.pathname === '/api/admin/videos') {
      if (req.method !== 'POST') return json(res, 405, { error: 'Method unavailable.' });
      return receiveVideo(req, res, url, session);
    }
    if (req.method === 'GET') {
      const rows = connection().prepare(`SELECT id, caption, sender, album, location, created, granny_v, granny_c, kind, place_id,
        thumb IS NOT NULL AS has_thumb FROM photos ORDER BY created DESC, rowid DESC`).all();
      return json(res, 200, rows.map(({ place_id: placeId, ...row }) => ({ ...row, place: savedPlace(connection(), placeId) })));
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'Method unavailable.' });
    if (req.headers['x-bookers-upload'] !== '1' || !req.headers['content-type']?.startsWith('multipart/form-data;')) {
      return json(res, 415, { error: 'Upload a photo from the admin form.' });
    }
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > maxPhotoBytes + 65536) {
        tooLarge = true;
        break;
      }
      chunks.push(chunk);
    }
    if (tooLarge) {
      req.resume(); // drain the rest only after leaving the read loop, or the connection stalls
      return json(res, 413, { error: 'Choose a photo under 12 MB.' });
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
    const placeId = text(form, 'placeId', 48);
    const place = savedPlace(connection(), placeId);
    if (placeId && !place) return json(res, 400, { error: 'Choose a saved location before sharing.' });
    const thumbFile = form.get('thumb');
    const thumb = thumbFile instanceof File && thumbFile.size > 0 && thumbFile.size <= maxThumbBytes
      ? Buffer.from(await thumbFile.arrayBuffer()) : null;
    const sender = form.get('sender') === 'Z' ? 'Z' : session.subject;
    const id = randomUUID();
    connection().prepare(`INSERT INTO photos (id, mime, bytes, caption, sender, album, location, orientation, created,
        granny_v, granny_c, thumb, place_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, mime, bytes, text(form, 'caption', 240) || 'Family memory', sender, text(form, 'album', 100),
      place?.label ?? text(form, 'location', 100), form.get('orientation') === 'portrait' ? 'portrait' : 'landscape',
      new Date().toISOString(), Number(v), Number(c), thumb && isJpeg(thumb) ? thumb : null, place?.id ?? null,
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
