<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref } from 'vue';
import { accessRequest } from './access';
import type { Session } from './access';
import { pagePath, sitePath } from './paths';
import './admin.css';

const adminPage = pagePath === '/admin' || pagePath.startsWith('/admin/');
const wantsPairing = pagePath === '/pair';
const Admin = defineAsyncComponent(() => import('./Admin.vue'));
const Home = defineAsyncComponent(() => import('./Home.vue'));
const session = ref<Session | null>(null);
// Only an authenticated admin preview can use a local, same-origin draft photo.
// The fragment is never sent to the server.
const draftCallZPhoto = computed(() => {
  if (session.value?.role !== 'admin') return undefined;
  const draft = new URLSearchParams(location.hash.slice(1)).get('call-z-photo-preview');
  return draft?.startsWith('blob:' + location.origin + '/') ? draft : undefined;
});
const loaded = ref(false);
const loadFailed = ref(false);
const activating = ref(false);
const name = ref('Victoria');
const password = ref('');
const code = ref('');
const error = ref('');
const busy = ref(false);
const unpaired = ref(false);
let pairedCheck: number;

// A tablet that was unpaired from the admin page should drop back to the pairing form.
async function checkStillPaired() {
  if (adminPage || session.value?.role !== 'tablet') return;
  try {
    const response = await fetch(sitePath('/api/session'));
    if (!response.ok) return;
    if (!(await response.json())) {
      session.value = null;
      unpaired.value = true;
    }
  } catch {
    // Keep the current screen if the check fails; the next check will try again.
  }
}
function checkWhenVisible() {
  if (!document.hidden) void checkStillPaired();
}

async function loadSession() {
  loadFailed.value = false;
  try {
    const response = await fetch(sitePath('/api/session'));
    if (!response.ok) throw new Error();
    session.value = await response.json();
  } catch {
    loadFailed.value = true;
  } finally {
    loaded.value = true;
  }
}
onMounted(() => {
  void loadSession();
  pairedCheck = window.setInterval(checkWhenVisible, 30_000);
  document.addEventListener('visibilitychange', checkWhenVisible);
});
onUnmounted(() => {
  window.clearInterval(pairedCheck);
  document.removeEventListener('visibilitychange', checkWhenVisible);
});

async function submit() {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    const action = adminPage ? activating.value ? 'activate' : 'sign-in' : 'pair';
    session.value = await accessRequest<Session>(action, { name: name.value, password: password.value, code: code.value });
    password.value = '';
    code.value = '';
    if (!adminPage) history.replaceState(null, '', sitePath('/'));
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : 'Try again in a moment.';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Admin v-if="loaded && !loadFailed && adminPage && session?.role === 'admin'" :account="session.subject" />
  <Home v-else-if="loaded && !loadFailed && !adminPage && !wantsPairing && session" :profile="session.role === 'tablet' ? session.subject : undefined" :draft-call-z-photo="draftCallZPhoto" />
  <Home v-else-if="loaded && !loadFailed && wantsPairing && session?.role === 'tablet'" :profile="session.subject" />
  <main v-else class="bookers-admin">
    <header class="admin-header"><a :href="sitePath('/')">bookers.</a></header>
    <p v-if="!loaded" role="status">Opening Bookers…</p>
    <template v-else-if="loadFailed">
      <p role="alert">Bookers couldn’t connect. Try again in a moment.</p>
      <button class="admin-primary" type="button" @click="loadSession">Try again</button>
    </template>
    <template v-else>
      <h1>{{ adminPage ? activating ? 'Set up your account' : 'Admin sign-in' : unpaired ? 'Re-pair this tablet' : 'Pair this tablet' }}</h1>
      <p v-if="unpaired && !adminPage" role="status">This tablet is no longer paired. Enter the new pairing code we sent you.</p>
      <form class="share-form" @submit.prevent="submit">
        <label v-if="adminPage && !activating">Name
          <select v-model="name" autocomplete="username"><option>Victoria</option><option>Bobby</option></select>
        </label>
        <label v-if="activating || !adminPage">{{ adminPage ? 'Setup code' : 'Tablet pairing code' }}
          <input v-model.trim="code" required maxlength="40" autocapitalize="characters" spellcheck="false" />
        </label>
        <label v-if="adminPage">{{ activating ? 'Create a password' : 'Password' }}
          <input v-model="password" type="password" required minlength="12" maxlength="128"
            :autocomplete="activating ? 'new-password' : 'current-password'" />
        </label>
        <p v-if="error" class="admin-error" role="alert">{{ error }}</p>
        <button class="admin-primary" :disabled="busy">{{ busy ? 'One moment…' : adminPage ? activating ? 'Create account' : 'Sign in' : 'Pair tablet' }}</button>
      </form>
      <div class="access-links">
        <button v-if="adminPage" type="button" @click="activating = !activating; error = ''">
          {{ activating ? 'Back to sign-in' : 'I have a setup code' }}
        </button>
        <a v-else :href="sitePath('/admin')">Admin sign-in</a>
      </div>
    </template>
  </main>
</template>

