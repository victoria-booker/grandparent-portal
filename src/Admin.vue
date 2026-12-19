<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { ArrowLeft, ArrowRight, Check, FolderOpen, Heart, Images, Mail, MapPin, MessageCircle, Pencil, Phone, Send, Tablet, Trash2, UserRound, UsersRound, Video, X } from 'lucide-vue-next';
import { accessRequest } from './access';
import { pagePath, sitePath } from './paths';
import ComposeNote from './ComposeNote.vue';
import AdminDatePicker from './AdminDatePicker.vue';
import AdminDropdown from './AdminDropdown.vue';
import AdminMediaPicker from './AdminMediaPicker.vue';
import PlacePicker from './PlacePicker.vue';
import RecipientDropdown from './RecipientDropdown.vue';
import type { SavedPlace, TravelSettings } from './travels';
import { currentTravelPlace, shortPlaceLabel } from './travels';
import { photo, texas } from './demo';
import { travelRequest } from './travelApi';
import { drawThumb, videoPoster } from './videoPoster';
import { useAdminSuccess } from './useAdminSuccess';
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
  commentCount?: number;
}
const photoTypes = ['image/jpeg', 'image/png', 'image/webp'];
const videoTypes = ['video/mp4', 'video/quicktime', 'video/webm'];
const maxPhotoMb = 12;
const maxVideoMb = 150;
const NEW_ALBUM = '__new__';
type AdminView = 'dashboard' | 'share' | 'note' | 'content' | 'manage' | 'albums' | 'family' | 'location' | 'profile-photo';
function viewFromPath(path: string): AdminView {
  if (path.startsWith('/admin/share')) return 'share';
  if (path.startsWith('/admin/note')) return 'note';
  if (path.startsWith('/admin/content')) return 'content';
  if (path.startsWith('/admin/manage')) return 'manage';
  if (path.startsWith('/admin/albums')) return 'albums';
  if (path.startsWith('/admin/family')) return 'family';
  if (path.startsWith('/admin/location')) return 'location';
  if (path.startsWith('/admin/profile-photo')) return 'profile-photo';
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
const frameError = ref('');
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
const { message: familyStatus, show: showFamilyStatus, clear: clearFamilyStatus } = useAdminSuccess();
const familyError = ref('');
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
    const result = await response.json().catch(() => null);
    if (!response.ok || !result?.name) throw new Error(result?.error || 'Could not create the album.');
    const { id, name } = result as { id: number; name: string };
    if (!savedAlbums.value.includes(name)) savedAlbums.value.unshift(name);
    if (albumTarget === 'share') albumChoice.value = name;
    else if (albumTarget) await changeAlbum(albumTarget, name);
    else if (view.value === 'albums') {
      showAlbumsNote(`Album ready: ${name}`);
      await loadAlbumCards(id);
    } else {
      clearFilters();
      albumFilter.value = name;
      showManageNote(`Album ready: ${name}`);
    }
    albumDialog.value?.close();
  } catch (failure) {
    albumError.value = failure instanceof Error ? failure.message : 'Could not create the album.';
  } finally {
    albumSaving.value = false;
  }
}
interface AlbumCard { id: number; name: string; count: number; cover_photo_id: string | null; cover_id: string | null; has_thumb: number; uploaded_cover_version: string | null; cover_x: number; cover_y: number }
const albumCards = ref<AlbumCard[]>([]);
const albumsLoading = ref(false);
const albumsError = ref('');
const { message: albumsNote, show: showAlbumsNote, clear: clearAlbumsNote } = useAdminSuccess();
const coverDialog = ref<HTMLDialogElement>();
const coverAlbum = ref<AlbumCard>();
const coverChoice = ref('');
const coverX = ref(50);
const coverY = ref(50);
const coverPosition = computed(() => `${coverX.value}% ${coverY.value}%`);
const coverMode = ref<'choose' | 'upload'>('choose');
const uploadedCoverChoice = 'uploaded';
const coverUpload = ref<File>();
const coverUploadPreview = ref('');
const selectedCoverUpload = computed(() => coverChoice.value === uploadedCoverChoice);
const coverSaving = ref(false);
const coverError = ref('');
const coverOptions = computed(() => {
  const albumName = coverAlbum.value?.name.trim().toLowerCase();
  return items.value.filter(item => item.album.trim().toLowerCase() === albumName &&
    (item.kind !== 'video' || item.has_thumb));
});

const coverPreview = computed(() => coverChoice.value
  ? coverOptions.value.find(item => item.id === coverChoice.value)
  : coverOptions.value[0]);

function itemImageUrl(item: Entry) {
  if (item.id.startsWith('mailbox:')) return sitePath(`/api/mailbox/attachments/${item.id.slice(8)}`);
  return sitePath(`/api/admin/photos/${item.id}${item.has_thumb ? '/thumb' : ''}`);
}
function coverImage(item: Entry) {
  return itemImageUrl(item);
}

function uploadedCoverImage(album: AlbumCard) {
  return sitePath(`/api/admin/albums/${album.id}/cover?v=${album.uploaded_cover_version}`);
}

function clearCoverUpload() {
  if (coverUploadPreview.value) URL.revokeObjectURL(coverUploadPreview.value);
  coverUploadPreview.value = '';
  coverUpload.value = undefined;
}

function centerCover() {
  coverX.value = 50;
  coverY.value = 50;
}

function selectCover(id: string) {
  if (coverChoice.value !== id) centerCover();
  coverChoice.value = id;
}

const coverPreviewSource = computed(() => {
  if (selectedCoverUpload.value && coverAlbum.value) {
    return coverUploadPreview.value || uploadedCoverImage(coverAlbum.value);
  }
  return coverPreview.value ? coverImage(coverPreview.value) : '';
});
const coverPreviewCaption = computed(() => selectedCoverUpload.value
  ? coverUpload.value?.name || 'Uploaded cover'
  : coverPreview.value?.caption);

const coverDragging = ref(false);
let coverDrag: {
  pointer: number; startX: number; startY: number;
  positionX: number; positionY: number; overflowX: number; overflowY: number;
} | undefined;

function coverOverflow(image: HTMLImageElement) {
  if (!image.naturalWidth || !image.naturalHeight) return { x: 0, y: 0 };
  const scale = Math.max(image.clientWidth / image.naturalWidth, image.clientHeight / image.naturalHeight);
  return {
    x: Math.max(0, image.naturalWidth * scale - image.clientWidth),
    y: Math.max(0, image.naturalHeight * scale - image.clientHeight),
  };
}

