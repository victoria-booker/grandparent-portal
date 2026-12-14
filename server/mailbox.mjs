import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, open, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import Busboy from 'busboy';
import { json } from './access.mjs';
import { photoMime, videoMime } from './media-types.mjs';
import { readObject } from './read-json.mjs';

const profiles = ['v', 'c'];
const maxPhoto = 12 * 1024 * 1024;
const maxVideo = 150 * 1024 * 1024;
const maxTotal = maxVideo;
const maxFiles = 6;

export function initMailbox(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mailbox_notes (
      id INTEGER PRIMARY KEY, sender TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '', message TEXT NOT NULL, created TEXT NOT NULL,
      granny_v INTEGER NOT NULL, granny_c INTEGER NOT NULL,
      read_v INTEGER NOT NULL DEFAULT 0, read_c INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS mailbox_attachments (
      id INTEGER PRIMARY KEY, note_id INTEGER NOT NULL REFERENCES mailbox_notes(id) ON DELETE CASCADE,
      name TEXT NOT NULL, mime TEXT NOT NULL, bytes BLOB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS mailbox_attachment_notes ON mailbox_attachments(note_id);
  `);
  const noteColumns = db.prepare('PRAGMA table_info(mailbox_notes)').all();
  if (!noteColumns.some(column => column.name === 'subject')) {
    db.exec("ALTER TABLE mailbox_notes ADD COLUMN subject TEXT NOT NULL DEFAULT ''");
  }
  const columns = db.prepare('PRAGMA table_info(mailbox_attachments)').all();
  if (!columns.some(column => column.name === 'file_path')) {
    db.exec('ALTER TABLE mailbox_attachments ADD COLUMN file_path TEXT');
  }
}

function recipientColumn(profile) {
  return profile === 'v' ? 'granny_v' : 'granny_c';
}

function readColumn(profile) {
  return profile === 'v' ? 'read_v' : 'read_c';
}

async function receiveAttachments(req, directory) {
  const maxRequest = maxTotal + 65536;
  const fields = {};
  const files = [];
  const writes = [];
  let error = '';
  let size = 0;
  let total = 0;
  const parser = Busboy({
    headers: req.headers,
    limits: { fields: 4, fieldSize: 4096, files: maxFiles, parts: maxFiles + 5, fileSize: maxVideo + 1 },
  });
  parser.on('field', (name, value, info) => {
    if (info.valueTruncated) error ||= 'That message is too long.';
    if (name === 'message' || name === 'audience' || name === 'subject' || name === 'sender') fields[name] = value;
  });
  parser.on('filesLimit', () => { error ||= 'Attach up to six photos or videos.'; });
  parser.on('partsLimit', () => { error ||= 'There are too many attachments.'; });
  parser.on('file', (field, stream, info) => {
    if (field !== 'attachment') {
      stream.resume();
      error ||= 'Could not read the attachments.';
      return;
    }
    const filename = String(writes.length);
    const target = join(directory, filename);
    const record = { name: info.filename.slice(0, 160), path: join(basename(directory), filename) };
    files.push(record);
    stream.on('limit', () => { error ||= `${record.name} is larger than 150 MB.`; });
    writes.push((async () => {
      await pipeline(stream, createWriteStream(target, { mode: 0o600 }));
      const file = await open(target, 'r');
      try {
        const bytes = Buffer.alloc(12);
        const { bytesRead } = await file.read(bytes);
        const prefix = bytes.subarray(0, bytesRead);
        record.mime = photoMime(prefix) ?? videoMime(prefix);
        if (!record.mime) return error ||= `${record.name} is not a supported photo or video.`;
        const size = (await file.stat()).size;
        total += size;
        if (total > maxTotal) error ||= 'Keep the combined attachments at 150 MB or less.';
        if (record.mime.startsWith('image/') && size > maxPhoto) {
          error ||= `${record.name} is larger than 12 MB.`;
        }
      } finally {
        await file.close();
      }
    })().catch(() => { error ||= 'Could not save the attachments.'; }));
  });
  const meter = new Transform({
    transform(chunk, encoding, callback) {
      size += chunk.length;
      if (size > maxRequest) callback(new Error('Upload too large'));
      else callback(null, chunk);
    },
  });
  try {
    await pipeline(req, meter, parser);
  } finally {
    await Promise.all(writes);
  }
  return { ...fields, files, error };
}

async function receiveMessage(db, req, res, sender, mediaFolder, notify) {
  const multipart = req.headers['content-type']?.startsWith('multipart/form-data;');
  let directory;
  let saved = false;
  try {
    let input;
    if (multipart) {
      if (Number(req.headers['content-length']) > maxTotal + 65536) {
        req.resume();
        return json(res, 413, { error: 'Keep the combined attachments at 150 MB or less.' });
      }
      await mkdir(mediaFolder, { recursive: true, mode: 0o700 });
      directory = await mkdtemp(join(mediaFolder, 'message-'));
      try {
        input = await receiveAttachments(req, directory);
      } catch {
        if (res.destroyed) return;
        return json(res, 400, { error: 'Could not read the attachments.' });
      }
      if (input.error) return json(res, 400, { error: input.error });
    } else {
      input = await readObject(req);
    }
    const subject = typeof input?.subject === 'string' ? input.subject.trim() : '';
    if (!subject || subject.length > 80) {
      return json(res, 400, { error: 'Add a subject of 80 characters or fewer.' });
    }
    const text = typeof input?.message === 'string' ? input.message.trim() : '';
    const audience = input?.audience;
    const files = multipart ? input.files : [];
    if ((!text && !files.length) || text.length > 500 || !['both', ...profiles].includes(audience)) {
      return json(res, 400, { error: 'Choose a recipient and add a message or attachment.' });
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const note = db.prepare('INSERT INTO mailbox_notes (sender, subject, message, created, granny_v, granny_c) VALUES (?, ?, ?, ?, ?, ?)')
        .run(input.sender === 'Z' ? 'Z' : sender, subject, text, new Date().toISOString(), Number(audience !== 'c'), Number(audience !== 'v'));
      const attach = db.prepare(`
        INSERT INTO mailbox_attachments (note_id, name, mime, bytes, file_path) VALUES (?, ?, ?, X'', ?)
      `);
      for (const file of files) attach.run(note.lastInsertRowid, file.name, file.mime, file.path);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    saved = files.length > 0;
    void notify(audience === 'both' ? profiles : [audience]).catch(() => {});
    return json(res, 201, {});
  } finally {
    if (directory && !saved) await rm(directory, { recursive: true, force: true });
  }
}

async function sendAttachment(db, req, res, id, recipient, mediaFolder, download) {
  const attachment = db.prepare(`
    SELECT a.mime, a.name, a.file_path, length(a.bytes) AS size FROM mailbox_attachments a
    JOIN mailbox_notes n ON n.id = a.note_id WHERE a.id = ? AND n.${recipient} = 1
  `).get(id);
  if (!attachment) return json(res, 404, { error: 'Attachment unavailable.' });
  const { mime, file_path: relativePath } = attachment;
  const target = relativePath ? join(mediaFolder, relativePath) : null;
  const info = target ? await stat(target).catch(() => null) : null;
  if (target && !info?.isFile()) return json(res, 404, { error: 'Attachment unavailable.' });
  const size = info?.size ?? attachment.size;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  let start = 0;
  let end = size - 1;
  let status = 200;
  const headers = {
    'Content-Type': mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (download) {
    const filename = encodeURIComponent(attachment.name.toWellFormed()).replace(/[!'()*]/g,
      character => '%' + character.charCodeAt(0).toString(16));
    headers['Content-Disposition'] = "attachment; filename*=UTF-8''" + filename;
  }
  if (range && (range[1] || range[2])) {
    start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    if (range[1] && range[2]) end = Math.min(end, Number(range[2]));
    if (start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  const length = end - start + 1;
  headers['Content-Length'] = length;
  res.writeHead(status, headers);
  if (req.method === 'HEAD') return res.end();
  if (target) {
    const stream = createReadStream(target, { start, end });
    res.on('close', () => stream.destroy());
    stream.on('error', () => res.destroy());
    return stream.pipe(res);
  }
  const bytes = db.prepare('SELECT substr(bytes, ?, ?) AS bytes FROM mailbox_attachments WHERE id = ?')
    .get(start + 1, length, id).bytes;
  return res.end(bytes);
}

export async function mailboxRoute(db, req, res, url, session, mediaFolder, notify = async () => {}) {
  const attachment = /^\/api\/mailbox\/attachments\/(\d+)$/.exec(url.pathname);
  if ((url.pathname === '/api/mailbox' && req.method === 'GET') ||
      (attachment && ['GET', 'HEAD'].includes(req.method))) {
    const profile = url.searchParams.get('granny');
    if (!profiles.includes(profile) || (session.role === 'tablet' && session.subject !== profile)) {
      return json(res, 403, { error: 'This account cannot open that mailbox.' });
    }
    const recipient = recipientColumn(profile);
    if (attachment) return sendAttachment(db, req, res, attachment[1], recipient, mediaFolder, url.searchParams.get('download') === '1');

    const read = readColumn(profile);
    const notes = db.prepare(
      `SELECT id, sender, subject, message, created, ${read} AS read FROM mailbox_notes WHERE ${recipient} = 1 ORDER BY id DESC`,
    ).all();
    const attachments = db.prepare(`
      SELECT a.id, a.name, a.mime, a.note_id FROM mailbox_attachments a
      JOIN mailbox_notes n ON n.id = a.note_id WHERE n.${recipient} = 1 ORDER BY a.id
    `).all();
    const byNote = new Map();
    for (const { note_id, ...item } of attachments) {
      if (!byNote.has(note_id)) byNote.set(note_id, []);
      byNote.get(note_id).push(item);
    }
    return json(res, 200, notes.map(note => ({ ...note, read: Boolean(note.read), attachments: byNote.get(note.id) ?? [] })));
  }

  if (req.method !== 'POST' || req.headers['x-bookers-action'] !== '1') {
    return json(res, 405, { error: 'This mailbox action is unavailable.' });
  }
  if (url.pathname === '/api/admin/mailbox' && session.role === 'admin') {
    return receiveMessage(db, req, res, session.subject, mediaFolder, notify);
  }
  if (url.pathname === '/api/mailbox/read' && session.role === 'tablet') {
    const input = await readObject(req);
    if (!Number.isSafeInteger(input?.id) || input.id < 1) {
      return json(res, 400, { error: 'Choose the message to mark as read.' });
    }
    const recipient = recipientColumn(session.subject);
    const read = readColumn(session.subject);
    db.prepare(`UPDATE mailbox_notes SET ${read} = 1 WHERE ${recipient} = 1 AND id = ?`).run(input.id);
    return json(res, 200, {});
  }
  return json(res, 403, { error: 'This account cannot perform that mailbox action.' });
}
