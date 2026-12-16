<script setup lang="ts">
import { ImagePlus, Video } from 'lucide-vue-next';
import { useId } from 'vue';

defineProps<{
  accept: string;
  hint: string;
  title?: string;
  label?: string;
  preview?: string;
  video?: boolean;
  multiple?: boolean;
  disabled?: boolean;
}>();
const emit = defineEmits<{ select: [files: File[]] }>();
const hintId = useId();

function selectFiles(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';
  emit('select', files);
}
</script>

<template>
  <label class="upload-field">
    <img v-if="preview" :src="preview" alt="" />
    <Video v-else-if="video" aria-hidden="true" />
    <ImagePlus v-else aria-hidden="true" />
    <span class="upload-copy">
      <strong>{{ title || label || 'Add photos or videos' }}</strong>
      <small :id="hintId">{{ hint }}</small>
    </span>
    <input type="file" :aria-label="label || 'Add photos or videos'" :aria-describedby="hintId"
      :accept="accept" :multiple="multiple" :disabled="disabled" @change="selectFiles" />
  </label>
</template>
