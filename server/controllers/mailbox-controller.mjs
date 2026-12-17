import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, open, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import Busboy from 'busboy';
import { readObject } from '../read-json.mjs';
import { photoMime, videoMime } from '../media-types.mjs';
import { createMailboxUploads } from '../services/mailbox-upload.mjs';

const maxPhoto = 12 * 1024 * 1024;
const maxVideo = 150 * 1024 * 1024;
const maxTotal = maxVideo;
const maxFiles = 6;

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
      const { createWriteStream } = await import('node:fs');
      await pipeline(stream, createWriteStream(target, { mode: 0o600 }));
      const file = await open(target, 'r');
      try {
        const bytes = Buffer.alloc(12);
        const { bytesRead } = await file.read(bytes);
        const prefix = bytes.subarray(0, bytesRead);
        record.mime = photoMime(prefix) ?? videoMime(prefix);
        if (!record.mime) return error ||= `${record.name} is not a supported photo or video.`;
        const fileSize = (await file.stat()).size;
        total += fileSize;
        if (total > maxTotal) error ||= 'Keep the combined attachments at 150 MB or less.';
        if (record.mime.startsWith('image/') && fileSize > maxPhoto) {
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

export function createMailboxController(mailboxRepo, json, notify = async () => {}, commentRepo = null, settingsRepo = null) {
  const uploads = createMailboxUploads(json);
  return async (req, res, url, session, mediaFolder) => {
    if (url.pathname.startsWith('/api/admin/mailbox/uploads')) return uploads.handle(req, res, url, session, mediaFolder);
    const memberId = session.role === 'tablet' ? Number(session.subject) : null;
    const attachment = /^\/api\/mailbox\/attachments\/(\d+)$/.exec(url.pathname);
    const attachmentComment = /^\/api\/mailbox\/attachments\/(\d+)\/comments$/.exec(url.pathname);

    if (attachmentComment && commentRepo) {
      const attId = Number(attachmentComment[1]);
      const target = memberId ? mailboxRepo.getAttachmentForMember(attId, memberId) : mailboxRepo.getAttachment(attId);
      if (!target) return json(res, 404, { error: 'Attachment unavailable.' });
      const commentKey = `mailbox:${attId}`;
      if (req.method === 'GET') {
        return json(res, 200, commentRepo.listForPhoto(commentKey));
      }
      if (req.method === 'POST' && req.headers['x-bookers-action'] === '1') {
        const input = await readObject(req);
        const body = String(input?.body ?? '').trim().slice(0, 500);
        if (!body) return json(res, 400, { error: 'Write a comment first.' });
        const authorName = session.role === 'admin'
          ? session.subject
          : (settingsRepo?.getMember(Number(session.subject))?.display_name || settingsRepo?.getMember(Number(session.subject))?.name || 'Family');
        const comment = commentRepo.add(commentKey, authorName, session.role, body);
        return json(res, 201, comment);
      }
      return json(res, 405, { error: 'Method unavailable.' });
    }

    if ((url.pathname === '/api/mailbox' && req.method === 'GET') ||
        (attachment && ['GET', 'HEAD'].includes(req.method))) {
      const id = memberId ?? Number(url.searchParams.get('memberId'));
      if (!id && session.role !== 'admin') return json(res, 400, { error: 'Choose a family member.' });
      if (memberId && id !== memberId) return json(res, 403, { error: 'This account cannot open that mailbox.' });

      if (attachment) {
        const att = id
          ? mailboxRepo.getAttachmentForMember(Number(attachment[1]), id)
          : mailboxRepo.getAttachment?.(Number(attachment[1]));
        if (!att) return json(res, 404, { error: 'Attachment unavailable.' });
        const target = att.file_path ? join(mediaFolder, att.file_path) : null;
        const info = target ? await stat(target).catch(() => null) : null;
        if (target && !info?.isFile()) return json(res, 404, { error: 'Attachment unavailable.' });
        const fileSize = info?.size ?? att.size;
        const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
        let start = 0;
        let end = fileSize - 1;
        let status = 200;
        const headers = {
          'Content-Type': att.mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=86400, immutable',
          'X-Content-Type-Options': 'nosniff',
        };
        if (url.searchParams.get('download') === '1') {
          const filename = encodeURIComponent(att.name.toWellFormed()).replace(/[!'()*]/g,
            character => '%' + character.charCodeAt(0).toString(16));
          headers['Content-Disposition'] = "attachment; filename*=UTF-8''" + filename;
        }
        if (range && (range[1] || range[2])) {
          start = range[1] ? Number(range[1]) : Math.max(0, fileSize - Number(range[2]));
          if (range[1] && range[2]) end = Math.min(end, Number(range[2]));
          if (start > end) {
            res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
            return res.end();
          }
          status = 206;
          headers['Content-Range'] = `bytes ${start}-${end}/${fileSize}`;
        }
        headers['Content-Length'] = end - start + 1;
        res.writeHead(status, headers);
        if (req.method === 'HEAD') return res.end();
        if (target) {
          const stream = createReadStream(target, { start, end });
          res.on('close', () => stream.destroy());
          stream.on('error', () => res.destroy());
          return stream.pipe(res);
        }
        const bytes = mailboxRepo.getAttachmentBlob(Number(attachment[1]), start, end - start + 1);
        return res.end(bytes);
      }

      const scope = url.searchParams.get('scope') || 'all';
      if (!['all', 'recent', 'memories'].includes(scope)) return json(res, 400, { error: 'Unknown mailbox view.' });
      const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
      return json(res, 200, mailboxRepo.listForMember(id, { scope, since }));
    }

    if (req.method !== 'POST' || req.headers['x-bookers-action'] !== '1') {
      return json(res, 405, { error: 'This mailbox action is unavailable.' });
    }

    if (url.pathname === '/api/admin/mailbox' && session.role === 'admin') {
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
        const message = typeof input?.message === 'string' ? input.message.trim() : '';
        const audience = input?.audience;
        let files = multipart ? input.files : [];
        if (!multipart && typeof input?.uploadId === 'string') {
          const staged = await uploads.claim(input.uploadId, session.subject, mediaFolder);
          if (!staged) return json(res, 400, { error: 'Upload not ready or expired. Please try again.' });
          directory = staged.directory;
          files = staged.files;
        }
        const members = mailboxRepo.listMembers();
        let recipientIds;
        if (audience === 'all' || audience === 'both') {
          recipientIds = members.map(m => m.id);
        } else {
          const id = Number(audience);
          if (!id || !members.some(m => m.id === id)) {
            console.error('[mailbox] bad audience:', audience, 'members:', members.map(m => m.id));
            return json(res, 400, { error: 'Choose a recipient and add a message or attachment.' });
          }
          recipientIds = [id];
        }
        if (!message && !files.length) {
          console.error('[mailbox] empty: no message and no files');
          return json(res, 400, { error: 'Choose a recipient and add a message or attachment.' });
        }
        if (message.length > 500) {
          return json(res, 400, { error: 'Keep the message under 500 characters.' });
        }
        try {
          mailboxRepo.insertNote({ sender: input.sender === 'Z' ? 'Z' : session.subject, subject, message, recipientIds, files });
        } catch (err) {
          console.error('[mailbox] insertNote failed:', err.message, err.code);
          throw err;
        }
        saved = files.length > 0;
        void notify(recipientIds.map(String)).catch(() => {});
        return json(res, 201, {});
      } finally {
        if (directory && !saved) {
          const { rm } = await import('node:fs/promises');
          await rm(directory, { recursive: true, force: true });
        }
      }
    }

    if (url.pathname === '/api/mailbox/read' && session.role === 'tablet') {
      const input = await readObject(req);
      if (!Number.isSafeInteger(input?.id) || input.id < 1) {
        return json(res, 400, { error: 'Choose the message to mark as read.' });
      }
      mailboxRepo.markRead(input.id, memberId);
      return json(res, 200, {});
    }

    return json(res, 403, { error: 'This account cannot perform that mailbox action.' });
  };
}

