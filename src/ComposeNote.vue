<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { mailboxRequest } from './mailboxApi';
import AdminMediaPicker from './AdminMediaPicker.vue';
import RecipientDropdown from './RecipientDropdown.vue';
import { useAdminSuccess } from './useAdminSuccess';

interface Member { id: number; name: string }
const members = ref<Member[]>([]);
const asZ = ref(true);
const recipient = ref<number[] | null>(null);

onMounted(async () => {
  try {
    const data = await mailboxRequest<{ members: Member[] }>('/api/admin/settings');
    members.value = data.members ?? [];
  } catch {}
});
const message = ref('');
const subject = ref('');
const sending = ref(false);
const attachments = ref<File[]>([]);

function selectAttachments(files: File[]) {
  attachments.value = files;
  clearSent();
  error.value = '';
}
const error = ref('');
const { message: sent, show: showSent, clear: clearSent } = useAdminSuccess();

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
  clearSent();
  try {
    const form = new FormData();
    form.set('sender', asZ.value ? 'Z' : '');
    form.set('audience', String(recipient.value?.[0] ?? 'both'));
    form.set('subject', subject.value);
    form.set('message', message.value);
    for (const file of files) form.append('attachment', file);
    await mailboxRequest('/api/admin/mailbox', form);
    asZ.value = true;
    subject.value = '';
    message.value = '';
    attachments.value = [];
    showSent('Message sent.');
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
      <RecipientDropdown v-model="recipient" :members="members" :disabled="sending" />
      <label class="as-z"><input v-model="asZ" type="checkbox" /> Send as Z</label>
      <label>
        Subject
        <input v-model="subject" type="text" maxlength="80" required @input="clearSent" />
      </label>
      <label>
        Your message
        <textarea v-model="message" rows="5" maxlength="500" @input="clearSent" />
      </label>
      <AdminMediaPicker multiple :disabled="sending"
        accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm,.mov"
        :title="attachments.length ? `${attachments.length} ${attachments.length === 1 ? 'file' : 'files'} selected` : undefined"
        hint="Up to 6 files and 150 MB total. Photos up to 12 MB each." @select="selectAttachments" />
      <ul v-if="attachments.length" class="note-attachment-list">
        <li v-for="(file, index) in attachments" :key="index">{{ file.name }}</li>
      </ul>
    </fieldset>
    <p v-if="error" class="admin-error" role="alert">{{ error }}</p>
    <p v-if="sent" class="admin-status" role="status">{{ sent }}</p>
    <button class="admin-primary" type="submit" :disabled="sending || !subject.trim() || (!message.trim() && !attachments.length)">
      {{ sending ? 'Sending…' : 'Send message' }}
    </button>
  </form>
</template>
