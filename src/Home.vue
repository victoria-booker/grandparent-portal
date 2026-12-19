<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { ArrowRight, Check, ChevronLeft, ChevronRight, Download, House, Image, Mail, MailOpen, Map as MapIcon, MapPin, MessageCircle, Moon, Play, Send, Sun, Video, X } from 'lucide-vue-next';
import { memories, photo, still, texas, thailand, travelDemoMemories } from './demo';

import type { Memory } from './demo';
import SavePhotoButton from './SavePhotoButton.vue';
import SendToPhoneButton from './SendToPhoneButton.vue';
import AlbumThumbnail from './AlbumThumbnail.vue';
import MailboxDeliveryBanner from './MailboxDeliveryBanner.vue';
import MailboxLetter from './MailboxLetter.vue';
import { calendarDay, memoryDateLabel } from './memoryDate';
import { mailboxAttachmentPath, mailboxRequest } from './mailboxApi';
import { enableMailboxPush, hasMailboxPush, supportsMailboxPush } from './mailboxPush';
import type { MailboxNote } from './mailboxApi';
import { sitePath } from './paths';
import { currentTravelPlace, groupTravelMemories, shortPlaceLabel } from './travels';
import type { SavedPlace, TravelPlace, TravelSettings } from './travels';
import { travelRequest } from './travelApi';

const TravelMap = defineAsyncComponent(() => import('./TravelMap.vue'));

const props = defineProps<{ profile?: string }>();
const params = new URLSearchParams(location.search);
const travelDemo = import.meta.env.DEV && params.get('travels') === 'demo';
const memberId = Number(props.profile ?? params.get('memberId') ?? params.get('granny'));
const fullPortraitPreview = params.get('portrait') === 'full';
const samplePortrait = memories.findIndex(memory => memory.orientation === 'portrait' && !memory.companion);
const previewDate = import.meta.env.DEV && !props.profile ? params.get('previewDate') ?? '' : '';
const previewTime = /^\d{4}-\d{2}-\d{2}$/.test(previewDate) ? Date.parse(`${previewDate}T12:00:00Z`) : NaN;
const clockOffset = Number.isFinite(previewTime) ? previewTime - Date.now() : 0;
const now = ref(new Date(Date.now() + clockOffset));
const featured = ref(fullPortraitPreview ? samplePortrait : 0);
const dialog = ref<HTMLDialogElement>();
const notice = ref<'Mailbox' | 'Call Z'>('Mailbox');
const whatsappNumber = ref('');
const displayName = ref('');
const theme = ref<{ name: string; primaryColor: string; accentColor: string; background: string } | null>(null);
const tripDepartureDate = ref('');
const tripDestinationName = ref('');
const tripDestinationTimezone = ref('');
const tripDestinationPlace = ref<SavedPlace | null>(null);
const tripTimezone = ref(texas);
const tripHasCover = ref(false);
const callZPhotoVersion = ref<string | null>(null);
const callZPhotoUrl = computed(() => callZPhotoVersion.value
  ? sitePath(`/api/settings/profile-photo?v=${encodeURIComponent(callZPhotoVersion.value)}`)
  : photo('z'));
const themeName = computed(() => theme.value?.name.toLowerCase());
const themeStyle = computed(() => {
  if (!theme.value || themeName.value === 'blue' || themeName.value === 'purple') return undefined;
  return {
    '--family-primary': theme.value.primaryColor,
    '--family-accent': theme.value.accentColor,
    '--family-background': theme.value.background,
  };
});
const notes = ref<MailboxNote[]>([]);
const mailboxLoading = ref(false);
const mailboxError = ref('');
const unreadNotes = computed(() => notes.value.filter(note => !note.read).length);
const phoneDeliveryReady = ref<boolean>();
const mailboxPath = `/api/mailbox?memberId=${memberId}`;
const archiveNotes = ref<MailboxNote[]>([]);
const selectedMail = ref<MailboxNote>();
const animateMail = ref(false);
const unreadMail = computed(() => notes.value.filter(note => !note.read));
const recentMail = computed(() => notes.value.filter(note => note.read && Date.parse(note.created) >= Date.now() - 30 * 86_400_000));
const readingMail = computed(() => notes.value.find(note => note.id === selectedMail.value?.id) ?? selectedMail.value);
const pushSupported = Boolean(props.profile) && supportsMailboxPush();
const pushEnabled = ref(false);
const pushBusy = ref(false);
const pushStatus = ref('');
const alertedNotes = new Set<number>();
const newDelivery = ref<MailboxNote>();
const acknowledgedNotes = new Set<number>();

const departureDay = computed(() => Date.parse(tripDepartureDate.value.slice(0, 10)) / 86_400_000);
const showTripCountdown = computed(() => Boolean(tripDestinationName.value) && daysLeft.value > 0);
const homeZone = computed(() => {
  const configuredZone = tripTimezone.value || texas;
  const placeZone = (travelSettings.value?.current ?? travelSettings.value?.defaultPlace)?.timezone || configuredZone;
  const afterTripInPreview = Number.isFinite(previewTime) && Number.isFinite(departureDay.value) &&
    calendarDay(now.value, placeZone) >= departureDay.value;
  return afterTripInPreview ? tripDestinationTimezone.value || configuredZone : configuredZone;
});
const zone = computed(() => effectiveSavedPlace.value?.timezone || homeZone.value);
const familyToday = computed(() => calendarDay(now.value, zone.value));
const clock = computed(() => new Intl.DateTimeFormat('en-US', {
  timeZone: zone.value, hour: 'numeric', minute: '2-digit',
}).format(now.value));
const hour = computed(() => Number(new Intl.DateTimeFormat('en-GB', {
  timeZone: zone.value, hour: 'numeric', hourCycle: 'h23',
}).format(now.value)));
const grannyName = computed(() => displayName.value || 'Granny');
const greeting = computed(() => {
  if (hour.value < 6 || hour.value >= 20) return `Good night, ${grannyName.value}!`;
  if (hour.value < 12) return `Good morning, ${grannyName.value}!`;
  return `Hey, ${grannyName.value}!`;
});
const night = computed(() => hour.value < 6 || hour.value >= 18);
const callQuietHours = computed(() => hour.value >= 22 || hour.value < 7);
const dayPart = computed(() => night.value ? 'night' : hour.value < 12 ? 'morning' : 'afternoon');
const weekday = computed(() => new Intl.DateTimeFormat('en-US', {
  timeZone: zone.value, weekday: 'long',
}).format(now.value));
const daysLeft = computed(() => Math.max(0, (departureDay.value - familyToday.value) || 0));
const formattedDepartureDate = computed(() => Number.isFinite(departureDay.value)
  ? new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' })
    .format(new Date(departureDay.value * 86_400_000))
  : '');
