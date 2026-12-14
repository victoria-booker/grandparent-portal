<script setup lang="ts">
import { Check, ChevronDown } from 'lucide-vue-next';
import { computed, ref, useId } from 'vue';

const props = defineProps<{ members: { id: number; name: string }[]; multiple?: boolean; disabled?: boolean }>();
const selected = defineModel<number[] | null>({ required: true });
const id = useId();
const open = ref(false);
const trigger = ref<HTMLButtonElement>();
const summary = computed(() => selected.value === null ? 'Everyone'
  : props.members.filter(member => selected.value?.includes(member.id)).map(member => member.name).join(', ') || 'Choose recipients');
const multiSelect = computed(() => props.multiple && props.members.length > 2);

function close() {
  open.value = false;
  trigger.value?.focus();
}

function toggle() {
  trigger.value?.focus();
  open.value = !open.value;
}

function choose(id: number | null) {
  if (id === null || !multiSelect.value) {
    selected.value = id === null ? null : [id];
    close();
    return;
  }
  const ids = selected.value ?? [];
  const next = ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id];
  selected.value = next.length === props.members.length ? null : next;
}

function leave(event: FocusEvent) {
  if (event.currentTarget instanceof HTMLElement && event.relatedTarget instanceof Node &&
    event.currentTarget.contains(event.relatedTarget)) return;
  open.value = false;
}
</script>

<template>
  <div class="recipient-dropdown" @focusout="leave" @keydown.esc.stop.prevent="close">
    <span :id="`${id}-label`">To</span>
    <button ref="trigger" type="button" class="recipient-trigger"
      :aria-label="`To ${summary}`" :aria-expanded="open" :aria-controls="id"
      :disabled="disabled" @click="toggle">
      <span>{{ summary }}</span><ChevronDown aria-hidden="true" />
    </button>
    <div v-show="open" :id="id" class="recipient-options" role="group"
      :aria-labelledby="`${id}-label`" @mousedown.prevent>
      <button type="button" :aria-pressed="selected === null" :disabled="disabled" @click="choose(null)">
        Everyone <Check v-if="selected === null" aria-hidden="true" />
      </button>
      <button v-for="member in members" :key="member.id" type="button"
        :aria-pressed="selected?.includes(member.id) ?? false" :disabled="disabled" @click="choose(member.id)">
        {{ member.name }} <Check v-if="selected?.includes(member.id)" aria-hidden="true" />
      </button>
      <button v-if="multiSelect" type="button" :disabled="disabled" @click="close">Done</button>
    </div>
  </div>
</template>
