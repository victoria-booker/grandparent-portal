<script setup lang="ts">
import { computed, ref } from 'vue';
import { MapPin } from 'lucide-vue-next';
import type { SavedPlace } from './travels';
import { travelRequest } from './travelApi';

const props = withDefaults(defineProps<{ label?: string; disabled?: boolean }>(), { label: 'Location (optional)' });
const query = defineModel<string>('query', { required: true });
const place = defineModel<SavedPlace | null>('place', { required: true });
const results = ref<SavedPlace[]>([]);
const searched = ref('');
const error = ref('');
const empty = ref('');
const pending = defineModel<boolean>('busy', { default: false });
const disabled = computed(() => props.disabled || pending.value);

function editLocation(event: Event) {
  query.value = (event.target as HTMLInputElement).value;
  place.value = null;
  results.value = [];
  empty.value = '';
  error.value = '';
}

async function showPlaces(savedOnly = false) {
  if (disabled.value || (!savedOnly && query.value.trim().length < 2)) return;
  pending.value = true;
  error.value = '';
  empty.value = '';
  results.value = [];
  searched.value = savedOnly ? '' : query.value.trim();
  try {
    results.value = savedOnly
      ? await travelRequest<SavedPlace[]>('/api/admin/travel/places')
      : await travelRequest<SavedPlace[]>('/api/admin/travel/search', { query: searched.value });
    if (!results.value.length) empty.value = savedOnly ? 'No saved places yet.' : 'No matching city or region.';
  } catch (failure) {
    error.value = (failure as Error).message;
  } finally {
    pending.value = false;
  }
}

async function choose(result: SavedPlace) {
  if (disabled.value) return;
  pending.value = true;
  error.value = '';
  try {
    const saved = await travelRequest<SavedPlace>('/api/admin/travel/places', { id: result.id, query: searched.value });
    query.value = saved.label;
    place.value = saved;
    results.value = [];
  } catch (failure) {
    error.value = (failure as Error).message;
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <div class="place-picker">
    <label>{{ label }}
      <input :value="query" :disabled="disabled" :maxlength="place ? 240 : 100"
        placeholder="City or region" @input="editLocation" @keydown.enter.prevent="showPlaces()" />
    </label>
    <div class="place-actions">
      <button type="button" :disabled="disabled || query.trim().length < 2" @click="showPlaces()">Find on map</button>
      <button type="button" :disabled="disabled" @click="showPlaces(true)">Saved places</button>
    </div>
    <p v-if="place" class="place-confirmed"><MapPin /> {{ place.label }}</p>
    <p v-else class="admin-subtle">Use a city or region. Text alone adds a label, while a confirmed place adds a pin.</p>
    <p v-if="error" class="admin-error" role="alert">{{ error }}</p>
    <p v-else-if="empty" role="status">{{ empty }}</p>
    <ul v-if="results.length" class="place-results" aria-label="Choose a place">
      <li v-for="result in results" :key="result.id">
        <button type="button" :disabled="disabled" @click="choose(result)">{{ result.label }}</button>
      </li>
    </ul>
    <p class="place-credit">Place search by <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a></p>
  </div>
</template>
