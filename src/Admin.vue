<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { ArrowLeft, ArrowRight, FolderOpen, Images, Mail, MapPin, Phone, Tablet, UsersRound, Video } from 'lucide-vue-next';
import { accessRequest } from './access';
import { pagePath, sitePath } from './paths';
import ComposeNote from './ComposeNote.vue';
import AdminDropdown from './AdminDropdown.vue';
import AdminMediaPicker from './AdminMediaPicker.vue';
import PlacePicker from './PlacePicker.vue';
import RecipientDropdown from './RecipientDropdown.vue';
import type { SavedPlace, TravelSettings } from './travels';
import { currentTravelPlace, shortPlaceLabel } from './travels';
import { departure } from './demo';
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
  recipients: { id: number; name: string }[];
  kind: 'photo' | 'video';
  has_thumb: number;
}
const photoTypes = ['image/jpeg', 'image/png', 'image/webp'];
const videoTypes = ['video/mp4', 'video/quicktime', 'video/webm'];
const maxPhotoMb = 12;
const maxVideoMb = 150;
const NEW_ALBUM = '__new__';
type AdminView = 'dashboard' | 'share' | 'note' | 'content' | 'manage' | 'albums' | 'family' | 'location';
function viewFromPath(path: string): AdminView {
  if (path.startsWith('/admin/share')) return 'share';
  if (path.startsWith('/admin/note')) return 'note';
  if (path.startsWith('/admin/content')) return 'content';
  if (path.startsWith('/admin/manage')) return 'manage';
  if (path.startsWith('/admin/albums')) return 'albums';
  if (path.startsWith('/admin/family')) return 'family';
  if (path.startsWith('/admin/location')) return 'location';
  if (path.startsWith('/admin/tablets')) return 'family';
  return 'dashboard';
}
const view = ref<AdminView>(viewFromPath(pagePath));
function navigate(to: AdminView) {
  view.value = to;
  const path = to === 'dashboard' ? '/admin' : `/admin/${to}`;
  history.pushState(null, '', sitePath(path));
}
function goBack() { navigate('dashboard'); }
const items = ref<Entry[]>([]);
interface Theme { id: number; name: string; primary_color: string; accent_color: string; background: string }
interface Member { id: number; name: string; display_name: string; phone_number: string; theme_id: number | null; theme_name?: string; primary_color?: string; sort_order: number }
interface FrameSettings { activate_after: number; time_per_photo: number; photo_source: string; transition: string }
const members = ref<Member[]>([]);
const themes = ref<Theme[]>([]);
const selectedMember = ref<number | null>(null);
const frameSettings = ref<FrameSettings | null>(null);
const frameSaving = ref(false);
type MemberTab = 'profile' | 'frame' | 'devices';
const memberTab = ref<MemberTab>('profile');
const addingMember = ref(false);
const newMemberName = ref('');
const addMemberError = ref('');
const addMemberDialog = ref<HTMLDialogElement>();
const pairDialog = ref<HTMLDialogElement>();

function showAddMember() {
  newMemberName.value = '';
  addMemberError.value = '';
  addMemberDialog.value?.showModal();
}
function closeAddMember() {
  addMemberDialog.value?.close();
}
const recipients = ref<number[]>([]);
const everyone = computed(() => members.value.length > 0 && recipients.value.length === members.value.length);
const memoryAudience = computed({
  get: () => everyone.value ? null : recipients.value,
  set: (selection: number[] | null) => { recipients.value = selection ?? members.value.map(member => member.id); },
});
const pairCode = ref('');
const pairProfile = ref('');
const pairError = ref('');
const pairing = ref(false);
interface PairedDevice { sessionHash: string; deviceName: string; deviceType: string; customLabel: string; paired: string }
interface MemberPairing { id: number; name: string; paired: boolean; devices: PairedDevice[] }
const paired = ref<MemberPairing[]>([]);
const unpairing = ref(false);
const familySaving = ref(false);
const familyStatus = ref('');
const asZ = ref(false);
const caption = ref('');
const albumChoice = ref('');
const savedAlbums = ref<string[]>([]);
const albumDialog = ref<HTMLDialogElement>();
const newAlbum = ref('');
const albumSaving = ref(false);
const albumError = ref('');
let albumTarget: Entry | 'share' | null = null;

function openAlbumDialog(target: Entry | 'share' | null = null) {
  albumTarget = target;
  newAlbum.value = '';
  albumError.value = '';
  albumDialog.value?.showModal();
}

