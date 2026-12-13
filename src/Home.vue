<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { ArrowRight, ChevronLeft, ChevronRight, House, Image, Mail, Map as MapIcon, MapPin, Moon, Play, Sun, Video } from 'lucide-vue-next';
import { departure, memories, photo, still, texas, thailand, travelDemoMemories } from './demo';

import type { Memory } from './demo';
import { sitePath } from './paths';
import { currentTravelPlace, groupTravelMemories } from './travels';
import type { TravelPlace, TravelSettings } from './travels';
import { travelRequest } from './travelApi';

const TravelMap = defineAsyncComponent(() => import('./TravelMap.vue'));

const props = defineProps<{ profile?: 'v' | 'c' }>();
const params = new URLSearchParams(location.search);
const travelDemo = import.meta.env.DEV && params.get('travels') === 'demo';
const grannyC = (props.profile ?? params.get('granny')?.toLowerCase()) === 'c';
const fullPortraitPreview = params.get('portrait') === 'full';
const samplePortrait = memories.findIndex(memory => memory.orientation === 'portrait' && !memory.companion);
const now = ref(new Date());
const featured = ref(fullPortraitPreview ? samplePortrait : 0);
const opened = ref(false);
const dialog = ref<HTMLDialogElement>();
const notice = ref<'Mailbox' | 'Call Z'>('Mailbox');
const panelText = {
  Mailbox: 'A little hello for you! Love, Z',
  'Call Z': 'Calling is simulated in this preview.',
};

const beforeDeparture = computed(() => +now.value < departure);
const zone = computed(() => beforeDeparture.value ? texas : thailand);
const clock = computed(() => new Intl.DateTimeFormat('en-US', {
  timeZone: zone.value, hour: 'numeric', minute: '2-digit',
}).format(now.value));
const hour = computed(() => Number(new Intl.DateTimeFormat('en-GB', {
  timeZone: zone.value, hour: 'numeric', hourCycle: 'h23',
}).format(now.value)));
const greeting = computed(() => {
  if (hour.value < 6 || hour.value >= 20) return 'Good night, Granny!';
  if (hour.value < 12) return 'Good morning, Granny!';
  return 'Hey, Granny!';
});
const night = computed(() => hour.value < 6 || hour.value >= 18);
const dayPart = computed(() => night.value ? 'night' : hour.value < 12 ? 'morning' : 'afternoon');
const weekday = computed(() => new Intl.DateTimeFormat('en-US', {
  timeZone: zone.value, weekday: 'long',
}).format(now.value));
const daysLeft = computed(() => {
  const [year, month, day] = new Intl.DateTimeFormat('en-CA', {
    timeZone: texas, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now.value).split('-').map(Number);
  return Math.max(0, (Date.UTC(2027, 1, 28) - Date.UTC(year, month - 1, day)) / 86400000);
});
const albumLimit = 40;
const albumRefreshMs = 60 * 60 * 1000;
let nextAlbumRefresh = Date.now() + albumRefreshMs;
let hasLoadedFeed = false;
const recentUploads = ref(new Map<string, number>());
const olderOffset = ref(0);
// Keep the random order of older photos steady while stepping through the library.
const photoOrder = new Map(memories.map(memory => [memory.image, Math.random()]));
const uploads = ref<Memory[]>([]);
// The home screen rotates photos only; videos live in the Family Album.
const photoUploads = computed(() => uploads.value.filter(memory => memory.kind !== 'video'));
const familyMemories = computed(() => [...photoUploads.value, ...memories]);
const libraryMemories = computed(() => [...uploads.value, ...memories]);
// Small preview for grids and strips. A video with no preview gets a plain tile.
const hero = computed(() => familyMemories.value[featured.value] ?? memories[0]);
const fullPortrait = computed(() => fullPortraitPreview && hero.value.orientation === 'portrait');
function memoryDate(memory: Memory) {
  return memory.created
    ? new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: zone.value }).format(new Date(memory.created))
    : 'Dec 12, 2026';
}
const photoDate = computed(() => memoryDate(hero.value));
let feedLoading = false;
let feedTimer: number;
const feedRequest = new AbortController();

