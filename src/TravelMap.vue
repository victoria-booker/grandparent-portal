<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { MapPin, Play } from 'lucide-vue-next';
import { divIcon, layerGroup, map as leafletMap, marker, tileLayer } from 'leaflet';
import type { LayerGroup, Map as LeafletMap, TileLayer } from 'leaflet';
import { photo, still } from './demo';
import { shortPlaceLabel } from './travels';
import type { SavedPlace, TravelPlace, TravelSettings } from './travels';
import 'leaflet/dist/leaflet.css';
import './travel.css';

const props = defineProps<{
  places: TravelPlace[];
  selected?: TravelPlace;
  current: TravelPlace;
  settings?: TravelSettings;
  focusKey?: string;
}>();
const emit = defineEmits<{
  select: [key: string];
  find: [];
  gallery: [];
  memory: [image: string];
}>();

const mapElement = ref<HTMLDivElement>();
const unavailable = ref(false);
const pins = computed(() => props.places.filter(place => place.point));
const cover = computed(() => props.selected?.cover || props.selected?.memories.map(still).find(Boolean));
function placeDisplayName(place: TravelPlace) {
  const saved = place.point as SavedPlace | undefined;
  return saved?.name && saved?.label ? shortPlaceLabel(saved) : place.title;
}
const pinState = computed(() => JSON.stringify(pins.value.map(place =>
  [place.key, place.title, place.point])));
let map: LeafletMap | undefined;
let markers: LayerGroup | undefined;
let tiles: TileLayer | undefined;
let resizeObserver: ResizeObserver | undefined;
let viewMode: 'overview' | 'family' | 'explore' = 'overview';
const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function focusPlace(place: TravelPlace | undefined) {
  if (place?.point) {
    map?.setView([place.point.lat, place.point.lng], place.point.zoom, { animate: !prefersReducedMotion() });
  }
}
function showFamilyOverview() {
  const point = props.current.point;
  if (!point) return;
  const overviewZoom = Math.max(5, Math.min(6, point.zoom - 2));
  map?.setView([point.lat, point.lng], overviewZoom, { animate: false });
}

function chooseLocation(key: string) {
  viewMode = 'explore';
  emit('select', key);
}
function chooseLocationFromDropdown(key: string) {
  chooseLocation(key);
  const point = pins.value.find(place => place.key === key)?.point;
  if (!map || !point) return;
  const position: [number, number] = [point.lat, point.lng];
  if (!map.getBounds().contains(position)) {
    map.panTo(position, { animate: !prefersReducedMotion() });
  }
}

function findFamily() {
  viewMode = 'family';
  focusPlace(props.current);
  emit('find');
}

function refreshPins() {
  if (!map || !markers) return;
  markers.clearLayers();
  for (const place of pins.value) {
    const point = place.point;
    if (!point) continue;
    const selected = props.selected?.key === place.key;
    const icon = divIcon({
      className: selected ? 'world-map-pin world-map-pin-selected' : 'world-map-pin',
      html: '<span aria-hidden="true"></span>',
      iconSize: [44, 44],
      iconAnchor: [22, 22],
    });
    const pin = marker([point.lat, point.lng], { icon, title: place.title, alt: place.title });
    pin.on('click', () => chooseLocation(place.key));
    const label = document.createElement('span');
    label.textContent = place.title;
    pin.bindTooltip(label, { direction: 'top' }).addTo(markers);
    const pinElement = pin.getElement();
    pinElement?.setAttribute('aria-label', `Show ${place.title} on the map`);
    if (pinElement) pinElement.dataset.placeKey = place.key;
  }
}

function refreshTiles() {
  if (!map || !props.settings) return;
  tiles?.remove();
  unavailable.value = false;
  tiles = tileLayer(props.settings.tileUrl, {
    attribution: props.settings.tileAttribution, maxZoom: 16, noWrap: true,
    referrerPolicy: 'strict-origin-when-cross-origin',
  }).on('tileerror', () => { unavailable.value = true; })
    .on('tileload', () => { unavailable.value = false; })
    .addTo(map);
}

