<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { ArrowLeft, ArrowRight, ImagePlus, Images, Mail, Tablet, Video } from 'lucide-vue-next';
import { accessRequest } from './access';
import { pagePath, sitePath } from './paths';
import ComposeNote from './ComposeNote.vue';
import PlacePicker from './PlacePicker.vue';
import type { SavedPlace, TravelSettings } from './travels';
import { travelRequest } from './travelApi';
import { drawThumb, videoPoster } from './videoPoster';
import './admin.css';

const props = defineProps<{ account: string }>();

interface Entry {
  id: string;
  caption: string;
  sender: string;
  album: string;
  location: string;
  place?: SavedPlace | null;
  granny_v: number;
  granny_c: number;
  kind: 'photo' | 'video';
  has_thumb: number;
}
const photoTypes = ['image/jpeg', 'image/png', 'image/webp'];
const videoTypes = ['video/mp4', 'video/quicktime', 'video/webm'];
const maxPhotoMb = 12;
const maxVideoMb = 150;
const NEW_ALBUM = '__new__';
const composingNote = pagePath === '/admin/note';
const share = ref(pagePath === '/admin/share');
const items = ref<Entry[]>([]);
const recipients = ref(['c', 'v']);
const everyone = computed(() => recipients.value.length === 2);
const pairCode = ref('');
const pairProfile = ref('');
const pairError = ref('');
const pairing = ref(false);
const paired = ref({ v: false, c: false });
const unpairing = ref(false);
const whatsappNumber = ref('');
const nameV = ref('');
const nameC = ref('');
const familySaving = ref(false);
const familyStatus = ref('');
const asZ = ref(false);
const caption = ref('');
const albumChoice = ref('');
const newAlbum = ref('');
const place = ref('');
const uploadPlace = ref<SavedPlace | null>(null);
const uploadPlaceBusy = ref(false);
const currentPlaceBusy = ref(false);
const editPlaceBusy = ref(false);
const currentPlaceQuery = ref('');
const currentPlace = ref<SavedPlace | null>(null);
const currentPlaceStatus = ref('');
const currentPlaceSaving = ref(false);
const editingLocation = ref<string>();
const editLocationQuery = ref('');
const editLocationPlace = ref<SavedPlace | null>(null);
const editLocationSaving = ref(false);
const editLocationError = ref('');

async function loadCurrentPlace() {
  try {
    const settings = await travelRequest<TravelSettings>('/api/travel');
    currentPlace.value = settings.current;
    currentPlaceQuery.value = settings.current?.label ?? '';
  } catch {
    currentPlaceStatus.value = 'Could not load the family location.';
  }
}

async function saveCurrentPlace(clear = false) {
  if (currentPlaceSaving.value || currentPlaceBusy.value || (!clear && !currentPlace.value)) return;
  currentPlaceSaving.value = true;
  try {
    const result = await travelRequest<Pick<TravelSettings, 'current'>>('/api/admin/travel/current', {
      placeId: clear ? null : currentPlace.value?.id,
    });
    currentPlace.value = result.current;
    currentPlaceQuery.value = result.current?.label ?? '';
    currentPlaceStatus.value = clear ? 'Using the default family location.' : 'Family location updated.';
  } catch (failure) {
    currentPlaceStatus.value = (failure as Error).message;
  } finally {
    currentPlaceSaving.value = false;
  }
}

function editPlace(item: Entry) {
  editingLocation.value = item.id;
  editLocationQuery.value = item.location;
  editLocationPlace.value = item.place ?? null;
  editLocationError.value = '';
}