const destinationLabel = computed(() =>
  tripDestinationPlace.value ? shortPlaceLabel(tripDestinationPlace.value) : tripDestinationName.value);
const currentLocationLabel = computed(() => effectiveSavedPlace.value
  ? shortPlaceLabel(effectiveSavedPlace.value)
  : familyDestination.value.label ?? familyDestination.value.title);
const tripCoverUrl = computed(() => tripHasCover.value ? sitePath('/api/settings/trip-cover') : photo('villa'));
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
const archiveAndRecent = computed(() => [...new Map([...archiveNotes.value, ...notes.value].map(note => [note.id, note])).values()]);
const specialMemories = computed<Memory[]>(() => archiveAndRecent.value.flatMap(note =>
  note.attachments.map(attachment => ({
    album: 'Special Memories',
    caption: note.subject || 'Special message',
    sender: note.sender,
    created: note.created,
    image: mailboxAttachmentPath(attachment.id, memberId),
    alt: attachment.name,
    kind: attachment.mime.startsWith('video/') ? 'video' : 'photo',
  })),
));
const libraryMemories = computed(() => [
  ...[...uploads.value, ...specialMemories.value].sort((a, b) => (b.created ?? '').localeCompare(a.created ?? '')),
  ...memories,
]);
// Small preview for grids and strips. A video with no preview gets a plain tile.
const hero = computed(() => familyMemories.value[featured.value] ?? memories[0]);
const fullPortrait = computed(() => fullPortraitPreview && hero.value.orientation === 'portrait');
function memoryDate(memory: Memory) {
  return memoryDateLabel(memory.created ?? '2026-12-12T12:00:00Z', familyToday.value, zone.value);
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
    const response = await fetch(sitePath(`/api/photos?memberId=${memberId}`), { signal: feedRequest.signal });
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
const effectiveSavedPlace = computed(() => {
  const settings = travelSettings.value;
  const current = settings?.current;
  if (current?.name.trim().toLowerCase() === 'texas' && homeZone.value === texas &&
      /^texas(?:, (?:united states|usa))?$/i.test(current.label.trim())) {
    return settings?.defaultPlace ?? null;
  }
  return current ?? settings?.defaultPlace ?? null;
});
const defaultCurrent = computed(() => travelDemo
  ? currentTravelPlace(null, thailand)
  : currentTravelPlace(effectiveSavedPlace.value, homeZone.value));
const tripMapPlace = computed(() => {
  const place = tripDestinationPlace.value;
  return showTripCountdown.value && place
    ? { key: place.id, title: place.name, label: place.label, point: place, cover: tripHasCover.value ? '/api/settings/trip-cover' : undefined, memories: [] }
    : null;
});
const mapFocusKey = ref('');
const travelPlaces = computed(() => {
  const destinations = travelDemo
    ? groupTravelMemories(travelDemoMemories)
    : groupTravelMemories(uploads.value, travelSettings.value?.current ?? travelSettings.value?.defaultPlace);
  const current = defaultCurrent.value;
  if (current.point && !destinations.some(d => d.key === current.key))
    destinations.push(current);
  const trip = tripMapPlace.value;
  if (trip && !destinations.some(place => place.key === trip.key)) destinations.push(trip);
  return destinations;
});
const familyDestination = computed(() => {
  const current = defaultCurrent.value;
  if (!current.point) return current;
  return travelPlaces.value.find(place => place.key === current.key ||
    (place.title.toLowerCase() === current.title.toLowerCase() &&
      place.point && current.point && Math.abs(place.point.lat - current.point.lat) < 0.25 &&
      Math.abs(place.point.lng - current.point.lng) < 0.25)) ?? current;
});
const selectedPlace = computed<TravelPlace | undefined>(() =>
  defaultCurrent.value.point && openPlaceKey.value === defaultCurrent.value.key ? familyDestination.value :
    travelPlaces.value.find(place => place.key === openPlaceKey.value) ?? travelPlaces.value[0]);
const isTravelView = computed(() => view.value === 'travels' || view.value === 'travel-gallery');
let travelRefresh: Promise<void> | undefined;

function refreshTravelSettings() {
  if (travelRefresh) return travelRefresh;
  travelRefresh = travelRequest<TravelSettings>('/api/travel')
    .then(settings => {
      const wasFollowingFamily = openPlaceKey.value === defaultCurrent.value.key;
      travelSettings.value = settings;
      if (wasFollowingFamily) openPlaceKey.value = defaultCurrent.value.key;
    })
    .catch(() => { /* Keep the last known location while reconnecting. */ })
    .finally(() => { travelRefresh = undefined; });
  return travelRefresh;
}

async function openTravelMap(current = false) {
  mapFocusKey.value = '';
  if (current) openPlaceKey.value = defaultCurrent.value.key;
  view.value = 'travels';
  if (!travelDemo) await refreshTravelSettings();
}
function openTripMap() {
  const trip = tripMapPlace.value;
  if (!trip) return;
  openPlaceKey.value = trip.key;
  mapFocusKey.value = trip.key;
  view.value = 'travels';
  void refreshTravelSettings();
}
const openAlbumKey = ref('');
const selectingPhotos = ref(false);
const selectedPhotos = ref(new Set<string>());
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
  const special = named.get('special memories');
  const rest = [...named.values()].filter(a => a !== special);
  return [...(special ? [special] : []), { key: '', title: 'All memories', memories: libraryMemories.value }, ...rest];
});
function albumCover(album: Album) {
  if (album.key === '') {
    const regularCover = album.memories.find(memory =>
      memory.album?.trim().toLowerCase() !== 'special memories' && still(memory));
    if (regularCover) return regularCover;
  } else {
    const uploaded = album.memories.find(memory => memory.albumCoverImage);
    if (uploaded?.albumCoverImage) return { ...uploaded, image: uploaded.albumCoverImage, thumb: undefined, kind: 'photo' as const };
    const chosenCover = album.memories.find(memory => memory.isAlbumCover && still(memory));
    if (chosenCover) return chosenCover;
  }
  return album.memories.find(memory => still(memory)) ?? album.memories[0];
}
const currentAlbum = computed(() => albums.value.find(album => album.key === openAlbumKey.value)
  ?? (openAlbumKey.value === 'special memories' ? { key: 'special memories', title: 'Special Memories', memories: [] } : albums.value[0]));