async function refreshFamilyPhotos() {
  if (feedLoading || document.hidden) return;
  refreshOlderPhotos();
  feedLoading = true;
  try {
    const response = await fetch(sitePath(`/api/photos?granny=${grannyC ? 'c' : 'v'}`), { signal: feedRequest.signal });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return;
    const next: Memory[] = await response.json();
    const listChanged = next[0]?.image !== uploads.value[0]?.image;
    const stripAtStart = (photoStrip.value?.scrollLeft ?? 0) <= 2;
    if (listChanged) {
      const uploadedPortrait = next.findIndex(memory => memory.orientation === 'portrait');
      featured.value = fullPortraitPreview
        ? uploadedPortrait >= 0 ? uploadedPortrait : next.length + samplePortrait
        : 0;
    }
    const checkedAt = Date.now();
    const previousImages = new Set(uploads.value.map(memory => memory.image));
    next.forEach(memory => {
      if (!photoOrder.has(memory.image)) photoOrder.set(memory.image, Math.random());
      if (previousImages.has(memory.image)) return;
      const created = Date.parse(memory.created ?? '');
      if (hasLoadedFeed || created >= checkedAt - albumRefreshMs) {
        recentUploads.value.set(memory.image, checkedAt + albumRefreshMs);
      }
    });
    hasLoadedFeed = true;
    uploads.value = next;
    if (listChanged && stripAtStart) {
      await nextTick();
      photoStrip.value?.scrollTo({ left: 0, behavior: 'instant' });
    }
  } catch {
    // Keep showing the existing photos if the local feed is temporarily unavailable.
  } finally {
    feedLoading = false;
  }
}
const recentMemories = computed(() => photoUploads.value.filter(memory => recentUploads.value.has(memory.image)));
const olderMemories = computed(() => familyMemories.value.filter(memory => !recentUploads.value.has(memory.image)));
const albumMemories = computed(() => {
  const recent = recentMemories.value.slice(0, albumLimit);
  const older = [...olderMemories.value]
    .sort((a, b) => (photoOrder.get(a.image) ?? 0) - (photoOrder.get(b.image) ?? 0));
  const start = olderOffset.value % Math.max(older.length, 1);
  return [...recent, ...older.slice(start), ...older.slice(0, start)].slice(0, albumLimit);
});
const photoStrip = ref<HTMLDivElement>();

function refreshOlderPhotos() {
  const refreshedAt = Date.now();
  if (refreshedAt < nextAlbumRefresh || refreshedAt < swipePausedUntil || dialog.value?.open ||
    photoStrip.value?.querySelector(':focus-visible')) return;

  const shownOlderCount = albumMemories.value.filter(memory => !recentUploads.value.has(memory.image)).length;
  olderOffset.value += shownOlderCount;
  const stillRecent = new Map([...recentUploads.value].filter(([, expires]) => expires > refreshedAt));
  if (familyMemories.value.length <= albumLimit) {
    // If the whole library fits, change its order instead of showing the same loop.
    familyMemories.value.forEach(memory => photoOrder.set(memory.image, Math.random()));
  }
  recentUploads.value = stillRecent;
  nextAlbumRefresh = refreshedAt + albumRefreshMs;
  void nextTick(() => photoStrip.value?.scrollTo({ left: 0, behavior: 'instant' }));
}

interface Album { key: string; title: string; memories: Memory[] }
const view = ref<'home' | 'albums' | 'album' | 'travels' | 'travel-gallery'>('home');
const openPlaceKey = ref('');
const travelSettings = ref<TravelSettings>();
const defaultCurrent = computed(() => travelDemo
  ? currentTravelPlace(null, false)
  : currentTravelPlace(travelSettings.value?.current ?? null, beforeDeparture.value));
