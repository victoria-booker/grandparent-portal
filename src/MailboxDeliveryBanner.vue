<script setup lang="ts">
import type { MailboxNote } from './mailboxApi';

defineProps<{ note: MailboxNote }>();
const emit = defineEmits<{ open: []; dismiss: [] }>();
</script>

<template>
  <aside class="delivery-banner" aria-label="New special delivery">
    <div role="status">
      <strong>New special delivery from {{ note.sender }}</strong>
      <span>{{ note.subject || 'Special message' }}</span>
    </div>
    <button type="button" @click="emit('open')">Open message</button>
    <button type="button" aria-label="Dismiss delivery alert" @click="emit('dismiss')">Dismiss</button>
  </aside>
</template>

<style scoped>
.delivery-banner {
  position: fixed;
  z-index: 10000;
  inset: max(1rem, env(safe-area-inset-top)) 1rem auto auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .65rem;
  width: min(30rem, calc(100% - 2rem));
  padding: .9rem;
  border: 1px solid var(--muted);
  border-radius: 1rem;
  background: var(--action);
  color: white;
  box-shadow: 0 .5rem 2rem #0004;
}
.delivery-banner div { flex-basis: 100%; overflow-wrap: anywhere; }
.delivery-banner span { display: block; }
.delivery-banner button {
  min-height: 44px;
  padding: .4rem .75rem;
  border: 1px solid currentColor;
  border-radius: .5rem;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
</style>
