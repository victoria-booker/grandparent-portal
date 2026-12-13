import type { Memory } from './demo';

export interface SavedPlace {
  id: string;
  name: string;
  label: string;
  lat: number;
  lng: number;
  zoom: number;
}

export interface TravelSettings {
  current: SavedPlace | null;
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

const defaults: Omit<TravelPlace, 'memories'>[] = [
  { key: 'hua hin', title: 'Hua Hin', label: 'Hua Hin, Thailand', cover: 'villa', point: { lat: 12.57, lng: 99.96, zoom: 11 } },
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
    const known = defaults.find(place => text === place.key || text === normalized(place.label ?? ''));
    const place = memory.place ?? confirmed.get(normalized(known?.label ?? label));
    const key = place?.id ?? known?.key ?? text;
    const destination = destinations.get(key) ??
      (place ? fromSaved(place) : { ...known, key, title: known?.title ?? label, memories: [] });
    destination.memories.push(memory);
    destinations.set(key, destination);
  }
  return [...destinations.values()];
}

export function currentTravelPlace(current: SavedPlace | null, beforeDeparture: boolean): TravelPlace {
  if (current) return fromSaved(current);
  return { ...defaults[beforeDeparture ? 2 : 0], memories: [] };
}