async function createAlbum() {
  if (albumSaving.value || !newAlbum.value.trim()) return;
  albumSaving.value = true;
  albumError.value = '';
  try {
    const response = await fetch(sitePath('/api/admin/albums'), {
      method: 'POST', headers: { 'X-Bookers-Upload': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newAlbum.value.trim() }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not create the album.');
    const name: string = result.name ?? result;
    if (!savedAlbums.value.includes(name)) savedAlbums.value.unshift(name);
    if (albumTarget === 'share') albumChoice.value = name;
    else if (albumTarget) await changeAlbum(albumTarget, name);
    else {
      clearFilters();
      albumFilter.value = name;
      manageNote.value = `Album ready: ${name}`;
    }
    albumDialog.value?.close();
  } catch (failure) {
    albumError.value = failure instanceof Error ? failure.message : 'Could not create the album.';
  } finally {
    albumSaving.value = false;
  }
}
interface AlbumCard { id: number; name: string; count: number; cover_photo_id: string | null; cover_id: string | null; has_thumb: number }
const albumCards = ref<AlbumCard[]>([]);
const albumsLoading = ref(false);
const albumsError = ref('');
const albumsNote = ref('');
const coverDialog = ref<HTMLDialogElement>();
const coverAlbum = ref<AlbumCard>();
const coverChoice = ref('');
const coverSaving = ref(false);
const coverError = ref('');
const coverOptions = computed(() => {
  const albumName = coverAlbum.value?.name.trim().toLowerCase();
  return items.value.filter(item => item.album.trim().toLowerCase() === albumName &&
    (item.kind !== 'video' || item.has_thumb));
});

function openAlbumCover(album: AlbumCard) {
  coverAlbum.value = album;
  coverChoice.value = album.cover_photo_id ?? '';
  coverError.value = '';
  coverDialog.value?.showModal();
}

async function saveAlbumCover() {
  if (!coverAlbum.value || coverSaving.value) return;
  coverSaving.value = true;
  coverError.value = '';
  try {
    const response = await fetch(sitePath(`/api/admin/albums/${coverAlbum.value.id}`), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Bookers-Upload': '1' },
      body: JSON.stringify({ coverPhotoId: coverChoice.value || null }),
    });
    if (!response.ok) throw new Error((await response.json()).error || 'Could not save the album cover.');
    coverDialog.value?.close();
    await loadAlbumCards();
  } catch (failure) {
    coverError.value = failure instanceof Error ? failure.message : 'Could not save the album cover.';
  } finally {
    coverSaving.value = false;
  }
}

const renamingAlbumId = ref<number | null>(null);
const renamingAlbumName = ref('');
const renameValue = ref('');
const renameDialog = ref<HTMLDialogElement>();
const renameSaving = ref(false);
const renameError = ref('');
const deleteDialog = ref<HTMLDialogElement>();
const deletingAlbumId = ref<number | null>(null);
const deletingAlbumName = ref('');
const deleteWithPhotos = ref(false);
const deleteSaving = ref(false);

async function loadAlbumCards() {
  albumsLoading.value = true;
  albumsError.value = '';
  try {
    const response = await fetch(sitePath('/api/admin/albums?detail=covers'));
    if (!response.ok) throw new Error();
    albumCards.value = await response.json();
  } catch {
    albumsError.value = 'Could not load albums.';
  } finally {
    albumsLoading.value = false;
  }
}

function openRenameAlbum(album: AlbumCard) {
  renamingAlbumId.value = album.id;
  renamingAlbumName.value = album.name;
  renameValue.value = album.name;
  renameError.value = '';
  renameDialog.value?.showModal();
}

async function renameAlbum() {
  if (renameSaving.value || !renamingAlbumId.value || !renameValue.value.trim()) return;
  renameSaving.value = true;
  renameError.value = '';
  try {
    const response = await fetch(sitePath(`/api/admin/albums/${renamingAlbumId.value}`), {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: renameValue.value.trim() }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || 'Could not rename album.');
    }
    renameDialog.value?.close();
    albumsNote.value = `Renamed to "${renameValue.value.trim()}".`;
    await Promise.all([loadAlbumCards(), loadLibrary()]);
    savedAlbums.value = albumCards.value.map(a => a.name);
  } catch (failure) {
    renameError.value = failure instanceof Error ? failure.message : 'Could not rename album.';
  } finally {
    renameSaving.value = false;
  }
}

function openDeleteAlbum(album: AlbumCard) {
  deletingAlbumId.value = album.id;
  deletingAlbumName.value = album.name;
  deleteWithPhotos.value = false;
  deleteDialog.value?.showModal();
}

async function confirmDeleteAlbum() {
  if (deleteSaving.value || !deletingAlbumId.value) return;
  deleteSaving.value = true;
  try {
    const params = deleteWithPhotos.value ? '?deletePhotos=1' : '';
    const response = await fetch(sitePath(`/api/admin/albums/${deletingAlbumId.value}${params}`), { method: 'DELETE' });
    if (!response.ok) throw new Error();
    deleteDialog.value?.close();
    albumsNote.value = deleteWithPhotos.value
      ? `Deleted "${deletingAlbumName.value}" and all its photos.`
      : `Removed "${deletingAlbumName.value}" album. Photos moved to uncategorized.`;
    await Promise.all([loadAlbumCards(), loadLibrary()]);
    savedAlbums.value = albumCards.value.map(a => a.name);
  } catch {
    albumsNote.value = 'Could not delete the album. Try again.';
  } finally {
    deleteSaving.value = false;
  }
}

watch(view, activeView => {
  if (activeView === 'albums') void loadAlbumCards();
}, { immediate: true });

const place = ref('');
const uploadPlace = ref<SavedPlace | null>(null);
const uploadPlaceBusy = ref(false);
const currentPlaceBusy = ref(false);
const editPlaceBusy = ref(false);
const currentPlaceQuery = ref('');
const currentPlace = ref<SavedPlace | null>(null);
const currentPlaceStatus = ref('');
const currentPlaceSaving = ref(false);
const defaultPlace = ref<SavedPlace | null>(null);
const defaultLocationLabel = computed(() => currentTravelPlace(null, Date.now() < departure, defaultPlace.value).title);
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
    defaultPlace.value = settings.defaultPlace ?? null;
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

