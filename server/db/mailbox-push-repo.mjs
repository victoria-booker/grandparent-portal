export function createMailboxPushRepository(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mailbox_push_keys (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      jwk TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mailbox_push_devices (
      endpoint TEXT PRIMARY KEY,
      session_hash TEXT NOT NULL
    );
  `);

  return {
    getKey() {
      return db.prepare('SELECT jwk FROM mailbox_push_keys WHERE id = 1').get()?.jwk;
    },

    saveKey(jwk) {
      db.prepare('INSERT OR IGNORE INTO mailbox_push_keys VALUES (1, ?)').run(jwk);
    },

    saveDevice(endpoint, sessionHash) {
      db.prepare(`
        INSERT INTO mailbox_push_devices VALUES (?, ?)
        ON CONFLICT(endpoint) DO UPDATE SET session_hash = excluded.session_hash
      `).run(endpoint, sessionHash);
    },

    activeDevices(now) {
      return db.prepare(`
        SELECT d.endpoint, d.session_hash, s.subject
        FROM mailbox_push_devices d JOIN sessions s ON s.hash = d.session_hash
        WHERE s.role = 'tablet' AND s.expires > ?
      `).all(now);
    },

    removeExpiredDevices(now) {
      db.prepare(`
        DELETE FROM mailbox_push_devices
        WHERE session_hash NOT IN (SELECT hash FROM sessions WHERE expires > ?)
      `).run(now);
    },

    removeDevice(endpoint, sessionHash) {
      db.prepare('DELETE FROM mailbox_push_devices WHERE endpoint = ? AND session_hash = ?')
        .run(endpoint, sessionHash);
    },
  };
}