const collectionMemories = computed(() => isTravelView.value ? selectedPlace.value?.memories ?? [] : currentAlbum.value.memories);
const albumDownloadItems = computed(() => selectingPhotos.value
  ? currentAlbum.value.memories.filter(memory => memory.kind !== 'video' && selectedPhotos.value.has(memory.image))
  : currentAlbum.value.memories);
const albumHasPhotos = computed(() => currentAlbum.value.memories.some(memory => memory.kind !== 'video'));

function clearPhotoSelection() {
  selectingPhotos.value = false;
  selectedPhotos.value.clear();
}
watch(view, clearPhotoSelection);

function chooseAlbumMemory(memory: Memory) {
  if (!selectingPhotos.value) {
    void openViewer(memory.image);
  } else if (selectedPhotos.value.has(memory.image)) {
    selectedPhotos.value.delete(memory.image);
  } else {
    selectedPhotos.value.add(memory.image);
  }
}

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
const viewerDownload = computed(() => {
  const memory = viewed.value;
  if (!memory) return { href: '', name: '' };
  const url = photo(memory.image);
  return memory.image.startsWith('/api/mailbox/attachments/')
    ? { href: url + '&download=1', name: memory.alt }
    : { href: url, name: '' };
});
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
  clearPhotoSelection();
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
  if (view.value === 'album' && openAlbumKey.value !== 'special memories' && !list.some(album => album.key === openAlbumKey.value)) view.value = 'albums';
});
function viewerKey(event: KeyboardEvent) {
  if (event.target instanceof HTMLInputElement) return;
  if (event.key === 'ArrowRight') stepViewer(1);
  else if (event.key === 'ArrowLeft') stepViewer(-1);
}

// Comments
interface Comment { id: number; author_name: string; author_role: string; body: string; created: string }
const comments = ref<Comment[]>([]);
const commentsOpen = ref(false);
const commentText = ref('');
const commentSending = ref(false);
const commentError = ref('');
const commentEndpoint = computed(() => {
  const img = viewerImage.value;
  const photoMatch = img.match(/\/api\/photos\/([a-f0-9-]{36})/);
  if (photoMatch) return `/api/photos/${photoMatch[1]}/comments`;
  const mailboxMatch = img.match(/\/api\/mailbox\/attachments\/(\d+)/);
  if (mailboxMatch) return `/api/mailbox/attachments/${mailboxMatch[1]}/comments`;
  return '';
});

watch(viewerImage, async (image) => {
  comments.value = [];
  commentsOpen.value = false;
  commentText.value = '';
  commentError.value = '';
  if (!image || !commentEndpoint.value) return;
  try {
    const res = await fetch(sitePath(commentEndpoint.value), { credentials: 'include' });
    if (!res.ok) throw new Error();
    const thread: Comment[] = await res.json();
    if (viewerImage.value === image) {
      comments.value = thread;
      if (viewed.value) viewed.value.commentCount = thread.length;
    }
  } catch {
    if (viewerImage.value === image) commentError.value = 'Comments could not load.';
  }
});

async function postComment() {
  const endpoint = commentEndpoint.value;
  if (!endpoint || !commentText.value.trim() || commentSending.value) return;
  commentError.value = '';
  commentSending.value = true;
  try {
    const res = await fetch(sitePath(endpoint), {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-Bookers-Action': '1' },
      body: JSON.stringify({ body: commentText.value.trim() }),
    });
    if (!res.ok) throw new Error();
    const comment: Comment = await res.json();
    if (commentEndpoint.value === endpoint) {
      comments.value.push(comment);
      commentText.value = '';
      const memory = viewed.value;
      if (memory) memory.commentCount = (memory.commentCount ?? 0) + 1;
    }
  } catch {
    if (commentEndpoint.value === endpoint) commentError.value = 'Could not send your comment. Try again.';
  } finally { commentSending.value = false; }
}

