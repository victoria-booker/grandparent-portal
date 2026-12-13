// Small previews keep the tablet quick: the browser makes them while you share.
const thumbEdge = 640;
export function drawThumb(source: CanvasImageSource, width: number, height: number) {
  const scale = Math.min(1, thumbEdge / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (!context) return Promise.resolve(null);
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.8));
}

// Best effort: some phones will not decode a video in the page, and the video can still be shared.
export async function videoPoster(url: string) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  const ready = (event: 'loadeddata' | 'seeked') => new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('timeout')), 8000);
    video.addEventListener(event, () => { window.clearTimeout(timer); resolve(); }, { once: true });
    video.addEventListener('error', () => { window.clearTimeout(timer); reject(new Error('unplayable')); }, { once: true });
  });
  try {
    const loaded = ready('loadeddata');
    video.src = url;
    await loaded;
    const seeked = ready('seeked');
    video.currentTime = Math.min(1, (video.duration || 2) / 2);
    await seeked;
    const thumb = await drawThumb(video, video.videoWidth, video.videoHeight);
    return thumb ? { thumb, width: video.videoWidth, height: video.videoHeight } : null;
  } catch {
    return null;
  } finally {
    video.removeAttribute('src');
    video.load();
  }
}
