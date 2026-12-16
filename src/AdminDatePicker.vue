<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-vue-next';

const props = defineProps<{ modelValue: string; label?: string; disabled?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

const open = ref(false);
const wrapper = ref<HTMLElement>();

const viewYear = ref(new Date().getFullYear());
const viewMonth = ref(new Date().getMonth());

const selected = computed(() => {
  if (!props.modelValue) return null;
  const d = new Date(props.modelValue + 'T00:00:00');
  return isNaN(d.getTime()) ? null : d;
});

watch(() => props.modelValue, v => {
  if (v) {
    const d = new Date(v + 'T00:00:00');
    if (!isNaN(d.getTime())) {
      viewYear.value = d.getFullYear();
      viewMonth.value = d.getMonth();
    }
  }
}, { immediate: true });

const monthLabel = computed(() =>
  new Date(viewYear.value, viewMonth.value).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
);

const displayValue = computed(() => {
  if (!selected.value) return '';
  return selected.value.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
});

const days = computed(() => {
  const first = new Date(viewYear.value, viewMonth.value, 1);
  const startDay = first.getDay();
  const daysInMonth = new Date(viewYear.value, viewMonth.value + 1, 0).getDate();
  const cells: { day: number; current: boolean; date: string }[] = [];
  const prevDays = new Date(viewYear.value, viewMonth.value, 0).getDate();
  for (let i = startDay - 1; i >= 0; i--) {
    const d = prevDays - i;
    const m = viewMonth.value - 1;
    const y = m < 0 ? viewYear.value - 1 : viewYear.value;
    cells.push({ day: d, current: false, date: fmt(y, m < 0 ? 11 : m, d) });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({ day: d, current: true, date: fmt(viewYear.value, viewMonth.value, d) });
  }
  const remaining = 42 - cells.length;
  for (let d = 1; d <= remaining; d++) {
    const m = viewMonth.value + 1;
    const y = m > 11 ? viewYear.value + 1 : viewYear.value;
    cells.push({ day: d, current: false, date: fmt(y, m > 11 ? 0 : m, d) });
  }
  return cells;
});

function fmt(y: number, m: number, d: number) {
  return `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function isSelected(date: string) {
  return props.modelValue === date;
}

function isToday(date: string) {
  const t = new Date();
  return date === fmt(t.getFullYear(), t.getMonth(), t.getDate());
}

function pick(date: string) {
  emit('update:modelValue', date);
  open.value = false;
}

function prevMonth() {
  if (viewMonth.value === 0) { viewMonth.value = 11; viewYear.value--; }
  else viewMonth.value--;
}

function nextMonth() {
  if (viewMonth.value === 11) { viewMonth.value = 0; viewYear.value++; }
  else viewMonth.value++;
}

function toggle() {
  if (props.disabled) return;
  open.value = !open.value;
}

function clear() {
  emit('update:modelValue', '');
  open.value = false;
}

function onClickOutside(e: Event) {
  if (wrapper.value && !wrapper.value.contains(e.target as Node)) open.value = false;
}

watch(open, v => {
  if (v) setTimeout(() => document.addEventListener('click', onClickOutside), 0);
  else document.removeEventListener('click', onClickOutside);
});
</script>

<template>
  <div ref="wrapper" class="admin-date-picker">
    <span v-if="label" class="admin-dropdown-label">{{ label }}</span>
    <button type="button" class="admin-dropdown-trigger" :disabled="disabled" @click="toggle">
      <span>{{ displayValue || 'Choose a date' }}</span>
      <ChevronDown />
    </button>
    <div v-if="open" class="date-picker-popover">
      <div class="date-picker-header">
        <button type="button" @click="prevMonth" aria-label="Previous month"><ChevronLeft /></button>
        <strong>{{ monthLabel }}</strong>
        <button type="button" @click="nextMonth" aria-label="Next month"><ChevronRight /></button>
      </div>
      <div class="date-picker-weekdays">
        <span v-for="d in ['S','M','T','W','T','F','S']" :key="d">{{ d }}</span>
      </div>
      <div class="date-picker-grid">
        <button v-for="cell in days" :key="cell.date" type="button"
          :class="{ 'other-month': !cell.current, selected: isSelected(cell.date), today: isToday(cell.date) }"
          @click="pick(cell.date)">
          {{ cell.day }}
        </button>
      </div>
      <div class="date-picker-footer">
        <button type="button" @click="clear">Clear</button>
        <button type="button" @click="open = false">Close</button>
      </div>
    </div>
  </div>
</template>