function commentTime(created: string) {
  const d = new Date(created);
  const now = new Date();
  const diff = now.getTime() - d.getTime();
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// Comment notifications
interface CommentNotification { id: number; photo_id: string; author_name: string; body: string; created: string }
const commentNotification = ref<CommentNotification | null>(null);
const pendingCommentNotifications = ref<CommentNotification[]>([]);
let lastCommentId = 0;
const commentCheckStart = new Date().toISOString();
let commentTimer: number;
let checkingComments = false;

async function checkNewComments() {
  if (!memberId || document.hidden || checkingComments) return;
  checkingComments = true;
  try {
    const query = new URLSearchParams({ memberId: String(memberId), since: commentCheckStart, afterId: String(lastCommentId) });
    const res = await fetch(sitePath(`/api/photos/recent-comments?${query}`), { credentials: 'include' });
    if (!res.ok) return;
    const recent: CommentNotification[] = await res.json();
    if (recent.length) {
      lastCommentId = recent[recent.length - 1].id;
      pendingCommentNotifications.value.push(...recent);
      commentNotification.value ??= pendingCommentNotifications.value.shift() ?? null;
    }
  } catch { /* retry on the next check */ }
  finally { checkingComments = false; }
}

function dismissCommentNotification() {
  commentNotification.value = pendingCommentNotifications.value.shift() ?? null;
}

async function openCommentedPhoto() {
  const note = commentNotification.value;
  if (!note) return;
  await Promise.all([refreshFamilyPhotos(), refreshMailboxArchive(true)]);
  const path = note.photo_id.startsWith('mailbox:')
    ? `/api/mailbox/attachments/${note.photo_id.slice(8)}`
    : `/api/photos/${note.photo_id}`;
  const memory = libraryMemories.value.find(item => item.image.split('?')[0] === path);
  dismissCommentNotification();
  if (!memory) return;
  exitIdle();
  showAlbum('');
  await openViewer(memory.image);
  commentsOpen.value = true;
}

const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
let clockTimer: number;
let photoTimer: number;
let swipeTimer: number;
let swipePausedUntil = 0;

// --- Idle picture frame (M7) ---
// Per-member settings from Admin → Picture Frame; these defaults apply until they load.
type FrameSettings = { activate_after: number; time_per_photo: number; photo_source: 'all' | 'special'; transition: 'crossfade' | 'slide' | 'none' };
const defaultFrame: FrameSettings = { activate_after: 300, time_per_photo: 8, photo_source: 'all', transition: 'crossfade' };
const frameSettings = ref<FrameSettings>({ ...defaultFrame });
function readFrameSettings(value: any): FrameSettings {
  const within = (n: unknown, min: number, max: number, fallback: number) =>
    Number.isInteger(n) && (n as number) >= min && (n as number) <= max ? n as number : fallback;
  return {
    activate_after: within(value?.activate_after, 30, 3600, defaultFrame.activate_after),
    time_per_photo: within(value?.time_per_photo, 3, 60, defaultFrame.time_per_photo),
    photo_source: value?.photo_source === 'special' ? 'special' : 'all',
    transition: ['crossfade', 'slide', 'none'].includes(value?.transition) ? value.transition : defaultFrame.transition,
  };
}
const idleTimeoutMs = computed(() => frameSettings.value.activate_after * 1000);
const frameIntervalMs = computed(() => frameSettings.value.time_per_photo * 1000);
const idle = ref(false);
const frameIndex = ref(0);
let idleTimer: number;
let frameTimer: number;
let wakeLock: WakeLockSentinel | null = null;
const allFramePhotos = computed(() => photoUploads.value.length ? photoUploads.value : memories.filter(m => m.kind !== 'video'));
const specialFramePhotos = computed(() => specialMemories.value.filter(m => m.kind !== 'video'));
// "Special Memories only" falls back to all photos until a Special Delivery photo arrives, so the frame is never empty.
const framePhotos = computed(() => frameSettings.value.photo_source === 'special' && specialFramePhotos.value.length
  ? specialFramePhotos.value : allFramePhotos.value);
const framePhoto = computed(() => framePhotos.value[frameIndex.value % framePhotos.value.length] ?? memories[0]);

function resetIdleTimer() {
  // If a video is playing, don't start the idle timer
  if (document.querySelector('video:not([paused])')) return;
  window.clearTimeout(idleTimer);
  if (idle.value) {
    idle.value = false;
    releaseWakeLock();
  }
  idleTimer = window.setTimeout(enterIdle, idleTimeoutMs.value);
}

function enterIdle() {
  if (viewer.value?.open || dialog.value?.open) {
    // Don't idle while a viewer or dialog is open; reschedule
    resetIdleTimer();
    return;
  }
  // Don't idle during video playback
  if (document.querySelector('video:not([paused])')) {
    resetIdleTimer();
    return;
  }
  idle.value = true;
  frameIndex.value = Math.floor(Math.random() * framePhotos.value.length);
  startFrameRotation();
  requestWakeLock();
}

function startFrameRotation() {
  window.clearInterval(frameTimer);
  // Always rotate in the picture frame, even with reduced-motion (the crossfade is gentle).
  frameTimer = window.setInterval(() => {
    if (!idle.value || document.hidden) return;
    frameIndex.value = (frameIndex.value + 1) % framePhotos.value.length;
  }, frameIntervalMs.value);
}

// Apply changed timings straight away instead of on the next idle cycle.
watch(() => `${idleTimeoutMs.value}:${frameIntervalMs.value}`, () => {
  if (idle.value) startFrameRotation();
  else resetIdleTimer();
});

function exitIdle() {
  idle.value = false;
  window.clearInterval(frameTimer);
  releaseWakeLock();
  resetIdleTimer();
}

async function requestWakeLock() {
  if (!('wakeLock' in navigator)) return;
  try { wakeLock = await navigator.wakeLock.request('screen'); }
  catch { /* Wake Lock not available or denied */ }
}

function releaseWakeLock() {
  wakeLock?.release().catch(() => {});
  wakeLock = null;
}

// Re-request wake lock when returning to the tab (browsers release it on visibility change)
function handleVisibilityForWakeLock() {
  if (document.hidden) return;
  if (idle.value) requestWakeLock();
}

const idleEvents = ['pointerdown', 'pointermove', 'keydown', 'scroll', 'touchstart'] as const;

// Expose idle controls for automated testing (entering idle is harmless; a tap exits it).
(window as any).__bookers_enterIdle = enterIdle;
(window as any).__bookers_exitIdle = exitIdle;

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

let archiveRequest: Promise<void> | undefined;
let nextArchiveRefresh = 0;
function refreshMailboxArchive(force = false) {
  if (archiveRequest) return archiveRequest;
  if (!force && (document.hidden || Date.now() < nextArchiveRefresh)) return Promise.resolve();
  archiveRequest = mailboxRequest<MailboxNote[]>(mailboxPath + '&scope=memories', undefined, feedRequest.signal)
    .then(received => { archiveNotes.value = received; nextArchiveRefresh = Date.now() + 60_000; })
    .catch(() => { nextArchiveRefresh = Date.now() + 10_000; })
    .finally(() => { archiveRequest = undefined; });
  return archiveRequest;
}
watch(view, active => { if (active === 'albums' || active === 'album') void refreshMailboxArchive(true); });

async function refreshMailbox() {
  if (mailboxLoading.value || document.hidden) return;
  mailboxLoading.value = true;
  mailboxError.value = '';
  try {
    const received = await mailboxRequest<MailboxNote[]>(mailboxPath + '&scope=recent', undefined, feedRequest.signal);
    notes.value = received.map(note => acknowledgedNotes.has(note.id) ? { ...note, read: true } : note);
    const arrivals = notes.value.filter(note => !note.read && !alertedNotes.has(note.id));
    if (props.profile && arrivals.length) {
      arrivals.forEach(note => alertedNotes.add(note.id));
      newDelivery.value = arrivals[0];
    }
    if (newDelivery.value && !notes.value.some(note => note.id === newDelivery.value?.id && !note.read)) {
      newDelivery.value = undefined;
    }
  } catch {
    mailboxError.value = 'Could not refresh your notes. Try again in a moment.';
  } finally {
    mailboxLoading.value = false;
  }
}

async function openMessage(note: MailboxNote) {
  selectedMail.value = note;
  animateMail.value = !note.read;
  if (note.id === newDelivery.value?.id) newDelivery.value = undefined;
  if (note.read) return;
  try {
    // Admin previews track opened letters locally without changing a paired tablet's mailbox.
    if (props.profile) await mailboxRequest('/api/mailbox/read', { id: note.id }, feedRequest.signal);
    acknowledgedNotes.add(note.id);
    notes.value = notes.value.map(item => item.id === note.id ? { ...item, read: true } : item);
  } catch {
    mailboxError.value = 'Could not mark this message as read.';
  }
}

let phoneDeliveryLoading = false;
async function loadPhoneDelivery() {
  if (!memberId || phoneDeliveryLoading || document.hidden) return;
  phoneDeliveryLoading = true;
  try {
    const response = await fetch(sitePath(`/api/send-to-phone?memberId=${memberId}`), { signal: feedRequest.signal });
    phoneDeliveryReady.value = response.ok && (await response.json()).ready === true;
  } catch {
    phoneDeliveryReady.value = false;
  } finally {
    phoneDeliveryLoading = false;
  }
}

async function loadSettings() {
  try {
    const response = await fetch(sitePath(`/api/settings?memberId=${memberId}`), { signal: feedRequest.signal });
    if (response.ok) {
      const data = await response.json();
      whatsappNumber.value = data.whatsapp || '';
      displayName.value = data.displayName || '';
      callZPhotoVersion.value = data.callZPhotoVersion ?? null;
      theme.value = data.theme ?? null;
      frameSettings.value = readFrameSettings(data.frame);
      if (data.trip) {
        tripDepartureDate.value = data.trip.departureDate || '';
        tripDestinationName.value = data.trip.destinationName || '';
        tripDestinationTimezone.value = data.trip.destinationTimezone || '';
        tripDestinationPlace.value = data.trip.destinationPlace ?? null;
        tripTimezone.value = data.trip.timezone || texas;
        tripHasCover.value = data.trip.hasCover ?? false;
      }
    }
  } catch { /* keep whatever we have */ }
}

function callZ() {
  if (whatsappNumber.value) {
    window.open(`https://wa.me/${whatsappNumber.value}`, '_blank', 'noopener');
  } else {
    notice.value = 'Call Z';
    dialog.value?.showModal();
  }
}

let settingsRefreshCount = 0;
function refreshDashboard() {
  void refreshFamilyPhotos();
  void refreshMailbox();
  void refreshMailboxArchive();
  void loadPhoneDelivery();
  if (++settingsRefreshCount % 3 === 0) {
    void loadSettings();
    if (!travelDemo) void refreshTravelSettings();
  }
}

function showNotice(title: typeof notice.value) {
  notice.value = title;
  selectedMail.value = undefined;
  animateMail.value = false;
  dialog.value?.showModal();
  if (title === 'Mailbox') void refreshMailbox();
}

function showMoreMemories() {
  dialog.value?.close();
  showAlbum('special memories');
  void refreshMailboxArchive(true);
}

async function enableDeliveryAlerts() {
  pushBusy.value = true;
  pushStatus.value = '';
  try {
    pushEnabled.value = await enableMailboxPush();
    if (!pushEnabled.value) pushStatus.value = 'Allow notifications in your browser settings to get delivery alerts.';
  } catch {
    pushStatus.value = 'Could not turn on delivery alerts. Please try again.';
  } finally {
    pushBusy.value = false;
  }
}

function openMailboxFromNotification(event?: MessageEvent) {
  if (event && event.data?.type !== 'open-mailbox') return;
  exitIdle();
  viewer.value?.close();
  showNotice('Mailbox');
}

function readNewDelivery() {
  const note = newDelivery.value;
  if (!note) return;
  exitIdle();
  showNotice('Mailbox');
  void openMessage(note);
}

onMounted(() => {
  if (pushSupported) {
    void hasMailboxPush().then(enabled => { pushEnabled.value = enabled; }).catch(() => {});
    navigator.serviceWorker.addEventListener('message', openMailboxFromNotification);
  }
  if (props.profile && params.get('mailbox') === '1') {
    const url = new URL(location.href);
    url.searchParams.delete('mailbox');
    history.replaceState(history.state, '', url);
    openMailboxFromNotification();
  }
  if (travelDemo) void openTravelMap();
  void loadSettings();
  if (!travelDemo) void refreshTravelSettings();
  refreshDashboard();
  feedTimer = window.setInterval(refreshDashboard, 10000);
  commentTimer = window.setInterval(checkNewComments, 10000);
  void checkNewComments();
  document.addEventListener('visibilitychange', checkNewComments);
  document.addEventListener('visibilitychange', refreshDashboard);
  document.addEventListener('visibilitychange', handleVisibilityForWakeLock);
  clockTimer = window.setInterval(() => { now.value = new Date(Date.now() + clockOffset); }, 1000);
  startRotation();
  motion.addEventListener('change', startRotation);
  // Start idle timer and listen for activity
  resetIdleTimer();
  for (const event of idleEvents) window.addEventListener(event, resetIdleTimer, { passive: true });
});
onUnmounted(() => {
  if (pushSupported) navigator.serviceWorker.removeEventListener('message', openMailboxFromNotification);
  feedRequest.abort();
  window.clearInterval(feedTimer);
  window.clearInterval(commentTimer);
  document.removeEventListener('visibilitychange', checkNewComments);
  document.removeEventListener('visibilitychange', refreshDashboard);
  document.removeEventListener('visibilitychange', handleVisibilityForWakeLock);
  window.clearInterval(clockTimer);
  window.clearInterval(photoTimer);
  window.clearInterval(swipeTimer);
  motion.removeEventListener('change', startRotation);
  // Idle cleanup
  window.clearTimeout(idleTimer);
  window.clearInterval(frameTimer);
  for (const event of idleEvents) window.removeEventListener(event, resetIdleTimer);
  releaseWakeLock();
});
</script>

<template>
  <div class="dashboard" :class="{ night, purple: themeName === 'purple', 'family-theme': themeStyle }" :style="themeStyle">
    <aside class="sidebar">
      <div class="brand"><strong>bookers.</strong><small>FAMILY PORTAL</small></div>
      <nav aria-label="Family portal">
        <a href="#" :aria-current="view === 'home' ? 'page' : undefined" @click.prevent="view = 'home'; featured = 0"><House /> Home</a>
        <button :aria-current="view === 'albums' || view === 'album' ? 'page' : undefined" @click="view = 'albums'"><Image /> Family Album</button>
        <button :aria-current="isTravelView ? 'page' : undefined" @click="openTravelMap()"><MapIcon /> Our Travels</button>
      </nav>
      <div class="call-station">
        <img :src="callZPhotoUrl" alt="Portrait of Z" @error="callZPhotoVersion = null" />
        <button :disabled="callQuietHours" :title="callQuietHours ? 'Available after 7 AM' : ''" @click="callZ()"><Video /> Call Z</button>
      </div>
    </aside>

    <Transition name="toast">
      <div v-if="commentNotification" class="comment-toast">
        <button type="button" class="comment-toast-open" @click="openCommentedPhoto">
          <MessageCircle aria-hidden="true" />
          <span><strong>{{ commentNotification.author_name }} commented</strong><span>{{ commentNotification.body }}</span></span>
        </button>
        <button type="button" class="toast-dismiss" aria-label="Dismiss comment notification" @click="dismissCommentNotification">
          <X aria-hidden="true" />
        </button>
        <span class="comment-announcement" role="status">New comment from {{ commentNotification.author_name }}</span>
      </div>
    </Transition>

    <main v-if="view === 'home'">
      <header class="top">
        <div>
          <h1>{{ greeting }}</h1>
          <p>Life by the Bookers</p>
        </div>
        <button class="mail" @click="showNotice('Mailbox')"><Mail /> Mailbox{{ unreadNotes ? ' (' + unreadNotes + ')' : '' }}</button>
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
        <section class="location" :class="showTripCountdown ? 'location-countdown' : 'location-current'" :aria-label="showTripCountdown ? 'Upcoming trip' : 'Family location and time'">
          <img :src="tripCoverUrl" :alt="showTripCountdown ? destinationLabel : currentLocationLabel" />
          <div class="location-info">
            <template v-if="showTripCountdown">
              <span class="muted">OUR NEXT ADVENTURE</span>
              <strong class="clock">{{ daysLeft }} {{ daysLeft === 1 ? 'day' : 'days' }}</strong>
              <strong>Until {{ destinationLabel }}</strong>
              <span class="muted">{{ formattedDepartureDate }}</span>
              <a v-if="tripMapPlace" href="#travels" @click.prevent="openTripMap"><MapPin /> View on map</a>
            </template>
            <template v-else>
              <span class="muted location-current-label">WHERE WE ARE NOW</span>
              <div class="location-clock">
                <Moon v-if="night" class="moon" aria-label="Night" />
                <Sun v-else class="sun" aria-label="Day" />
                <strong class="clock">{{ clock }}</strong>
              </div>
              <span class="muted">{{ weekday }} {{ dayPart }}</span>
              <strong>{{ currentLocationLabel }}</strong>
              <a href="#travels" @click.prevent="openTravelMap(Boolean(familyDestination.point))"><MapPin /> Current Location</a>
            </template>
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
        <button class="mail" @click="showNotice('Mailbox')"><Mail /> Mailbox{{ unreadNotes ? ' (' + unreadNotes + ')' : '' }}</button>
      </header>
      <TravelMap v-if="view === 'travels'" :places="travelPlaces" :selected="selectedPlace"
        :current="familyDestination" :settings="travelSettings" :focus-key="mapFocusKey" @find="openTravelMap(true)" @select="openPlaceKey = $event"
        @gallery="view = 'travel-gallery'" @memory="openViewer" />
      <div v-else class="album-body">
        <div v-if="view === 'albums'">
          <ul class="album-cards album-featured" aria-label="Featured albums">
            <li v-for="album in albums.slice(0, 2)" :key="album.key">
              <button @click="showAlbum(album.key)">
                <span class="cover">
                  <AlbumThumbnail :memory="albumCover(album)" :position="album.key ? albumCover(album)?.albumCoverPosition : undefined" decorative />
                  <span v-if="albumCover(album)?.kind === 'video'" class="play-badge" aria-hidden="true"><Play /></span>
                </span>
                <strong>{{ album.title }}</strong>
                <span class="count">{{ countLabel(album.memories) }}</span>
              </button>
            </li>
          </ul>
          <ul v-if="albums.length > 2" class="album-cards album-rest" aria-label="More albums">
            <li v-for="album in albums.slice(2)" :key="album.key">
              <button @click="showAlbum(album.key)">
                <span class="cover">
                  <AlbumThumbnail :memory="albumCover(album)" :position="album.key ? albumCover(album)?.albumCoverPosition : undefined" decorative />
                  <span v-if="albumCover(album)?.kind === 'video'" class="play-badge" aria-hidden="true"><Play /></span>
                </span>
                <strong>{{ album.title }}</strong>
                <span class="count">{{ countLabel(album.memories) }}</span>
              </button>
            </li>
          </ul>
        </div>
        <template v-else>
          <div v-if="view === 'travel-gallery'" class="travel-gallery-nav">
            <button class="back-link" @click="openTravelMap()"><ChevronLeft /> Back to map</button>
            <a href="#albums" @click.prevent="view = 'albums'">Browse all albums</a>
          </div>
          <div v-else class="album-toolbar">
            <button class="back-link" @click="view = 'albums'"><ChevronLeft /> All albums</button>
            <div class="album-download-actions">
              <button v-if="selectingPhotos" type="button" @click="clearPhotoSelection">Cancel selection</button>
              <button v-else-if="albumHasPhotos" type="button" @click="selectingPhotos = true">Select photos</button>
              <form :action="sitePath('/api/album-download')" method="post">
                <input type="hidden" name="memberId" :value="memberId" />
                <input type="hidden" name="album" :value="currentAlbum.title + (selectingPhotos ? ' selected photos' : '')" />
                <input v-for="item in albumDownloadItems" :key="item.image" type="hidden" name="item" :value="item.image" />
                <button type="submit" :disabled="!albumDownloadItems.length">
                  <Download aria-hidden="true" />
                  {{ selectingPhotos ? 'Download selected (' + albumDownloadItems.length + ')' : 'Download album' }}
                </button>
              </form>
            </div>
          </div>
          <p v-if="view === 'album' && !collectionMemories.length">No memories in this album yet.</p>
          <ul class="album-grid" :aria-label="collectionTitle">
            <li v-for="memory in collectionMemories" :key="memory.image">
              <button :aria-label="`${selectingPhotos && memory.kind !== 'video' ? 'Select' : 'Open'} ${memory.kind === 'video' ? 'video' : 'photo'}: ${memory.caption}`"
                :disabled="selectingPhotos && memory.kind === 'video'"
                :aria-pressed="selectingPhotos && memory.kind !== 'video' ? selectedPhotos.has(memory.image) : undefined"
                @click="chooseAlbumMemory(memory)">
                <AlbumThumbnail :memory="memory" />
                <span v-if="selectingPhotos && memory.kind !== 'video'" class="album-select-mark" aria-hidden="true">
                  <Check v-if="selectedPhotos.has(memory.image)" />
                </span>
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
          <div class="viewer-photo-actions">
            <SendToPhoneButton v-if="viewed.kind !== 'video'" :key="viewed.image"
              :image="viewed.image" :member-id="memberId" :ready="phoneDeliveryReady" />
            <SavePhotoButton v-if="viewed.kind !== 'video'" :key="viewed.image" :url="photo(viewed.image)" :name="viewed.alt" />
            <a v-else class="viewer-download" :href="viewerDownload.href" :download="viewerDownload.name">
              <Download aria-hidden="true" /> Download video
            </a>
          </div>
          <button v-if="commentEndpoint" type="button" class="viewer-comments-toggle" :aria-expanded="commentsOpen" aria-controls="viewer-comments" @click="commentsOpen = !commentsOpen">
            <MessageCircle aria-hidden="true" />
            {{ commentsOpen ? 'Hide comments' : comments.length ? `${comments.length} comment${comments.length === 1 ? '' : 's'}` : 'Comment' }}
          </button>
        </footer>
        <section v-if="commentEndpoint" v-show="commentsOpen" id="viewer-comments" class="viewer-comments" aria-label="Comments">
          <ul v-if="comments.length" class="comment-list">
            <li v-for="c in comments" :key="c.id" :class="{ 'comment-admin': c.author_role === 'admin' }">
              <strong>{{ c.author_name }}</strong>
              <span class="comment-time">{{ commentTime(c.created) }}</span>
              <p>{{ c.body }}</p>
            </li>
          </ul>
          <p v-else-if="!commentError" class="comment-empty">No comments yet.</p>
          <p v-if="commentError" class="comment-error" role="alert">{{ commentError }}</p>
          <form class="comment-form" @submit.prevent="postComment">
            <input v-model="commentText" type="text" aria-label="Write a comment" placeholder="Write a comment…" maxlength="500" :disabled="commentSending" />
            <button type="submit" :disabled="!commentText.trim() || commentSending" aria-label="Send comment"><Send /></button>
          </form>
        </section>
      </template>
    </dialog>

    <dialog ref="dialog" :class="{ 'mailbox-dialog': notice === 'Mailbox' }"
      :aria-label="notice" @click.self="dialog?.close()">
      <template v-if="notice === 'Mailbox'">
        <header class="mailbox-header">
          <h2>Mailbox</h2>
          <span v-if="unreadNotes" class="mailbox-unread-count">{{ unreadNotes }} new {{ unreadNotes === 1 ? 'message' : 'messages' }}</span>
        </header>
        <div v-if="pushSupported && !pushEnabled || pushStatus || mailboxError" class="mailbox-status">
          <button v-if="pushSupported && !pushEnabled" type="button" :disabled="pushBusy" @click="enableDeliveryAlerts">Turn on delivery alerts</button>
          <p v-if="pushStatus" role="status">{{ pushStatus }}</p>
          <p v-if="mailboxError" role="status">{{ mailboxError }}</p>
        </div>
        <div class="mailbox-layout" :class="{ 'mailbox-reading': readingMail }">
          <section class="mailbox-list" aria-label="Messages">
            <template v-if="unreadMail.length">
              <h3>Special Deliveries</h3>
              <ul class="mailbox-notes">
                <li v-for="note in unreadMail" :key="note.id">
                  <button type="button" class="mail-letter-button mailbox-new" :aria-label="'Open ' + (note.subject || 'Special message') + ' from ' + note.sender"
                    :aria-pressed="readingMail?.id === note.id" @click="openMessage(note)">
                    <span class="mail-envelope" aria-hidden="true">
                      <span class="mail-envelope-paper"></span><span class="mail-envelope-front"></span>
                      <span class="mail-envelope-flap"></span><span class="mail-envelope-seal">♥</span>
                    </span>
                    <span class="mailbox-row-copy">
                      <strong>{{ note.subject || 'Special message' }}</strong>
                      <small>From {{ note.sender }} · {{ memoryDateLabel(note.created, familyToday, zone) }}</small>
                      <small>Tap to open</small>
                    </span>
                  </button>
                </li>
              </ul>
            </template>
            <h3>Recent Messages</h3>
            <p v-if="mailboxLoading && !notes.length" role="status">Opening your mailbox…</p>
            <p v-else-if="!recentMail.length" class="mailbox-empty">No opened messages in the last 30 days.</p>
            <ul v-else class="mailbox-notes mailbox-history">
              <li v-for="note in recentMail" :key="note.id">
                <button type="button" class="mailbox-history-row" :aria-label="'Open ' + (note.subject || 'Special message') + ' from ' + note.sender"
                  :aria-pressed="readingMail?.id === note.id" @click="openMessage(note)">
                  <MailOpen aria-hidden="true" />
                  <span class="mailbox-row-copy">
                    <strong>{{ note.subject || 'Special message' }}</strong>
                    <small>{{ note.sender }} · {{ memoryDateLabel(note.created, familyToday, zone) }}</small>
                  </span>
                  <ChevronRight aria-hidden="true" />
                </button>
              </li>
            </ul>
          </section>
          <section class="mailbox-reader" aria-label="Selected message">
            <button v-if="readingMail" type="button" class="mailbox-back" @click="selectedMail = undefined"><ChevronLeft /> Back to messages</button>
            <MailboxLetter v-if="readingMail" :key="readingMail.id" :note="readingMail" :member-id="memberId"
              :phone-delivery-ready="phoneDeliveryReady" :animate="animateMail"
              :date-label="memoryDateLabel(readingMail.created, familyToday, zone)" />
            <div v-else class="mailbox-reader-empty"><MailOpen aria-hidden="true" /><p>Select a message to read it.</p></div>
          </section>
        </div>
        <footer class="mailbox-footer">
          <button class="mailbox-more" type="button" @click="showMoreMemories">View All Memories <ArrowRight /></button>
          <form method="dialog"><button autofocus>Close</button></form>
        </footer>
      </template>
      <template v-else>
        <h2>{{ notice }}</h2>
        <p>Calling hasn't been set up yet. Ask your family to add a WhatsApp number in the admin settings.</p>
        <form method="dialog"><button autofocus>Close</button></form>
      </template>
    </dialog>

    <MailboxDeliveryBanner v-if="newDelivery" :note="newDelivery"
      @open="readNewDelivery" @dismiss="newDelivery = undefined" />

    <Transition name="frame-fade">
      <div v-if="idle" class="idle-frame" :data-transition="frameSettings.transition" role="presentation" aria-label="Picture frame — tap to return" @pointerdown.prevent="exitIdle">
        <img :key="framePhoto.image" :src="photo(framePhoto.image)" :alt="framePhoto.alt" />
        <footer class="frame-caption">
          <strong>{{ framePhoto.caption }}</strong>
          <small>Tap anywhere to return</small>
        </footer>
      </div>
    </Transition>
  </div>
</template>


