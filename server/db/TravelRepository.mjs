export function createTravelRepository(db) {
  return {
    getPlace(id) {
      return id ? db.prepare('SELECT id, name, label, lat, lng, zoom FROM travel_places WHERE id = ?').get(id) ?? null : null;
    },

    listPlaces() {
      return db.prepare('SELECT id, name, label, lat, lng, zoom FROM travel_places ORDER BY name').all();
    },

    savePlace(place) {
      db.prepare('INSERT OR IGNORE INTO travel_places (id, name, label, lat, lng, zoom) VALUES (?, ?, ?, ?, ?, ?)')
        .run(place.id, place.name, place.label, place.lat, place.lng, place.zoom);
      return this.getPlace(place.id);
    },

    getCurrentPlace() {
      const setting = db.prepare('SELECT place_id FROM travel_settings WHERE id = 1').get();
      return this.getPlace(setting?.place_id);
    },

    setCurrentPlace(placeId) {
      if (placeId) {
        db.prepare('INSERT OR REPLACE INTO travel_settings VALUES (1, ?)').run(placeId);
      } else {
        db.prepare('DELETE FROM travel_settings WHERE id = 1').run();
      }
      return this.getCurrentPlace();
    },

    getCachedSearch(key, now) {
      const row = db.prepare('SELECT results FROM travel_geocode_cache WHERE query = ? AND expires > ?').get(key, now);
      return row ? JSON.parse(row.results) : null;
    },

    cacheSearch(key, results, now) {
      db.prepare('DELETE FROM travel_geocode_cache WHERE expires <= ?').run(now);
      db.prepare('INSERT OR REPLACE INTO travel_geocode_cache (query, results, expires) VALUES (?, ?, ?)')
        .run(key, JSON.stringify(results), now + 30 * 86400000);
    },

    searchLocal(key) {
      return db.prepare(`SELECT * FROM travel_places WHERE instr(lower(label), ?) > 0
        ORDER BY CASE WHEN lower(name) = ? THEN 0 ELSE 1 END, name LIMIT 8`).all(key, key);
    },

    updatePhotoLocation(photoId, location, placeId) {
      return db.prepare('UPDATE photos SET location = ?, place_id = ? WHERE id = ?')
        .run(location, placeId, photoId).changes > 0;
    },
  };
}