async function saveMemoryPlace(item: Entry) {
  if (editLocationSaving.value || editPlaceBusy.value) return;
  editLocationSaving.value = true;
  editLocationError.value = '';
  try {
    const result = await travelRequest<Pick<Entry, 'location' | 'place'>>(`/api/admin/travel/memories/${item.id}`, {
      location: editLocationQuery.value, placeId: editLocationPlace.value?.id ?? null,
    });
    item.location = result.location;
    item.place = result.place;
    editingLocation.value = undefined;
  } catch (failure) {
    editLocationError.value = (failure as Error).message;
  } finally {
    editLocationSaving.value = false;
  }
}
const selected = ref<File>();
const selectedThumb = ref<Blob>();
const isVideo = computed(() => !!selected.value && videoTypes.includes(selected.value.type));
const photoPreview = ref('');
watch(selectedThumb, (blob, _, cleanup) => {
  photoPreview.value = blob ? URL.createObjectURL(blob) : '';
  const url = photoPreview.value;
  if (url) cleanup(() => URL.revokeObjectURL(url));
});
const albumName = computed(() => albumChoice.value === NEW_ALBUM ? newAlbum.value.trim() : albumChoice.value);
// Newest album first; the name keeps the spelling of its oldest photo.
const albumOptions = computed(() => {
  const names = new Map<string, string>();
  for (const item of items.value) {
    const name = item.album.trim();
    if (name) names.set(name.toLowerCase(), name);
  }
  return [...names.values()];
});
const orientation = ref('landscape');
const status = ref('');
const error = ref('');
const libraryError = ref('');
const saving = ref(false);
const checkingPhoto = ref(false);
let fileSelection = 0;

async function makePairCode(profile: 'v' | 'c') {
  if (pairing.value) return;
  pairing.value = true;
  pairError.value = '';
  pairCode.value = '';
  try {
    const result = await accessRequest<{ code: string }>('pair-code', { profile });
    pairProfile.value = profile === 'v' ? 'Granny V' : 'Granny C';
    pairCode.value = result.code;
  } catch (failure) {
    pairError.value = failure instanceof Error ? failure.message : 'Could not create a code.';
  } finally {
    pairing.value = false;
  }
}

async function loadPairing() {
  try {
    const response = await fetch(sitePath('/api/session/tablets'));
    if (!response.ok) throw new Error();
    paired.value = await response.json();
  } catch {
    pairError.value = 'Could not check which tablets are paired.';
  }
}

async function unpair(profile: 'v' | 'c') {
  const name = profile === 'v' ? 'Granny V' : 'Granny C';
  if (unpairing.value || !window.confirm(`Unpair ${name}’s tablet? It will need a new pairing code to show memories again.`)) return;
  unpairing.value = true;
  pairError.value = '';
  try {
    paired.value = await accessRequest<{ v: boolean; c: boolean }>('unpair', { profile });
  } catch (failure) {
    pairError.value = failure instanceof Error ? failure.message : 'Could not unpair the tablet.';
  } finally {
    unpairing.value = false;
  }
}

interface FamilyResponse { whatsapp: string; profiles: { profile: string; display_name: string }[] }

function applyFamily(data: FamilyResponse) {
  whatsappNumber.value = data.whatsapp || '';
  nameV.value = data.profiles?.find(p => p.profile === 'v')?.display_name ?? '';
  nameC.value = data.profiles?.find(p => p.profile === 'c')?.display_name ?? '';
}

async function loadFamily() {
  try {
    const response = await fetch(sitePath('/api/admin/settings'));
    if (!response.ok) throw new Error();
    applyFamily(await response.json());
  } catch { /* silent — settings just won't prefill */ }
}

