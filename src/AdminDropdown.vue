<script setup lang="ts">
import { Check, ChevronDown } from 'lucide-vue-next';
import { computed, ref, useId } from 'vue';

const props = defineProps<{
  label: string;
  options: { value: string; label: string }[];
  modelValue?: string;
  selectedValues?: string[];
  summary?: string;
  showLabel?: boolean;
  multiple?: boolean;
  disabled?: boolean;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();
const id = useId();
const open = ref(false);
const trigger = ref<HTMLButtonElement>();
const summary = computed(() => props.summary ?? props.options.find(option => option.value === props.modelValue)?.label ?? props.label);

function close() {
  open.value = false;
  trigger.value?.focus();
}

function toggle() {
  trigger.value?.focus();
  open.value = !open.value;
}

function choose(value: string) {
  emit('update:modelValue', value);
  if (!props.multiple || value === '') close();
}

function isSelected(value: string) {
  return props.selectedValues?.includes(value) ?? props.modelValue === value;
}

function leave(event: FocusEvent) {
  if (event.currentTarget instanceof HTMLElement && event.relatedTarget instanceof Node &&
    event.currentTarget.contains(event.relatedTarget)) return;
  open.value = false;
}
</script>

<template>
  <div class="admin-dropdown" @focusout="leave" @keydown.esc.stop.prevent="close">
    <span v-if="showLabel" class="admin-dropdown-label">{{ label }}</span>
    <button ref="trigger" type="button" class="admin-dropdown-trigger"
      :aria-label="label === 'To' ? `To ${summary}` : label"
      :aria-description="label === 'To' ? undefined : summary" :aria-expanded="open" :aria-controls="id"
      :disabled="disabled" @click="toggle">
      <span>{{ summary }}</span><ChevronDown aria-hidden="true" />
    </button>
    <div v-show="open" :id="id" class="admin-dropdown-options" role="group" :aria-label="label" @mousedown.prevent>
      <button v-for="option in options" :key="option.value" type="button"
        :aria-pressed="isSelected(option.value)" :disabled="disabled" @click="choose(option.value)">
        {{ option.label }} <Check v-if="isSelected(option.value)" aria-hidden="true" />
      </button>
      <button v-if="multiple" type="button" :disabled="disabled" @click="close">Done</button>
    </div>
  </div>
</template>
