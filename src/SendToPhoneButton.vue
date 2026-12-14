<script setup lang="ts">
import { Smartphone } from 'lucide-vue-next';
import { ref, useId } from 'vue';
import { sitePath } from './paths';

const props = defineProps<{ image: string; memberId: number; ready?: boolean }>();
const hintId = useId();
const sending = ref(false);
const status = ref('');

async function send() {
  if (!props.ready || sending.value) return;
  sending.value = true;
  status.value = '';
  try {
    const response = await fetch(sitePath('/api/send-to-phone'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bookers-Action': '1' },
      body: JSON.stringify({ image: props.image, memberId: props.memberId }),
    });
    const result = response.headers.get('content-type')?.includes('application/json')
      ? await response.json().catch(() => null)
      : null;
    if (!response.ok || (result?.status !== 'accepted' && result?.status !== 'photo-accepted-alert-unconfirmed')) {
      console.warn('Send to Phone received an unsuccessful or unexpected response.', {
        status: response.status,
        contentType: response.headers.get('content-type'),
        redirected: response.redirected,
      });
      status.value = !response.ok && typeof result?.error === 'string'
        ? result.error
        : 'We couldn’t confirm the send. Check WhatsApp on your phone.';
      return;
    }
    status.value = result.status === 'photo-accepted-alert-unconfirmed'
      ? 'Photo sent. Check WhatsApp if the alert doesn’t arrive.'
      : 'Photo sent. Check WhatsApp on your phone.';
  } catch (error) {
    console.warn('Send to Phone request failed.', error instanceof Error ? error.name : 'Unknown error');
    status.value = 'We couldn’t confirm the send. Check WhatsApp on your phone.';
  } finally {
    sending.value = false;
  }
}
</script>

<template>
  <div class="phone-send-control">
    <button type="button" class="phone-send-button" :disabled="!ready || sending" :aria-describedby="ready === false ? hintId : undefined" @click="send">
      <Smartphone aria-hidden="true" /> {{ sending ? 'Sending…' : 'Send to Phone' }}
    </button>
    <p v-if="ready === false" :id="hintId" class="phone-send-hint">Ask your family to connect your phone.</p>
    <p v-if="status" role="status">{{ status }}</p>
  </div>
</template>

<style scoped>
.phone-send-control { display: contents; }
.phone-send-button {
  display: inline-flex;
  align-items: center;
  gap: .45em;
  min-height: 44px;
  padding: .45em .85em;
  border-radius: .5em;
  background: var(--action);
  color: #fff;
}
.phone-send-button:disabled { opacity: .6; }
.phone-send-control p { order: 1; flex-basis: 100%; margin: 0; }
.phone-send-hint { font-size: .9em; }
</style>
