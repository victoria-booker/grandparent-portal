<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { ArrowLeft, ArrowRight, ImagePlus, Images, Tablet } from 'lucide-vue-next';
import { accessRequest } from './access';
import { pagePath, sitePath } from './paths';
import './admin.css';

const props = defineProps<{ account: string }>();

interface Entry {
  id: string;
  caption: string;
  sender: string;
  album: string;
  location: string;
  granny_v: number;
  granny_c: number;
}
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
const asZ = ref(false);
const caption = ref('');
const album = ref('');
const place = ref('');
const selected = ref<File>();
const photoPreview = ref('');
watch(selected, (file, _, cleanup) => {
  photoPreview.value = file ? URL.createObjectURL(file) : '';
  const url = photoPreview.value;
  if (url) cleanup(() => URL.revokeObjectURL(url));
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

// Pairing happens on the tablet, so the admin page re-checks while it is open.
const pairingRefresh = window.setInterval(() => {
  if (!document.hidden) void loadPairing();
}, 30_000);
function refreshOnReturn() {
  if (!document.hidden) void loadPairing();
}
onMounted(() => {
  void loadPairing();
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
onMounted(loadLibrary);

async function choosePhoto(event: Event) {
  const selection = ++fileSelection;
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  selected.value = undefined;
  error.value = '';
  checkingPhoto.value = false;
  if (!file) return;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 12 * 1024 * 1024) {
    error.value = 'Choose a JPEG, PNG, or WebP photo under 12 MB.';
    input.value = '';
    return;
  }
  checkingPhoto.value = true;
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (selection !== fileSelection) return;
    orientation.value = image.naturalHeight > image.naturalWidth ? 'portrait' : 'landscape';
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
  if (saving.value || checkingPhoto.value) return;
  error.value = '';
  status.value = '';
  if (!selected.value || !recipients.value.length) {
    error.value = 'Choose a photo and at least one recipient.';
    return;
  }
  saving.value = true;
  const form = new FormData();
  form.set('photo', selected.value);
  form.set('orientation', orientation.value);
  form.set('caption', caption.value);
  form.set('sender', asZ.value ? 'Z' : props.account);
  form.set('album', album.value);
  form.set('location', place.value);
  recipients.value.forEach(recipient => form.append('recipient', recipient));
  const audience = everyone.value ? 'Granny C and Granny V' : recipients.value[0] === 'c' ? 'Granny C' : 'Granny V';
  try {
    const response = await fetch(sitePath('/api/admin/photos'), {
      method: 'POST', headers: { 'X-Bookers-Upload': '1' }, body: form,
    });
    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.error);
    }
    status.value = `Memory shared with ${audience}.`;
    selected.value = undefined;
    caption.value = '';
    album.value = '';
    place.value = '';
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
    <template v-if="share">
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
          <ImagePlus v-else />
          <span class="upload-copy">
            <strong>{{ checkingPhoto ? 'Checking photo…' : selected?.name || 'Choose a photo' }}</strong>
            <small>{{ selected ? 'Tap to choose a different photo' : 'JPEG, PNG, or WebP · Up to 12 MB' }}</small>
          </span>
          <input type="file" aria-label="Choose a photo" accept="image/jpeg,image/png,image/webp" :disabled="saving" @change="choosePhoto" />
        </label>
        <label>Caption <span class="admin-subtle">(optional)</span>
          <textarea v-model="caption" maxlength="240" rows="2" placeholder="Add a little context…" :disabled="saving" />
        </label>
        <label>Album <span class="admin-subtle">(optional)</span>
          <input v-model="album" maxlength="100" placeholder="For example, Family adventures" :disabled="saving" />
        </label>
        <label>Location <span class="admin-subtle">(optional)</span>
          <input v-model="place" maxlength="100" placeholder="Where was this taken?" :disabled="saving" />
        </label>
        <p>Posting as <strong>{{ account }}</strong></p>
        <label class="as-z"><input v-model="asZ" type="checkbox" :disabled="saving" /> Send as Z instead</label>
        <p v-if="error" class="admin-error" role="alert">{{ error }}</p>
        <button class="admin-primary" :disabled="saving || checkingPhoto">
          {{ saving ? 'Sharing…' : 'Share memory' }} <ArrowRight v-if="!saving" />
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
      <section class="published" aria-labelledby="published-heading">
        <h2 id="published-heading">Shared memories</h2>
        <p v-if="libraryError" class="admin-error" role="alert">{{ libraryError }}</p>
        <p v-else-if="!items.length" class="admin-subtle">Your shared photos will appear here.</p>
        <ul v-else>
          <li v-for="item in items" :key="item.id">
            <img :src="sitePath(`/api/photos/${item.id}?granny=${item.granny_v ? 'v' : 'c'}`)" alt="" loading="lazy" />
            <div><strong>{{ item.caption }}</strong>
              <p>{{ item.sender }} · {{ item.granny_v && item.granny_c ? 'Everyone' : item.granny_v ? 'Granny V' : 'Granny C' }}</p>
            </div>
          </li>
        </ul>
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
    </template>
    <p v-if="pairError" class="admin-error" role="alert">{{ pairError }}</p>
  </main>
</template>
