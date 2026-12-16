import { placeTimezone } from './family-time.mjs';
import { getDefaultPlace, setDefaultPlace } from './db/travel-repo.mjs';
import { readObject } from './read-json.mjs';
import { json } from './access.mjs';

const defaultGeocoder = 'https://nominatim.openstreetmap.org/search';
const defaultTiles = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const allowedTypes = new Set([
  'city', 'town', 'village', 'municipality', 'locality', 'hamlet', 'suburb',
  'city_district', 'district', 'county', 'state_district', 'province', 'state', 'region', 'country',
]);
const countryOrRegion = new Set(['country', 'state', 'province', 'region', 'county', 'state_district']);

export const normalizePlace = value => String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

export function initTravel(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS travel_places (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, label TEXT NOT NULL,
      lat REAL NOT NULL, lng REAL NOT NULL, zoom INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS travel_geocode_cache (
      query TEXT PRIMARY KEY, results TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS travel_default (
      id INTEGER PRIMARY KEY CHECK (id = 1), place_id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS travel_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1), place_id TEXT NOT NULL
    );
  `);
}

export function savedPlace(db, id) {
  return id && db.prepare('SELECT id, name, label, lat, lng, zoom FROM travel_places WHERE id = ?').get(id) || null;
}

function familyPlace(db) {
  return savedPlace(db, db.prepare('SELECT place_id FROM travel_settings WHERE id = 1').get()?.place_id);
}

function candidate(row) {
  const type = row?.addresstype;
  if (typeof row?.lat !== 'string' || !row.lat.trim() || typeof row?.lon !== 'string' || !row.lon.trim()) return null;
  const lat = Number(row?.lat);
  const lng = Number(row?.lon);
  if (!allowedTypes.has(type) || typeof row.display_name !== 'string' ||
      !['node', 'way', 'relation'].includes(row.osm_type) || !/^\d+$/.test(String(row.osm_id)) ||
      !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const label = row.display_name.slice(0, 240);
  const name = (typeof row.name === 'string' && row.name ? row.name : label.split(',')[0]).slice(0, 100);
  return {
    id: `${row.osm_type}-${row.osm_id}`, name, label,
    lat: +lat.toFixed(3), lng: +lng.toFixed(3),
    zoom: type === 'country' ? 4 : countryOrRegion.has(type) ? 7 : 11,
  };
}

export function travelRoutes({ geocoderUrl = defaultGeocoder, tileUrl = defaultTiles,
  tileAttribution = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>' } = {}) {
  let lastSearch = -Infinity;
  let searching = false;

  async function search(db, res, value) {
    const query = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
    if (query.length < 2 || query.length > 100) return json(res, 400, { error: 'Enter a city or region.' });
    const key = normalizePlace(query);
    const now = Date.now();
    const nearby = db.prepare(`SELECT * FROM travel_places WHERE instr(lower(label), ?) > 0
      ORDER BY CASE WHEN lower(name) = ? THEN 0 ELSE 1 END, name LIMIT 8`).all(key, key);
    const fromCache = db.prepare('SELECT results FROM travel_geocode_cache WHERE query = ? AND expires > ?').get(key, now);
    const combine = (results) => [...new Map([...nearby, ...results].map(place => [place.id, place])).values()].slice(0, 12);
    if (fromCache) return json(res, 200, combine(JSON.parse(fromCache.results)));
    if (searching || now - lastSearch < 1100) {
      return nearby.length ? json(res, 200, nearby) : json(res, 429, { error: 'Wait a moment, then search again.' });
    }
    searching = true;
    lastSearch = now;
    try {
      const endpoint = new URL(geocoderUrl);
      endpoint.searchParams.set('q', query);
      endpoint.searchParams.set('format', 'jsonv2');
      endpoint.searchParams.set('limit', '12');
      endpoint.searchParams.set('layer', 'address');
      endpoint.searchParams.set('accept-language', 'en');
      const response = await fetch(endpoint, {
        headers: { 'User-Agent': 'GrandparentPortal/1.0 (https://agent-platform-9iwa.onrender.com/grandparent-portal/)' },
        signal: AbortSignal.timeout(7000),
      });
      if (!response.ok) throw new Error(`Place search returned ${response.status}`);
      const data = await response.json();
      const results = Array.isArray(data) ? data.map(candidate).filter(Boolean) : [];
      db.prepare('DELETE FROM travel_geocode_cache WHERE expires <= ?').run(now);
      db.prepare('INSERT OR REPLACE INTO travel_geocode_cache VALUES (?, ?, ?)')
        .run(key, JSON.stringify(results), now + 30 * 86400000);
      return json(res, 200, combine(results));
    } catch {
      return nearby.length ? json(res, 200, nearby) :
        json(res, 503, { error: 'The place search is unavailable. Try again, or save the location as text.' });
    } finally {
      searching = false;
    }
  }

  let lastTzLookup = -Infinity;

  return async (db, req, res, url, session) => {
    if (url.pathname === '/api/travel' && req.method === 'GET') {
      return json(res, 200, { current: familyPlace(db), defaultPlace: getDefaultPlace(db), tileUrl, tileAttribution });
    }

    if (url.pathname === '/api/admin/travel/timezone' && req.method === 'GET' && session.role === 'admin') {
      const lat = Number(url.searchParams.get('lat'));
      const lng = Number(url.searchParams.get('lng'));
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return json(res, 400, { error: 'Invalid coordinates.' });
      const now = Date.now();
      if (now - lastTzLookup < 500) return json(res, 429, { error: 'Wait a moment.' });
      lastTzLookup = now;
      const tz = placeTimezone({ lat, lng }) || null;
      return json(res, 200, { timezone: tz });
    }

    if (session.role !== 'admin') return json(res, 403, { error: 'Administrator access required.' });
    const item = url.pathname.match(/^\/api\/admin\/travel\/memories\/([a-f0-9-]{36})$/);
    if (url.pathname === '/api/admin/travel/places' && req.method === 'GET') {
      return json(res, 200, db.prepare('SELECT * FROM travel_places ORDER BY rowid DESC').all());
    }
    if (req.method !== 'POST' || req.headers['x-bookers-upload'] !== '1' ||
        !req.headers['content-type']?.startsWith('application/json')) {
      return json(res, 405, { error: 'Use the Bookers place picker.' });
    }
    const input = await readObject(req);
    if (!input) return json(res, 400, { error: 'Check the place and try again.' });
    if (url.pathname === '/api/admin/travel/search') return search(db, res, input.query);

    if (url.pathname === '/api/admin/travel/places') {
      if (typeof input.id !== 'string' || input.id.length > 48 || typeof input.query !== 'string' || input.query.length > 100) {
        return json(res, 400, { error: 'Choose a place from the search results.' });
      }
      const alreadySaved = savedPlace(db, input.id);
      if (alreadySaved) return json(res, 200, alreadySaved);
      const cached = db.prepare('SELECT results FROM travel_geocode_cache WHERE query = ? AND expires > ?')
        .get(normalizePlace(input.query), Date.now());
      const matched = cached && JSON.parse(cached.results).find(place => place.id === input.id);
      if (!matched) return json(res, 400, { error: 'Search again to confirm this place.' });
      db.prepare('INSERT OR IGNORE INTO travel_places VALUES (?, ?, ?, ?, ?, ?)')
        .run(matched.id, matched.name, matched.label, matched.lat, matched.lng, matched.zoom);
      return json(res, 200, savedPlace(db, matched.id));
    }

    const settingDefault = url.pathname === '/api/admin/travel/default';
    if (!item && !settingDefault && url.pathname !== '/api/admin/travel/current') return json(res, 404, { error: 'Page unavailable.' });
    const place = typeof input.placeId === 'string' ? savedPlace(db, input.placeId) : null;
    if (input.placeId != null && !place) return json(res, 400, { error: 'Choose a saved place.' });
    if (settingDefault) return json(res, 200, { defaultPlace: setDefaultPlace(db, place?.id ?? null) });
    if (!item) {
      if (place) db.prepare('INSERT OR REPLACE INTO travel_settings VALUES (1, ?)').run(place.id);
      else db.prepare('DELETE FROM travel_settings WHERE id = 1').run();
      return json(res, 200, { current: place });
    }
    const text = typeof input.location === 'string' ? input.location.trim().slice(0, 100) : '';
    const changed = db.prepare('UPDATE photos SET location = ?, place_id = ? WHERE id = ?')
      .run(place?.label ?? text, place?.id ?? null, item[1]).changes;
    return changed ? json(res, 200, { location: place?.label ?? text, place }) :
      json(res, 404, { error: 'Memory not found.' });
  };
}