async function saveFamily(payload: Record<string, string>) {
  if (familySaving.value) return;
  familySaving.value = true;
  familyStatus.value = '';
  try {
    const response = await fetch(sitePath('/api/admin/settings'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bookers-Upload': '1' },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || 'Could not save.');
    }
    applyFamily(await response.json());
    familyStatus.value = 'Saved.';
  } catch (failure) {
    familyStatus.value = failure instanceof Error ? failure.message : 'Could not save.';
  } finally {
    familySaving.value = false;
  }
}

// Pairing happens on the tablet, so the admin page re-checks while it is open.
const pairingRefresh = window.setInterval(() => {
  if (!document.hidden) void loadPairing();
}, 30_000);
function refreshOnReturn() {
  if (!document.hidden) void loadPairing();
}
onMounted(() => {
  void loadPairing();
  void loadFamily();
  document.addEventListener('visibilitychange', refreshOnReturn);
});
onUnmounted(() => {
  window.clearInterval(pairingRefresh);
  document.removeEventListener('visibilitychange', refreshOnReturn);
});

async function signOut() {
  try {
    await accessRequest('sign-out', {});
    location.assign(sitePath('/admin'));
  } catch (failure) {
    pairError.value = failure instanceof Error ? failure.message : 'Could not sign out.';
  }
}

async function uploadThumb(id: string, thumb: Blob) {
  const response = await fetch(sitePath(`/api/admin/photos/${id}/thumb`), {
    method: 'POST', headers: { 'X-Bookers-Upload': '1', 'Content-Type': 'image/jpeg' }, body: thumb,
  });
  if (!response.ok) throw new Error();
}

const manageError = ref('');
const manageNote = ref('');
const NO_ALBUM_FILTER = '__none__';
const pageSize = 10;
const search = ref('');
const albumFilter = ref('');
const kindFilter = ref('');
const page = ref(1);
const managing = ref(false);
const selection = ref<string[]>([]);
const deleting = ref(false);

const filtered = computed(() => {
  const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const wanted = albumFilter.value.toLowerCase();
  return items.value.filter(item => {
    if (kindFilter.value && item.kind !== kindFilter.value) return false;
    const album = item.album.trim().toLowerCase();
    if (albumFilter.value === NO_ALBUM_FILTER ? album : albumFilter.value && album !== wanted) return false;
    const haystack = [item.caption, item.album, item.location, item.sender].join(' ').toLowerCase();
    return words.every(word => haystack.includes(word));
  });
});
const pageCount = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize)));
const currentPage = computed(() => Math.min(page.value, pageCount.value));
const visible = computed(() => filtered.value.slice((currentPage.value - 1) * pageSize, currentPage.value * pageSize));
const hasFilters = computed(() => !!(search.value.trim() || albumFilter.value || kindFilter.value));
const rangeLabel = computed(() => {
  const total = filtered.value.length;
  if (!total) return '0 memories';
  const noun = hasFilters.value ? 'match' + (total === 1 ? '' : 'es') : total === 1 ? 'memory' : 'memories';
  if (total <= pageSize) return `${total} ${noun}`;
  const start = (currentPage.value - 1) * pageSize + 1;
  return `${start}–${start + visible.value.length - 1} of ${total} ${noun}`;
});
watch([search, albumFilter, kindFilter], () => { page.value = 1; });
function clearFilters() {
  search.value = '';
  albumFilter.value = '';
  kindFilter.value = '';
}
function toggleManaging() {
  managing.value = !managing.value;
  selection.value = [];
}
function toggleSelected(id: string) {
  selection.value = selection.value.includes(id) ? selection.value.filter(chosen => chosen !== id) : [...selection.value, id];
}
const pageSelected = computed(() => visible.value.length > 0 && visible.value.every(item => selection.value.includes(item.id)));
function togglePage() {
  const ids = visible.value.map(item => item.id);
  selection.value = pageSelected.value
    ? selection.value.filter(id => !ids.includes(id))
    : [...new Set([...selection.value, ...ids])];
}

