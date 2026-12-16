import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, mkdirSync } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { isJpeg, videoMime } from '../media-types.mjs';

export function createPhotoRepository(db, mediaDir) {
  mkdirSync(mediaDir, { recursive: true, mode: 0o700 });

  const storeAlbum = db.prepare('INSERT OR IGNORE INTO albums (name_key, name) VALUES (?, ?)');
  function rememberAlbum(name) {
    if (name) storeAlbum.run(name.toLowerCase(), name);
  }

  return {
    listAlbums() {
      return db.prepare('SELECT id, name FROM albums ORDER BY id DESC').all();
    },

    createAlbum(name) {
      rememberAlbum(name);
      return db.prepare('SELECT id, name FROM albums WHERE name_key = ?').get(name.toLowerCase());
    },

    getAlbum(id) {
      return db.prepare('SELECT id, name, name_key FROM albums WHERE id = ?').get(id);
    },

    listAlbumsWithCovers() {
      return db.prepare(`
        SELECT a.id, a.name, COUNT(p.id) AS count, a.cover_photo_id, a.cover_x, a.cover_y,
               cover.id AS cover_id, cover.thumb IS NOT NULL AS has_thumb, uploaded.version AS uploaded_cover_version
        FROM albums a
        LEFT JOIN album_cover_images uploaded ON uploaded.album_id = a.id
        LEFT JOIN photos p ON LOWER(TRIM(p.album)) = a.name_key
        LEFT JOIN photos cover ON cover.id = COALESCE((
          SELECT pinned.id FROM photos pinned
          WHERE pinned.id = a.cover_photo_id AND LOWER(TRIM(pinned.album)) = a.name_key
            AND (pinned.kind = 'photo' OR pinned.thumb IS NOT NULL)
        ), (
          SELECT candidate.id FROM photos candidate
          WHERE LOWER(TRIM(candidate.album)) = a.name_key
            AND (candidate.kind = 'photo' OR candidate.thumb IS NOT NULL)
          ORDER BY candidate.created DESC, candidate.rowid DESC
          LIMIT 1
        ))
        GROUP BY a.id
        ORDER BY MAX(p.created) DESC, a.id DESC
      `).all();
    },

    setAlbumCover(id, photoId, x = 50, y = 50) {
      const changed = db.prepare(`
        UPDATE albums SET cover_photo_id = ?, cover_x = ?, cover_y = ?
        WHERE id = ? AND (? IS NULL OR EXISTS (
          SELECT 1 FROM photos p WHERE p.id = ?
            AND LOWER(TRIM(p.album)) = albums.name_key
            AND (p.kind = 'photo' OR p.thumb IS NOT NULL)
        ))
      `).run(photoId, x, y, id, photoId, photoId).changes > 0;
      if (changed) db.prepare('DELETE FROM album_cover_images WHERE album_id = ?').run(id);
      return changed;
    },

    setUploadedCoverPosition(id, x, y) {
      return db.prepare(`
        UPDATE albums SET cover_x = ?, cover_y = ?
        WHERE id = ? AND EXISTS (SELECT 1 FROM album_cover_images WHERE album_id = ?)
      `).run(x, y, id, id).changes > 0;
    },

    uploadAlbumCover(id, mime, bytes, x = 50, y = 50) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const uploaded = db.prepare(`
        INSERT INTO album_cover_images (album_id, version, mime, bytes)
        SELECT id, ?, ?, ? FROM albums WHERE id = ?
        ON CONFLICT(album_id) DO UPDATE SET version = excluded.version, mime = excluded.mime, bytes = excluded.bytes
        `).run(randomUUID(), mime, bytes, id).changes > 0;
        if (uploaded) this.setUploadedCoverPosition(id, x, y);
        db.exec('COMMIT');
        return uploaded;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },

    getUploadedCover(id) {
      return db.prepare('SELECT mime, bytes FROM album_cover_images WHERE album_id = ?').get(id);
    },

    getCoverImage(id) {
      return this.getUploadedCover(id)
        ?? db.prepare(`
          SELECT p.mime, p.bytes FROM photos p
          JOIN albums a ON a.cover_photo_id = p.id
          WHERE a.id = ? AND (p.kind = 'photo' OR p.thumb IS NOT NULL)
        `).get(id);
    },

    canViewAlbum(id, memberId) {
      return Boolean(db.prepare(`
        SELECT 1 FROM albums a
        JOIN photos p ON LOWER(TRIM(p.album)) = a.name_key
        JOIN photo_recipients pr ON pr.photo_id = p.id
        WHERE a.id = ? AND pr.member_id = ? LIMIT 1
      `).get(id, memberId));
    },

    renameAlbum(id, newName) {
      const trimmed = newName.trim().slice(0, 100);
      if (!trimmed) return false;
      const album = db.prepare('SELECT name_key FROM albums WHERE id = ?').get(id);
      if (!album) return false;
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('UPDATE photos SET album = ? WHERE LOWER(TRIM(album)) = ?').run(trimmed, album.name_key);
        db.prepare('UPDATE albums SET name = ?, name_key = ? WHERE id = ?').run(trimmed, trimmed.toLowerCase(), id);
        db.exec('COMMIT');
        return true;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },

    deleteAlbum(id, deletePhotos = false) {
      const album = db.prepare('SELECT name_key FROM albums WHERE id = ?').get(id);
      if (!album) return false;
      db.exec('BEGIN IMMEDIATE');
      try {
        if (deletePhotos) {
          const ids = db.prepare('SELECT id FROM photos WHERE LOWER(TRIM(album)) = ?').all(album.name_key).map(r => r.id);
          for (const pid of ids) {
            db.prepare('DELETE FROM photos WHERE id = ?').run(pid);
          }
        } else {
          db.prepare("UPDATE photos SET album = '' WHERE LOWER(TRIM(album)) = ?").run(album.name_key);
        }
        db.prepare('DELETE FROM albums WHERE id = ?').run(id);
        db.exec('COMMIT');
        return true;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },

    listForMember(memberId) {
      return db.prepare(`
        SELECT p.id, p.caption, p.sender, p.orientation, p.created, p.album, p.location,
          p.kind, p.place_id, p.thumb IS NOT NULL AS has_thumb,
          a.cover_photo_id IS p.id AND (p.kind = 'photo' OR p.thumb IS NOT NULL) AS is_album_cover,
          a.id AS album_id, a.cover_x, a.cover_y,
          COALESCE(uploaded.version, a.cover_photo_id) AS uploaded_cover_version
        FROM photos p JOIN photo_recipients pr ON pr.photo_id = p.id
        LEFT JOIN albums a ON a.name_key = LOWER(TRIM(p.album))
        LEFT JOIN album_cover_images uploaded ON uploaded.album_id = a.id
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

    getThumb(id) {
      return db.prepare('SELECT thumb FROM photos WHERE id = ? AND thumb IS NOT NULL').get(id);
    },

    getPhoto(id) {
      return db.prepare('SELECT bytes, mime, kind FROM photos WHERE id = ?').get(id);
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
        rememberAlbum(album);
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
        rememberAlbum(album);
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
      const name = album.trim().slice(0, 100);
      db.exec('BEGIN IMMEDIATE');
      try {
        const changed = db.prepare('UPDATE photos SET album = ? WHERE id = ?').run(name, id).changes > 0;
        if (changed) rememberAlbum(name);
        db.exec('COMMIT');
        return changed;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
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
        'Cache-Control': 'private, max-age=86400, immutable', 'X-Content-Type-Options': 'nosniff',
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
