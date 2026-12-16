<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { photo, still } from './demo';
import type { Memory } from './demo';
import { videoPoster } from './videoPoster';

const props = defineProps<{ memory?: Memory; decorative?: boolean; position?: string }>();
const element = ref<HTMLSpanElement>();
const visible = ref(false);
const poster = ref('');
const stored = computed(() => props.memory ? still(props.memory) : '');
const source = computed(() => visible.value && !stored.value && props.memory?.kind === 'video'
  ? photo(props.memory.image) : '');
let observer: IntersectionObserver | undefined;

watch(source, async (url, _, onCleanup) => {
  let active = true;
  onCleanup(() => {
    active = false;
    if (poster.value) URL.revokeObjectURL(poster.value);
    poster.value = '';
  });
  if (!url) return;
  const result = await videoPoster(url);
  if (active && result) poster.value = URL.createObjectURL(result.thumb);
});

onMounted(() => {
  if (!element.value) return;
  observer = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    visible.value = true;
    observer?.disconnect();
  });
  observer.observe(element.value);
});
onUnmounted(() => observer?.disconnect());
</script>

<template>
  <span ref="element" class="album-thumbnail">
    <img v-if="stored || poster" :src="stored ? photo(stored) : poster"
      :style="{ objectPosition: position }" :alt="decorative ? '' : memory?.alt ?? ''" loading="lazy" />
  </span>
</template>

<style scoped>
.album-thumbnail { position: absolute; inset: 0; }
</style>