function startCoverDrag(event: PointerEvent) {
  if (coverSaving.value || !event.isPrimary || event.button !== 0) return;
  const image = event.currentTarget as HTMLImageElement;
  const overflow = coverOverflow(image);
  if (overflow.x < 1 && overflow.y < 1) return;
  image.focus({ preventScroll: true });
  image.setPointerCapture(event.pointerId);
  coverDrag = {
    pointer: event.pointerId, startX: event.clientX, startY: event.clientY,
    positionX: coverX.value, positionY: coverY.value, overflowX: overflow.x, overflowY: overflow.y,
  };
  coverDragging.value = true;
}

function positionCover(x: number, y: number) {
  const nextX = Math.round(Math.min(100, Math.max(0, x)));
  const nextY = Math.round(Math.min(100, Math.max(0, y)));
  if (nextX === coverX.value && nextY === coverY.value) return;
  if (!coverChoice.value && coverPreview.value) coverChoice.value = coverPreview.value.id;
  coverX.value = nextX;
  coverY.value = nextY;
}

function moveCoverDrag(event: PointerEvent) {
  if (!coverDrag || coverDrag.pointer !== event.pointerId || coverSaving.value) return;
  const { startX, startY, positionX, positionY, overflowX, overflowY } = coverDrag;
  positionCover(
    positionX - (overflowX >= 1 ? (event.clientX - startX) * 100 / overflowX : 0),
    positionY - (overflowY >= 1 ? (event.clientY - startY) * 100 / overflowY : 0),
  );
}

function stopCoverDrag() {
  coverDrag = undefined;
  coverDragging.value = false;
}

function moveCoverWithKey(event: KeyboardEvent) {
  if (coverSaving.value) return;
  const directions: Record<string, [number, number]> = {
    ArrowLeft: [5, 0], ArrowRight: [-5, 0], ArrowUp: [0, 5], ArrowDown: [0, -5],
  };
  const direction = directions[event.key];
  if (!direction) return;
  event.preventDefault();
  const overflow = coverOverflow(event.currentTarget as HTMLImageElement);
  positionCover(coverX.value + (overflow.x >= 1 ? direction[0] : 0),
    coverY.value + (overflow.y >= 1 ? direction[1] : 0));
}

function chooseCoverUpload([file]: File[]) {
  if (!file) return;
  coverError.value = '';
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ||
      file.size === 0 || file.size > 12 * 1024 * 1024) {
    coverError.value = 'Choose a JPEG, PNG, or WebP image up to 12 MB.';
    return;
  }
  clearCoverUpload();
  coverUpload.value = file;
  coverUploadPreview.value = URL.createObjectURL(file);
  coverChoice.value = uploadedCoverChoice;
  centerCover();
}

onUnmounted(clearCoverUpload);

function openAlbumCover(album: AlbumCard) {
  coverAlbum.value = album;
  clearCoverUpload();
  coverChoice.value = album.uploaded_cover_version ? uploadedCoverChoice : album.cover_photo_id ?? '';
  coverX.value = album.cover_x ?? 50;
  coverY.value = album.cover_y ?? 50;
  coverMode.value = album.uploaded_cover_version || !coverOptions.value.length ? 'upload' : 'choose';
  coverError.value = '';
  coverDialog.value?.showModal();
}

function resetAlbumCover() {
  clearCoverUpload();
  coverChoice.value = '';
  centerCover();
  coverError.value = '';
}

async function saveAlbumCover() {
  if (!coverAlbum.value || coverSaving.value) return;
  coverSaving.value = true;
  coverError.value = '';
  try {
    const path = `/api/admin/albums/${coverAlbum.value.id}`;
    const file = selectedCoverUpload.value ? coverUpload.value : undefined;
    const position = { x: coverX.value, y: coverY.value };
    const settings = selectedCoverUpload.value
      ? { coverPosition: position }
      : { coverPhotoId: coverChoice.value || null, coverPosition: position };
    const response = await fetch(sitePath(file ? `${path}/cover?x=${position.x}&y=${position.y}` : path), {
      method: 'POST',
      headers: { 'Content-Type': file?.type ?? 'application/json', 'X-Bookers-Upload': '1' },
      body: file ?? JSON.stringify(settings),
    });
    if (!response.headers.get('content-type')?.includes('application/json')) {
      throw new Error('The server returned an unexpected response. Refresh the portal and try again.');
    }
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) throw new Error(result?.error || 'Could not save the album cover.');
    coverDialog.value?.close();
    await loadAlbumCards();
  } catch (failure) {
    coverError.value = failure instanceof Error ? failure.message : 'Could not save the album cover.';
  } finally {
    coverSaving.value = false;
  }
}

const renamingAlbumId = ref<number | null>(null);
const renameValue = ref('');
const renameInput = ref<HTMLInputElement>();
const renameSaving = ref(false);
const renameError = ref('');
const deleteDialog = ref<HTMLDialogElement>();
const deletingAlbumId = ref<number | null>(null);
const deletingAlbumName = ref('');
const keepAlbumPhotos = ref(true);
const deleteSaving = ref(false);

async function loadAlbumCards(firstAlbumId?: number) {
  albumsLoading.value = true;
  albumsError.value = '';
  try {
    const response = await fetch(sitePath('/api/admin/albums?detail=covers'));
    if (!response.ok) throw new Error();
    const albums: AlbumCard[] = await response.json();
    const firstAlbum = albums.find(album => album.id === firstAlbumId);
    albumCards.value = firstAlbum ? [firstAlbum, ...albums.filter(album => album !== firstAlbum)] : albums;
  } catch {
    albumsError.value = 'Could not load albums.';
  } finally {
    albumsLoading.value = false;
  }
}

async function openRenameAlbum(album: AlbumCard) {
  if (renameSaving.value) return;
  renamingAlbumId.value = album.id;
  renameValue.value = album.name;
  renameError.value = '';
  await nextTick();
  renameInput.value?.focus();
  renameInput.value?.select();
}

function cancelRenameAlbum() {
  if (!renameSaving.value) renamingAlbumId.value = null;
}