async function saveDefaultPlace() {
  if (currentPlaceSaving.value || currentPlaceBusy.value || !currentPlace.value) return;
  currentPlaceSaving.value = true;
  currentPlaceStatus.value = '';
  try {
    const result = await travelRequest<Pick<TravelSettings, 'defaultPlace'>>('/api/admin/travel/default', {
      placeId: currentPlace.value.id,
    });
    defaultPlace.value = result.defaultPlace ?? null;
    currentPlaceStatus.value = 'Default location updated.';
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
// Newest album first; the name keeps the spelling of its oldest photo.
const albumOptions = computed(() => {
  const names = new Map<string, string>();
  for (const item of items.value) {
    const name = item.album.trim();
    if (name) names.set(name.toLowerCase(), name);
  }
  for (const name of savedAlbums.value) {
    if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
  }
  return [...names.values()];
});
const albumItems = computed(() => albumOptions.value.map(name => ({ value: name, label: name })));
const newAlbumItem = { value: NEW_ALBUM, label: 'Add a new album…' };
const memoryAlbums = computed(() => [{ value: '', label: 'Select or create an album' }, ...albumItems.value, newAlbumItem]);
const managedAlbums = computed(() => [{ value: '', label: 'No album' }, ...albumItems.value, newAlbumItem]);
const filterAlbums = computed(() => [
  { value: '', label: 'All albums' }, { value: NO_ALBUM_FILTER, label: 'No album' }, ...albumItems.value,
]);
const filterKinds = [
  { value: '', label: 'Photos & videos' },
  { value: 'photo', label: 'Photos only' },
  { value: 'video', label: 'Videos only' },
];
const orientation = ref('landscape');
const status = ref('');
const error = ref('');
const libraryError = ref('');
const saving = ref(false);
const checkingPhoto = ref(false);
let fileSelection = 0;

async function makePairCode(member: { id: number; name: string }) {
  if (pairing.value) return;
  pairing.value = true;
  pairError.value = '';
  pairCode.value = '';
  try {
    const result = await accessRequest<{ code: string }>('pair-code', { memberId: String(member.id) });
    pairProfile.value = member.name;
    pairCode.value = result.code;
    pairDialog.value?.showModal();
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

async function unpairDevice(device: PairedDevice, memberName: string) {
  if (unpairing.value || !window.confirm(`Unpair ${device.deviceName || 'this device'} from ${memberName}?`)) return;
  unpairing.value = true;
  pairError.value = '';
  try {
    paired.value = await accessRequest<MemberPairing[]>('unpair', { sessionHash: device.sessionHash });
  } catch (failure) {
    pairError.value = failure instanceof Error ? failure.message : 'Could not unpair the device.';
  } finally {
    unpairing.value = false;
  }
}

async function unpairAll(member: { id: number; name: string }) {
  if (unpairing.value || !window.confirm(`Unpair all of ${member.name}'s devices?`)) return;
  unpairing.value = true;
  pairError.value = '';
  try {
    paired.value = await accessRequest<MemberPairing[]>('unpair', { memberId: String(member.id) });
  } catch (failure) {
    pairError.value = failure instanceof Error ? failure.message : 'Could not unpair devices.';
  } finally {
    unpairing.value = false;
  }
}

const renamingDevice = ref('');
async function renameDevice(device: PairedDevice, newLabel: string) {
  const label = newLabel.trim();
  if (label === (device.customLabel || '')) { renamingDevice.value = ''; return; }
  try {
    paired.value = await accessRequest<MemberPairing[]>('rename-device', { sessionHash: device.sessionHash, label });
    device.customLabel = label;
  } catch { /* keep old label */ }
  renamingDevice.value = '';
}

interface FamilyResponse { members: Member[]; themes?: Theme[] }

function applyFamily(data: FamilyResponse) {
  if (data.members) {
    members.value = data.members;
    if (!recipients.value.length) recipients.value = data.members.map(m => m.id);
  }
  if (data.themes) themes.value = data.themes;
}

function memberThemeColor(m: Member) {
  return m.primary_color || themes.value.find(t => t.id === m.theme_id)?.primary_color || '#ccd4e0';
}

const activeMember = computed(() => members.value.find(m => m.id === selectedMember.value));
const themeOptions = computed(() => [
  { value: '', label: 'No theme' },
  ...themes.value.map(theme => ({ value: String(theme.id), label: theme.name })),
]);
const framePhotoSourceOptions = [
  { value: 'all', label: 'All memories' },
  { value: 'special', label: 'Special Memories only' },
];
const frameTransitionOptions = [
  { value: 'crossfade', label: 'Crossfade' },
  { value: 'slide', label: 'Slide' },
  { value: 'none', label: 'None' },
];

const memberPairing = computed(() => paired.value.find(p => p.id === selectedMember.value));

async function openMember(id: number) {
  selectedMember.value = id;
  memberTab.value = 'profile';
  frameSettings.value = null;
  try {
    const response = await fetch(sitePath(`/api/admin/members/${id}/frame`));
    if (response.ok) frameSettings.value = await response.json();
  } catch { /* frame settings just won't show */ }
}

async function saveFrame() {
  if (!selectedMember.value || !frameSettings.value || frameSaving.value) return;
  frameSaving.value = true;
  try {
    const response = await fetch(sitePath(`/api/admin/members/${selectedMember.value}/frame`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(frameSettings.value),
    });
    if (response.ok) frameSettings.value = await response.json();
  } catch { /* silent */ }
  finally { frameSaving.value = false; }
}

async function addMember() {
  const name = newMemberName.value.trim();
  if (!name || addingMember.value) return;
  addingMember.value = true;
  addMemberError.value = '';
  try {
    const response = await fetch(sitePath('/api/admin/members'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || 'Could not add member.');
    }
    newMemberName.value = '';
    closeAddMember();
    await loadFamily();
  } catch (failure) {
    addMemberError.value = failure instanceof Error ? failure.message : 'Could not add member.';
  } finally {
    addingMember.value = false;
  }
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
function onPopState() {
  const base = import.meta.env.BASE_URL;
  const path = '/' + location.pathname.slice(base.length);
  view.value = viewFromPath(path);
}
watch(view, activeView => {
  if (activeView === 'location') void loadCurrentPlace();
}, { immediate: true });
onMounted(() => {
  void loadPairing();
  void loadFamily();
  document.addEventListener('visibilitychange', refreshOnReturn);
  window.addEventListener('popstate', onPopState);
});
onUnmounted(() => {
  window.clearInterval(pairingRefresh);
  document.removeEventListener('visibilitychange', refreshOnReturn);
  window.removeEventListener('popstate', onPopState);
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
  const what = targets.length === 1 ? `"${targets[0].caption}"` : `${targets.length} memories`;
  if (!window.confirm(`Delete ${what}? It will disappear from the tablets for good, and this can't be undone.`)) return;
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
function currentAlbum(item: Entry) {
  return albumOptions.value.find(name => name.toLowerCase() === item.album.trim().toLowerCase()) ?? '';
}

async function changeAlbum(item: Entry, choice: string) {
  if (choice === NEW_ALBUM) {
    openAlbumDialog(item);
    return;
  }
  const name = choice;
  if (name.toLowerCase() === item.album.trim().toLowerCase()) return;
  manageError.value = '';
  try {
    const response = await fetch(sitePath(`/api/admin/photos/${item.id}/album`), {
      method: 'POST', headers: { 'X-Bookers-Upload': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ album: name }),
    });
    if (!response.ok) throw new Error();
    item.album = name;
  } catch {
    manageError.value = 'Could not change the album. Try again.';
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
        const response = await fetch(sitePath(`/api/admin/photos/${item.id}`));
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
  const albums = fetch(sitePath('/api/admin/albums'))
    .then(response => response.ok ? response.json() as Promise<{ id: number; name: string }[]> : [])
    .then(list => { const names = list.map(a => a.name); savedAlbums.value = [...new Set([...savedAlbums.value, ...names])]; })
    .catch(() => { /* Existing memory albums remain available. */ });
  await Promise.all([loadLibrary(), albums]);
  void backfillThumbnails();
});

async function choosePhoto([file]: File[]) {
  const selection = ++fileSelection;
  selected.value = undefined;
  selectedThumb.value = undefined;
  error.value = '';
  checkingPhoto.value = false;
  if (!file) return;
  const video = videoTypes.includes(file.type);
  if (!video && !photoTypes.includes(file.type)) {
    error.value = 'Choose a JPEG, PNG, or WebP photo, or an MP4, MOV, or WebM video.';
    return;
  }
  const limit = video ? maxVideoMb : maxPhotoMb;
  if (file.size > limit * 1024 * 1024) {
    error.value = `Choose a ${video ? 'video' : 'photo'} under ${limit} MB.`;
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
  const audienceNames = recipients.value.map(id => members.value.find(m => m.id === id)?.name || '');
  const audience = everyone.value ? 'everyone' : audienceNames.join(' and ');
  try {
    let response: Response;
    if (isVideo.value) {
      const query = new URLSearchParams({
        caption: caption.value, album: albumChoice.value, location: place.value, placeId: uploadPlace.value?.id ?? '', orientation: orientation.value, sender,
      });
      recipients.value.forEach(id => query.append('recipient', String(id)));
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
      form.set('album', albumChoice.value);
      form.set('location', place.value);
      if (uploadPlace.value) form.set('placeId', uploadPlace.value.id);
      recipients.value.forEach(id => form.append('recipient', String(id)));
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
    place.value = '';
    uploadPlace.value = null;
    asZ.value = false;
    view.value = 'dashboard';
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
  <main class="bookers-admin" :class="{ 'admin-library': view === 'manage' || view === 'albums' }">
    <header class="admin-header">
      <button class="admin-brand" type="button" @click="navigate('dashboard')">bookers.</button>
      <button class="admin-sign-out" type="button" @click="signOut">Sign out</button>
    </header>

    <!-- Dashboard -->
    <template v-if="view === 'dashboard'">
      <h1>Hey, {{ account }}!</h1>
      <p class="admin-subtitle">Family administration</p>
      <p v-if="status" class="admin-status" role="status">{{ status }}</p>
      <div class="dash-cards">
        <button class="dash-card dash-card-primary" type="button" @click="navigate('share')">
          <Images class="dash-icon" aria-hidden="true" />
          <strong>Share a Memory</strong>
          <small>Add photos and videos.</small>
        </button>
        <button class="dash-card dash-card-secondary" type="button" @click="navigate('note')">
          <Mail class="dash-icon" aria-hidden="true" />
          <strong>Send a Special Message</strong>
          <small>A little something, just for them.</small>
        </button>
        <button class="dash-card dash-card-content" type="button" @click="navigate('content')">
          <FolderOpen class="dash-icon" aria-hidden="true" />
          <strong>Manage Device Content</strong>
          <small>Organize memories and albums, or update your family location.</small>
        </button>
        <button class="dash-card dash-card-family" type="button" @click="navigate('family')">
          <UsersRound class="dash-icon" aria-hidden="true" />
          <strong>Family Profiles</strong>
          <small>Manage family members.</small>
        </button>
      </div>
    </template>

    <template v-else-if="view === 'content'">
      <button class="admin-back" type="button" @click="goBack"><ArrowLeft /> Back</button>
      <h1>Manage Device Content</h1>
      <div class="family-cards content-cards">
        <button class="family-card" type="button" @click="navigate('manage')">
          <span class="family-dot content-card-icon"><Images aria-hidden="true" /></span>
          <span class="family-card-info">
            <strong>Manage memories</strong>
            <small>Find and edit shared photos and videos.</small>
          </span>
          <ArrowRight class="family-chevron" aria-hidden="true" />
        </button>
        <button class="family-card" type="button" @click="navigate('albums')">
          <span class="family-dot content-card-icon"><FolderOpen aria-hidden="true" /></span>
          <span class="family-card-info">
            <strong>Manage albums</strong>
            <small>Create and organize albums.</small>
          </span>
          <ArrowRight class="family-chevron" aria-hidden="true" />
        </button>
        <button class="family-card" type="button" @click="navigate('location')">
          <span class="family-dot content-card-icon"><MapPin aria-hidden="true" /></span>
          <span class="family-card-info">
            <strong>Update location</strong>
            <small>Set where the family appears on the travel map.</small>
          </span>
          <ArrowRight class="family-chevron" aria-hidden="true" />
        </button>
      </div>
    </template>

    <!-- Share a memory -->
    <template v-else-if="view === 'share'">
      <button class="admin-back" type="button" @click="goBack"><ArrowLeft /> Back</button>
      <h1>Share a memory</h1>
      <p class="admin-subtitle">Signed in as {{ account }}</p>
      <form class="share-form" @submit.prevent="publish">
        <RecipientDropdown v-model="memoryAudience" :members="members" multiple :disabled="saving" />
        <AdminMediaPicker :preview="photoPreview" :video="isVideo"
          :title="checkingPhoto ? 'Checking…' : selected?.name"
          :hint="selected ? 'Tap to choose a different one' : 'Photos up to 12 MB · Videos up to 150 MB'"
          :accept="[...photoTypes, ...videoTypes].join(',')" :disabled="saving" @select="choosePhoto" />
        <label><strong>Caption</strong> <span class="admin-subtle">(optional)</span>
          <textarea v-model="caption" maxlength="240" rows="2" placeholder="Add a little context…" :disabled="saving" />
        </label>
        <AdminDropdown :model-value="albumChoice" label="Album (optional)" show-label
          :options="memoryAlbums" :disabled="saving"
          @update:model-value="value => value === NEW_ALBUM ? openAlbumDialog('share') : albumChoice = value" />
        <PlacePicker v-model:query="place" v-model:place="uploadPlace" v-model:busy="uploadPlaceBusy" :disabled="saving" />
        <p>Posting as <strong>{{ account }}</strong></p>
        <label class="as-z"><input v-model="asZ" type="checkbox" :disabled="saving" /> Send as Z instead</label>
        <p v-if="error" class="admin-error" role="alert">{{ error }}</p>
        <button class="admin-primary" :disabled="saving || checkingPhoto || uploadPlaceBusy">
          {{ saving ? isVideo ? 'Uploading video…' : 'Sharing…' : 'Share memory' }}
        </button>
      </form>
    </template>

    <!-- Special delivery -->
    <template v-else-if="view === 'note'">
      <button class="admin-back" type="button" @click="goBack"><ArrowLeft /> Back</button>
      <h1>Send a special delivery</h1>
      <p class="admin-subtitle">A little something, just for them.</p>
      <ComposeNote />
    </template>

    <!-- Manage memories -->
    <template v-else-if="view === 'manage'">
      <button class="admin-back" type="button" @click="navigate('content')"><ArrowLeft /> Back</button>
      <div class="library-heading">
        <div>
          <h1>Manage memories</h1>
          <p class="admin-subtitle">Search, organize and delete shared photos and videos.</p>
        </div>
        <button class="admin-secondary" type="button" @click="navigate('share')">Add memory</button>
      </div>
      <p v-if="manageNote" class="admin-status" role="status">{{ manageNote }}</p>
      <section class="published">
        <p v-if="libraryError" class="admin-error" role="alert">{{ libraryError }}</p>
        <p v-else-if="!items.length && !savedAlbums.length" class="admin-subtle">Your shared photos and videos will appear here.</p>
        <template v-else>
          <div class="library-tools">
            <input v-model="search" type="search" aria-label="Search memories" placeholder="Search captions, albums, places…" />
            <div class="library-filters">
              <AdminDropdown v-model="albumFilter" label="Filter by album" :options="filterAlbums" />
              <AdminDropdown v-model="kindFilter" label="Filter by type" :options="filterKinds" />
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
          <p v-if="manageError" class="admin-error" role="alert">{{ manageError }}</p>
          <p v-if="!filtered.length" class="admin-subtle">
            No memories match that search. <button type="button" class="text-button" @click="clearFilters">Clear search</button>
          </p>
          <ul v-else class="memory-list">
            <li v-for="item in visible" :key="item.id" :class="{ chosen: selection.includes(item.id) }">
              <input v-if="managing" type="checkbox" class="pick" :aria-label="`Select ${item.caption}`"
                :checked="selection.includes(item.id)" @change="toggleSelected(item.id)" />
              <img v-if="item.has_thumb || item.kind === 'photo'" class="memory-preview" alt="" loading="lazy"
                :src="sitePath(item.has_thumb ? `/api/admin/photos/${item.id}/thumb` : `/api/admin/photos/${item.id}`)" />
              <span v-else class="video-tile"><Video /></span>
              <div class="memory-details">
                <strong>{{ item.caption }}</strong>
                <p>{{ item.kind === 'video' ? 'Video · ' : '' }}{{ item.sender }} · {{ item.recipients.length === members.length ? 'Everyone' : item.recipients.map(r => r.name).join(', ') }}</p>
                <div class="album-picker">
                  <span>Album</span>
                  <AdminDropdown :label="`Album for ${item.caption}`" :model-value="currentAlbum(item)"
                    :options="managedAlbums" @update:model-value="changeAlbum(item, $event)" />
                </div>
                <div v-if="!managing" class="memory-actions">
                  <button v-if="editingLocation !== item.id" type="button" class="text-button"
                    :aria-label="`Edit location for ${item.caption}`" @click="editPlace(item)">
                    {{ item.location ? 'Edit location' : 'Add location' }}
                  </button>
                  <button type="button" class="text-button danger" :disabled="deleting" :aria-label="`Delete ${item.caption}`"
                    @click="deleteMemories([item])">Delete</button>
                </div>
                <div v-if="!managing && editingLocation === item.id" class="memory-place-edit">
                  <PlacePicker v-model:query="editLocationQuery" v-model:place="editLocationPlace" v-model:busy="editPlaceBusy"
                    :disabled="editLocationSaving" label="Memory location" />
                  <button type="button" :disabled="editLocationSaving || editPlaceBusy" @click="saveMemoryPlace(item)">Save location</button>
                  <button type="button" :disabled="editLocationSaving" @click="editingLocation = undefined">Cancel</button>
                  <p v-if="editLocationError" class="admin-error" role="alert">{{ editLocationError }}</p>
                </div>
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
    </template>

    <!-- Manage albums -->
    <template v-else-if="view === 'albums'">
      <button class="admin-back" type="button" @click="navigate('content')"><ArrowLeft /> Back</button>
      <div class="library-heading">
        <div>
          <h1>Manage albums</h1>
          <p class="admin-subtitle">Create, rename and organize your albums.</p>
        </div>
        <button class="admin-secondary" type="button" @click="openAlbumDialog()">New album</button>
      </div>
      <p v-if="albumsNote" class="admin-status" role="status">{{ albumsNote }}</p>
      <p v-if="albumsError" class="admin-error" role="alert">{{ albumsError }}</p>
      <p v-if="!albumCards.length && !albumsLoading && !albumsError" class="admin-subtle">No albums yet. Create one above or add an album when sharing a memory.</p>
      <p v-if="albumsLoading" class="admin-subtle" role="status">Loading albums…</p>
      <div v-else-if="albumCards.length" class="admin-album-list">
        <div v-for="album in albumCards" :key="album.id" class="album-card">
          <div class="album-cover">
            <img v-if="album.cover_id && album.has_thumb" :src="sitePath(`/api/admin/photos/${album.cover_id}/thumb`)" alt="" loading="lazy" />
            <img v-else-if="album.cover_id" :src="sitePath(`/api/admin/photos/${album.cover_id}`)" alt="" loading="lazy" />
            <span v-else class="album-cover-empty"><Images /></span>
          </div>
          <div class="album-card-info">
            <strong>{{ album.name }}</strong>
            <small>{{ album.count }} {{ album.count === 1 ? 'memory' : 'memories' }}</small>
          </div>
          <div class="album-card-actions">
            <button type="button" class="text-button" :disabled="!album.cover_id" @click="openAlbumCover(album)">Choose cover</button>
            <button type="button" class="text-button" @click="openRenameAlbum(album)">Rename</button>
            <button type="button" class="text-button danger" @click="openDeleteAlbum(album)">Delete</button>
          </div>
        </div>
      </div>
    </template>

    <!-- Family profiles -->
    <template v-else-if="view === 'family'">
      <button class="admin-back" type="button" @click="selectedMember ? (selectedMember = null) : goBack()"><ArrowLeft /> Back</button>
      <template v-if="!selectedMember">
        <h1>Family profiles</h1>
        <p class="admin-subtitle">Manage family and tablet settings</p>
        <div class="family-cards">
          <button v-for="m in members" :key="m.id" type="button" class="family-card" @click="openMember(m.id)">
            <span class="family-dot" :style="{ background: memberThemeColor(m) }"></span>
            <span class="family-card-info">
              <strong>{{ m.name }}</strong>
              <small>{{ m.theme_name || themes.find(t => t.id === m.theme_id)?.name || 'No theme' }}</small>
            </span>
            <ArrowRight class="family-chevron" />
          </button>
        </div>
        <button class="admin-secondary family-add-btn" type="button" @click="showAddMember">New Member</button>
      </template>

      <template v-else-if="activeMember">
        <h1>{{ activeMember.name }}</h1>

        <nav class="member-tabs" role="tablist">
          <button role="tab" :aria-selected="memberTab === 'profile'" :class="{ active: memberTab === 'profile' }" type="button" @click="memberTab = 'profile'">Profile</button>
          <button role="tab" :aria-selected="memberTab === 'frame'" :class="{ active: memberTab === 'frame' }" type="button" @click="memberTab = 'frame'">Photo Frame</button>
          <button role="tab" :aria-selected="memberTab === 'devices'" :class="{ active: memberTab === 'devices' }" type="button" @click="memberTab = 'devices'">Devices</button>
        </nav>

        <section v-if="memberTab === 'profile'" class="admin-section" role="tabpanel">
          <label>Display name <input :value="activeMember.display_name" type="text" :placeholder="activeMember.name" maxlength="40" @change="(e: Event) => { activeMember!.display_name = (e.target as HTMLInputElement).value; saveFamily({ memberId: String(activeMember!.id), displayName: activeMember!.display_name }); }" /></label>
          <p class="admin-hint">Name used in the tablet greeting.</p>
          <label>WhatsApp number <input :value="activeMember.phone_number" type="tel" placeholder="+15551234567" inputmode="tel" maxlength="20" @change="(e: Event) => { activeMember!.phone_number = (e.target as HTMLInputElement).value; saveFamily({ memberId: String(activeMember!.id), phoneNumber: activeMember!.phone_number }); }" /></label>
          <p class="admin-hint">Photos sent to {{ activeMember.name }}'s phone via Send to Phone.</p>
          <AdminDropdown label="Theme" show-label :options="themeOptions"
            :model-value="String(activeMember.theme_id ?? '')" :disabled="familySaving"
            @update:model-value="themeId => saveFamily({ memberId: String(activeMember!.id), themeId })" />
        </section>

        <section v-else-if="memberTab === 'frame' && frameSettings" class="admin-section" role="tabpanel">
          <label>Activate after (seconds) <input v-model.number="frameSettings.activate_after" type="number" min="30" max="3600" step="30" @change="saveFrame" /></label>
          <label>Time per photo (seconds) <input v-model.number="frameSettings.time_per_photo" type="number" min="3" max="60" step="1" @change="saveFrame" /></label>
          <AdminDropdown v-model="frameSettings.photo_source" label="Photo source" show-label
            :options="framePhotoSourceOptions" :disabled="frameSaving" @update:model-value="saveFrame" />
          <AdminDropdown v-model="frameSettings.transition" label="Transition" show-label
            :options="frameTransitionOptions" :disabled="frameSaving" @update:model-value="saveFrame" />
        </section>

        <section v-else-if="memberTab === 'devices'" class="admin-section" role="tabpanel">
          <a class="tablet-preview-link" :href="sitePath(`/?memberId=${activeMember.id}`)" target="_blank" rel="noopener">
            <Tablet /><span>Preview {{ activeMember.name }}'s Device</span><ArrowRight />
          </a>
          <template v-if="memberPairing">
            <div v-if="memberPairing.devices.length" class="device-list">
              <h3>Paired devices</h3>
              <div v-for="d in memberPairing.devices" :key="d.sessionHash" class="device-row">
                <div class="device-info">
                  <template v-if="renamingDevice === d.sessionHash">
                    <input class="device-label-input" type="text" maxlength="60" :value="d.customLabel || ''" placeholder="e.g. Kitchen tablet" @keydown.enter="($event.target as HTMLInputElement).blur()" @keydown.escape="renamingDevice = ''" @blur="renameDevice(d, ($event.target as HTMLInputElement).value)" ref="deviceLabelInput" />
                  </template>
                  <template v-else>
                    <strong class="device-name-row">
                      <span>{{ d.customLabel || d.deviceName || 'Unknown device' }}</span>
                      <button type="button" class="device-rename-btn" title="Rename" @click="renamingDevice = d.sessionHash">&#9998;</button>
                    </strong>
                    <small v-if="d.customLabel && d.deviceName" class="device-auto-name">{{ d.deviceName }}</small>
                  </template>
                  <small v-if="d.paired">Paired {{ new Date(d.paired).toLocaleDateString() }}</small>
                </div>
                <button type="button" class="device-unpair" :disabled="unpairing" @click="unpairDevice(d, activeMember.name)">Unpair</button>
              </div>
              <div class="device-actions">
                <button type="button" class="admin-primary tablet-pair-btn" :disabled="pairing" @click="makePairCode(memberPairing)">
                  Pair another device
                </button>
                <button v-if="memberPairing.devices.length > 1" type="button" class="admin-secondary tablet-pair-btn" :disabled="unpairing" @click="unpairAll(memberPairing)">
                  Unpair all
                </button>
              </div>
            </div>
            <button v-else type="button" class="admin-primary tablet-pair-btn" :disabled="pairing" @click="makePairCode(memberPairing)">
              Pair a device
            </button>
          </template>
          <p v-if="pairError" class="admin-error" role="alert">{{ pairError }}</p>
        </section>

        <p v-if="familyStatus" class="admin-status" role="status">{{ familyStatus }}</p>
      </template>
    </template>

    <!-- Update location -->
    <template v-else-if="view === 'location'">
      <button class="admin-back" type="button" @click="navigate('content')"><ArrowLeft /> Back</button>
      <h1>Update location</h1>
      <p class="admin-subtitle">Set the family's current location for the travel map.</p>
      <div class="family-location-box">
        <PlacePicker v-model:query="currentPlaceQuery" v-model:place="currentPlace" v-model:busy="currentPlaceBusy"
          :disabled="currentPlaceSaving" :empty-label="defaultLocationLabel" require-place label="Current city or region" />
        <div class="place-actions">
          <button type="button" :disabled="currentPlaceSaving || currentPlaceBusy || !currentPlace" @click="saveCurrentPlace()">Update location</button>
          <button type="button" :disabled="currentPlaceSaving || currentPlaceBusy" @click="saveCurrentPlace(true)">Clear</button>
          <button type="button" :disabled="currentPlaceSaving || currentPlaceBusy || !currentPlace" @click="saveDefaultPlace">Set default</button>
        </div>
        <p v-if="defaultPlace" class="admin-subtle">Default location · {{ shortPlaceLabel(defaultPlace) }}</p>
        <p v-if="currentPlaceStatus" role="status">{{ currentPlaceStatus }}</p>
      </div>
    </template>


    <dialog ref="albumDialog" class="admin-dialog" aria-labelledby="new-album-title"
      @cancel="albumSaving && $event.preventDefault()">
      <form class="dialog-body" @submit.prevent="createAlbum">
        <h2 id="new-album-title">New album</h2>
        <label>Album name
          <input v-model="newAlbum" required maxlength="100" :disabled="albumSaving" autofocus />
        </label>
        <p v-if="albumError" class="admin-error" role="alert">{{ albumError }}</p>
        <div class="dialog-actions">
          <button class="admin-secondary" type="button" :disabled="albumSaving" @click="albumDialog?.close()">Cancel</button>
          <button class="admin-primary" type="submit" :disabled="albumSaving || !newAlbum.trim()">
            {{ albumSaving ? 'Creating…' : 'Create album' }}
          </button>
        </div>
      </form>
    </dialog>

    <!-- Add family member dialog -->
    <dialog ref="addMemberDialog" class="admin-dialog" @click.self="closeAddMember">
      <form method="dialog" class="dialog-body" @submit.prevent="addMember">
        <h2>Add New Member</h2>
        <label>Name <input v-model="newMemberName" type="text" placeholder="e.g. Grandpa Joe" maxlength="40" :disabled="addingMember" autofocus /></label>
        <p v-if="addMemberError" class="admin-error" role="alert">{{ addMemberError }}</p>
        <div class="dialog-actions">
          <button type="button" class="admin-secondary" @click="closeAddMember">Cancel</button>
          <button type="submit" class="admin-primary" :disabled="addingMember || !newMemberName.trim()">{{ addingMember ? 'Adding…' : 'Add' }}</button>
        </div>
      </form>
    </dialog>

    <!-- Pair code dialog -->
    <dialog ref="pairDialog" class="admin-dialog" @click.self="pairDialog?.close()">
      <div class="dialog-body pair-code-dialog">
        <h2>{{ pairProfile }}'s pairing code</h2>
        <code class="pair-code-value">{{ pairCode }}</code>
        <p>Enter this on the tablet within 15 minutes.</p>
        <button type="button" class="admin-primary" @click="pairDialog?.close()">Done</button>
      </div>
    </dialog>

    <dialog ref="coverDialog" class="admin-dialog" @cancel="coverSaving && $event.preventDefault()">
      <form class="dialog-body" @submit.prevent="saveAlbumCover">
        <h2>Choose a cover for {{ coverAlbum?.name }}</h2>
        <button type="button" class="admin-secondary" :aria-pressed="!coverChoice"
          :disabled="coverSaving" @click="coverChoice = ''">Use automatic cover</button>
        <div class="album-cover-options">
          <button v-for="item in coverOptions" :key="item.id" type="button" :aria-pressed="coverChoice === item.id"
            :disabled="coverSaving" @click="coverChoice = item.id">
            <img :src="sitePath(`/api/admin/photos/${item.id}${item.has_thumb ? '/thumb' : ''}`)" alt="" loading="lazy" />
            <span>{{ item.caption }}</span>
          </button>
        </div>
        <p v-if="coverError" class="admin-error" role="alert">{{ coverError }}</p>
        <div class="dialog-actions">
          <button type="button" class="admin-secondary" :disabled="coverSaving" @click="coverDialog?.close()">Cancel</button>
          <button type="submit" class="admin-primary" :disabled="coverSaving">{{ coverSaving ? 'Saving…' : 'Save cover' }}</button>
        </div>
      </form>
    </dialog>

    <!-- Rename album dialog -->
    <dialog ref="renameDialog" class="admin-dialog" @cancel="renameSaving && $event.preventDefault()">
      <form class="dialog-body" @submit.prevent="renameAlbum">
        <h2>Rename album</h2>
        <label>Album name
          <input v-model="renameValue" required maxlength="100" :disabled="renameSaving" autofocus />
        </label>
        <p v-if="renameError" class="admin-error" role="alert">{{ renameError }}</p>
        <div class="dialog-actions">
          <button class="admin-secondary" type="button" :disabled="renameSaving" @click="renameDialog?.close()">Cancel</button>
          <button class="admin-primary" type="submit" :disabled="renameSaving || !renameValue.trim()">
            {{ renameSaving ? 'Renaming…' : 'Rename' }}
          </button>
        </div>
      </form>
    </dialog>

    <!-- Delete album dialog -->
    <dialog ref="deleteDialog" class="admin-dialog" @click.self="!deleteSaving && deleteDialog?.close()">
      <div class="dialog-body">
        <h2>Delete "{{ deletingAlbumName }}"?</h2>
        <label class="delete-option">
          <input v-model="deleteWithPhotos" type="checkbox" :disabled="deleteSaving" />
          Also delete all photos and videos in this album
        </label>
        <p class="admin-hint">{{ deleteWithPhotos ? 'All memories in this album will be permanently deleted.' : 'Photos and videos will be moved to uncategorized.' }}</p>
        <div class="dialog-actions">
          <button class="admin-secondary" type="button" :disabled="deleteSaving" @click="deleteDialog?.close()">Cancel</button>
          <button class="admin-primary danger" type="button" :disabled="deleteSaving" @click="confirmDeleteAlbum">
            {{ deleteSaving ? 'Deleting…' : 'Delete album' }}
          </button>
        </div>
      </div>
    </dialog>
  </main>
</template>