onMounted(() => {
  if (!mapElement.value) return;
  map = leafletMap(mapElement.value, {
    minZoom: 2, maxZoom: 16, scrollWheelZoom: false, attributionControl: true,
    maxBounds: [[-85.05112878, -180], [85.05112878, 180]],
    maxBoundsViscosity: 1,
  }).setView([20, 0], 2);
  if (props.focusKey && props.selected?.key === props.focusKey) {
    viewMode = 'explore';
    focusPlace(props.selected);
  } else {
    showFamilyOverview();
  }
  map.on('dragstart', () => { viewMode = 'explore'; });
  map.attributionControl?.setPrefix(false);
  markers = layerGroup().addTo(map);
  refreshTiles();
  refreshPins();
  resizeObserver = new ResizeObserver(() => map?.invalidateSize({ animate: false, pan: false }));
  resizeObserver.observe(mapElement.value);
});
watch(pinState, refreshPins);
watch(() => props.selected?.key, () => {
  for (const element of mapElement.value?.querySelectorAll<HTMLElement>('.world-map-pin') ?? []) {
    element.classList.toggle('world-map-pin-selected', element.dataset.placeKey === props.selected?.key);
  }
});
watch(() => props.current.point, () => {
  if (viewMode === 'overview') showFamilyOverview();
  if (viewMode === 'family') focusPlace(props.current);
});
watch(() => [props.settings?.tileUrl, props.settings?.tileAttribution].join('|'), refreshTiles);
onUnmounted(() => { resizeObserver?.disconnect(); map?.remove(); });
</script>

<template>
  <div class="travel-layout">
    <section class="travel-map" aria-label="World travel map">
      <div ref="mapElement" class="world-map-canvas" />
      <p v-if="unavailable" class="world-map-status" role="status">
        The map background couldn't load. You can still browse the location list.
      </p>
      <button v-if="current.point" type="button" class="travel-find" @click="findFamily"><MapPin /> Find us now</button>
    </section>

    <section class="travel-place" aria-labelledby="travel-place-title">
      <div v-if="places.length" class="travel-picker">
        <label for="travel-place-picker">Location</label>
        <select id="travel-place-picker" :value="places.some(place => place.key === selected?.key) ? selected?.key : ''" @change="chooseLocationFromDropdown(($event.target as HTMLSelectElement).value)">
          <option v-if="selected && !places.some(place => place.key === selected?.key)" value="" disabled>Choose a location</option>
          <option v-for="place in places" :key="place.key" :value="place.key">{{ placeDisplayName(place) }}</option>
        </select>
      </div>
      <img v-if="cover" class="travel-cover" :src="photo(cover)" alt="" />
      <div class="travel-place-heading">
        <h2 id="travel-place-title">{{ selected ? placeDisplayName(selected) : "Places we've been" }}</h2>
        <template v-if="selected">
          <p v-if="selected.label && selected.label !== placeDisplayName(selected)">{{ selected.label }}</p>
          <p v-if="selected.key === current.key">Where we are now</p>
          <p v-if="!selected.point">This location label hasn't been confirmed for the map.</p>
          <p>{{ selected.memories.length }} {{ selected.memories.length === 1 ? 'memory' : 'memories' }}</p>
        </template>
        <p v-else>Places appear here when a photo or video with a location is shared with you.</p>
      </div>
      <ul v-if="selected?.memories.length" class="travel-thumbnails" aria-label="Memories in this location">
        <li v-for="memory in selected.memories.slice(0, 4)" :key="memory.image">
          <button type="button" :aria-label="`Open ${memory.kind === 'video' ? 'video' : 'photo'}: ${memory.caption}`"
            @click="emit('memory', memory.image)">
            <img v-if="still(memory)" :src="photo(still(memory))" :alt="memory.alt" loading="lazy" />
            <span v-if="memory.kind === 'video'" class="play-badge" aria-hidden="true"><Play /></span>
          </button>
        </li>
      </ul>
      <button v-if="selected?.memories.length" type="button" class="travel-view" @click="emit('gallery')">
        View {{ selected.memories.length === 1 ? 'memory' : `all ${selected.memories.length} memories` }}
      </button>
      <p v-else-if="selected" class="travel-empty">No photos or videos have been shared here yet.</p>
    </section>
  </div>
</template>
