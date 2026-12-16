import { createHash } from 'node:crypto';
import { placeTimezone, validTimezone } from '../family-time.mjs';

export function createSettingsRepository(db) {
  return {
    getFamilySettings() {
      return db.prepare('SELECT whatsapp, timezone, departure_date, family_name, destination_name, destination_timezone, destination_place_id FROM family_settings WHERE id = 1').get();
    },

    updateFamilySettings(data) {
      const current = this.getFamilySettings();
      const whatsapp = data.whatsapp !== undefined ? String(data.whatsapp).replace(/[^0-9+]/g, '').slice(0, 20) : current.whatsapp;
      const timezone = data.timezone !== undefined ? String(data.timezone).slice(0, 60) : current.timezone;
      const departureDate = data.departureDate !== undefined ? String(data.departureDate).slice(0, 20) : current.departure_date;
      const familyName = data.familyName !== undefined ? String(data.familyName).trim().slice(0, 60) : current.family_name;
      const destinationName = data.destinationName !== undefined ? String(data.destinationName).trim().slice(0, 60) : current.destination_name;
      const destinationTimezone = data.destinationTimezone !== undefined ? String(data.destinationTimezone).trim().slice(0, 60) : current.destination_timezone;
      const destinationPlaceId = data.destinationPlaceId !== undefined
        ? db.prepare('SELECT id FROM travel_places WHERE id = ?').get(String(data.destinationPlaceId))?.id ?? null
        : data.destinationName !== undefined && destinationName !== current.destination_name ? null : current.destination_place_id;
      db.prepare('UPDATE family_settings SET whatsapp = ?, timezone = ?, departure_date = ?, family_name = ?, destination_name = ?, destination_timezone = ?, destination_place_id = ? WHERE id = 1')
        .run(whatsapp, timezone, departureDate, familyName, destinationName, destinationTimezone, destinationPlaceId);
      return this.getFamilySettings();
    },

    setTripCover(imageBytes, mime) {
      db.prepare('UPDATE family_settings SET trip_cover = ?, trip_cover_mime = ? WHERE id = 1').run(imageBytes, mime);
    },

    getTripCover() {
      return db.prepare('SELECT trip_cover, trip_cover_mime FROM family_settings WHERE id = 1').get();
    },

    getCallZPhotoVersion() {
      return db.prepare('SELECT call_z_photo_version AS version FROM family_settings WHERE id = 1').get()?.version ?? null;
    },

    getCallZPhoto() {
      return db.prepare('SELECT call_z_photo AS bytes FROM family_settings WHERE id = 1').get()?.bytes ?? null;
    },

    getCallZPhotoCrop() {
      const row = db.prepare('SELECT call_z_photo_source IS NOT NULL AS adjustable, call_z_photo_x AS x, call_z_photo_y AS y FROM family_settings WHERE id = 1').get();
      return { adjustable: Boolean(row?.adjustable), x: row?.x ?? 50, y: row?.y ?? 50 };
    },

    getCallZPhotoSource() {
      return db.prepare('SELECT call_z_photo_source AS bytes FROM family_settings WHERE id = 1').get()?.bytes ?? null;
    },

    setCallZPhoto(bytes, source = null, x = 50, y = 50) {
      const version = bytes ? createHash('sha256').update(bytes).update(source ?? bytes).update(`:${x}:${y}`).digest('hex') : null;
      db.prepare('UPDATE family_settings SET call_z_photo = ?, call_z_photo_version = ?, call_z_photo_source = ?, call_z_photo_x = ?, call_z_photo_y = ? WHERE id = 1').run(bytes, version, source, x, y);
      return version;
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

    checkTripTransition(now = new Date()) {
      const family = this.getFamilySettings();
      if (!family?.departure_date) return;
      const departure = Date.parse(family.departure_date);
      if (!Number.isFinite(departure)) return;
      const current = db.prepare(`
        SELECT timezone, lat, lng FROM travel_places WHERE id = COALESCE(
          (SELECT place_id FROM travel_settings WHERE id = 1),
          (SELECT place_id FROM travel_default WHERE id = 1)
        )
      `).get();
      const localTimezone = placeTimezone(current) || family.timezone || 'America/Chicago';
      const today = new Intl.DateTimeFormat('sv-SE', { timeZone: validTimezone(localTimezone) ? localTimezone : 'America/Chicago' }).format(now);
      const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(family.departure_date);
      if (dateOnly ? today < family.departure_date : +now < departure) return;
      const destinationTimezone = validTimezone(family.destination_timezone) ? family.destination_timezone : family.timezone;
      db.prepare("UPDATE family_settings SET timezone = ?, departure_date = '', destination_name = '', destination_timezone = '', destination_place_id = NULL WHERE id = 1")
        .run(destinationTimezone);
    },

    getTripDestination(family = this.getFamilySettings()) {
      if (!family?.destination_name) return null;
      return db.prepare(`
        SELECT id, name, label, lat, lng, zoom, timezone FROM travel_places
        WHERE id = COALESCE(?, (
          SELECT id FROM travel_places WHERE lower(label) = lower(?) ORDER BY rowid DESC LIMIT 1
        ))
      `).get(family.destination_place_id, family.destination_name) ?? null;
    },

    getSettingsForTablet(memberId) {
      this.checkTripTransition();
      const family = this.getFamilySettings();
      const member = this.getMember(memberId);
      const frame = this.getFrameSettings(memberId);
      return {
        whatsapp: family?.whatsapp || '',
        displayName: member?.display_name || '',
        callZPhotoVersion: this.getCallZPhotoVersion(),
        theme: member?.theme_name ? {
          name: member.theme_name,
          primaryColor: member.primary_color,
          accentColor: member.accent_color,
          background: member.background,
        } : null,
        frame: frame || null,
        trip: {
          departureDate: family?.departure_date || '',
          destinationName: family?.destination_name || '',
          destinationPlace: this.getTripDestination(family),
          destinationTimezone: family?.destination_timezone || '',
          timezone: family?.timezone || 'America/Chicago',
          hasCover: Boolean(family && db.prepare('SELECT trip_cover IS NOT NULL AS has FROM family_settings WHERE id = 1').get()?.has),
        },
      };
    },
  };
}

