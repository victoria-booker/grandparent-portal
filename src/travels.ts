import { texas as texasTimezone, thailand as thailandTimezone, type Memory } from './demo';

export interface SavedPlace {
  id: string;
  name: string;
  label: string;
  lat: number;
  lng: number;
  zoom: number;
  timezone?: string;
}

export interface TravelSettings {
  current: SavedPlace | null;
  defaultPlace?: SavedPlace | null;
  tileUrl: string;
  tileAttribution: string;
}

interface MapPoint { lat: number; lng: number; zoom: number }
export interface TravelPlace {
  key: string;
  title: string;
  label?: string;
  cover?: string;
  point?: MapPoint;
  memories: Memory[];
}

const huaHin: Omit<TravelPlace, 'memories'> = {
  key: 'hua hin', title: 'Hua Hin', label: 'Hua Hin, Thailand', cover: 'villa',
  point: { lat: 12.57, lng: 99.96, zoom: 11 },
};
const dallas: Omit<TravelPlace, 'memories'> = {
  key: 'dallas', title: 'Dallas', label: 'Dallas, Texas',
  point: { lat: 32.78, lng: -96.8, zoom: 11 },
};
const defaults: Omit<TravelPlace, 'memories'>[] = [
  huaHin,
  dallas,
  { key: 'bangkok', title: 'Bangkok', label: 'Bangkok, Thailand', cover: 'market', point: { lat: 13.75, lng: 100.5, zoom: 11 } },
  { key: 'texas', title: 'Texas', label: 'Texas, United States', point: { lat: 31.47, lng: -99.33, zoom: 6 } },
];

function normalized(value: string) {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

function fromSaved(place: SavedPlace): TravelPlace {
  return { key: place.id, title: place.name, label: place.label, point: place, memories: [] };
}

export function groupTravelMemories(memories: Memory[], current?: SavedPlace | null) {
  const destinations = new Map<string, TravelPlace>();
  const confirmed = new Map<string, SavedPlace>();
  for (const place of [current, ...memories.map(memory => memory.place)]) {
    if (place) confirmed.set(normalized(place.label), place);
  }
  for (const memory of memories) {
    const label = memory.location?.trim();
    if (!label) continue;
    const text = normalized(label);
    const known = defaults.find(place => text === place.key || text === normalized(place.label ?? '') ||
      (place.key === 'dallas' && /^dallas, (texas|tx)(,|$)/.test(text)));
    const place = memory.place ?? confirmed.get(normalized(known?.label ?? label));
    const key = place?.id ?? known?.key ?? text;
    const destination = destinations.get(key) ??
      (place ? fromSaved(place) : { ...known, key, title: known?.title ?? label, memories: [] });
    destination.memories.push(memory);
    destinations.set(key, destination);
  }
  return [...destinations.values()];
}

export function currentTravelPlace(current: SavedPlace | null, timezone: string, defaultPlace?: SavedPlace | null): TravelPlace {
  const legacyTexasRegion = timezone === texasTimezone && current && normalized(current.name) === 'texas' &&
    /^texas(?:, (?:united states|usa))?$/.test(normalized(current.label));
  if (current && !legacyTexasRegion) return fromSaved(current);
  if (defaultPlace) return fromSaved(defaultPlace);
  if (timezone === texasTimezone) return { ...dallas, memories: [] };
  if (timezone === thailandTimezone) return { ...huaHin, memories: [] };
  return { key: '', title: 'Location not set', memories: [] };
}

export function shortPlaceLabel(place: SavedPlace) {
  const parts = place.label.split(',').map(part => part.trim()).filter(part => part && !/^\d{5}(?:-\d{4})?$/.test(part));
  const name = place.name.replace(/\s+(?:City Municipality|Municipality)$/i, '') || place.name;
  const country = parts.at(-1);
  const region = parts.at(-2);
  const detail = country === 'United States' && parts.length > 2 ? region : country;
  return detail && detail.toLowerCase() !== name.toLowerCase() && parts.length > 1
    ? `${name}, ${detail}`
    : name;
}