async function renameAlbum(album: AlbumCard) {
  const name = renameValue.value.trim();
  if (renameSaving.value || renamingAlbumId.value !== album.id || !name) return;
  if (name === album.name) {
    cancelRenameAlbum();
    return;
  }
  renameSaving.value = true;
  renameError.value = '';
  try {
    const response = await fetch(sitePath(`/api/admin/albums/${album.id}`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bookers-Upload': '1' },
      body: JSON.stringify({ name }),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) throw new Error(result?.error || 'Could not rename album. Try again.');
    album.name = result.name;
    renamingAlbumId.value = null;
    showAlbumsNote(`Renamed to "${result.name}".`);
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
  keepAlbumPhotos.value = true;
  deleteDialog.value?.showModal();
}

async function confirmDeleteAlbum() {
  if (deleteSaving.value || !deletingAlbumId.value) return;
  deleteSaving.value = true;
  clearAlbumsNote();
  albumsError.value = '';
  try {
    const params = keepAlbumPhotos.value ? '' : '?deletePhotos=1';
    const response = await fetch(sitePath(`/api/admin/albums/${deletingAlbumId.value}${params}`), { method: 'DELETE' });
    if (!response.ok) throw new Error();
    deleteDialog.value?.close();
    showAlbumsNote(!keepAlbumPhotos.value
      ? `Deleted "${deletingAlbumName.value}" and all its photos.`
      : `Removed "${deletingAlbumName.value}" album. Photos moved to uncategorized.`);
    await Promise.all([loadAlbumCards(), loadLibrary()]);
    savedAlbums.value = albumCards.value.map(a => a.name);
  } catch {
    albumsError.value = 'Could not delete the album. Try again.';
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
const currentPlaceQuery = ref('');
const currentPlace = ref<SavedPlace | null>(null);
const { message: currentPlaceStatus, show: showCurrentPlaceStatus, clear: clearCurrentPlaceStatus } = useAdminSuccess();
const currentPlaceError = ref('');
const currentPlaceSaving = ref(false);
const defaultPlace = ref<SavedPlace | null>(null);
const familyTimezone = ref(texas);
const defaultLocationLabel = computed(() => currentTravelPlace(null, familyTimezone.value, defaultPlace.value).title);
const memoryPlacePicker = ref<InstanceType<typeof PlacePicker>>();
let editingMemory: Entry | undefined;
const editLocationQuery = ref('');
const editLocationPlace = ref<SavedPlace | null>(null);

async function loadCurrentPlace() {
  try {
    const settings = await travelRequest<TravelSettings>('/api/travel');
    currentPlace.value = settings.current;
    currentPlaceQuery.value = settings.current?.label ?? '';
    defaultPlace.value = settings.defaultPlace ?? null;
  } catch {
    currentPlaceError.value = 'Could not load the family location.';
  }
}

async function saveCurrentPlace(clear = false) {
  if (currentPlaceSaving.value || currentPlaceBusy.value || (!clear && !currentPlace.value)) return;
  currentPlaceSaving.value = true;
  clearCurrentPlaceStatus();
  currentPlaceError.value = '';
  try {
    const result = await travelRequest<Pick<TravelSettings, 'current'>>('/api/admin/travel/current', {
      placeId: clear ? null : currentPlace.value?.id,
    });
    currentPlace.value = result.current;
    currentPlaceQuery.value = result.current?.label ?? '';
    showCurrentPlaceStatus(clear ? 'Using the default family location.' : 'Family location updated.');
  } catch (failure) {
    currentPlaceError.value = (failure as Error).message;
  } finally {
    currentPlaceSaving.value = false;
  }
}

async function saveDefaultPlace() {
  if (currentPlaceSaving.value || currentPlaceBusy.value || !currentPlace.value) return;
  currentPlaceSaving.value = true;
  clearCurrentPlaceStatus();
  currentPlaceError.value = '';
  try {
    const result = await travelRequest<Pick<TravelSettings, 'defaultPlace'>>('/api/admin/travel/default', {
      placeId: currentPlace.value.id,
    });
    defaultPlace.value = result.defaultPlace ?? null;
    showCurrentPlaceStatus('Default location updated.');
  } catch (failure) {
    currentPlaceError.value = (failure as Error).message;
  } finally {
    currentPlaceSaving.value = false;
  }
}

function editPlace(item: Entry) {
  editingMemory = item;
  editLocationQuery.value = item.location;
  editLocationPlace.value = item.place ?? null;
  memoryPlacePicker.value?.open();
}

async function saveMemoryPlace(location: string, place: SavedPlace | null) {
  const item = editingMemory;
  if (!item) return;
  const result = await travelRequest<Pick<Entry, 'location' | 'place'>>(`/api/admin/travel/memories/${item.id}`, {
    location, placeId: place?.id ?? null,
  });
  item.location = result.location;
  item.place = result.place;
  showManageNote(result.location ? 'Memory location updated.' : 'Memory location cleared.');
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
const { message: status, show: showStatus, clear: clearStatus } = useAdminSuccess();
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

interface CallZPhotoCrop { adjustable: boolean; x: number; y: number }
interface FamilyResponse { members: Member[]; themes?: Theme[]; timezone?: string; departure_date?: string; destination_name?: string; destination_timezone?: string; destinationPlace?: SavedPlace | null; has_cover?: boolean; callZPhotoVersion?: string | null; callZPhotoCrop?: CallZPhotoCrop }

const callZPhotoVersion = ref<string | null>(null);
const callZPhotoBusy = ref(false);
const callZPhotoChecking = ref(false);
const callZPhotoDraft = ref<File | null>(null);
const callZPhotoDraftUrl = ref('');
const callZPhotoCrop = ref<CallZPhotoCrop>({ adjustable: false, x: 50, y: 50 });
const callZAdjusting = ref(false);
const callZCropX = ref(50);
const callZCropY = ref(50);
const callZDragging = ref(false);
const editingCallZPhoto = computed(() => Boolean(callZPhotoDraft.value) || callZAdjusting.value);
const callZPosition = computed(() => editingCallZPhoto.value ? `${callZCropX.value}% ${callZCropY.value}%` : '50% 50%');
let callZDrag: { pointer: number; startX: number; startY: number; positionX: number; positionY: number; overflowX: number; overflowY: number } | undefined;

let callZPhotoSelection = 0;
const callZPhotoError = ref('');
const { message: callZPhotoStatus, show: showCallZPhotoStatus, clear: clearCallZPhotoStatus } = useAdminSuccess();
const callZPhotoUrl = computed(() => callZPhotoVersion.value
  ? sitePath(`/api/settings/profile-photo?v=${encodeURIComponent(callZPhotoVersion.value)}`)
  : photo('z'));

const displayedCallZPhoto = computed(() => callZPhotoDraftUrl.value || (callZAdjusting.value
  ? sitePath(`/api/admin/settings/profile-photo/source?v=${encodeURIComponent(callZPhotoVersion.value || '')}`)
  : callZPhotoUrl.value));

function centerCallZPhoto() {
  callZCropX.value = 50;
  callZCropY.value = 50;
}

function adjustSavedCallZPhoto() {
  if (!callZPhotoCrop.value.adjustable || callZPhotoBusy.value) return;
  callZCropX.value = callZPhotoCrop.value.x;
  callZCropY.value = callZPhotoCrop.value.y;
  callZAdjusting.value = true;
  clearCallZPhotoStatus();
  callZPhotoError.value = '';
}

function positionCallZPhoto(x: number, y: number) {
  callZCropX.value = Math.round(Math.min(100, Math.max(0, x)));
  callZCropY.value = Math.round(Math.min(100, Math.max(0, y)));
}

function startCallZDrag(event: PointerEvent) {
  if (!editingCallZPhoto.value || callZPhotoBusy.value || !event.isPrimary || event.button !== 0) return;
  const image = event.currentTarget as HTMLImageElement;
  const overflow = coverOverflow(image);
  if (overflow.x < 1 && overflow.y < 1) return;
  image.focus({ preventScroll: true });
  image.setPointerCapture(event.pointerId);
  callZDrag = { pointer: event.pointerId, startX: event.clientX, startY: event.clientY,
    positionX: callZCropX.value, positionY: callZCropY.value, overflowX: overflow.x, overflowY: overflow.y };
  callZDragging.value = true;
}

function moveCallZDrag(event: PointerEvent) {
  if (!callZDrag || callZDrag.pointer !== event.pointerId || callZPhotoBusy.value) return;
  const { startX, startY, positionX, positionY, overflowX, overflowY } = callZDrag;
  positionCallZPhoto(positionX - (overflowX >= 1 ? (event.clientX - startX) * 100 / overflowX : 0),
    positionY - (overflowY >= 1 ? (event.clientY - startY) * 100 / overflowY : 0));
}

function stopCallZDrag() {
  callZDrag = undefined;
  callZDragging.value = false;
}

function moveCallZWithKey(event: KeyboardEvent) {
  if (!editingCallZPhoto.value || callZPhotoBusy.value) return;
  const directions: Record<string, [number, number]> = { ArrowLeft: [5, 0], ArrowRight: [-5, 0], ArrowUp: [0, 5], ArrowDown: [0, -5] };
  const direction = directions[event.key];
  if (!direction) return;
  event.preventDefault();
  const overflow = coverOverflow(event.currentTarget as HTMLImageElement);
  positionCallZPhoto(callZCropX.value + (overflow.x >= 1 ? direction[0] : 0), callZCropY.value + (overflow.y >= 1 ? direction[1] : 0));
}


function discardCallZPhoto() {
  callZPhotoSelection++;
  if (callZPhotoDraftUrl.value) URL.revokeObjectURL(callZPhotoDraftUrl.value);
  callZPhotoDraft.value = null;
  callZPhotoDraftUrl.value = '';
  callZPhotoChecking.value = false;
  callZAdjusting.value = false;
  stopCallZDrag();
  centerCallZPhoto();
}

async function chooseCallZPhoto(file: File) {
  callZPhotoError.value = '';
  clearCallZPhotoStatus();
  if (!photoTypes.includes(file.type) || file.size > maxPhotoMb * 1024 * 1024) {
    callZPhotoError.value = 'Choose a JPEG, PNG, or WebP image up to 12 MB.';
    return;
  }
  const selection = ++callZPhotoSelection;
  const url = URL.createObjectURL(file);
  callZPhotoChecking.value = true;
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (selection !== callZPhotoSelection) { URL.revokeObjectURL(url); return; }
    if (callZPhotoDraftUrl.value) URL.revokeObjectURL(callZPhotoDraftUrl.value);
    callZPhotoDraft.value = file;
    callZPhotoDraftUrl.value = url;
    callZAdjusting.value = false;
    centerCallZPhoto();
  } catch {
    URL.revokeObjectURL(url);
    if (selection === callZPhotoSelection) callZPhotoError.value = 'This image could not be opened.';
  } finally {
    if (selection === callZPhotoSelection) callZPhotoChecking.value = false;
  }
}

watch(view, active => { if (active !== 'profile-photo') discardCallZPhoto(); });
onUnmounted(discardCallZPhoto);

async function updateCallZPhoto(file: File | null, adjustOnly = false) {
  if (callZPhotoBusy.value) return;
  callZPhotoError.value = '';
  clearCallZPhotoStatus();
  if (file && (!photoTypes.includes(file.type) || file.size > maxPhotoMb * 1024 * 1024)) {
    callZPhotoError.value = 'Choose a JPEG, PNG, or WebP image up to 12 MB.';
    return;
  }
  callZPhotoBusy.value = true;
  try {
    const params = new URLSearchParams({ x: String(callZCropX.value), y: String(callZCropY.value) });
    if (adjustOnly) params.set('version', callZPhotoVersion.value || '');
    const response = await fetch(sitePath(`/api/admin/settings/profile-photo?${params}`), {
      method: file ? 'POST' : adjustOnly ? 'PATCH' : 'DELETE',
      headers: { 'X-Bookers-Upload': '1', ...(file ? { 'Content-Type': file.type } : {}) },
      body: file ?? undefined,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not save the profile photo.');
    callZPhotoVersion.value = data.callZPhotoVersion ?? null;
    callZPhotoCrop.value = data.callZPhotoCrop ?? { adjustable: false, x: 50, y: 50 };
    discardCallZPhoto();
    showCallZPhotoStatus(file || adjustOnly ? 'Profile photo updated.' : 'Default photo restored.');
  } catch (err) {
    callZPhotoError.value = err instanceof Error ? err.message : 'Could not save the profile photo.';
  } finally {
    callZPhotoBusy.value = false;
  }
}

const tripDepartureDate = ref('');
const tripDestinationName = ref('');
const tripDestinationTimezone = ref('');
const tripCoverUploading = ref(false);
const tripCoverDeleting = ref(false);
const tripHasCover = ref(false);
const hasSavedTrip = ref(false);
const tripDestQuery = ref('');
const tripDestPlace = ref<SavedPlace | null>(null);
const tripDestBusy = ref(false);
const tripDestPicker = ref<InstanceType<typeof PlacePicker>>();

async function saveTripDestination(location: string, place: SavedPlace | null) {
  tripDestinationName.value = location;
  tripDestinationTimezone.value = place?.timezone ?? '';
  await saveTripIfReady(place);
}

async function saveTripIfReady(place = tripDestPlace.value) {
  if (!tripDestinationName.value || !tripDepartureDate.value) return;
  const payload: Record<string, string> = {
    destinationName: tripDestinationName.value,
    departureDate: tripDepartureDate.value,
    destinationTimezone: tripDestinationTimezone.value,
    ...(place ? { destinationPlaceId: place.id } : {}),
  };
  await saveFamily(payload, 'Upcoming trip saved.');
}

async function handleTripCoverFiles(files: File[]) {
  const file = files[0];
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) { familyError.value = 'Cover photo must be under 5 MB.'; return; }
  tripCoverUploading.value = true;
  familyError.value = '';
  try {
    const response = await fetch(sitePath('/api/admin/trip-cover'), {
      method: 'POST',
      headers: { 'Content-Type': file.type, 'X-Bookers-Upload': '1' },
      body: file,
    });
    if (!response.ok) { const d = await response.json().catch(() => ({})); throw new Error(d.error || 'Upload failed.'); }
    tripHasCover.value = true;
    showFamilyStatus('Trip cover photo updated.');
  } catch (err) {
    familyError.value = err instanceof Error ? err.message : 'Upload failed.';
  } finally {
    tripCoverUploading.value = false;
  }
}

function applyFamily(data: FamilyResponse) {
  if (data.members) {
    members.value = data.members;
    if (!recipients.value.length) recipients.value = data.members.map(m => m.id);
  }
  if (data.themes) themes.value = data.themes;
  if (data.timezone) familyTimezone.value = data.timezone;
  if (data.departure_date !== undefined) tripDepartureDate.value = data.departure_date;
  if (data.destination_name !== undefined) {
    tripDestinationName.value = data.destination_name;
    if (!tripDestQuery.value) tripDestQuery.value = data.destination_name;
  }
  if (data.destinationPlace !== undefined) tripDestPlace.value = data.destinationPlace;
  if (data.destination_timezone !== undefined) tripDestinationTimezone.value = data.destination_timezone;
  if (data.has_cover !== undefined) tripHasCover.value = data.has_cover;
  if (data.callZPhotoVersion !== undefined) callZPhotoVersion.value = data.callZPhotoVersion;
  if (data.callZPhotoCrop !== undefined) callZPhotoCrop.value = data.callZPhotoCrop;
  hasSavedTrip.value = Boolean(data.departure_date || data.destination_name);
}

async function deleteTripCover() {
  tripCoverDeleting.value = true;
  familyError.value = '';
  try {
    await fetch(sitePath('/api/admin/trip-cover'), { method: 'DELETE', headers: { 'X-Bookers-Upload': '1' } });
    tripHasCover.value = false;
    showFamilyStatus('Trip cover photo removed.');
  } catch { familyError.value = 'Could not remove cover photo.'; }
  finally { tripCoverDeleting.value = false; }
}

async function cancelTrip() {
  familyError.value = '';
  try {
    const saved = await saveFamily({ departureDate: '', destinationName: '', destinationTimezone: '', destinationPlaceId: '' }, 'Upcoming trip cancelled.');
    if (!saved) return;
    tripDepartureDate.value = '';
    tripDestinationName.value = '';
    tripDestinationTimezone.value = '';
    tripDestQuery.value = '';
    tripDestPlace.value = null;
    hasSavedTrip.value = false;
  } catch { familyError.value = 'Could not cancel trip.'; }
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
  frameError.value = '';
  try {
    const response = await fetch(sitePath(`/api/admin/members/${id}/frame`));
    if (response.ok) frameSettings.value = await response.json();
  } catch { /* frame settings just won't show */ }
}

async function saveFrame() {
  if (!selectedMember.value || !frameSettings.value || frameSaving.value) return;
  const memberId = selectedMember.value;
  frameSaving.value = true;
  frameError.value = '';
  try {
    const response = await fetch(sitePath(`/api/admin/members/${memberId}/frame`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bookers-Upload': '1' },
      body: JSON.stringify(frameSettings.value),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not save picture frame settings.');
    if (selectedMember.value === memberId) frameSettings.value = data;
  } catch (failure) {
    if (selectedMember.value !== memberId) return;
    frameError.value = failure instanceof Error ? failure.message : 'Could not save picture frame settings.';
    // Show what is actually saved, not the rejected edit.
    const saved = await fetch(sitePath(`/api/admin/members/${memberId}/frame`)).catch(() => null);
    if (saved?.ok && selectedMember.value === memberId) frameSettings.value = await saved.json();
  } finally {
    frameSaving.value = false;
  }
}

async function addMember() {
  const name = newMemberName.value.trim();
  if (!name || addingMember.value) return;
  addingMember.value = true;
  addMemberError.value = '';
  try {
    const response = await fetch(sitePath('/api/admin/members'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bookers-Upload': '1' },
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

async function saveFamily(payload: Record<string, string>, success = 'Saved.') {
  if (familySaving.value) return false;
  familySaving.value = true;
  clearFamilyStatus();
  familyError.value = '';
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
    showFamilyStatus(success);
    return true;
  } catch (failure) {
    familyError.value = failure instanceof Error ? failure.message : 'Could not save.';
    return false;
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

interface Comment { id: number; author_name: string; author_role: string; body: string; created: string; }
const openCommentsId = ref('');
const commentList = ref<Comment[]>([]);
const commentText = ref('');
const commentSending = ref(false);

function commentPath(id: string) {
  return id.startsWith('mailbox:') ? `/api/mailbox/attachments/${id.slice(8)}/comments` : `/api/photos/${id}/comments`;
}

async function toggleComments(photoId: string) {
  if (openCommentsId.value === photoId) { openCommentsId.value = ''; return; }
  openCommentsId.value = photoId;
  commentList.value = [];
  commentText.value = '';
  try {
    const res = await fetch(sitePath(commentPath(photoId)));
    if (res.ok) commentList.value = await res.json();
  } catch { /* silent */ }
}

async function postComment(photoId: string) {
  const body = commentText.value.trim();
  if (!body || commentSending.value) return;
  commentSending.value = true;
  try {
    const res = await fetch(sitePath(commentPath(photoId)), {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Bookers-Action': '1' },
      body: JSON.stringify({ body }),
    });
    if (res.ok) {
      const c: Comment = await res.json();
      commentList.value.push(c);
      commentText.value = '';
      const item = items.value.find(i => i.id === photoId);
      if (item) item.commentCount = (item.commentCount ?? 0) + 1;
    } else {
      console.error('[comment] post failed:', res.status, await res.text());
    }
  } catch (e) { console.error('[comment] post error:', e); } finally { commentSending.value = false; }
}

async function deleteComment(photoId: string, commentId: number) {
  try {
    const res = await fetch(sitePath(`${commentPath(photoId)}/${commentId}`), { method: 'DELETE' });
    if (res.ok) {
      commentList.value = commentList.value.filter(c => c.id !== commentId);
      const item = items.value.find(i => i.id === photoId);
      if (item && (item.commentCount ?? 0) > 0) item.commentCount = (item.commentCount ?? 1) - 1;
    }
  } catch { /* silent */ }
}

function commentTime(iso: string) {
  const d = new Date(iso);
  const diff = Date.now() - d.getTime();
  if (diff < 60000) return 'Just now';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
const { message: manageNote, show: showManageNote, clear: clearManageNote } = useAdminSuccess();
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
  clearManageNote();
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
  if (removed) showManageNote(`Deleted ${removed} ${removed === 1 ? 'memory' : 'memories'}.`);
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
  clearStatus();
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
    showStatus(`Memory shared with ${audience}.`);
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
          <span class="family-dot content-card-icon content-card-icon-gold"><FolderOpen aria-hidden="true" /></span>
          <span class="family-card-info">
            <strong>Manage albums</strong>
            <small>Create and organize albums.</small>
          </span>
          <ArrowRight class="family-chevron" aria-hidden="true" />
        </button>
        <button class="family-card" type="button" @click="navigate('location')">
          <span class="family-dot content-card-icon content-card-icon-burgundy"><MapPin aria-hidden="true" /></span>
          <span class="family-card-info">
            <strong>Update location</strong>
            <small>Set where the family appears on the travel map.</small>
          </span>
          <ArrowRight class="family-chevron" aria-hidden="true" />
        </button>
        <button class="family-card" type="button" @click="navigate('profile-photo')">
          <span class="family-dot content-card-icon"><UserRound aria-hidden="true" /></span>
          <span class="family-card-info">
            <strong>Profile Picture</strong>
            <small>Change the profile picture displayed above the Call Z button.</small>
          </span>
          <ArrowRight class="family-chevron" aria-hidden="true" />
        </button>
      </div>
    </template>

    <template v-else-if="view === 'profile-photo'">
      <button class="admin-back" type="button" @click="navigate('content')"><ArrowLeft /> Back</button>
      <h1>Profile Picture</h1>
      <p class="admin-subtitle">Photo above Call Z button on every family tablet.</p>
      <section class="call-z-photo-settings">
        <div class="call-z-preview-wrap">
          <small class="call-z-preview-label">Dashboard preview</small>
          <div class="call-z-mini-preview" aria-label="Call Z dashboard preview">
            <div class="call-station">
              <img :src="displayedCallZPhoto" :style="{ objectPosition: callZPosition }"
                :class="{ 'adjustable-portrait': editingCallZPhoto, dragging: callZDragging }"
                :alt="editingCallZPhoto ? 'Adjust Call Z profile photo' : 'Current Call Z profile photo'"
                draggable="false" :tabindex="editingCallZPhoto ? 0 : undefined"
                :aria-describedby="editingCallZPhoto ? 'call-z-adjust-hint' : undefined"
                @pointerdown="startCallZDrag" @pointermove="moveCallZDrag" @lostpointercapture="stopCallZDrag"
                @keydown="moveCallZWithKey" />
              <span class="call-station-preview-button"><Video aria-hidden="true" /> Call Z</span>
            </div>
          </div>
        </div>
        <div class="call-z-picker">
          <AdminMediaPicker accept="image/jpeg,image/png,image/webp" label="Change Call Z profile photo"
            title="Choose photo" :hint="callZPhotoChecking ? 'Checking…' : 'JPEG, PNG or WebP, up to 12 MB'"
            :disabled="callZPhotoBusy || callZPhotoChecking" @select="files => files[0] && chooseCallZPhoto(files[0])" />
          <button v-if="callZPhotoCrop.adjustable && !editingCallZPhoto" type="button" class="admin-secondary call-z-adjust-button"
            :disabled="callZPhotoBusy || callZPhotoChecking" @click="adjustSavedCallZPhoto">Adjust photo</button>
        </div>
      </section>
      <div v-if="editingCallZPhoto" class="call-z-crop-tools">
        <small id="call-z-adjust-hint">Drag the photo or use arrow keys to reposition.</small>
        <button type="button" class="text-button" :disabled="callZPhotoBusy || (callZCropX === 50 && callZCropY === 50)" @click="centerCallZPhoto">Center</button>
      </div>
      <p v-if="editingCallZPhoto" class="admin-subtle call-z-draft-hint">{{ callZPhotoDraft ? 'Your new photo is not saved yet.' : 'Your adjustments are not saved yet.' }}</p>
      <div v-if="editingCallZPhoto" class="call-z-photo-actions">
        <button type="button" class="admin-secondary" :disabled="callZPhotoBusy || callZPhotoChecking" @click="discardCallZPhoto">Cancel</button>
        <button type="button" class="admin-primary" :disabled="callZPhotoBusy || callZPhotoChecking" @click="updateCallZPhoto(callZPhotoDraft, callZAdjusting)">
          {{ callZPhotoBusy ? 'Saving…' : 'Save photo' }}
        </button>
      </div>
      <button v-else-if="callZPhotoVersion" type="button" class="admin-secondary call-z-restore" :disabled="callZPhotoBusy || callZPhotoChecking"
        @click="updateCallZPhoto(null)">Restore default photo</button>
      <p v-if="callZPhotoError" class="admin-error" role="alert">{{ callZPhotoError }}</p>
      <p v-if="callZPhotoStatus" class="admin-status" role="status">{{ callZPhotoStatus }}</p>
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
        <p>Posting as <strong>{{ asZ ? 'Z' : account }}</strong></p>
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
        <button class="admin-primary" type="button" @click="navigate('share')">Add memory</button>
      </div>
      <p v-if="manageNote" class="admin-status" role="status">{{ manageNote }}</p>
      <PlacePicker ref="memoryPlacePicker" v-model:query="editLocationQuery" v-model:place="editLocationPlace"
        hide-trigger label="Memory location" :commit="saveMemoryPlace" />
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
              <div class="memory-media">
                <img v-if="item.has_thumb || item.kind === 'photo'" class="memory-preview" alt="" loading="lazy"
                  :src="itemImageUrl(item)" />
                <span v-if="item.kind === 'video'" class="memory-video-badge"><Video aria-hidden="true" /> Video</span>
                <label v-if="managing" class="memory-select">
                  <input type="checkbox" class="pick" :aria-label="`Select ${item.caption}`"
                    :checked="selection.includes(item.id)" @change="toggleSelected(item.id)" />
                </label>
              </div>
              <div class="memory-details">
                <strong>{{ item.caption }}</strong>
                <p>{{ item.sender }} · {{ !item.recipients.length ? 'Admin only' : item.recipients.length === members.length ? 'Everyone' : item.recipients.map(r => r.name).join(', ') }}</p>
                <div v-if="!managing" class="album-picker">
                  <AdminDropdown :label="`Album for ${item.caption}`" :model-value="currentAlbum(item)"
                    :options="managedAlbums" @update:model-value="changeAlbum(item, $event)" />
                </div>
                <div v-if="!managing" class="memory-actions">
                  <button type="button" class="text-button memory-location"
                    :aria-label="`Edit location for ${item.caption}`" @click="editPlace(item)">
                    <MapPin aria-hidden="true" />
                    <span>{{ item.place ? shortPlaceLabel(item.place) : item.location || 'Add location' }}</span>
                  </button>
                  <button type="button" class="text-button memory-comments-toggle" :aria-expanded="openCommentsId === item.id" @click="toggleComments(item.id)">
                    <MessageCircle aria-hidden="true" />
                    <span>{{ (item.commentCount ?? 0) || 'Comment' }}{{ (item.commentCount ?? 0) > 0 ? ` comment${item.commentCount === 1 ? '' : 's'}` : '' }}</span>
                  </button>
                  <button type="button" class="album-icon-button danger memory-delete" :disabled="deleting"
                    :aria-label="`Delete ${item.caption}`" title="Delete memory" @click="deleteMemories([item])">
                    <Trash2 aria-hidden="true" />
                  </button>
                </div>
              </div>
              <div v-if="openCommentsId === item.id" class="memory-comments">
                <ul v-if="commentList.length" class="admin-comment-list">
                  <li v-for="c in commentList" :key="c.id">
                    <div class="admin-comment-header">
                      <strong :class="{ 'comment-admin': c.author_role === 'admin', 'comment-tablet': c.author_role === 'tablet' }">{{ c.author_name }}</strong>
                      <span class="comment-time">{{ commentTime(c.created) }}</span>
                      <button type="button" class="comment-delete" aria-label="Delete comment" title="Delete comment" @click="deleteComment(item.id, c.id)"><X /></button>
                    </div>
                    <p>{{ c.body }}</p>
                  </li>
                </ul>
                <p v-else class="admin-subtle">No comments yet.</p>
                <form class="admin-comment-form" @submit.prevent="postComment(item.id)">
                  <input v-model="commentText" type="text" aria-label="Write a reply" placeholder="Write a reply…" maxlength="500" />
                  <button type="submit" :disabled="!commentText.trim() || commentSending" aria-label="Send reply"><Send aria-hidden="true" /></button>
                </form>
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
        <button class="admin-primary" type="button" @click="openAlbumDialog()">New album</button>
      </div>
      <p v-if="albumsNote" class="admin-status" role="status">{{ albumsNote }}</p>
      <p v-if="albumsError" class="admin-error" role="alert">{{ albumsError }}</p>
      <p v-if="!albumCards.length && !albumsLoading && !albumsError" class="admin-subtle">No albums yet. Create one above or add an album when sharing a memory.</p>
      <p v-if="albumsLoading" class="admin-subtle" role="status">Loading albums…</p>
      <div v-else-if="albumCards.length" class="admin-album-list">
        <div v-for="album in albumCards" :key="album.id" class="album-card">
          <div class="album-cover">
            <img v-if="album.uploaded_cover_version" :src="uploadedCoverImage(album)" :style="{ objectPosition: `${album.cover_x}% ${album.cover_y}%` }" alt="" loading="lazy" />
            <img v-else-if="album.cover_id && album.has_thumb" :src="sitePath(`/api/admin/photos/${album.cover_id}/thumb`)" :style="{ objectPosition: `${album.cover_x}% ${album.cover_y}%` }" alt="" loading="lazy" />
            <img v-else-if="album.cover_id" :src="sitePath(`/api/admin/photos/${album.cover_id}`)" :style="{ objectPosition: `${album.cover_x}% ${album.cover_y}%` }" alt="" loading="lazy" />
            <span v-else class="album-cover-empty"><Images aria-hidden="true" /></span>
            <button type="button" class="album-icon-button album-cover-edit"
              :aria-label="`Edit cover for ${album.name}`" title="Edit cover" @click="openAlbumCover(album)">
              <Pencil aria-hidden="true" />
            </button>
          </div>
          <div class="album-card-info">
            <form v-if="renamingAlbumId === album.id" class="album-name-form"
              @submit.prevent="renameAlbum(album)" @keydown.esc.prevent.stop="cancelRenameAlbum">
              <input :ref="element => { renameInput = (element as HTMLInputElement | null) ?? undefined; }"
                v-model="renameValue" aria-label="Album name" maxlength="100" required :disabled="renameSaving" />
              <div class="album-name-actions">
                <button class="admin-primary album-name-save" type="submit" aria-label="Save album name" title="Save album name"
                  :disabled="renameSaving || !renameValue.trim()"><Check aria-hidden="true" /></button>
                <button class="album-icon-button" type="button" aria-label="Cancel rename" title="Cancel rename"
                  :disabled="renameSaving" @click="cancelRenameAlbum"><X aria-hidden="true" /></button>
              </div>
              <p v-if="renameError" class="admin-error" role="alert">{{ renameError }}</p>
            </form>
            <button v-else type="button" class="album-name-edit" :aria-label="`Rename ${album.name}`"
              title="Edit album name" @click="openRenameAlbum(album)">
              <strong>{{ album.name }}</strong>
            </button>
            <small>{{ album.count }} {{ album.count === 1 ? 'memory' : 'memories' }}</small>
          </div>
          <div class="album-card-actions">
            <button type="button" class="album-icon-button danger" :aria-label="`Delete ${album.name}`"
              title="Delete album" @click="openDeleteAlbum(album)">
              <Trash2 aria-hidden="true" />
            </button>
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
            <span class="family-dot family-profile-badge" :style="{ '--badge-color': memberThemeColor(m) }" aria-hidden="true">
              <UserRound class="family-profile-person" />
              <Heart class="family-profile-heart" />
            </span>
            <span class="family-card-info">
              <strong>{{ m.name }}</strong>
              <small>{{ m.theme_name || themes.find(t => t.id === m.theme_id)?.name || 'No theme' }}</small>
            </span>
            <ArrowRight class="family-chevron" />
          </button>
        </div>
        <button class="admin-primary family-add-btn" type="button" @click="showAddMember">New Member</button>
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
          <p v-if="frameError" class="admin-error" role="alert">{{ frameError }}</p>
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

        <p v-if="familyError" class="admin-error" role="alert">{{ familyError }}</p>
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
          <button type="button" class="admin-primary" :disabled="currentPlaceSaving || currentPlaceBusy || !currentPlace" @click="saveCurrentPlace()">Update location</button>
          <button type="button" class="location-clear" :disabled="currentPlaceSaving || currentPlaceBusy" @click="saveCurrentPlace(true)">Clear</button>
          <button type="button" class="location-default" :disabled="currentPlaceSaving || currentPlaceBusy || !currentPlace" @click="saveDefaultPlace">Set default</button>
        </div>
        <p v-if="defaultPlace" class="admin-subtle">Default location · {{ shortPlaceLabel(defaultPlace) }}</p>

        <div class="trip-cover-section" style="margin-top: 1.25rem;">
          <p class="trip-field-label">Location photo</p>
          <div class="trip-cover-preview" v-if="tripHasCover">
            <img :src="sitePath('/api/settings/trip-cover')" alt="Current location" class="trip-cover-img" />
            <button type="button" class="admin-danger-sm" :disabled="tripCoverDeleting" @click="deleteTripCover">
              <Pencil /> {{ tripCoverDeleting ? 'Removing…' : 'Change photo' }}
            </button>
          </div>
          <AdminMediaPicker v-else accept="image/*" :hint="tripCoverUploading ? 'Uploading…' : 'JPG or PNG, up to 5 MB'"
            title="Location photo" :disabled="tripCoverUploading" @select="handleTripCoverFiles" />
        </div>

        <p v-if="currentPlaceError" class="admin-error" role="alert">{{ currentPlaceError }}</p>
        <p v-if="currentPlaceStatus" class="admin-status" role="status">{{ currentPlaceStatus }}</p>
      </div>

      <hr class="admin-divider" />
      <h2>Upcoming trip</h2>
      <p class="admin-subtitle">Set a countdown on the tablet dashboard.</p>

      <div class="trip-settings-form">
        <PlacePicker ref="tripDestPicker" v-model:query="tripDestQuery" v-model:place="tripDestPlace" v-model:busy="tripDestBusy"
          :disabled="familySaving" :empty-label="tripDestinationName || 'Choose a destination'" label="Destination" require-place
          :commit="saveTripDestination" />

        <AdminDatePicker label="Departure date" :model-value="tripDepartureDate" :disabled="familySaving"
          @update:model-value="(v: string) => { tripDepartureDate = v; saveTripIfReady(); }" />

        <button v-if="hasSavedTrip" type="button" class="admin-danger-sm" @click="cancelTrip">
          <X /> Cancel upcoming trip
        </button>
      </div>

      <p v-if="familyError" class="admin-error" role="alert">{{ familyError }}</p>
      <p v-if="familyStatus" class="admin-status" role="status">{{ familyStatus }}</p>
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

    <dialog ref="coverDialog" class="admin-dialog cover-picker" aria-labelledby="cover-picker-title"
      @cancel="coverSaving && $event.preventDefault()" @close="clearCoverUpload">
      <form class="dialog-body" @submit.prevent="saveAlbumCover">
        <header class="cover-picker-heading">
          <div>
            <h2 id="cover-picker-title">Edit album cover</h2>
            <p>{{ coverAlbum?.name }}</p>
          </div>
          <button type="button" class="text-button" :disabled="coverSaving || !coverChoice"
            title="Reset to automatic cover" @click="resetAlbumCover">Reset</button>
        </header>
        <figure v-if="coverPreviewSource" class="cover-picker-preview">
          <img :src="coverPreviewSource" :style="{ objectPosition: coverPosition }"
            :class="{ dragging: coverDragging }" alt="Album cover preview" draggable="false" tabindex="0"
            aria-describedby="cover-preview-hint"
            @pointerdown="startCoverDrag" @pointermove="moveCoverDrag" @lostpointercapture="stopCoverDrag"
            @keydown="moveCoverWithKey" />
          <figcaption>
            <div>
              <span>{{ coverPreviewCaption }}</span>
              <small id="cover-preview-hint">Drag or use arrow keys to reposition.</small>
            </div>
            <button type="button" class="text-button" :disabled="coverSaving || (coverX === 50 && coverY === 50)"
              @click="centerCover">Center</button>
          </figcaption>
        </figure>
        <div class="cover-picker-modes" role="group" aria-label="Cover source">
          <button type="button" :aria-pressed="coverMode === 'choose'" :disabled="coverSaving"
            @click="coverMode = 'choose'">Choose from album</button>
          <button type="button" :aria-pressed="coverMode === 'upload'" :disabled="coverSaving"
            @click="coverMode = 'upload'">Upload image</button>
        </div>
        <template v-if="coverMode === 'choose'">
          <div v-if="coverOptions.length" :key="coverAlbum?.id" class="album-cover-options"
            tabindex="0" role="region" aria-label="Available cover images">
            <label v-for="item in coverOptions" :key="item.id" class="cover-thumbnail">
              <input type="radio" name="album-cover-image" :value="item.id" :checked="coverChoice === item.id"
                :aria-label="item.caption" :disabled="coverSaving" @change="selectCover(item.id)" />
              <img :src="coverImage(item)" alt="" loading="lazy" />
              <span v-if="coverChoice === item.id" class="cover-thumbnail-check"><Check aria-hidden="true" /></span>
            </label>
          </div>
          <p v-else class="admin-subtle">No images in this album yet.</p>
        </template>
        <AdminMediaPicker v-else label="Upload cover image" accept="image/jpeg,image/png,image/webp"
          :preview="coverUploadPreview" :title="coverUpload?.name"
          :hint="coverUpload ? 'Tap to choose a different image' : 'JPEG, PNG, or WebP up to 12 MB'"
          :disabled="coverSaving" @select="chooseCoverUpload" />
        <p v-if="coverError" class="admin-error" role="alert">{{ coverError }}</p>
        <div class="dialog-actions">
          <button type="button" class="admin-secondary" :disabled="coverSaving" @click="coverDialog?.close()">Cancel</button>
          <button type="submit" class="admin-primary" :disabled="coverSaving">{{ coverSaving ? 'Saving…' : 'Save cover' }}</button>
        </div>
      </form>
    </dialog>

    <!-- Delete album dialog -->
    <dialog ref="deleteDialog" class="admin-dialog" @click.self="!deleteSaving && deleteDialog?.close()">
      <div class="dialog-body">
        <h2>Delete "{{ deletingAlbumName }}"?</h2>
        <label class="delete-option">
          <input v-model="keepAlbumPhotos" type="checkbox" :disabled="deleteSaving" />
          Keep Photos
        </label>
        <p class="admin-hint">{{ keepAlbumPhotos ? 'Photos and videos will stay in All memories.' : 'Photos and videos in this album will be permanently deleted.' }}</p>
        <div class="dialog-actions">
          <button class="admin-secondary" type="button" :disabled="deleteSaving" @click="deleteDialog?.close()">Cancel</button>
          <button class="admin-destructive" type="button" :disabled="deleteSaving" @click="confirmDeleteAlbum">
            {{ deleteSaving ? 'Deleting…' : 'Delete album' }}
          </button>
        </div>
      </div>
    </dialog>
  </main>
</template>


