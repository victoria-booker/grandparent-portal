<script setup lang="ts">
import { Download, Sparkles } from 'lucide-vue-next';
import { computed } from 'vue';
import SavePhotoButton from './SavePhotoButton.vue';
import SendToPhoneButton from './SendToPhoneButton.vue';
import { mailboxAttachmentPath } from './mailboxApi';
import type { MailboxNote } from './mailboxApi';
import { sitePath } from './paths';

const props = defineProps<{ note: MailboxNote; memberId: number; opened: boolean; dateLabel: string; phoneDeliveryReady?: boolean }>();
const emit = defineEmits<{ open: [] }>();
const vFocusLetter = { mounted: (element: HTMLElement) => element.focus({ preventScroll: true }) };

const subject = computed(() => props.note.subject || 'Special message');
const attachmentUrl = (id: number) => sitePath(mailboxAttachmentPath(id, props.memberId));
</script>

<template>
  <article class="mail-letter" :class="{ 'mail-letter-open': opened }">
    <button v-if="!opened" type="button" class="mail-letter-button" :aria-label="'Open ' + subject + ' from ' + note.sender" @click="emit('open')">
      <span class="mail-envelope" aria-hidden="true">
        <span class="mail-envelope-paper"></span>
        <span class="mail-envelope-front"></span>
        <span class="mail-envelope-flap"></span>
        <span class="mail-envelope-seal">♥</span>
      </span>
      <span>
        <strong class="mail-letter-subject">{{ subject }}</strong>
        <small>{{ note.read ? 'From ' : 'New from ' }}{{ note.sender }} · {{ dateLabel }}</small>
        <small>Tap to open</small>
      </span>
    </button>
    <div v-else class="mail-letter-reveal">
      <div class="mail-letter-animation" aria-hidden="true">
        <span class="mail-envelope">
          <span class="mail-envelope-paper"></span>
          <span class="mail-envelope-front"></span>
          <span class="mail-envelope-flap"></span>
        </span>
        <Sparkles class="mail-letter-sparkles" />
      </div>
      <div class="mail-letter-content" tabindex="-1" v-focus-letter>
        <strong class="mail-letter-subject">{{ subject }}</strong>
        <time :datetime="note.created">From {{ note.sender }} · {{ dateLabel }}</time>
        <p v-if="note.message">{{ note.message }}</p>
        <div v-if="note.attachments.length" class="mail-letter-attachments">
          <div v-for="attachment in note.attachments" :key="attachment.id" class="mail-letter-attachment">
            <img v-if="attachment.mime.startsWith('image/')" :src="attachmentUrl(attachment.id)"
              :alt="'Photo from ' + note.sender + ' · ' + attachment.name" loading="lazy" />
            <video v-else controls playsinline preload="metadata" :src="attachmentUrl(attachment.id)"
              :aria-label="'Video from ' + note.sender + ' · ' + attachment.name" />
            <div class="mail-attachment-actions">
              <SendToPhoneButton v-if="attachment.mime.startsWith('image/')"
                :image="mailboxAttachmentPath(attachment.id, memberId)" :member-id="memberId" :ready="phoneDeliveryReady" />
              <SavePhotoButton v-if="attachment.mime.startsWith('image/')" :url="attachmentUrl(attachment.id)" :name="attachment.name" />
              <a v-else class="mail-download" :href="attachmentUrl(attachment.id) + '&download=1'" :download="attachment.name">
                <Download aria-hidden="true" />
                Download video
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  </article>
</template>

<style scoped>
.mail-letter-subject { overflow-wrap: anywhere; }
.mail-letter-attachment { display: grid; gap: .5rem; }
.mail-attachment-actions { display: flex; flex-wrap: wrap; gap: .5rem; }
.mail-download:hover { filter: brightness(1.12); }
.mail-download {
  display: inline-flex;
  justify-self: start;
  align-items: center;
  gap: .45rem;
  min-height: 44px;
  padding: .5rem .8rem;
  border-radius: .5rem;
  background: var(--action);
  color: #fff;
}
</style>