async function deleteMemories(targets: Entry[]) {
  if (!targets.length || deleting.value) return;
  const what = targets.length === 1 ? `“${targets[0].caption}”` : `${targets.length} memories`;
  if (!window.confirm(`Delete ${what}? It will disappear from the tablets for good, and this can’t be undone.`)) return;
  deleting.value = true;
  manageError.value = '';
  manageNote.value = '';
  let failed = 0;
  for (const item of targets) {
    try {
      const response = await fetch(sitePath(`/api/admin/photos/${item.id}`), { method: 'DELETE', headers: { 'X-Bookers-Upload': '1' } });
      if (!response.ok && response.status !== 404) failed++;
    } catch {
      failed++;
    }
  }
  await loadLibrary();
  selection.value = selection.value.filter(id => items.value.some(item => item.id === id));
  const removed = targets.length - failed;
  if (removed) manageNote.value = `Deleted ${removed} ${removed === 1 ? 'memory' : 'memories'}.`;
  if (failed) manageError.value = `Could not delete ${failed} of ${targets.length}. Try again.`;
  deleting.value = false;
}
async function changeAlbum(item: Entry, event: Event) {
  const select = event.target as HTMLSelectElement;
  let name = select.value;
  if (name === NEW_ALBUM) name = (window.prompt('Name the new album') ?? '').trim();
  const current = item.album.trim();
  if (!name && select.value === NEW_ALBUM) {
    select.value = current; // cancelled
    return;
  }
  if (name.toLowerCase() === current.toLowerCase()) {
    select.value = current;
    return;
  }
  manageError.value = '';
  try {
    const response = await fetch(sitePath(`/api/admin/photos/${item.id}/album`), {
      method: 'POST', headers: { 'X-Bookers-Upload': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ album: name }),
    });
    if (!response.ok) throw new Error();
    item.album = name;
  } catch {
    manageError.value = 'Could not change the album. Try again.';
    select.value = current;
  }
}

// Photos shared before thumbnails existed get one the first time the admin page opens.
let backfilling = false;
async function backfillThumbnails() {
  if (backfilling) return;
  backfilling = true;
  try {
    for (const item of [...items.value]) {
      if (item.has_thumb || item.kind === 'video') continue;
      try {
        const response = await fetch(sitePath(`/api/photos/${item.id}?granny=${item.granny_v ? 'v' : 'c'}`));
        if (!response.ok) continue;
        const bitmap = await createImageBitmap(await response.blob());
        const thumb = await drawThumb(bitmap, bitmap.width, bitmap.height);
        bitmap.close();
        if (!thumb) continue;
        await uploadThumb(item.id, thumb);
        item.has_thumb = 1;
      } catch {
        // Leave it for the next visit.
      }
    }
  } finally {
    backfilling = false;
  }
}

async function loadLibrary() {
  try {
    const response = await fetch(sitePath('/api/admin/photos'));
    if (!response.ok) throw new Error();
    items.value = await response.json();
    libraryError.value = '';
  } catch {
    libraryError.value = 'Could not load shared memories.';
  }
}
onMounted(async () => {
  await loadLibrary();
  void backfillThumbnails();
});

async function choosePhoto(event: Event) {
  const selection = ++fileSelection;
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  selected.value = undefined;
  selectedThumb.value = undefined;
  error.value = '';
  checkingPhoto.value = false;
  if (!file) return;
  const video = videoTypes.includes(file.type);
  if (!video && !photoTypes.includes(file.type)) {
    error.value = 'Choose a JPEG, PNG, or WebP photo, or an MP4, MOV, or WebM video.';
    input.value = '';
    return;
  }
  const limit = video ? maxVideoMb : maxPhotoMb;
  if (file.size > limit * 1024 * 1024) {
    error.value = `Choose a ${video ? 'video' : 'photo'} under ${limit} MB.`;
    input.value = '';
    return;
  }
  checkingPhoto.value = true;
  const url = URL.createObjectURL(file);
  try {
    if (video) {
      const poster = await videoPoster(url);
      if (selection !== fileSelection) return;
      orientation.value = poster && poster.height > poster.width ? 'portrait' : 'landscape';
      selectedThumb.value = poster?.thumb;
    } else {
      const image = new Image();
      image.src = url;
      await image.decode();
      if (selection !== fileSelection) return;
      orientation.value = image.naturalHeight > image.naturalWidth ? 'portrait' : 'landscape';
      selectedThumb.value = (await drawThumb(image, image.naturalWidth, image.naturalHeight)) ?? undefined;
    }
    selected.value = file;
  } catch {
    if (selection === fileSelection) {
      error.value = 'This photo could not be opened. Try another one.';
      input.value = '';
    }
  } finally {
    URL.revokeObjectURL(url);
    if (selection === fileSelection) checkingPhoto.value = false;
  }
}

