import sharp from 'sharp';
import { readObject } from '../read-json.mjs';

function cropPosition(params) {
  const x = Number(params.get('x') ?? 50), y = Number(params.get('y') ?? 50);
  return [x, y].every(value => Number.isInteger(value) && value >= 0 && value <= 100) ? { x, y } : null;
}

async function cropPortrait(source, { x, y }) {
  const image = sharp(source);
  const { width, height } = await image.metadata();
  const side = Math.min(width, height);
  return image.extract({ left: Math.round((width - side) * x / 100), top: Math.round((height - side) * y / 100), width: side, height: side })
    .resize(640, 640, { withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
}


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
      return json(res, 200, { ...family, members, themes, destinationPlace: settingsRepo.getTripDestination(family), has_cover: Boolean(cover?.trip_cover), callZPhotoVersion: settingsRepo.getCallZPhotoVersion(), callZPhotoCrop: settingsRepo.getCallZPhotoCrop() });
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

    if (url.pathname === '/api/admin/settings/profile-photo/source' && req.method === 'GET') {
      if (session.role !== 'admin') return json(res, 403, { error: 'Administrator access required.' });
      const source = settingsRepo.getCallZPhotoSource();
      if (!source) return json(res, 404, { error: 'Select the original photo again to adjust it.' });
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(Buffer.from(source));
    }

    if (url.pathname === '/api/admin/settings/profile-photo' && ['POST', 'PATCH', 'DELETE'].includes(req.method)) {
      if (session.role !== 'admin') return json(res, 403, { error: 'Administrator access required.' });
      if (req.headers['x-bookers-upload'] !== '1') return json(res, 400, { error: 'Use the admin settings form.' });
      if (req.method === 'DELETE') {
        return json(res, 200, { callZPhotoVersion: settingsRepo.setCallZPhoto(null), callZPhotoCrop: settingsRepo.getCallZPhotoCrop() });
      }
      const position = cropPosition(url.searchParams);
      if (!position) return json(res, 400, { error: 'Choose a valid photo position.' });
      const { x, y } = position;
      if (req.method === 'PATCH') {
        const source = settingsRepo.getCallZPhotoSource();
        if (!source) return json(res, 400, { error: 'Select the original photo again to adjust it.' });
        if (url.searchParams.get('version') !== settingsRepo.getCallZPhotoVersion()) return json(res, 409, { error: 'The photo changed. Reload and try again.' });
        const bytes = await cropPortrait(source, position);
        if (url.searchParams.get('version') !== settingsRepo.getCallZPhotoVersion()) return json(res, 409, { error: 'The photo changed. Reload and try again.' });
        return json(res, 200, { callZPhotoVersion: settingsRepo.setCallZPhoto(bytes, source, x, y), callZPhotoCrop: settingsRepo.getCallZPhotoCrop() });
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
      let bytes, source;
      try {
        const image = sharp(Buffer.concat(chunks), { limitInputPixels: 40_000_000 });
        const metadata = await image.metadata();
        if (!['jpeg', 'png', 'webp'].includes(metadata.format)) throw new Error('Unsupported image.');
        // Normalize orientation and preserve the full composition for future admin adjustments.
        source = await image.rotate().resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
          .flatten({ background: '#ffffff' }).jpeg({ quality: 92 }).toBuffer();
        bytes = await cropPortrait(source, position);
      } catch {
        return json(res, 400, { error: 'This image could not be opened. Choose a valid JPEG, PNG, or WebP.' });
      }
      return json(res, 200, { callZPhotoVersion: settingsRepo.setCallZPhoto(bytes, source, x, y), callZPhotoCrop: settingsRepo.getCallZPhotoCrop() });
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

