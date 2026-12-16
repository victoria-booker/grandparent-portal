export function createSettingsRepository(db) {
  return {
    getFamilySettings() {
      return db.prepare('SELECT whatsapp, timezone, departure_date, family_name FROM family_settings WHERE id = 1').get();
    },

    updateFamilySettings(data) {
      const current = this.getFamilySettings();
      const whatsapp = data.whatsapp !== undefined ? String(data.whatsapp).replace(/[^0-9+]/g, '').slice(0, 20) : current.whatsapp;
      const timezone = data.timezone !== undefined ? String(data.timezone).slice(0, 60) : current.timezone;
      const departureDate = data.departureDate !== undefined ? String(data.departureDate).slice(0, 20) : current.departure_date;
      const familyName = data.familyName !== undefined ? String(data.familyName).trim().slice(0, 60) : current.family_name;
      db.prepare('UPDATE family_settings SET whatsapp = ?, timezone = ?, departure_date = ?, family_name = ? WHERE id = 1')
        .run(whatsapp, timezone, departureDate, familyName);
      return this.getFamilySettings();
    },

    listMembers() {
      return db.prepare(`
        SELECT fm.id, fm.name, fm.display_name, fm.phone_number, fm.theme_id, fm.sort_order,
          t.name AS theme_name, t.primary_color, t.accent_color, t.background
        FROM family_members fm LEFT JOIN themes t ON t.id = fm.theme_id
        ORDER BY fm.sort_order, fm.id
      `).all();
    },

    getMember(id) {
      return db.prepare(`
        SELECT fm.id, fm.name, fm.display_name, fm.phone_number, fm.theme_id, fm.sort_order,
          t.name AS theme_name, t.primary_color, t.accent_color, t.background
        FROM family_members fm LEFT JOIN themes t ON t.id = fm.theme_id
        WHERE fm.id = ?
      `).get(id);
    },

    addMember(name, displayName = '', themeId = null) {
      const maxOrder = db.prepare('SELECT MAX(sort_order) AS max FROM family_members').get()?.max ?? 0;
      const result = db.prepare('INSERT INTO family_members (name, display_name, theme_id, sort_order) VALUES (?, ?, ?, ?)')
        .run(name, displayName, themeId, maxOrder + 1);
      db.prepare('INSERT INTO frame_settings (member_id) VALUES (?)').run(result.lastInsertRowid);
      return this.getMember(result.lastInsertRowid);
    },

    updateMember(id, data) {
      const current = this.getMember(id);
      if (!current) return null;
      const displayName = data.displayName !== undefined ? String(data.displayName).trim().slice(0, 40) : current.display_name;
      const phoneNumber = data.phoneNumber !== undefined ? String(data.phoneNumber).replace(/[^0-9+]/g, '').slice(0, 20) : current.phone_number;
      const themeId = data.themeId !== undefined ? data.themeId : current.theme_id;
      const sortOrder = data.sortOrder !== undefined ? data.sortOrder : current.sort_order;
      db.prepare('UPDATE family_members SET display_name = ?, phone_number = ?, theme_id = ?, sort_order = ? WHERE id = ?')
        .run(displayName, phoneNumber, themeId, sortOrder, id);
      return this.getMember(id);
    },

    removeMember(id) {
      return db.prepare('DELETE FROM family_members WHERE id = ?').run(id).changes > 0;
    },

    listThemes() {
      return db.prepare('SELECT id, name, primary_color, accent_color, background FROM themes ORDER BY id').all();
    },

    getFrameSettings(memberId) {
      let row = db.prepare('SELECT activate_after, time_per_photo, photo_source, transition FROM frame_settings WHERE member_id = ?').get(memberId);
      if (!row) {
        db.prepare('INSERT INTO frame_settings (member_id) VALUES (?)').run(memberId);
        row = db.prepare('SELECT activate_after, time_per_photo, photo_source, transition FROM frame_settings WHERE member_id = ?').get(memberId);
      }
      return row;
    },

    updateFrameSettings(memberId, data) {
      const current = this.getFrameSettings(memberId);
      if (!current) {
        db.prepare('INSERT INTO frame_settings (member_id) VALUES (?)').run(memberId);
      }
      const activateAfter = data.activateAfter !== undefined ? Number(data.activateAfter) : (current?.activate_after ?? 300);
      const timePerPhoto = data.timePerPhoto !== undefined ? Number(data.timePerPhoto) : (current?.time_per_photo ?? 8);
      const photoSource = data.photoSource !== undefined ? String(data.photoSource).slice(0, 20) : (current?.photo_source ?? 'all');
      const transition = data.transition !== undefined ? String(data.transition).slice(0, 20) : (current?.transition ?? 'crossfade');
      db.prepare('UPDATE frame_settings SET activate_after = ?, time_per_photo = ?, photo_source = ?, transition = ? WHERE member_id = ?')
        .run(activateAfter, timePerPhoto, photoSource, transition, memberId);
      return this.getFrameSettings(memberId);
    },

    getSettingsForTablet(memberId) {
      const family = this.getFamilySettings();
      const member = this.getMember(memberId);
      const frame = this.getFrameSettings(memberId);
      return {
        whatsapp: family?.whatsapp || '',
        displayName: member?.display_name || '',
        theme: member?.theme_name ? {
          name: member.theme_name,
          primaryColor: member.primary_color,
          accentColor: member.accent_color,
          background: member.background,
        } : null,
        frame: frame || null,
      };
    },
  };
}