const travelPlaces = computed(() => {
  const destinations = travelDemo
    ? groupTravelMemories(travelDemoMemories)
    : groupTravelMemories(uploads.value, travelSettings.value?.current);
  const current = defaultCurrent.value;
  if (openPlaceKey.value === current.key && !destinations.some(place => place.key === current.key)) destinations.push(current);
  return destinations;
});
const selectedPlace = computed<TravelPlace | undefined>(() =>
  travelPlaces.value.find(place => place.key === openPlaceKey.value) ?? travelPlaces.value[0]);
const isTravelView = computed(() => view.value === 'travels' || view.value === 'travel-gallery');
let travelRequestId = 0;

async function openTravelMap(current = false) {
  const requestId = ++travelRequestId;
  if (current) openPlaceKey.value = defaultCurrent.value.key;
  view.value = 'travels';
  try {
    const settings = await travelRequest<TravelSettings>('/api/travel');
    if (requestId !== travelRequestId) return;
    travelSettings.value = settings;
    if (current && view.value === 'travels') openPlaceKey.value = defaultCurrent.value.key;
  } catch {
    // Previously loaded locations and their galleries remain available while the map reconnects.
  }
}
const openAlbumKey = ref('');
const viewerImage = ref('');
const viewer = ref<HTMLDialogElement>();
const albums = computed<Album[]>(() => {
  const named = new Map<string, Album>();
  for (const memory of libraryMemories.value) {
    const title = memory.album?.trim();
    if (!title) continue;
    const key = title.toLowerCase();
    const album = named.get(key) ?? { key, title, memories: [] };
    // Photos run newest to oldest, so the title ends up spelled the way the first photo spelled it.
    album.title = title;
    album.memories.push(memory);
    named.set(key, album);
  }
  return [{ key: '', title: 'All memories', memories: libraryMemories.value }, ...named.values()];
});
const currentAlbum = computed(() => albums.value.find(album => album.key === openAlbumKey.value) ?? albums.value[0]);
const collectionMemories = computed(() => isTravelView.value ? selectedPlace.value?.memories ?? [] : currentAlbum.value.memories);
const collectionTitle = computed(() => {
  if (view.value === 'albums') return 'Family Album';
  if (view.value === 'travels') return 'Our Travels';
  if (view.value === 'travel-gallery') {
    return selectedPlace.value?.label ?? selectedPlace.value?.title ?? 'Travel memories';
  }
  return currentAlbum.value.title;
});
// The viewer follows the photo itself, so new uploads arriving don't change what is on screen.
const viewerIndex = computed(() => collectionMemories.value.findIndex(memory => memory.image === viewerImage.value));
const viewed = computed(() => collectionMemories.value[viewerIndex.value]);
function countLabel(items: Memory[]) {
  const videos = items.filter(memory => memory.kind === 'video').length;
  if (videos === 0) return `${items.length} ${items.length === 1 ? 'photo' : 'photos'}`;
  if (videos === items.length) return `${videos} ${videos === 1 ? 'video' : 'videos'}`;
  return `${items.length} photos & videos`;
}
const videoFailed = ref(false);
const videoAttempt = ref(0);
watch(viewerImage, () => { videoFailed.value = false; });
function retryVideo() {
  videoFailed.value = false;
  videoAttempt.value++;
}

