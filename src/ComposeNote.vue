<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from 'vue';
import { attachmentError, attachmentLimit, formatSize, uploadMailboxAttachments, cancelMailboxUpload } from './mailboxUpload';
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
const totalSize = computed(() => attachments.value.reduce((sum, file) => sum + file.size, 0));
const validation = computed(() => attachmentError(attachments.value));
const willCompress = computed(() => !validation.value && totalSize.value > attachmentLimit);
const progress = ref(0);
const stage = ref('');
let controller: AbortController | undefined;
onBeforeUnmount(() => controller?.abort());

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
  if (validation.value) return;
  sending.value = true;
  progress.value = 0;
  stage.value = 'Preparing upload…';
  error.value = '';
  clearSent();
  let uploadId: string | undefined;
  controller = new AbortController();
  try {
    if (files.length) {
      uploadId = await uploadMailboxAttachments(files, (percent, label) => {
        progress.value = percent;
        stage.value = label;
      }, controller.signal);
    }
    controller.signal.throwIfAborted();
    stage.value = 'Sending message…';
    await mailboxRequest('/api/admin/mailbox', {
      sender: asZ.value ? 'Z' : '', audience: String(recipient.value?.[0] ?? 'both'),
      subject: subject.value, message: message.value, ...(uploadId ? { uploadId } : {}),
    });
    asZ.value = true;
    subject.value = '';
    message.value = '';
    attachments.value = [];
    showSent('Message sent.');
  } catch (failure) {
    if (uploadId) await cancelMailboxUpload(uploadId);
    error.value = controller.signal.aborted ? 'Upload cancelled. Your original files are unchanged.'
      : failure instanceof Error ? failure.message : 'Could not send the message.';
  } finally {
    sending.value = false;
    controller = undefined;
    stage.value = '';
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
        hint="Up to 6 files. Photos up to 12 MB each. Up to 1 GB of originals; large videos are compressed." @select="selectAttachments" />
      <ul v-if="attachments.length" class="note-attachment-list">
        <li v-for="(file, index) in attachments" :key="index"><span>{{ file.name }}</span><span>{{ formatSize(file.size) }}</span></li>
      </ul>
      <div v-if="attachments.length" class="note-upload-summary">
        <span>Total selected</span><strong>{{ formatSize(totalSize) }}</strong>
      </div>
      <p v-if="validation" class="admin-error" role="alert">{{ validation }}</p>
      <p v-else-if="willCompress && !sending" class="note-compression-hint">Videos will be compressed to fit the 150 MB delivery limit. Your originals stay unchanged.</p>
    </fieldset>
    <div v-if="sending" class="note-upload-progress" role="status" aria-live="polite">
      <div class="note-upload-summary"><strong>{{ stage }}</strong><span v-if="progress < 100">{{ progress }}%</span></div>
      <progress v-if="progress < 100" :value="progress" max="100" aria-label="Upload progress"></progress>
      <progress v-else aria-label="Preparing attachments"></progress>
      <button v-if="stage !== 'Sending message…'" type="button" class="admin-secondary" @click="controller?.abort()">Cancel upload</button>
    </div>
    <p v-if="error" class="admin-error" role="alert">{{ error }}</p>
    <p v-if="sent" class="admin-status" role="status">{{ sent }}</p>
    <button class="admin-primary" type="submit" :disabled="sending || !!validation || !subject.trim() || (!message.trim() && !attachments.length)">
      {{ sending ? 'Sending…' : 'Send message' }}
    </button>
  </form>
</template>

