<script setup lang="ts">
import { computed } from 'vue';
import AdminDropdown from './AdminDropdown.vue';

const props = defineProps<{ members: { id: number; name: string }[]; multiple?: boolean; disabled?: boolean }>();
const selected = defineModel<number[] | null>({ required: true });
const summary = computed(() => selected.value === null ? 'Everyone'
  : props.members.filter(member => selected.value?.includes(member.id)).map(member => member.name).join(', ') || 'Choose recipients');
const multiSelect = computed(() => props.multiple && props.members.length > 2);

const options = computed(() => [
  { value: '', label: 'Everyone' },
  ...props.members.map(member => ({ value: String(member.id), label: member.name })),
]);
const selectedValues = computed(() => selected.value?.map(String) ?? ['']);

function choose(value: string) {
  const id = value ? Number(value) : null;
  if (id === null || !multiSelect.value) {
    selected.value = id === null ? null : [id];
    return;
  }
  const ids = selected.value ?? [];
  const next = ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id];
  selected.value = next.length === props.members.length ? null : next;
}

</script>

<template>
  <AdminDropdown label="To" show-label :summary="summary" :options="options"
    :selected-values="selectedValues" :multiple="multiSelect" :disabled="disabled" @update:model-value="choose" />
</template>