function showAlbum(key: string) {
  openAlbumKey.value = key;
  view.value = 'album';
}
async function openViewer(image: string) {
  viewerImage.value = image;
  await nextTick(); // let the photo render so "Back to album" receives focus
  viewer.value?.showModal();
}
// The close event arrives a moment after close(). If another photo was opened in between, keep it.
function viewerClosed() {
  if (!viewer.value?.open) viewerImage.value = '';
}
function stepViewer(direction: 1 | -1) {
  const photos = collectionMemories.value;
  if (viewerIndex.value < 0) return;
  viewerImage.value = photos[(viewerIndex.value + direction + photos.length) % photos.length].image;
}
// If the admin deletes what is on screen, close the viewer or leave the emptied album.
watch(viewed, memory => { if (!memory && viewerImage.value) viewer.value?.close(); });
watch(albums, list => {
  if (view.value === 'album' && !list.some(album => album.key === openAlbumKey.value)) view.value = 'albums';
});
function viewerKey(event: KeyboardEvent) {
  if (event.key === 'ArrowRight') stepViewer(1);
  else if (event.key === 'ArrowLeft') stepViewer(-1);
}

const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
let clockTimer: number;
let photoTimer: number;
let swipeTimer: number;
let swipePausedUntil = 0;

function pauseAutoSlide() {
  swipePausedUntil = Date.now() + 12000;
}

function slidePhotos(direction: 1 | -1) {
  const strip = photoStrip.value;
  if (!strip) return;
  const end = strip.scrollWidth - strip.clientWidth;
  const offset = strip.scrollLeft;
  const tiles = Array.from(strip.querySelectorAll('button'));
  const next = direction === 1
    ? tiles.find(button => button.offsetLeft > offset + 2)
    : tiles.reverse().find(button => button.offsetLeft < offset - 2);
  const destination = direction === 1
    ? offset >= end - 2 ? 0 : Math.min(end, next?.offsetLeft ?? end)
    : offset <= 2 ? end : next?.offsetLeft ?? 0;
  strip.scrollTo({ left: destination, behavior: motion.matches ? 'instant' : 'smooth' });
}

function browsePhotos(direction: 1 | -1) {
  pauseAutoSlide();
  slidePhotos(direction);
}

function advancePhotoStrip() {
  if (document.hidden || dialog.value?.open || Date.now() < swipePausedUntil ||
    photoStrip.value?.querySelector(':focus-visible')) return;
  slidePhotos(1);
}

function startRotation() {
  window.clearInterval(photoTimer);
  window.clearInterval(swipeTimer);
  if (motion.matches) return;
  swipeTimer = window.setInterval(advancePhotoStrip, 6000);
  photoTimer = window.setInterval(() => {
    if (dialog.value?.open || document.hidden || photoStrip.value?.querySelector(':focus-visible')) return;
    if (Date.now() < swipePausedUntil) return;
    if (!fullPortraitPreview) featured.value = (featured.value + 1) % familyMemories.value.length;
  }, 11000);
}

function selectPhoto(memory: Memory) {
  featured.value = familyMemories.value.findIndex(item => item.image === memory.image);
  startRotation();
}

function showNotice(title: typeof notice.value) {
  notice.value = title;
  if (title === 'Mailbox') opened.value = true;
  dialog.value?.showModal();
}

onMounted(() => {
  if (travelDemo) void openTravelMap();
  void refreshFamilyPhotos();
  feedTimer = window.setInterval(refreshFamilyPhotos, 10000);
  document.addEventListener('visibilitychange', refreshFamilyPhotos);
  clockTimer = window.setInterval(() => { now.value = new Date(); }, 1000);
  startRotation();
  motion.addEventListener('change', startRotation);
});
onUnmounted(() => {
  feedRequest.abort();
  window.clearInterval(feedTimer);
  document.removeEventListener('visibilitychange', refreshFamilyPhotos);
  window.clearInterval(clockTimer);
  window.clearInterval(photoTimer);
  window.clearInterval(swipeTimer);
  motion.removeEventListener('change', startRotation);
});
</script>

