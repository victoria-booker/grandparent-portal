import sharp from 'sharp';
import { readObject } from '../read-json.mjs';

export function createSettingsController(settingsRepo, json, { callNumber = '' } = {}) {
  return async (req, res, url, session) => {
    if (url.pathname === '/api/settings' && req.method === 'GET') {
      const memberId = session.role === 'tablet' ? Number(session.subject) : Number(url.searchParams.get('memberId'));
      if (session.role !== 'tablet' && (session.role !== 'admin' || !settingsRepo.getMember(memberId))) {
        return json(res, 403, { error: 'Tablet access only.' });
      }
      const bundle = settingsRepo.getSettingsForTablet(memberId);
      return json(res, 200, {
        whatsapp: session.role === 'tablet' ? callNumber : '',
        displayName: bundle.displayName,
        callZPhotoVersion: bundle.callZPhotoVersion,
        theme: bundle.theme,
        trip: bundle.trip,
      });
    }

    if (url.pathname === '/api/admin/settings' && req.method === 'GET') {
      if (session.role !== 'admin') return json(res, 403, { error: 'Administrator access required.' });
      settingsRepo.checkTripTransition();
      const family = settingsRepo.getFamilySettings();
      const members = settingsRepo.listMembers();
      const themes = settingsRepo.listThemes();
      const cover = settingsRepo.getTripCover();
      return json(res, 200, { ...family, members, themes, destinationPlace: settingsRepo.getTripDestination(family), has_cover: Boolean(cover?.trip_cover), callZPhotoVersion: settingsRepo.getCallZPhotoVersion() });
    }

    if (url.pathname === '/api/admin/settings' && req.method === 'POST') {
      if (session.role !== 'admin') return json(res, 403, { error: 'Administrator access required.' });
      if (req.headers['x-bookers-upload'] !== '1' || !req.headers['content-type']?.startsWith('application/json')) {
        return json(res, 400, { error: 'Use the admin settings form.' });
      }
      const input = await readObject(req);
      if (!input) return json(res, 400, { error: 'Invalid request.' });

      const themeId = input.themeId === '' || input.themeId === null ? null : Number(input.themeId);
      if (input.themeId !== undefined && themeId !== null && !settingsRepo.listThemes().some(theme => theme.id === themeId)) {
        return json(res, 400, { error: 'Choose an available theme.' });
      }
      settingsRepo.updateFamilySettings(input);

      if (input.memberId) {
        const updates = {};
        if (input.displayName !== undefined) updates.displayName = input.displayName;
        if (input.themeId !== undefined) updates.themeId = themeId;
        if (input.phoneNumber !== undefined) updates.phoneNumber = input.phoneNumber;
        if (Object.keys(updates).length) settingsRepo.updateMember(Number(input.memberId), updates);
      }

      const family = settingsRepo.getFamilySettings();
      const members = settingsRepo.listMembers();
      const themes = settingsRepo.listThemes();
      return json(res, 200, { ...family, members, themes });
    }

    if (url.pathname === '/api/admin/members' && req.method === 'POST') {
      if (session.role !== 'admin') return json(res, 403, { error: 'Administrator access required.' });
      const input = await readObject(req);
      if (!input?.name || typeof input.name !== 'string') return json(res, 400, { error: 'Enter a name for the family member.' });
      const member = settingsRepo.addMember(input.name.trim(), input.displayName || '', input.themeId ?? null);
      return json(res, 201, member);
    }

    if (url.pathname.match(/^\/api\/admin\/members\/\d+$/) && req.method === 'DELETE') {
      if (session.role !== 'admin') return json(res, 403, { error: 'Administrator access required.' });
      const memberId = Number(url.pathname.split('/').pop());
      return settingsRepo.removeMember(memberId) ? json(res, 200, {}) : json(res, 404, { error: 'Member not found.' });
    }

    if (url.pathname === '/api/settings/profile-photo' && req.method === 'GET') {
      if (!['admin', 'tablet'].includes(session.role)) return json(res, 403, { error: 'Family access required.' });
      const bytes = settingsRepo.getCallZPhoto();
      if (!bytes) return json(res, 404, { error: 'No custom profile photo.' });
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(Buffer.from(bytes));
      return;
    }

    if (url.pathname === '/api/admin/settings/profile-photo' && ['POST', 'DELETE'].includes(req.method)) {
      if (session.role !== 'admin') return json(res, 403, { error: 'Administrator access required.' });
      if (req.headers['x-bookers-upload'] !== '1') return json(res, 400, { error: 'Use the admin settings form.' });
      if (req.method === 'DELETE') {
        return json(res, 200, { callZPhotoVersion: settingsRepo.setCallZPhoto(null) });
      }
      const mime = (req.headers['content-type'] || '').split(';')[0];
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) return json(res, 400, { error: 'Choose a JPEG, PNG, or WebP image.' });
      const chunks = [];
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size <= 12 * 1024 * 1024) chunks.push(chunk);
        else { req.resume(); return json(res, 413, { error: 'Choose an image up to 12 MB.' }); }
      }
      let bytes;
      try {
        const image = sharp(Buffer.concat(chunks), { limitInputPixels: 40_000_000 });
        const metadata = await image.metadata();
        if (!['jpeg', 'png', 'webp'].includes(metadata.format)) throw new Error('Unsupported image.');
        // Apply EXIF orientation, crop to match the circular avatar, and strip metadata.
        bytes = await image.rotate().resize(640, 640, { fit: 'cover', position: 'centre', withoutEnlargement: true })
          .flatten({ background: '#ffffff' }).jpeg({ quality: 88 }).toBuffer();
      } catch {
        return json(res, 400, { error: 'This image could not be opened. Choose a valid JPEG, PNG, or WebP.' });
      }
      return json(res, 200, { callZPhotoVersion: settingsRepo.setCallZPhoto(bytes) });
    }

    if (url.pathname === '/api/settings/trip-cover' && req.method === 'GET') {
      const cover = settingsRepo.getTripCover();
      if (!cover?.trip_cover) return json(res, 404, { error: 'No trip cover photo.' });
      res.writeHead(200, { 'Content-Type': cover.trip_cover_mime || 'image/jpeg', 'Cache-Control': 'public, max-age=300' });
      res.end(Buffer.from(cover.trip_cover));
      return;
    }

    if (url.pathname === '/api/admin/trip-cover' && req.method === 'POST') {
      if (session.role !== 'admin') return json(res, 403, { error: 'Administrator access required.' });
      const contentType = req.headers['content-type'] || '';
      if (!contentType.startsWith('image/')) return json(res, 400, { error: 'Upload an image file.' });
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 5 * 1024 * 1024) return json(res, 413, { error: 'Image must be under 5 MB.' });
        chunks.push(chunk);
      }
      const imageBytes = Buffer.concat(chunks);
      settingsRepo.setTripCover(imageBytes, contentType.split(';')[0]);
      return json(res, 200, { ok: true });
    }

    if (url.pathname === '/api/admin/trip-cover' && req.method === 'DELETE') {
      if (session.role !== 'admin') return json(res, 403, { error: 'Administrator access required.' });
      settingsRepo.setTripCover(null, '');
      return json(res, 200, { ok: true });
    }

    const frameMatch = url.pathname.match(/^\/api\/admin\/members\/(\d+)\/frame$/);
    if (frameMatch && session.role === 'admin') {
      const memberId = Number(frameMatch[1]);
      if (req.method === 'GET') {
        const frame = settingsRepo.getFrameSettings(memberId);
        return frame ? json(res, 200, frame) : json(res, 404, { error: 'Member not found.' });
      }
      if (req.method === 'POST') {
        const input = await readObject(req);
        if (!input) return json(res, 400, { error: 'Invalid request.' });
        const frame = settingsRepo.updateFrameSettings(memberId, input);
        return json(res, 200, frame);
      }
    }

    return json(res, 404, { error: 'Page unavailable.' });
  };
}

