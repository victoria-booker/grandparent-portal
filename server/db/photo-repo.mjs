import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, mkdirSync } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { isJpeg, videoMime } from '../media-types.mjs';

export function createPhotoRepository(db, mediaDir) {
  mkdirSync(mediaDir, { recursive: true, mode: 0o700 });

  return {
    listForMember(memberId) {
      return db.prepare(`
        SELECT p.id, p.caption, p.sender, p.orientation, p.created, p.album, p.location,
          p.kind, p.place_id, p.thumb IS NOT NULL AS has_thumb
        FROM photos p JOIN photo_recipients pr ON pr.photo_id = p.id
        WHERE pr.member_id = ? ORDER BY p.created DESC, p.rowid DESC
      `).all(memberId);
    },

    getForMember(id, memberId) {
      return db.prepare(`
        SELECT p.bytes, p.mime, p.kind FROM photos p
        JOIN photo_recipients pr ON pr.photo_id = p.id
        WHERE p.id = ? AND pr.member_id = ?
      `).get(id, memberId);
    },

    getThumbForMember(id, memberId) {
      return db.prepare(`
        SELECT p.thumb FROM photos p
        JOIN photo_recipients pr ON pr.photo_id = p.id
        WHERE p.id = ? AND pr.member_id = ? AND p.thumb IS NOT NULL
      `).get(id, memberId);
    },

    listForAdmin() {
      const rows = db.prepare(`
        SELECT p.id, p.caption, p.sender, p.album, p.location, p.created,
          p.kind, p.place_id, p.thumb IS NOT NULL AS has_thumb
        FROM photos p ORDER BY p.created DESC, p.rowid DESC
      `).all();
      const recipients = db.prepare(`
        SELECT pr.photo_id, fm.id AS member_id, fm.name
        FROM photo_recipients pr JOIN family_members fm ON fm.id = pr.member_id
      `).all();
      const byPhoto = new Map();
      for (const r of recipients) {
        if (!byPhoto.has(r.photo_id)) byPhoto.set(r.photo_id, []);
        byPhoto.get(r.photo_id).push({ id: r.member_id, name: r.name });
      }
      return rows.map(row => ({ ...row, recipients: byPhoto.get(row.id) ?? [] }));
    },

    insertPhoto({ mime, bytes, caption, sender, album, location, orientation, thumb, placeId, recipientIds }) {
      const id = randomUUID();
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(`INSERT INTO photos (id, mime, bytes, caption, sender, album, location, orientation, created, kind, thumb, place_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'photo', ?, ?)`).run(
          id, mime, bytes, caption, sender, album, location, orientation, new Date().toISOString(), thumb, placeId,
        );
        const ins = db.prepare('INSERT INTO photo_recipients (photo_id, member_id) VALUES (?, ?)');
        for (const memberId of recipientIds) ins.run(id, memberId);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return id;
    },

    async insertVideo({ mime, caption, sender, album, location, orientation, placeId, recipientIds, stream: readable }) {
      const id = randomUUID();
      const target = join(mediaDir, id);
      let out;
      let size = 0;
      const maxVideoBytes = 150 * 1024 * 1024;
      try {
        for await (const chunk of readable) {
          if (!out) {
            const detectedMime = videoMime(chunk);
            if (!detectedMime) throw Object.assign(new Error('Choose an MP4, MOV, or WebM video.'), { status: 415 });
            mime = detectedMime;
            out = createWriteStream(target, { mode: 0o600 });
          }
          size += chunk.length;
          if (size > maxVideoBytes) throw Object.assign(new Error('Choose a video under 150 MB.'), { status: 413 });
          if (!out.write(chunk)) await once(out, 'drain');
        }
        if (!out) throw Object.assign(new Error('Choose a video to share.'), { status: 400 });
        out.end();
        await once(out, 'finish');
      } catch (error) {
        if (out) {
          out.destroy();
          if (!out.closed) await once(out, 'close').catch(() => undefined);
        }
        await rm(target, { force: true });
        throw error;
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(`INSERT INTO photos (id, mime, bytes, caption, sender, album, location, orientation, created, kind, place_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'video', ?)`).run(
          id, mime, Buffer.alloc(0), caption, sender, album, location, orientation, new Date().toISOString(), placeId,
        );
        const ins = db.prepare('INSERT INTO photo_recipients (photo_id, member_id) VALUES (?, ?)');
        for (const memberId of recipientIds) ins.run(id, memberId);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        await rm(target, { force: true });
        throw error;
      }
      return id;
    },

    async deletePhoto(id) {
      const row = db.prepare('SELECT kind FROM photos WHERE id = ?').get(id);
      if (!row) return false;
      db.prepare('DELETE FROM photos WHERE id = ?').run(id);
      if (row.kind === 'video') await rm(join(mediaDir, id), { force: true });
      return true;
    },

    changeAlbum(id, album) {
      return db.prepare('UPDATE photos SET album = ? WHERE id = ?').run(album.trim().slice(0, 100), id).changes > 0;
    },

    setThumb(id, thumb) {
      return db.prepare('UPDATE photos SET thumb = ? WHERE id = ?').run(thumb, id).changes > 0;
    },

    getKind(id) {
      return db.prepare('SELECT kind, mime FROM photos WHERE id = ?').get(id);
    },

    async sendVideo(req, res, id, mime) {
      const info = await stat(join(mediaDir, id)).catch(() => null);
      if (!info) return false;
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
          res.end();
          return true;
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
      return true;
    },

    mediaDir,
  };
}