<template>
  <div class="dashboard" :class="{ purple: grannyC, night }">
    <aside class="sidebar">
      <div class="brand"><strong>bookers.</strong><small>FAMILY PORTAL</small></div>
      <nav aria-label="Family portal">
        <a href="#" :aria-current="view === 'home' ? 'page' : undefined" @click.prevent="view = 'home'; featured = 0"><House /> Home</a>
        <button :aria-current="view === 'albums' || view === 'album' ? 'page' : undefined" @click="view = 'albums'"><Image /> Family Album</button>
        <button :aria-current="isTravelView ? 'page' : undefined" @click="openTravelMap()"><MapIcon /> Our Travels</button>
      </nav>
      <div class="call-station">
        <img :src="photo('z')" alt="Sample portrait of Z" />
        <button @click="showNotice('Call Z')"><Video /> Call Z</button>
      </div>
    </aside>

    <main v-if="view === 'home'">
      <header class="top">
        <div>
          <h1>{{ greeting }}</h1>
          <p>Life by the Bookers</p>
        </div>
        <button class="mail" @click="showNotice('Mailbox')"><Mail /> Mailbox{{ opened ? '' : ' (1)' }}</button>
      </header>

      <div class="feature-row">
        <figure class="hero">
          <div
            class="hero-photo"
            :class="{ 'hero-portrait': hero.orientation === 'portrait', 'hero-pair': hero.companion && !fullPortrait }"
          >
            <img class="hero-image" :src="photo(hero.image)" :alt="hero.alt" />
            <img v-if="hero.companion && !fullPortrait" class="hero-image"
              :src="photo(hero.companion.image)" :alt="hero.companion.alt" />
          </div>
          <figcaption>
            <strong>{{ hero.caption }}</strong>
            <span>{{ hero.sender }} · {{ photoDate }}</span>
          </figcaption>
        </figure>
        <section class="location" aria-label="Family location and time">
          <img :src="photo('villa')" alt="Villa with a pool in Hua Hin, Thailand" />
          <div v-if="beforeDeparture" class="location-info">
            <span class="muted">OUR NEXT ADVENTURE</span>
            <strong class="clock">{{ daysLeft }} {{ daysLeft === 1 ? 'day' : 'days' }}</strong>
            <strong>Until Thailand</strong>
            <span class="muted">February 28, 2027</span>
            <span class="muted">Texas · {{ clock }}</span>
          </div>
          <div v-else class="location-info">
            <Moon v-if="night" class="moon" aria-label="Night" />
            <Sun v-else class="sun" aria-label="Day" />
            <strong class="clock">{{ clock }}</strong>
            <span class="muted">{{ weekday }} {{ dayPart }}</span>
            <strong>Hua Hin, Thailand</strong>
            <a href="#travels" @click.prevent="openTravelMap(true)"><MapPin /> View map</a>
          </div>
        </section>
      </div>

      <section class="album" aria-labelledby="album-heading">
        <div class="album-heading">
          <h2 id="album-heading">More from us</h2>
          <div class="album-actions">
            <div class="photo-arrows" role="group" aria-label="Browse photos">
              <button aria-label="Previous photo" @click="browsePhotos(-1)"><ChevronLeft /></button>
              <button aria-label="Next photo" @click="browsePhotos(1)"><ChevronRight /></button>
            </div>
            <a href="#album" @click.prevent="view = 'albums'">View family album <ArrowRight /></a>
          </div>
        </div>
        <div ref="photoStrip" class="photos" @pointerdown="pauseAutoSlide"
          @pointerup="pauseAutoSlide" @pointercancel="pauseAutoSlide" @wheel.passive="pauseAutoSlide">
          <button v-for="memory in albumMemories" :key="memory.image" @click="selectPhoto(memory)">
            <img :src="photo(still(memory))" :alt="memory.alt" loading="lazy" />
          </button>
        </div>
      </section>
    </main>

    <main v-else class="album-page">
      <header class="top">
        <div>
          <h1>{{ collectionTitle }}</h1>
          <p v-if="view === 'travels'">Explore memories by location.</p>
          <p v-else-if="view === 'albums'">Our memories, together.</p>
          <p v-else>{{ countLabel(collectionMemories) }}</p>
        </div>
        <button class="mail" @click="showNotice('Mailbox')"><Mail /> Mailbox{{ opened ? '' : ' (1)' }}</button>
      </header>
      <TravelMap v-if="view === 'travels'" :places="travelPlaces" :selected="selectedPlace"
        :current="defaultCurrent" :settings="travelSettings" @find="openTravelMap(true)" @select="openPlaceKey = $event"
        @gallery="view = 'travel-gallery'" @memory="openViewer" />
      <div v-else class="album-body">
        <ul v-if="view === 'albums'" class="album-cards" aria-label="Albums">
          <li v-for="album in albums" :key="album.key">
            <button @click="showAlbum(album.key)">
              <span class="cover"><img v-if="still(album.memories[0])" :src="photo(still(album.memories[0]))" alt="" loading="lazy" /></span>
              <strong>{{ album.title }}</strong>
              <span class="count">{{ countLabel(album.memories) }}</span>
            </button>
          </li>
        </ul>
        <template v-else>
          <div v-if="view === 'travel-gallery'" class="travel-gallery-nav">
            <button class="back-link" @click="openTravelMap()"><ChevronLeft /> Back to map</button>
            <a href="#albums" @click.prevent="view = 'albums'">Browse all albums</a>
          </div>
          <button v-else class="back-link" @click="view = 'albums'"><ChevronLeft /> All albums</button>
          <ul class="album-grid" :aria-label="collectionTitle">
            <li v-for="memory in collectionMemories" :key="memory.image">
              <button :aria-label="`Open ${memory.kind === 'video' ? 'video' : 'photo'}: ${memory.caption}`" @click="openViewer(memory.image)">
                <img v-if="still(memory)" :src="photo(still(memory))" :alt="memory.alt" loading="lazy" />
                <span v-if="memory.kind === 'video'" class="play-badge" aria-hidden="true"><Play /></span>
              </button>
            </li>
          </ul>
        </template>
      </div>
    </main>

    <dialog ref="viewer" class="viewer" aria-label="Photo viewer" @close="viewerClosed" @keydown="viewerKey">
      <template v-if="viewed">
        <header>
          <button type="button" @click="viewer?.close()"><ChevronLeft /> {{ view === 'travels' ? 'Back to map' : view === 'travel-gallery' ? 'Back to location' : 'Back to album' }}</button>
          <span>{{ viewerIndex + 1 }} of {{ collectionMemories.length }}</span>
        </header>
        <div class="viewer-stage">
          <button type="button" aria-label="Previous photo or video" @click="stepViewer(-1)"><ChevronLeft /></button>
          <div class="viewer-media">
            <video v-if="viewed.kind === 'video'" :key="`${viewed.image}-${videoAttempt}`" controls playsinline preload="metadata"
              :poster="viewed.thumb ? photo(viewed.thumb) : undefined" :src="photo(viewed.image)" :aria-label="viewed.alt"
              @error="videoFailed = true" />
            <img v-else :src="photo(viewed.image)" :alt="viewed.alt" />
            <div v-if="videoFailed" class="video-failed" role="alert">
              <p>This video couldn’t play.</p>
              <button type="button" @click="retryVideo">Try again</button>
            </div>
          </div>
          <button type="button" aria-label="Next photo or video" @click="stepViewer(1)"><ChevronRight /></button>
        </div>
        <footer>
          <strong>{{ viewed.caption }}</strong>
          <span>{{ viewed.sender }} · {{ memoryDate(viewed) }}<template v-if="viewed.location"> · {{ viewed.location }}</template></span>
        </footer>
      </template>
    </dialog>

    <dialog ref="dialog" @click.self="dialog?.close()">
      <h2>{{ notice }}</h2>
      <p>{{ panelText[notice] }}</p>
      <form method="dialog"><button autofocus>Close</button></form>
    </dialog>
  </div>
</template>
