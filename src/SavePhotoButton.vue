<script setup lang="ts">
import { ref } from 'vue';
import { ImageDown } from 'lucide-vue-next';

const props = defineProps<{ url: string; name?: string }>();
const loading = ref(false);
const hint = ref(false);
const ready = ref<File>();
const canShare = typeof navigator.canShare === 'function' && typeof navigator.share === 'function';

async function save() {
  if (loading.value) return;
  if (!canShare) {
    hint.value = true;
    return;
  }
  loading.value = true;
  try {
    if (!ready.value) {
      const response = await fetch(props.url);
      if (!response.ok) throw new Error('Photo unavailable');
      const blob = await response.blob();
      if (!blob.type.startsWith('image/')) throw new Error('Photo unavailable');
      const extension = blob.type.split('/')[1].replace('jpeg', 'jpg');
      const name = (props.name || 'Family photo').replace(/\.[a-z\d]+$/i, '');
      ready.value = new File([blob], name + '.' + extension, { type: blob.type });
    }
    const data = { files: [ready.value] };
    if (!navigator.canShare(data)) {
      hint.value = true;
    } else if (navigator.userActivation?.isActive !== false) {
      await navigator.share(data);
    }
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) hint.value = true;
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <button v-if="canShare && !hint" type="button" :disabled="loading" @click="save">
    <ImageDown aria-hidden="true" /> {{ loading ? 'Preparing photo…' : 'Save photo' }}
  </button>
  <a v-else :href="url" target="_blank" rel="noopener" @click="hint = true">
    <ImageDown aria-hidden="true" /> Open photo to save
  </a>
  <small v-if="hint" role="status">Touch and hold the open photo, then choose the save option on your device.</small>
  <small v-else-if="ready && !loading">
    Choose a photo-saving option in the share menu.
    <a class="photo-fallback" :href="url" target="_blank" rel="noopener" @click="hint = true">Open photo instead</a>
  </small>
</template>

<style scoped>
button, a {
  display: inline-flex;
  align-items: center;
  gap: .45rem;
  min-height: 44px;
  padding: .5rem .8rem;
  border: 0;
  border-radius: .5rem;
  background: var(--action);
  color: #fff;
  font: inherit;
  text-decoration: none;
}
small { flex-basis: 100%; }
.photo-fallback { padding: 0 .3rem; background: transparent; color: inherit; font-weight: 600; }
</style>
