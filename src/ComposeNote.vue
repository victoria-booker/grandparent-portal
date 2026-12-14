<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { mailboxRequest } from './mailboxApi';

interface Member { id: number; name: string; display_name: string | null }
const members = ref<Member[]>([]);
const asZ = ref(true);
const recipient = ref('both');

onMounted(async () => {
  try {
    const data = await mailboxRequest<{ members: Member[] }>('/api/admin/settings');
    members.value = data.members ?? [];
  } catch {}
});
const message = ref('');
const subject = ref('');
const sending = ref(false);
const attachmentInput = ref<HTMLInputElement>();
const attachments = ref<File[]>([]);

function selectAttachments() {
  attachments.value = Array.from(attachmentInput.value?.files ?? []);
  sent.value = false;
  error.value = '';
}
const error = ref('');
const sent = ref(false);

async function sendNote() {
  if (sending.value || !subject.value.trim() || (!message.value.trim() && !attachments.value.length)) return;
  const files = attachments.value;
  const mb = 1024 * 1024;
  const oversized = files.find(file => file.size > (file.type.startsWith('image/') ? 12 : 150) * mb);
  if (oversized) {
    const limit = oversized.type.startsWith('image/') ? 12 : 150;
    error.value = `${oversized.name} is ${Math.ceil(oversized.size / mb)} MB. The limit for this file is ${limit} MB.`;
    return;
  }
  if (files.length > 6 || files.reduce((size, file) => size + file.size, 0) > 150 * mb) {
    error.value = 'Attach up to six files and keep their combined size at 150 MB or less.';
    return;
  }
  sending.value = true;
  error.value = '';
  sent.value = false;
  try {
    const form = new FormData();
    form.set('sender', asZ.value ? 'Z' : '');
    form.set('audience', recipient.value);
    form.set('subject', subject.value);
    form.set('message', message.value);
    for (const file of files) form.append('attachment', file);
    await mailboxRequest('/api/admin/mailbox', form);
    asZ.value = true;
    subject.value = '';
    message.value = '';
    attachments.value = [];
    if (attachmentInput.value) attachmentInput.value.value = '';
    sent.value = true;
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : 'Could not send the message.';
  } finally {
    sending.value = false;
  }
}
</script>

<template>
  <form class="share-form" @submit.prevent="sendNote">
    <fieldset :disabled="sending">
      <label>
        To
        <select v-model="recipient">
          <option value="both">Everyone</option>
          <option v-for="m in members" :key="m.id" :value="String(m.id)">{{ m.display_name || m.name }}</option>
        </select>
      </label>
      <label class="as-z"><input v-model="asZ" type="checkbox" /> Send as Z</label>
      <label>
        Subject
        <input v-model="subject" type="text" maxlength="80" required @input="sent = false" />
      </label>
      <label>
        Your message
        <textarea v-model="message" rows="5" maxlength="500" @input="sent = false" />
      </label>
      <label>
        Attach photos or videos
        <input ref="attachmentInput" type="file" multiple
          accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm,.mov"
          aria-describedby="note-attachment-limits" @change="selectAttachments" />
      </label>
      <small id="note-attachment-limits">Up to 6 files and 150 MB total. Photos up to 12 MB each.</small>
      <ul v-if="attachments.length" class="note-attachment-list">
        <li v-for="(file, index) in attachments" :key="index">{{ file.name }}</li>
      </ul>
    </fieldset>
    <p v-if="error" class="admin-error" role="alert">{{ error }}</p>
    <p v-if="sent" class="admin-status" role="status">Message sent.</p>
    <button class="admin-primary" type="submit" :disabled="sending || !subject.trim() || (!message.trim() && !attachments.length)">
      {{ sending ? 'Sending…' : 'Send message' }}
    </button>
  </form>
</template>