async function publish() {
  if (saving.value || checkingPhoto.value || uploadPlaceBusy.value) return;
  error.value = '';
  status.value = '';
  if (!selected.value || !recipients.value.length) {
    error.value = 'Choose a photo and at least one recipient.';
    return;
  }
  saving.value = true;
  const sender = asZ.value ? 'Z' : props.account;
  const audience = everyone.value ? 'Granny C and Granny V' : recipients.value[0] === 'c' ? 'Granny C' : 'Granny V';
  try {
    let response: Response;
    if (isVideo.value) {
      const query = new URLSearchParams({
        caption: caption.value, album: albumName.value, location: place.value, placeId: uploadPlace.value?.id ?? '', orientation: orientation.value, sender,
      });
      recipients.value.forEach(recipient => query.append('recipient', recipient));
      response = await fetch(sitePath(`/api/admin/videos?${query}`), {
        method: 'POST', headers: { 'X-Bookers-Upload': '1', 'Content-Type': selected.value.type }, body: selected.value,
      });
    } else {
      const form = new FormData();
      form.set('photo', selected.value);
      if (selectedThumb.value) form.set('thumb', selectedThumb.value, 'thumb.jpg');
      form.set('orientation', orientation.value);
      form.set('caption', caption.value);
      form.set('sender', sender);
      form.set('album', albumName.value);
      form.set('location', place.value);
      if (uploadPlace.value) form.set('placeId', uploadPlace.value.id);
      recipients.value.forEach(recipient => form.append('recipient', recipient));
      response = await fetch(sitePath('/api/admin/photos'), {
        method: 'POST', headers: { 'X-Bookers-Upload': '1' }, body: form,
      });
    }
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || 'Could not save the memory.');
    }
    if (isVideo.value && selectedThumb.value) {
      // A missing poster only means the tablet shows a plain tile, so don't fail the share over it.
      await uploadThumb((await response.json()).id, selectedThumb.value).catch(() => undefined);
    }
    status.value = `Memory shared with ${audience}.`;
    selected.value = undefined;
    selectedThumb.value = undefined;
    caption.value = '';
    albumChoice.value = '';
    newAlbum.value = '';
    place.value = '';
    uploadPlace.value = null;
    asZ.value = false;
    share.value = false;
    history.replaceState(null, '', sitePath('/admin'));
    await loadLibrary();
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : 'Could not save the photo.';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <main class="bookers-admin">
    <header class="admin-header">
      <a :href="sitePath('/admin')">bookers.</a>
      <button class="admin-sign-out" type="button" @click="signOut">Sign out</button>
    </header>
    <template v-if="composingNote">
      <a class="admin-back" :href="sitePath('/admin')"><ArrowLeft /> Back to admin</a>
      <h1>Send a special message</h1>
      <ComposeNote />
    </template>
    <template v-else-if="share">
      <a class="admin-back" :href="sitePath('/admin')"><ArrowLeft /> Back to admin</a>
      <h1>Share a memory</h1>
      <form class="share-form" @submit.prevent="publish">
        <fieldset :disabled="saving">
          <legend>Who should see this?</legend>
          <label class="recipient"><span>Everyone</span><input type="checkbox" :checked="everyone"
            @change="recipients = everyone ? [] : ['c', 'v']" /></label>
          <label class="recipient"><span>Granny C</span><input v-model="recipients" type="checkbox" value="c" /></label>
          <label class="recipient"><span>Granny V</span><input v-model="recipients" type="checkbox" value="v" /></label>
        </fieldset>
        <label class="upload-field">
          <img v-if="photoPreview" :src="photoPreview" alt="" />
          <Video v-else-if="isVideo" />
          <ImagePlus v-else />
          <span class="upload-copy">
            <strong>{{ checkingPhoto ? 'Checking…' : selected?.name || 'Choose a photo or video' }}</strong>
            <small>{{ selected ? 'Tap to choose a different one' : 'Photos up to 12 MB · Videos (MP4, MOV, WebM) up to 150 MB' }}</small>
          </span>
          <input type="file" aria-label="Choose a photo or video" :accept="[...photoTypes, ...videoTypes].join(',')" :disabled="saving" @change="choosePhoto" />
        </label>
        <label>Caption <span class="admin-subtle">(optional)</span>
          <textarea v-model="caption" maxlength="240" rows="2" placeholder="Add a little context…" :disabled="saving" />
        </label>
        <label>Album <span class="admin-subtle">(optional)</span>
          <select v-model="albumChoice" :disabled="saving">
            <option value="">No album</option>
            <option v-for="name in albumOptions" :key="name" :value="name">{{ name }}</option>
            <option :value="NEW_ALBUM">Add a new album…</option>
          </select>
        </label>
        <label v-if="albumChoice === NEW_ALBUM">New album name
          <input v-model="newAlbum" required maxlength="100" placeholder="For example, Family adventures" :disabled="saving" />
        </label>
        <PlacePicker v-model:query="place" v-model:place="uploadPlace" v-model:busy="uploadPlaceBusy" :disabled="saving" />
        <p>Posting as <strong>{{ account }}</strong></p>
        <label class="as-z"><input v-model="asZ" type="checkbox" :disabled="saving" /> Send as Z instead</label>
        <p v-if="error" class="admin-error" role="alert">{{ error }}</p>
        <button class="admin-primary" :disabled="saving || checkingPhoto || uploadPlaceBusy">
          {{ saving ? isVideo ? 'Uploading video…' : 'Sharing…' : 'Share memory' }} <ArrowRight v-if="!saving" />
        </button>
      </form>
    </template>
    <template v-else>
      <h1>Family administration</h1>
      <p class="admin-account">Signed in as {{ account }}</p>
      <p v-if="status" class="admin-status" role="status">{{ status }}</p>
      <a class="share-card" :href="sitePath('/admin/share')">
        <span class="share-icon"><Images /></span>
        <span class="share-copy"><strong>Share a memory</strong><small>Send a photo to Granny V or Granny C.</small></span>
        <ArrowRight class="share-arrow" />
      </a>
      <a class="share-card note-card" :href="sitePath('/admin/note')">
        <span class="share-icon"><Mail aria-hidden="true" /></span>
        <span class="share-copy"><strong>Send a special message</strong></span>
        <ArrowRight class="share-arrow" aria-hidden="true" />
      </a>
      <section class="published" aria-labelledby="published-heading">
        <h2 id="published-heading">Shared memories</h2>
        <p v-if="libraryError" class="admin-error" role="alert">{{ libraryError }}</p>
        <p v-else-if="!items.length" class="admin-subtle">Your shared photos and videos will appear here.</p>
        <template v-else>
          <div class="library-tools">
            <input v-model="search" type="search" aria-label="Search memories" placeholder="Search captions, albums, places…" />
            <div class="library-filters">
              <select v-model="albumFilter" aria-label="Filter by album">
                <option value="">All albums</option>
                <option :value="NO_ALBUM_FILTER">No album</option>
                <option v-for="name in albumOptions" :key="name" :value="name">{{ name }}</option>
              </select>
              <select v-model="kindFilter" aria-label="Filter by type">
                <option value="">Photos &amp; videos</option>
                <option value="photo">Photos only</option>
                <option value="video">Videos only</option>
              </select>
            </div>
            <div class="library-bar">
              <span role="status">{{ rangeLabel }}</span>
              <button type="button" @click="toggleManaging">{{ managing ? 'Done' : 'Select' }}</button>
            </div>
            <div v-if="managing" class="library-bar">
              <button type="button" @click="togglePage">{{ pageSelected ? 'Unselect this page' : 'Select this page' }}</button>
              <button type="button" class="danger" :disabled="!selection.length || deleting"
                @click="deleteMemories(items.filter(item => selection.includes(item.id)))">
                {{ deleting ? 'Deleting…' : `Delete selected (${selection.length})` }}
              </button>
            </div>
          </div>
          <p v-if="manageNote" class="admin-status" role="status">{{ manageNote }}</p>
          <p v-if="manageError" class="admin-error" role="alert">{{ manageError }}</p>
          <p v-if="!filtered.length" class="admin-subtle">
            No memories match that search. <button type="button" class="text-button" @click="clearFilters">Clear search</button>
          </p>
          <ul v-else>
            <li v-for="item in visible" :key="item.id" :class="{ chosen: selection.includes(item.id) }">
              <input v-if="managing" type="checkbox" class="pick" :aria-label="`Select ${item.caption}`"
                :checked="selection.includes(item.id)" @change="toggleSelected(item.id)" />
              <img v-if="item.has_thumb || item.kind === 'photo'" alt="" loading="lazy"
                :src="sitePath(item.has_thumb ? `/api/photos/${item.id}/thumb?granny=${item.granny_v ? 'v' : 'c'}` : `/api/photos/${item.id}?granny=${item.granny_v ? 'v' : 'c'}`)" />
              <span v-else class="video-tile"><Video /></span>
              <div><strong>{{ item.caption }}</strong>
                <p>{{ item.kind === 'video' ? 'Video · ' : '' }}{{ item.sender }} · {{ item.granny_v && item.granny_c ? 'Everyone' : item.granny_v ? 'Granny V' : 'Granny C' }}</p>
                <label class="album-picker">Album
                  <select :aria-label="`Album for ${item.caption}`" @change="changeAlbum(item, $event)">
                    <option value="" :selected="!item.album.trim()">No album</option>
                    <option v-for="name in albumOptions" :key="name" :value="name"
                      :selected="name.toLowerCase() === item.album.trim().toLowerCase()">{{ name }}</option>
                    <option :value="NEW_ALBUM">Add a new album…</option>
                  </select>
                </label>
                <button v-if="!managing && editingLocation !== item.id" type="button" class="text-button"
                  :aria-label="`Edit location for ${item.caption}`" @click="editPlace(item)">
                  {{ item.location ? 'Edit location' : 'Add location' }}
                </button>
                <div v-if="!managing && editingLocation === item.id" class="memory-place-edit">
                  <PlacePicker v-model:query="editLocationQuery" v-model:place="editLocationPlace" v-model:busy="editPlaceBusy"
                    :disabled="editLocationSaving" label="Memory location" />
                  <button type="button" :disabled="editLocationSaving || editPlaceBusy" @click="saveMemoryPlace(item)">Save location</button>
                  <button type="button" :disabled="editLocationSaving" @click="editingLocation = undefined">Cancel</button>
                  <p v-if="editLocationError" class="admin-error" role="alert">{{ editLocationError }}</p>
                </div>
                <button v-if="!managing" type="button" class="row-delete" :disabled="deleting" :aria-label="`Delete ${item.caption}`"
                  @click="deleteMemories([item])">Delete</button>
              </div>
            </li>
          </ul>
          <nav v-if="pageCount > 1" class="pager" aria-label="More memories">
            <button type="button" :disabled="currentPage === 1" @click="page = currentPage - 1">Previous</button>
            <span>Page {{ currentPage }} of {{ pageCount }}</span>
            <button type="button" :disabled="currentPage === pageCount" @click="page = currentPage + 1">Next</button>
          </nav>
        </template>
      </section>
      <section class="admin-previews" aria-labelledby="family-location-heading">
        <h2 id="family-location-heading">Family location</h2>
        <details class="family-location-box" @toggle="($event.target as HTMLDetailsElement).open && loadCurrentPlace()">
          <summary>Set where we are now</summary>
          <PlacePicker v-model:query="currentPlaceQuery" v-model:place="currentPlace" v-model:busy="currentPlaceBusy"
            :disabled="currentPlaceSaving" label="Current city or region" />
          <div class="place-actions">
            <button type="button" :disabled="currentPlaceSaving || currentPlaceBusy || !currentPlace" @click="saveCurrentPlace()">Save family location</button>
            <button type="button" :disabled="currentPlaceSaving || currentPlaceBusy" @click="saveCurrentPlace(true)">Use default</button>
          </div>
          <p v-if="currentPlaceStatus" role="status">{{ currentPlaceStatus }}</p>
        </details>
      </section>
      <section class="admin-previews" aria-labelledby="previews-heading">
        <h2 id="previews-heading">Tablet previews</h2>
        <div class="preview-links">
          <a :href="sitePath('/')" target="_blank" rel="noopener" aria-label="Preview Granny V"><Tablet /><span>Granny V</span><ArrowRight /></a>
          <a :href="sitePath('/?granny=c')" target="_blank" rel="noopener" aria-label="Preview Granny C"><Tablet /><span>Granny C</span><ArrowRight /></a>
        </div>
      </section>
      <section class="admin-previews" aria-labelledby="pairing-heading">
        <h2 id="pairing-heading">Pair a tablet</h2>
        <div v-if="!paired.v || !paired.c" class="preview-links">
          <button v-if="!paired.v" type="button" :disabled="pairing" @click="makePairCode('v')">Pair Granny V</button>
          <button v-if="!paired.c" type="button" :disabled="pairing" @click="makePairCode('c')">Pair Granny C</button>
        </div>
        <p v-if="paired.v" class="paired-row"><span>Granny V’s tablet is paired.</span>
          <button type="button" :disabled="unpairing" @click="unpair('v')">Unpair</button>
        </p>
        <p v-if="paired.c" class="paired-row"><span>Granny C’s tablet is paired.</span>
          <button type="button" :disabled="unpairing" @click="unpair('c')">Unpair</button>
        </p>
        <div v-if="pairCode" class="pair-code" role="status">
          <strong>{{ pairProfile }}’s pairing code</strong>
          <code>{{ pairCode }}</code>
          <p>Enter this on her tablet within 15 minutes.</p>
        </div>
      </section>

      <section class="admin-previews family-section" aria-labelledby="family-heading">
        <h2 id="family-heading">Family</h2>
        <div class="family-member">
          <h3>Granny V</h3>
          <label>Display name <input v-model="nameV" type="text" placeholder="Granny" maxlength="40" @change="saveFamily({ profile: 'v', displayName: nameV })" /></label>
          <p class="admin-hint">The greeting on her tablet, e.g. "Good morning, {{ nameV || 'Granny' }}!"</p>
        </div>
        <div class="family-member">
          <h3>Granny C</h3>
          <label>Display name <input v-model="nameC" type="text" placeholder="Granny" maxlength="40" @change="saveFamily({ profile: 'c', displayName: nameC })" /></label>
          <p class="admin-hint">The greeting on her tablet, e.g. "Good morning, {{ nameC || 'Granny' }}!"</p>
        </div>
        <div class="family-member">
          <h3>Call Z</h3>
          <label>WhatsApp number <input v-model="whatsappNumber" type="tel" placeholder="15551234567" inputmode="tel" maxlength="20" @change="saveFamily({ whatsapp: whatsappNumber })" /></label>
          <p class="admin-hint">Both tablets dial this number when Granny taps Call Z.</p>
        </div>
        <p v-if="familyStatus" class="admin-status" role="status">{{ familyStatus }}</p>
      </section>
    </template>
    <p v-if="pairError" class="admin-error" role="alert">{{ pairError }}</p>
  </main>
</template>
