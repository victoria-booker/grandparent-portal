import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const day = 24 * 60 * 60 * 1000;
const neverExpires = 253402300799000;
const tabletCookieSeconds = 400 * day / 1000;
const digest = value => createHash('sha256').update(value).digest('hex');

export function createSessionRepository(db) {
  return {
    getByHash(hash) {
      return db.prepare('SELECT role, subject FROM sessions WHERE hash = ? AND expires > ?').get(hash, Date.now());
    },

    hashFromToken(token) {
      return token ? digest(token) : '';
    },

    create(tokenHash, role, subject, { deviceName = '', deviceType = '' } = {}) {
      const tablet = role === 'tablet';
      db.prepare('DELETE FROM sessions WHERE hash = ? OR expires <= ?').run(tokenHash, Date.now());
      db.prepare('INSERT INTO sessions (hash, role, subject, expires, device_name, device_type, created) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(tokenHash, role, subject, tablet ? neverExpires : Date.now() + 30 * day, deviceName, deviceType, new Date().toISOString());
    },

    delete(hash) {
      db.prepare('DELETE FROM sessions WHERE hash = ?').run(hash);
    },

    pairedTablets() {
      const members = db.prepare('SELECT id, name, display_name FROM family_members ORDER BY sort_order').all();
      const devices = db.prepare("SELECT hash, subject, device_name, device_type, custom_label, created FROM sessions WHERE role = 'tablet' AND expires > ?").all(Date.now());
      const byMember = new Map();
      for (const d of devices) {
        const list = byMember.get(d.subject) || [];
        list.push({ sessionHash: d.hash, deviceName: d.device_name, deviceType: d.device_type, customLabel: d.custom_label, paired: d.created });
        byMember.set(d.subject, list);
      }
      return members.map(m => ({
        id: m.id, name: m.name, displayName: m.display_name,
        paired: byMember.has(String(m.id)),
        devices: byMember.get(String(m.id)) || [],
      }));
    },

    unpairDevice(sessionHash) {
      db.prepare("DELETE FROM sessions WHERE hash = ? AND role = 'tablet'").run(sessionHash);
    },

    unpairAllDevices(memberId) {
      db.prepare("DELETE FROM sessions WHERE role = 'tablet' AND subject = ?").run(String(memberId));
    },

    renameDevice(sessionHash, label) {
      db.prepare("UPDATE sessions SET custom_label = ? WHERE hash = ? AND role = 'tablet'").run(label, sessionHash);
    },

    createCode(role, subject, lifetime) {
      const code = randomBytes(role === 'admin' ? 18 : 6).toString('hex').toUpperCase();
      db.prepare('DELETE FROM access_codes WHERE expires <= ?').run(Date.now());
      db.prepare('INSERT INTO access_codes VALUES (?, ?, ?, ?)').run(digest(code), role, subject, Date.now() + lifetime);
      return code;
    },

    redeemCode(code, role) {
      return db.prepare('DELETE FROM access_codes WHERE hash = ? AND role = ? AND expires > ? RETURNING subject')
        .get(digest(code.trim().toUpperCase()), role, Date.now());
    },

    getAdmin(name) {
      return db.prepare('SELECT name, salt, password_hash FROM admin_accounts WHERE name = ?').get(name);
    },

    createAdmin(name, salt, passwordHash) {
      return db.prepare('INSERT OR IGNORE INTO admin_accounts (name, salt, password_hash) VALUES (?, ?, ?)').run(name, salt, passwordHash);
    },

    adminExists(name) {
      return Boolean(db.prepare('SELECT 1 FROM admin_accounts WHERE name = ?').get(name));
    },

    getMemberById(id) {
      return db.prepare('SELECT id, name FROM family_members WHERE id = ?').get(id);
    },

    listMembers() {
      return db.prepare('SELECT id, name FROM family_members ORDER BY sort_order').all();
    },

    generateToken() {
      return randomBytes(32).toString('hex');
    },

    tabletCookieSeconds,
    day,
  };
}

export { derive, digest };
