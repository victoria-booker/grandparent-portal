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
        theme: bundle.theme,
      });
    }

    if (url.pathname === '/api/admin/settings' && req.method === 'GET') {
      if (session.role !== 'admin') return json(res, 403, { error: 'Administrator access required.' });
      const family = settingsRepo.getFamilySettings();
      const members = settingsRepo.listMembers();
      const themes = settingsRepo.listThemes();
      return json(res, 200, { ...family, members, themes });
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
