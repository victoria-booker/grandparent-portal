import { sitePath } from './paths';
import { mailboxRequest } from './mailboxApi';

const root = '/api/admin/mailbox/uploads';
export const MB = 1024 * 1024;
export const attachmentLimit = 150 * MB;
export const sourceLimit = 1024 * MB;

export function isVideo(file: File) {
  return file.type.startsWith('video/') || /\.(mp4|mov|webm)$/i.test(file.name);
}

export function attachmentError(files: File[]) {
  if (files.length > 6) return 'Choose up to six attachments.';
  if (files.some(file => file.size === 0)) return 'One of these files is empty. Choose another file.';
  const oversized = files.find(file => !isVideo(file) && file.size > 12 * MB);
  if (oversized) return oversized.name + ' is larger than the 12 MB photo limit.';
  if (files.reduce((sum, file) => sum + file.size, 0) > sourceLimit) return 'Choose up to 1 GB of original media at a time.';
  return '';
}

export function formatSize(bytes: number) {
  return bytes >= MB ? (bytes / MB).toFixed(1) + ' MB' : Math.max(1, Math.ceil(bytes / 1024)) + ' KB';
}

function sendChunk(path: string, chunk: Blob, update: (bytes: number) => void, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const finish = () => signal.removeEventListener('abort', abort);
    xhr.open('POST', sitePath(path));
    xhr.setRequestHeader('X-Bookers-Action', '1');
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = event => update(Math.min(event.loaded, chunk.size));
    xhr.onload = () => {
      finish();
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else {
        let error = '';
        try { error = JSON.parse(xhr.responseText).error; } catch {}
        reject(new Error(error || 'Could not upload this attachment. Please try again.'));
      }
    };
    xhr.onerror = () => { finish(); reject(new Error('Upload connection interrupted. Please try again.')); };
    xhr.onabort = () => { finish(); reject(new DOMException('Upload cancelled', 'AbortError')); };
    if (signal.aborted) { reject(new DOMException('Upload cancelled', 'AbortError')); return; }
    signal.addEventListener('abort', abort, { once: true });
    xhr.send(chunk);
  });
}

export async function uploadMailboxAttachments(files: File[], update: (percent: number, stage: string) => void, signal: AbortSignal) {
  const total = files.reduce((sum, file) => sum + file.size, 0);
  // Do not abort initialization mid-request: retain the server's ID for cleanup.
  const { id, chunkSize } = await mailboxRequest<{ id: string; chunkSize: number }>(root, { files: files.map(file => ({ name: file.name, size: file.size })) });
  const path = root + '/' + id;
  let sent = 0;
  try {
    for (let index = 0; index < files.length; index++) {
      const file = files[index];
      for (let offset = 0; offset < file.size; offset += chunkSize) {
        const chunk = file.slice(offset, offset + chunkSize);
        await sendChunk(path + '/chunk?index=' + index + '&offset=' + offset, chunk,
          bytes => update(Math.min(99, Math.floor((sent + bytes) * 100 / total)), 'Uploading attachments'), signal);
        sent += chunk.size;
        update(Math.min(99, Math.floor(sent * 100 / total)), 'Uploading attachments');
      }
    }
    signal.throwIfAborted();
    update(100, total > attachmentLimit ? 'Compressing videos…' : 'Preparing attachments…');
    await mailboxRequest(path + '/prepare', {}, signal);
    for (;;) {
      signal.throwIfAborted();
      const status = await mailboxRequest<{ state: string; error?: string }>(path + '/status', {}, signal);
      if (status.state === 'ready') return id;
      if (status.state === 'failed') throw new Error(status.error || 'Could not prepare the attachments.');
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  } catch (error) {
    await cancelMailboxUpload(id);
    throw error;
  }
}

export async function cancelMailboxUpload(id: string) {
  await mailboxRequest(root + '/' + id + '/cancel', {}).catch(() => {});
}
