import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import ZipStream from 'zip-stream';
import { json } from './http-utils.mjs';

const extensions = new Map([
  ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'],
  ['video/mp4', 'mp4'], ['video/quicktime', 'mov'], ['video/webm', 'webm'],
]);
const maxFormBytes = 512 * 1024;

function filenameStem(value, fallback) {
  return (value ?? '').replace(/[^\p{L}\p{N} _-]+/gu, ' ').trim().slice(0, 100) || fallback;
}

async function readForm(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxFormBytes) break;
    chunks.push(chunk);
  }
  if (size > maxFormBytes) {
    req.resume();
    return null;
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

export async function albumEntries(db, items, memberId, mediaDir) {
  const photo = db.prepare(`SELECT p.id, p.mime, p.caption AS name, p.kind FROM photos p
    JOIN photo_recipients pr ON pr.photo_id = p.id WHERE p.id = ? AND pr.member_id = ?`);
  const attached = db.prepare(`
    SELECT a.id, a.mime, a.name, a.file_path FROM mailbox_attachments a
    JOIN note_recipients nr ON nr.note_id = a.note_id WHERE a.id = ? AND nr.member_id = ?
  `);
  const entries = [];

  for (const item of new Set(items)) {
    const memory = /^\/api\/photos\/([a-f0-9-]{36})(?:\?|$)/.exec(item);
    const attachment = /^\/api\/mailbox\/attachments\/(\d+)(?:\?|$)/.exec(item);
    let entry;
    if (memory) {
      const row = photo.get(memory[1], memberId);
      if (row) entry = { ...row, table: 'photos', path: row.kind === 'video' ? join(mediaDir, row.id) : null };
    } else if (attachment) {
      const row = attached.get(attachment[1], memberId);
      if (row) entry = {
        ...row, name: row.name.replace(/\.[^.]+$/, ''), table: 'mailbox_attachments',
        path: row.file_path ? join(mediaDir, 'mailbox', row.file_path) : null,
      };
    } else if (/^[a-z][a-z0-9-]{0,59}$/.test(item)) {
      entry = { name: item, mime: 'image/jpeg', path: new URL(`../public/photos/${item}.jpg`, import.meta.url) };
    }
    if (!entry || !extensions.has(entry.mime)) return null;
    if (entry.path && !(await stat(entry.path).catch(() => null))?.isFile()) return null;
    entries.push(entry);
  }
  return entries;
}

export async function albumDownload(db, req, res, session, mediaDir) {
  if (req.method !== 'POST' || !req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) {
    return json(res, 405, { error: 'Use the album download button.' });
  }
  if (req.headers['sec-fetch-site'] === 'cross-site') {
    return json(res, 403, { error: 'Open the family portal before downloading an album.' });
  }
  const form = await readForm(req);
  if (!form) return json(res, 413, { error: 'Choose fewer items to download at once.' });
  const memberId = session.role === 'tablet' ? Number(session.subject) : Number(form.get('memberId'));
  if (!memberId || (session.role === 'tablet' && memberId !== Number(session.subject))) {
    return json(res, 403, { error: 'This tablet cannot download that album.' });
  }
  const entries = await albumEntries(db, form.getAll('item'), memberId, mediaDir);
  if (!entries?.length) return json(res, 404, { error: 'One or more memories are unavailable. Refresh the album and try again.' });

  const name = filenameStem(form.get('album'), 'Family Album');
  res.writeHead(200, {
    'Content-Type': 'application/zip', 'Cache-Control': 'private, no-store',
    'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(name + '.zip'),
    'X-Content-Type-Options': 'nosniff',
  });
  const archive = new ZipStream({ store: true });
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  const finished = pipeline(archive, res).catch(() => abort.abort());
  try {
    for (const [index, entry] of entries.entries()) {
      if (abort.signal.aborted) break;
      const filename = String(index + 1).padStart(3, '0') + '-'
        + filenameStem(entry.name, 'Memory') + '.' + extensions.get(entry.mime);
      const data = entry.path ? createReadStream(entry.path, { signal: abort.signal })
        : db.prepare(`SELECT bytes FROM ${entry.table} WHERE id = ?`).get(entry.id)?.bytes;
      if (!data) throw new Error('Memory was removed during download.');
      const input = entry.path ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      await new Promise((resolve, reject) => {
        abort.signal.throwIfAborted();
        const onAbort = () => reject(abort.signal.reason);
        abort.signal.addEventListener('abort', onAbort, { once: true });
        if (entry.path) input.once('error', reject);
        archive.entry(input, { name: filename }, error => {
          abort.signal.removeEventListener('abort', onAbort);
          if (error) reject(error);
          else resolve();
        });
      });
    }
    if (!abort.signal.aborted) archive.finalize();
  } catch (error) {
    archive.destroy(error);
  }
  await finished;
}
