import { isJpeg, photoMime } from '../media-types.mjs';
import { readObject } from '../read-json.mjs';

const maxPhotoBytes = 12 * 1024 * 1024;
const maxVideoBytes = 150 * 1024 * 1024;
const maxThumbBytes = 512 * 1024;

function text(source, name, limit) {
  return String(source.get(name) ?? '').trim().slice(0, limit);
}

function coverCoordinate(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100;
}

export function createPhotoController(photoRepo, travelRepo, settingsRepo, commentRepo, json, mailboxRepo = null) {
  async function receiveVideo(req, res, url, session) {
    if (req.headers['x-bookers-upload'] !== '1') return json(res, 415, { error: 'Upload a video from the admin form.' });
    if (Number(req.headers['content-length'] ?? 0) > maxVideoBytes) {
      req.resume();
      return json(res, 413, { error: 'Choose a video under 150 MB.' });
    }
    const recipientIds = url.searchParams.getAll('recipient').map(Number).filter(n => n > 0);
    if (!recipientIds.length) {
      req.resume();
      return json(res, 400, { error: 'Choose who should receive the video.' });
    }
    const placeId = url.searchParams.get('placeId');
    const place = travelRepo.getPlace(placeId);
    if (placeId && !place) {
      req.resume();
      return json(res, 400, { error: 'Choose a saved location before sharing.' });
    }
    const query = url.searchParams;
    const sender = query.get('sender') === 'Z' ? 'Z' : session.subject;
    try {
      const id = await photoRepo.insertVideo({
        mime: '', caption: text(query, 'caption', 240) || 'Family memory', sender,
        album: text(query, 'album', 100), location: place?.label ?? text(query, 'location', 100),
        orientation: query.get('orientation') === 'portrait' ? 'portrait' : 'landscape',
        placeId: place?.id ?? null, recipientIds, stream: req,
      });
      return json(res, 201, { id });
    } catch (error) {
      req.resume();
      console.error('[video-upload] failed:', error.message, error.code);
      if (error.code === 'ERR_SQLITE_ERROR') return json(res, 400, { error: 'One or more recipients are invalid.' });
      if (error.status) return json(res, error.status, { error: error.message });
      throw error;
    }
  }

  async function receiveThumb(req, res, id) {
    if (req.headers['x-bookers-upload'] !== '1') return json(res, 415, { error: 'Upload a thumbnail from the admin page.' });
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > maxThumbBytes) break;
      chunks.push(chunk);
    }
    if (size > maxThumbBytes) {
      req.resume();
      return json(res, 413, { error: 'That thumbnail is too large.' });
    }
    const bytes = Buffer.concat(chunks);
    if (!isJpeg(bytes)) return json(res, 415, { error: 'Thumbnails must be JPEG images.' });
    return photoRepo.setThumb(id, bytes) ? json(res, 200, {}) : json(res, 404, { error: 'Memory not found.' });
  }

  const immutable = 'private, max-age=86400, immutable';
  const shortCache = 'private, max-age=300';

  function serveAlbumCover(res, albumId) {
    const cover = photoRepo.getCoverImage(albumId);
    if (!cover) return json(res, 404, { error: 'Album cover unavailable.' });
    res.writeHead(200, { 'Content-Type': cover.mime, 'Content-Length': cover.bytes.length,
      'Cache-Control': shortCache, 'X-Content-Type-Options': 'nosniff' });
    return res.end(cover.bytes);
  }

  return async (req, res, url, session) => {
    const memberId = session.role === 'tablet' ? Number(session.subject) : null;

    if (url.pathname === '/api/photos' && req.method === 'GET') {
      const id = memberId ?? Number(url.searchParams.get('memberId'));
      if (!id) return json(res, 400, { error: 'Choose a family member.' });
      if (memberId && id !== memberId) return json(res, 403, { error: 'This tablet cannot access that profile.' });
      if (!memberId && !settingsRepo.getMember(id)) return json(res, 400, { error: 'That family member does not exist.' });
      const rows = photoRepo.listForMember(id);
      const photoIds = rows.map(r => r.id);
      const commentCounts = commentRepo.countByPhoto(photoIds);
      return json(res, 200, rows.map(({ has_thumb: hasThumb, place_id: placeId, is_album_cover: isAlbumCover, album_id: albumId, uploaded_cover_version: coverVersion, cover_x: coverX, cover_y: coverY, ...row }) => ({
        ...row, isAlbumCover: Boolean(isAlbumCover), place: travelRepo.getPlace(placeId),
        albumCoverPosition: coverVersion || isAlbumCover ? `${coverX}% ${coverY}%` : undefined,
        albumCoverImage: coverVersion ? `/api/photos/album-covers/${albumId}?memberId=${id}&v=${coverVersion}` : undefined,
        image: `/api/photos/${row.id}?memberId=${id}`, alt: row.caption,
        thumb: hasThumb ? `/api/photos/${row.id}/thumb?memberId=${id}` : undefined,
        commentCount: commentCounts[row.id] || 0,
      })));
    }

    const tabletCover = url.pathname.match(/^\/api\/photos\/album-covers\/(\d+)$/);
    if (tabletCover && req.method === 'GET') {
      const id = memberId ?? Number(url.searchParams.get('memberId'));
      if (!id || (memberId && url.searchParams.has('memberId') && Number(url.searchParams.get('memberId')) !== memberId) ||
          !photoRepo.canViewAlbum(Number(tabletCover[1]), id)) {
        return json(res, 404, { error: 'Album cover unavailable.' });
      }
      return serveAlbumCover(res, Number(tabletCover[1]));
    }

    const thumbRoute = url.pathname.match(/^\/api\/photos\/([a-f0-9-]{36})\/thumb$/);
    if (thumbRoute && req.method === 'GET') {
      const id = memberId ?? Number(url.searchParams.get('memberId'));
      if (!id) return json(res, 400, { error: 'Choose a family member.' });
      if (memberId && id !== memberId) return json(res, 403, { error: 'This tablet cannot access that profile.' });
      const row = photoRepo.getThumbForMember(thumbRoute[1], id);
      if (!row) return json(res, 404, { error: 'Thumbnail unavailable.' });
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': row.thumb.length,
        'Cache-Control': immutable, 'X-Content-Type-Options': 'nosniff' });
      return res.end(row.thumb);
    }

    const image = url.pathname.match(/^\/api\/photos\/([a-f0-9-]{36})$/);
    if (image && req.method === 'GET') {
      const id = memberId ?? Number(url.searchParams.get('memberId'));
      if (!id) return json(res, 400, { error: 'Choose a family member.' });
      if (memberId && id !== memberId) return json(res, 403, { error: 'This tablet cannot access that profile.' });
      const row = photoRepo.getForMember(image[1], id);
      if (!row) return json(res, 404, { error: 'Photo unavailable.' });
      if (row.kind === 'video') return photoRepo.sendVideo(req, res, image[1], row.mime);
      res.writeHead(200, { 'Content-Type': row.mime, 'Content-Length': row.bytes.length,
        'Cache-Control': immutable, 'X-Content-Type-Options': 'nosniff' });
      return res.end(row.bytes);
    }

    // Recent comments notification
    if (url.pathname === '/api/photos/recent-comments' && req.method === 'GET') {
      const id = memberId ?? Number(url.searchParams.get('memberId'));
      const since = url.searchParams.get('since') || new Date().toISOString();
      const afterId = Number(url.searchParams.get('afterId')) || 0;
      if (!id || !settingsRepo.getMember(id)) return json(res, 400, { error: 'Choose a family member.' });
      return json(res, 200, commentRepo.recentForMember(id, since, afterId));
    }

    // Comments
    const commentRoute = url.pathname.match(/^\/api\/photos\/([a-f0-9-]{36})\/comments$/);
    if (commentRoute) {
      const photoId = commentRoute[1];
      if (memberId && !photoRepo.getForMember(photoId, memberId)) return json(res, 404, { error: 'Photo unavailable.' });
      if (req.method === 'GET') {
        return json(res, 200, commentRepo.listForPhoto(photoId));
      }
      if (req.method === 'POST' && req.headers['x-bookers-action'] === '1') {
        const input = await readObject(req);
        const body = String(input?.body ?? '').trim().slice(0, 500);
        if (!body) return json(res, 400, { error: 'Write a comment first.' });
        const authorName = session.role === 'admin'
          ? session.subject
          : (settingsRepo.getMember(Number(session.subject))?.display_name || settingsRepo.getMember(Number(session.subject))?.name || 'Family');
        const comment = commentRepo.add(photoId, authorName, session.role, body);
        return json(res, 201, comment);
      }
      return json(res, 405, { error: 'Method unavailable.' });
    }

    const deleteComment = url.pathname.match(/^\/api\/photos\/[a-f0-9-]{36}\/comments\/(\d+)$/);
    if (deleteComment && req.method === 'DELETE') {
      if (session.role !== 'admin') return json(res, 403, { error: 'Administrator access required.' });
      return commentRepo.remove(Number(deleteComment[1]))
        ? json(res, 200, {}) : json(res, 404, { error: 'Comment not found.' });
    }

    // Admin routes
    if (url.pathname === '/api/admin/albums') {
      if (session.role !== 'admin') return json(res, 403, { error: 'Administrator access required.' });
      if (req.method === 'GET') {
        const detail = url.searchParams.get('detail');
        return json(res, 200, detail === 'covers' ? photoRepo.listAlbumsWithCovers() : photoRepo.listAlbums());
      }
      if (req.method !== 'POST') return json(res, 405, { error: 'Method unavailable.' });
      if (req.headers['x-bookers-upload'] !== '1' || !req.headers['content-type']?.startsWith('application/json')) {
        return json(res, 400, { error: 'Use the admin album form.' });
      }
      const input = await readObject(req);
      const name = typeof input?.name === 'string' ? input.name.trim() : '';
      if (!name || name.length > 100 || ['__new__', '__none__', 'special memories'].includes(name.toLowerCase())) {
        return json(res, 400, { error: 'Choose an album name up to 100 characters that is not reserved.' });
      }
      const album = photoRepo.createAlbum(name);
      return json(res, 200, album);
    }

    const adminCover = url.pathname.match(/^\/api\/admin\/albums\/(\d+)\/cover$/);
    if (adminCover) {
      if (session.role !== 'admin') return json(res, 403, { error: 'Administrator access required.' });
      const albumId = Number(adminCover[1]);
      if (req.method === 'GET') return serveAlbumCover(res, albumId);
      if (req.method !== 'POST') return json(res, 405, { error: 'Method unavailable.' });
      if (req.headers['x-bookers-upload'] !== '1') return json(res, 400, { error: 'Use the admin album form.' });
      const chunks = [];
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxPhotoBytes) {
          req.resume();
          return json(res, 413, { error: 'Choose a photo under 12 MB.' });
        }
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      const mime = photoMime(bytes);
      if (!mime || mime !== req.headers['content-type']) {
        return json(res, 415, { error: 'Choose a JPEG, PNG, or WebP photo.' });
      }
      const x = Number(url.searchParams.get('x') ?? 50);
      const y = Number(url.searchParams.get('y') ?? 50);
      if (!coverCoordinate(x) || !coverCoordinate(y)) return json(res, 400, { error: 'Choose a valid cover position.' });
      return photoRepo.uploadAlbumCover(albumId, mime, bytes, x, y)
        ? json(res, 200, {})
        : json(res, 404, { error: 'Album not found.' });
    }

    const albumAction = url.pathname.match(/^\/api\/admin\/albums\/(\d+)$/);
    if (albumAction) {
      if (session.role !== 'admin') return json(res, 403, { error: 'Administrator access required.' });
      const albumId = Number(albumAction[1]);
      if (req.method === 'PUT' || req.method === 'POST') {
        if ((req.method === 'POST' || !req.headers['content-type']?.startsWith('application/json')) &&
            (req.headers['x-bookers-upload'] !== '1' || !req.headers['content-type']?.startsWith('application/json'))) {
          return json(res, 400, { error: 'Use the admin album form.' });
        }
        const input = await readObject(req);
        if (input && (Object.hasOwn(input, 'coverPhotoId') || Object.hasOwn(input, 'coverPosition'))) {
          if (req.headers['x-bookers-upload'] !== '1') return json(res, 400, { error: 'Use the admin album form.' });
          const { coverPhotoId, coverPosition } = input;
          const { x, y } = coverPosition ?? { x: 50, y: 50 };
          if (!coverCoordinate(x) || !coverCoordinate(y)) return json(res, 400, { error: 'Choose a valid cover position.' });
          if (!Object.hasOwn(input, 'coverPhotoId')) {
            return photoRepo.setUploadedCoverPosition(albumId, x, y)
              ? json(res, 200, {}) : json(res, 404, { error: 'Uploaded cover unavailable.' });
          }
          if (coverPhotoId !== null && (typeof coverPhotoId !== 'string' || !/^[a-f0-9-]{36}$/.test(coverPhotoId))) {
            return json(res, 400, { error: 'Choose a valid album cover.' });
          }
          if (!photoRepo.getAlbum(albumId)) return json(res, 404, { error: 'Album not found.' });
          return photoRepo.setAlbumCover(albumId, coverPhotoId, x, y)
            ? json(res, 200, {})
            : json(res, 400, { error: 'Choose a memory with an image from this album.' });
        }
        const newName = typeof input?.name === 'string' ? input.name.trim() : '';
        if (!newName || newName.length > 100 || ['__new__', '__none__', 'special memories'].includes(newName.toLowerCase())) {
          return json(res, 400, { error: 'Choose an album name up to 100 characters that is not reserved.' });
        }
        return photoRepo.renameAlbum(albumId, newName)
          ? json(res, 200, { name: newName }) : json(res, 404, { error: 'Album not found.' });
      }
      if (req.method === 'DELETE') {
        const deletePhotos = url.searchParams.get('deletePhotos') === '1';
        return photoRepo.deleteAlbum(albumId, deletePhotos)
          ? json(res, 200, {}) : json(res, 404, { error: 'Album not found.' });
      }
      return json(res, 405, { error: 'Method unavailable.' });
    }

    const adminThumb = url.pathname.match(/^\/api\/admin\/photos\/([a-f0-9-]{36})\/thumb$/);
    const adminAlbum = url.pathname.match(/^\/api\/admin\/photos\/([a-f0-9-]{36})\/album$/);
    const adminItem = url.pathname.match(/^\/api\/admin\/photos\/([a-f0-9-]{36})$/);

    if (url.pathname !== '/api/admin/photos' && url.pathname !== '/api/admin/videos' &&
        !adminThumb && !adminAlbum && !adminItem) {
      return json(res, 404, { error: 'Page unavailable.' });
    }
    if (session.role !== 'admin') return json(res, 403, { error: 'Administrator access required.' });

    if (adminItem) {
      if (req.method === 'GET') {
        const row = photoRepo.getPhoto(adminItem[1]);
        if (!row) return json(res, 404, { error: 'Photo unavailable.' });
        if (row.kind === 'video') return photoRepo.sendVideo(req, res, adminItem[1], row.mime);
        res.writeHead(200, { 'Content-Type': row.mime, 'Content-Length': row.bytes.length,
          'Cache-Control': immutable, 'X-Content-Type-Options': 'nosniff' });
        return res.end(row.bytes);
      }
      if (req.method !== 'DELETE') return json(res, 405, { error: 'Method unavailable.' });
      if (req.headers['x-bookers-upload'] !== '1') return json(res, 415, { error: 'Delete memories from the admin page.' });
      return (await photoRepo.deletePhoto(adminItem[1]))
        ? json(res, 200, {}) : json(res, 404, { error: 'Memory not found.' });
    }
    if (adminAlbum) {
      if (req.method !== 'POST') return json(res, 405, { error: 'Method unavailable.' });
      const input = await readObject(req);
      if (typeof input?.album !== 'string') return json(res, 400, { error: 'Check the album name and try again.' });
      return photoRepo.changeAlbum(adminAlbum[1], input.album)
        ? json(res, 200, {}) : json(res, 404, { error: 'Memory not found.' });
    }
    if (adminThumb) {
      if (req.method === 'GET') {
        const row = photoRepo.getThumb(adminThumb[1]);
        if (!row) return json(res, 404, { error: 'Thumbnail unavailable.' });
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': row.thumb.length,
          'Cache-Control': immutable, 'X-Content-Type-Options': 'nosniff' });
        return res.end(row.thumb);
      }
      if (req.method !== 'POST') return json(res, 405, { error: 'Method unavailable.' });
      return receiveThumb(req, res, adminThumb[1]);
    }
    if (url.pathname === '/api/admin/videos') {
      if (req.method !== 'POST') return json(res, 405, { error: 'Method unavailable.' });
      return receiveVideo(req, res, url, session);
    }

    // GET /api/admin/photos
    if (req.method === 'GET') {
      const rows = photoRepo.listForAdmin();
      const mailboxItems = mailboxRepo?.listForAdmin() ?? [];
      const allItems = [...rows.map(({ place_id: placeId, ...photo }) => ({
        ...photo, place: travelRepo.getPlace(placeId),
      })), ...mailboxItems];
      const counts = commentRepo.countByPhoto(allItems.map(r => r.id));
      return json(res, 200, allItems.map(item => ({
        ...item, commentCount: counts[item.id] || 0,
      })));
    }

    // POST /api/admin/photos (upload photo)
    if (req.method !== 'POST') return json(res, 405, { error: 'Method unavailable.' });
    if (req.headers['x-bookers-upload'] !== '1' || !req.headers['content-type']?.startsWith('multipart/form-data;')) {
      return json(res, 415, { error: 'Upload a photo from the admin form.' });
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > maxPhotoBytes + 65536) break;
      chunks.push(chunk);
    }
    if (size > maxPhotoBytes + 65536) {
      req.resume();
      return json(res, 413, { error: 'Choose a photo under 12 MB.' });
    }
    let form;
    try {
      form = await new Request('http://localhost/upload', {
        method: 'POST', body: Buffer.concat(chunks), headers: { 'Content-Type': req.headers['content-type'] },
      }).formData();
    } catch (parseErr) {
      console.error('[photo-upload] formData parse failed:', parseErr.message);
      return json(res, 400, { error: 'Could not read the upload.' });
    }
    const file = form.get('photo');
    if (!(file instanceof File) || file.size === 0 || file.size > maxPhotoBytes) {
      console.error('[photo-upload] bad file:', file instanceof File ? `size=${file.size}` : typeof file);
      return json(res, 400, { error: 'Choose a photo under 12 MB.' });
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    const mime = photoMime(bytes);
    if (!mime || file.type !== mime) {
      console.error('[photo-upload] mime mismatch: detected=%s, sent=%s', mime, file.type);
      return json(res, 415, { error: 'Choose a JPEG, PNG, or WebP photo.' });
    }
    const recipientIds = form.getAll('recipient').map(Number).filter(n => n > 0);
    if (!recipientIds.length) {
      console.error('[photo-upload] no recipients. form keys:', [...form.keys()]);
      return json(res, 400, { error: 'Choose who should receive the photo.' });
    }
    const placeId = text(form, 'placeId', 48);
    const place = travelRepo.getPlace(placeId);
    if (placeId && !place) return json(res, 400, { error: 'Choose a saved location before sharing.' });
    const thumbFile = form.get('thumb');
    const thumb = thumbFile instanceof File && thumbFile.size > 0 && thumbFile.size <= maxThumbBytes
      ? Buffer.from(await thumbFile.arrayBuffer()) : null;
    const sender = form.get('sender') === 'Z' ? 'Z' : session.subject;
    let id;
    try {
      id = photoRepo.insertPhoto({
        mime, bytes, caption: text(form, 'caption', 240) || 'Family memory', sender,
        album: text(form, 'album', 100), location: place?.label ?? text(form, 'location', 100),
        orientation: form.get('orientation') === 'portrait' ? 'portrait' : 'landscape',
        thumb: thumb && isJpeg(thumb) ? thumb : null, placeId: place?.id ?? null, recipientIds,
      });
    } catch (err) {
      console.error('[photo-upload] insert failed:', err.message, err.code);
      if (err.code === 'ERR_SQLITE_ERROR') return json(res, 400, { error: 'One or more recipients are invalid.' });
      throw err;
    }
    return json(res, 201, { id });
  };
}
