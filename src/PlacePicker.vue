<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import { ChevronDown, ChevronRight, MapPin, Search } from 'lucide-vue-next';
import { shortPlaceLabel, type SavedPlace } from './travels';
import { travelRequest } from './travelApi';

const props = withDefaults(defineProps<{ label?: string; disabled?: boolean; requirePlace?: boolean; emptyLabel?: string; hideTrigger?: boolean; commit?: (location: string, place: SavedPlace | null) => Promise<void> }>(), {
  label: 'Location (optional)', emptyLabel: 'Choose a location',
});
const query = defineModel<string>('query', { required: true });
const place = defineModel<SavedPlace | null>('place', { required: true });
const pending = defineModel<boolean>('busy', { default: false });
const titleId = useId();
const dialog = ref<HTMLDialogElement>();
const search = ref('');
const savedPlaces = ref<SavedPlace[]>([]);
const results = ref<SavedPlace[]>([]);
const searched = ref('');
const error = ref('');
const disabled = computed(() => props.disabled || pending.value);
const placeLimit = 6;
const matchingPlaces = computed(() => {
  if (searched.value) return results.value;
  const text = search.value.trim().toLowerCase();
  return savedPlaces.value.filter(place => place.label.toLowerCase().includes(text) || place.name.toLowerCase().includes(text));
});
const visiblePlaces = computed(() => matchingPlaces.value.slice(0, placeLimit));
const emptyMessage = computed(() => searched.value ? 'No matching city or region.'
  : search.value.trim() ? 'No saved places match. Use the search button to find a new place.'
  : 'No saved places yet.');

function filterSavedPlaces() {
  searched.value = '';
  error.value = '';
}

function showAllSavedPlaces() {
  search.value = '';
  filterSavedPlaces();
}

function open() {
  showAllSavedPlaces();
  dialog.value?.showModal();
  void showPlaces(true);
}

defineExpose({ open });

async function showPlaces(savedOnly = false) {
  if (disabled.value || (!savedOnly && search.value.trim().length < 2)) return;
  pending.value = true;
  error.value = '';
  results.value = [];
  searched.value = savedOnly ? '' : search.value.trim();
  try {
    if (savedOnly) savedPlaces.value = await travelRequest<SavedPlace[]>('/api/admin/travel/places');
    else results.value = await travelRequest<SavedPlace[]>('/api/admin/travel/search', { query: searched.value });
  } catch (failure) {
    error.value = (failure as Error).message;
  } finally {
    pending.value = false;
  }
}

async function applySelection(resolve: () => Promise<{ location: string; saved: SavedPlace | null }>) {
  if (disabled.value) return;
  pending.value = true;
  error.value = '';
  try {
    const { location, saved } = await resolve();
    await props.commit?.(location, saved);
    query.value = location;
    place.value = saved;
    dialog.value?.close();
  } catch (failure) {
    error.value = (failure as Error).message;
  } finally {
    pending.value = false;
  }
}

function choose(result: SavedPlace) {
  return applySelection(async () => {
    const saved = searched.value
      ? await travelRequest<SavedPlace>('/api/admin/travel/places', { id: result.id, query: searched.value })
      : result;
    return { location: saved.label, saved };
  });
}

function useLabel() {
  return applySelection(async () => ({ location: search.value.trim(), saved: null }));
}

function clear() {
  return applySelection(async () => ({ location: '', saved: null }));
}
</script>

<template>
  <div class="place-picker">
    <span v-if="!hideTrigger" class="admin-dropdown-label">{{ label }}</span>
    <button v-if="!hideTrigger" type="button" class="admin-dropdown-trigger place-trigger" :aria-label="label"
      :aria-description="place?.label || query || emptyLabel" aria-haspopup="dialog" :disabled="disabled" @click="open">
      <span><MapPin v-if="place" aria-hidden="true" />{{ place ? shortPlaceLabel(place) : query || emptyLabel }}</span>
      <ChevronDown aria-hidden="true" />
    </button>
    <dialog ref="dialog" class="admin-dialog place-dialog" :aria-labelledby="titleId"
      @cancel="pending && $event.preventDefault()">
      <div class="dialog-body">
        <h2 :id="titleId">Choose a location</h2>
        <div class="place-search">
          <label>City or region
            <input v-model="search" :disabled="disabled" maxlength="100" placeholder="e.g. Dallas"
              :aria-describedby="savedPlaces.length ? `${titleId}-hint` : undefined"
              autofocus @input="filterSavedPlaces" @keydown.enter.stop.prevent="showPlaces()" />
          </label>
          <button class="admin-primary" type="button" aria-label="Search places" title="Search places"
            :disabled="disabled || search.trim().length < 2" @click="showPlaces()">
            <Search aria-hidden="true" />
          </button>
        </div>
        <p v-if="savedPlaces.length" :id="`${titleId}-hint`" class="admin-subtle">Type to search saved locations.</p>
        <div v-if="searched" class="place-actions">
          <button type="button" :disabled="disabled" @click="showAllSavedPlaces">Back to saved places</button>
        </div>
        <p v-if="pending" role="status">Loading locations…</p>
        <p v-else-if="error" class="admin-error" role="alert">{{ error }}</p>
        <p v-else-if="!visiblePlaces.length" role="status">{{ emptyMessage }}</p>
        <h3 v-if="!pending && visiblePlaces.length">{{ searched ? 'Search results' : search.trim() ? 'Saved places' : 'Recently saved' }}</h3>
        <ul v-if="!pending && visiblePlaces.length" class="place-results" :aria-label="searched ? 'Search results' : 'Saved places'">
          <li v-for="result in visiblePlaces" :key="result.id">
            <button type="button" :disabled="disabled" :title="result.label"
              :aria-current="place?.id === result.id ? 'true' : undefined" @click="choose(result)">
              <MapPin aria-hidden="true" />
              <span>{{ shortPlaceLabel(result) }}</span>
              <ChevronRight aria-hidden="true" />
            </button>
          </li>
        </ul>
        <p v-if="!pending && search.trim() && matchingPlaces.length > placeLimit" class="admin-subtle">
          Use a more specific search to see other matches.
        </p>
        <div class="place-actions">
          <button v-if="!requirePlace" type="button" :disabled="disabled || !search.trim()" @click="useLabel">Use text only</button>
          <button v-if="!requirePlace && query" type="button" class="place-clear" :disabled="disabled" @click="clear">Clear location</button>
          <button type="button" :disabled="pending" @click="dialog?.close()">Cancel</button>
        </div>
        <p class="place-credit"><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a></p>
      </div>
    </dialog>
  </div>
</template>
