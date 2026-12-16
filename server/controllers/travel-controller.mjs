import { readObject } from '../read-json.mjs';
import { placeTimezone } from '../family-time.mjs';

const allowedTypes = new Set([
  'city', 'town', 'village', 'municipality', 'locality', 'hamlet', 'suburb',
  'city_district', 'district', 'county', 'state_district', 'province', 'state', 'region', 'country',
]);
const countryOrRegion = new Set(['country', 'state', 'province', 'region', 'county', 'state_district']);

const normalizePlace = value => String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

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

function withTimezone(place) {
  return place && { ...place, timezone: placeTimezone(place) };
}

export function createTravelController(travelRepo, json, {
  geocoderUrl = 'https://nominatim.openstreetmap.org/search',
  tileUrl = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileAttribution = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
} = {}) {
  let lastSearch = -Infinity;
  let searching = false;

  async function search(res, value) {
    const query = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
    if (query.length < 2 || query.length > 100) return json(res, 400, { error: 'Enter a city or region.' });
    const key = normalizePlace(query);
    const now = Date.now();
    const nearby = travelRepo.searchLocal(key);
    const fromCache = travelRepo.getCachedSearch(key, now);
    const combine = (results) => [...new Map([...nearby, ...results].map(place => [place.id, place])).values()].slice(0, 12);
    if (fromCache) return json(res, 200, combine(fromCache));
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
      travelRepo.cacheSearch(key, results, now);
      return json(res, 200, combine(results));
    } catch {
      return nearby.length ? json(res, 200, nearby) :
        json(res, 503, { error: 'The place search is unavailable. Try again, or save the location as text.' });
    } finally {
      searching = false;
    }
  }

  return async (req, res, url, session) => {
    if (url.pathname === '/api/travel' && req.method === 'GET') {
      return json(res, 200, { current: withTimezone(travelRepo.getCurrentPlace()), defaultPlace: withTimezone(travelRepo.getDefaultPlace()), tileUrl, tileAttribution });
    }
    if (session.role !== 'admin') return json(res, 403, { error: 'Administrator access required.' });

    const item = url.pathname.match(/^\/api\/admin\/travel\/memories\/([a-f0-9-]{36})$/);
    if (url.pathname === '/api/admin/travel/places' && req.method === 'GET') {
      return json(res, 200, travelRepo.listPlaces().map(withTimezone));
    }
    if (url.pathname === '/api/admin/travel/timezone' && req.method === 'GET') {
      const lat = Number(url.searchParams.get('lat'));
      const lng = Number(url.searchParams.get('lng'));
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return json(res, 400, { error: 'Invalid coordinates.' });
      return json(res, 200, { timezone: placeTimezone({ lat, lng }) || null });
    }
    if (req.method !== 'POST' || req.headers['x-bookers-upload'] !== '1' ||
        !req.headers['content-type']?.startsWith('application/json')) {
      return json(res, 405, { error: 'Use the Bookers place picker.' });
    }
    const input = await readObject(req);
    if (!input) return json(res, 400, { error: 'Check the place and try again.' });

    if (url.pathname === '/api/admin/travel/search') return search(res, input.query);

    if (url.pathname === '/api/admin/travel/places') {
      if (typeof input.id !== 'string' || input.id.length > 48 || typeof input.query !== 'string' || input.query.length > 100) {
        return json(res, 400, { error: 'Choose a place from the search results.' });
      }
      const alreadySaved = travelRepo.getPlace(input.id);
      if (alreadySaved) return json(res, 200, withTimezone(alreadySaved));
      const cached = travelRepo.getCachedSearch(normalizePlace(input.query), Date.now());
      const matched = cached?.find(place => place.id === input.id);
      if (!matched) return json(res, 400, { error: 'Search again to confirm this place.' });
      return json(res, 200, withTimezone(travelRepo.savePlace(matched)));
    }

    const settingDefault = url.pathname === '/api/admin/travel/default';
    if (!item && !settingDefault && url.pathname !== '/api/admin/travel/current') return json(res, 404, { error: 'Page unavailable.' });
    const place = typeof input.placeId === 'string' ? travelRepo.getPlace(input.placeId) : null;
    if (input.placeId != null && !place) return json(res, 400, { error: 'Choose a saved place.' });

    if (!item && place && !place.timezone) {
      const timezone = placeTimezone(place);
      if (timezone) travelRepo.setPlaceTimezone(place.id, timezone);
    }
    if (settingDefault) return json(res, 200, { defaultPlace: withTimezone(travelRepo.setDefaultPlace(place?.id ?? null)) });
    if (!item) {
      const current = travelRepo.setCurrentPlace(place?.id ?? null);
      return json(res, 200, { current: withTimezone(current) });
    }
    const text = typeof input.location === 'string' ? input.location.trim().slice(0, 100) : '';
    const changed = travelRepo.updatePhotoLocation(item[1], place?.label ?? text, place?.id ?? null);
    return changed ? json(res, 200, { location: place?.label ?? text, place }) :
      json(res, 404, { error: 'Memory not found.' });
  };
}
