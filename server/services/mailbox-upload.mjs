import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, open, rename, rm, stat, statfs, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { readObject } from '../read-json.mjs';
import { photoMime, videoMime } from '../media-types.mjs';

const run = promisify(execFile);
const MB = 1024 * 1024;
const chunkSize = 2 * MB;
const finalLimit = 150 * MB;
const sourceLimit = 1024 * MB;
const ttl = 60 * 60 * 1000;
const ffmpeg = process.env.BOOKERS_FFMPEG || 'ffmpeg';
const ffprobe = process.env.BOOKERS_FFPROBE || 'ffprobe';

async function compress(source, target, budget, signal) {
  const { stdout } = await run(ffprobe, ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', source], { timeout: 30000, signal });
  const duration = Number(stdout.trim());
  if (!(duration > 0 && Number.isFinite(duration))) throw new Error('Could not determine video duration.');
  const bitrate = Math.min(5000, Math.floor(budget * 8 * .90 / duration / 1000) - 96);
  if (bitrate < 100) throw new Error('This video is too long to compress to the available space. Try a shorter clip.');
  await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-threads', '1', '-filter_threads', '1', '-protocol_whitelist', 'file,pipe', '-i', source,
    '-map', '0:v:0', '-map', '0:a:0?', '-vf', "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
    '-c:v', 'libx264', '-threads', '1', '-preset', 'fast', '-pix_fmt', 'yuv420p', '-b:v', bitrate + 'k',
    '-maxrate', bitrate + 'k', '-bufsize', bitrate * 2 + 'k', '-c:a', 'aac', '-b:a', '96k',
    '-movflags', '+faststart', '-f', 'mp4', target], { timeout: 15 * 60 * 1000, maxBuffer: 1024 * 1024, signal });
  if ((await stat(target)).size > budget) throw new Error('The compressed video is still too large. Try a shorter clip.');
}

export function createMailboxUploads(json) {
  const jobs = new Map();
  const cleanup = async job => { jobs.delete(job.id); await rm(job.directory, { recursive: true, force: true }); };
  const sweep = setInterval(() => {
    for (const job of jobs.values()) if (!job.busy && job.state !== 'processing' && Date.now() - job.touched > ttl) void cleanup(job).catch(console.error);
  }, 60_000);
  sweep.unref();
  const fail = (res, status, error) => json(res, status, { error });

  async function prepare(job) {
    try {
      let photos = 0;
      let videos = 0;
      for (const file of job.files) {
        const source = join(job.directory, String(file.index));
        const handle = await open(source, 'r');
        try {
          const prefix = Buffer.alloc(12);
          const { bytesRead } = await handle.read(prefix);
          const bytes = prefix.subarray(0, bytesRead);
          file.mime = photoMime(bytes) ?? videoMime(bytes);
        } finally { await handle.close(); }
        if (!file.mime) throw new Error(file.name + ' is not a supported photo or video.');
        if (file.mime.startsWith('image/')) {
          if (file.size > 12 * MB) throw new Error(file.name + ' is larger than 12 MB.');
          photos += file.size;
        } else videos += file.size;
      }
      if (photos + videos > finalLimit) {
        for (const file of job.files.filter(file => file.mime.startsWith('video/'))) {
          const budget = Math.floor((finalLimit - photos) * file.size / videos);
          if (file.size <= budget) continue;
          if (job.cancelled) return;
          const source = join(job.directory, String(file.index));
          const target = source + '.mp4';
          await compress(source, target, budget, job.abort.signal);
          await rm(source);
          await rename(target, source);
          file.name = file.name.replace(/\.[^.]+$/, '') + '.mp4';
          file.mime = 'video/mp4';
        }
      }
      const sizes = await Promise.all(job.files.map(file => stat(join(job.directory, String(file.index)))));
      if (sizes.reduce((total, file) => total + file.size, 0) > finalLimit) throw new Error('Attachments are still too large after compression.');
      job.state = 'ready';
    } catch (error) {
      job.state = 'failed';
      job.error = error.code === 'ENOENT' ? 'Video compression is not installed on the server. Ask the administrator to install FFmpeg and FFprobe.'
        : /^(Could not determine|This video|The compressed|Attachments are)|is not a supported|is larger than/.test(error.message)
          ? error.message : 'Could not compress this video. Try a shorter MP4 or MOV clip.';
      // Do not retain failed originals.
      await rm(job.directory, { recursive: true, force: true }).catch(console.error);
    } finally {
      job.touched = Date.now();
      if (job.cancelled) await cleanup(job).catch(console.error);
    }
  }

  async function handle(req, res, url, session, mediaFolder) {
    if (session.role !== 'admin') return fail(res, 403, 'Only family administrators can upload attachments.');
    if (req.method !== 'POST' || req.headers['x-bookers-action'] !== '1') return fail(res, 405, 'This upload action is unavailable.');
    if (url.pathname === '/api/admin/mailbox/uploads') {
      const input = await readObject(req);
      const files = input?.files;
      if (!Array.isArray(files) || !files.length || files.length > 6 || files.some(file =>
        !file || typeof file.name !== 'string' || !file.name.trim() || !Number.isSafeInteger(file.size) || file.size <= 0)) {
        return fail(res, 400, 'Choose up to six nonempty photos or videos.');
      }
      const total = files.reduce((sum, file) => sum + file.size, 0);
      if (total > sourceLimit) return fail(res, 413, 'Choose up to 1 GB of original media at a time.');
      if (jobs.size >= 1) return fail(res, 409, 'Another upload is in progress. Please cancel it or try again later.');
      const id = randomUUID();
      const job = { id, owner: session.subject, state: 'uploading', abort: new AbortController(), busy: true, touched: Date.now(), files: files.map((file, index) => ({ index, name: file.name.slice(0, 160), size: file.size, received: 0 })) };
      jobs.set(id, job);
      try {
        if (total > finalLimit) {
          try { await Promise.all([run(ffmpeg, ['-version'], { timeout: 5000 }), run(ffprobe, ['-version'], { timeout: 5000 })]); }
          catch { jobs.delete(id); return fail(res, 503, 'Video compression is not installed on the server. Ask the administrator to install FFmpeg and FFprobe.'); }
        }
        await mkdir(mediaFolder, { recursive: true, mode: 0o700 });
        // Remove abandoned upload directories left by an earlier process.
        for (const entry of await readdir(mediaFolder)) if (entry.startsWith('.upload-')) {
          const path = join(mediaFolder, entry);
          if (![...jobs.values()].some(other => other.directory === path) && Date.now() - ((await stat(path).catch(() => null))?.mtimeMs ?? Date.now()) > ttl) await rm(path, { recursive: true, force: true });
        }
        const disk = await statfs(mediaFolder);
        if (disk.bavail * disk.bsize < total + finalLimit + 100 * MB) {
          jobs.delete(id);
          return fail(res, 507, 'Not enough free storage for this upload. Try a smaller video or free up space.');
        }
        job.directory = await mkdtemp(join(mediaFolder, '.upload-'));
        return json(res, 201, { id, chunkSize });
      } catch (err) { jobs.delete(id); throw err; }
      finally { job.busy = false; }
    }
    const match = /^\/api\/admin\/mailbox\/uploads\/([\w-]+)\/(chunk|prepare|status|cancel)$/.exec(url.pathname);
    const job = match && jobs.get(match[1]);
    if (!job || job.owner !== session.subject) return fail(res, 404, 'Upload expired. Please select your attachments again.');
    job.touched = Date.now();
    const action = match[2];
    if (action === 'status') return json(res, 200, { state: job.state, error: job.error });
    if (action === 'cancel' && (job.state === 'processing' || job.busy)) { job.cancelled = true; job.abort.abort(); return json(res, 200, {}); }
    if (job.busy || job.state === 'processing') return fail(res, 409, 'The upload is still processing.');
    if (action === 'cancel') { await cleanup(job); return json(res, 200, {}); }
    if (action === 'prepare') {
      if (job.state !== 'uploading' || job.files.some(file => file.received !== file.size)) return fail(res, 400, 'The upload is incomplete.');
      job.state = 'processing';
      void prepare(job);
      return json(res, 202, {});
    }
    if (job.state !== 'uploading') return fail(res, 409, 'This upload has already been prepared.');
    const index = Number(url.searchParams.get('index'));
    const offset = Number(url.searchParams.get('offset'));
    const file = job.files[index];
    if (!url.searchParams.has('index') || !url.searchParams.has('offset') || !file || offset !== file.received) return fail(res, 409, 'Upload offset is incorrect.');
    const remaining = file.size - offset;
    const max = Math.min(chunkSize, remaining);
    if (max <= 0 || Number(req.headers['content-length']) > max) { req.resume(); return fail(res, 413, 'Upload chunk is too large.'); }
    job.busy = true;
    try {
      const pieces = [];
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > max) { req.resume(); return fail(res, 413, 'Upload chunk is too large.'); }
        pieces.push(chunk);
      }
      if (size !== max) return fail(res, 400, 'Upload chunk is incomplete.');
      const handle = await open(join(job.directory, String(index)), offset === 0 ? 'w' : 'r+', 0o600);
      try {
        await handle.truncate(offset);
        const { bytesWritten } = await handle.write(Buffer.concat(pieces), 0, size, offset);
        if (bytesWritten !== size) throw new Error('Incomplete disk write');
      } finally { await handle.close(); }
      file.received += size;
      return json(res, 200, { received: file.received });
    } finally {
      job.busy = false;
      if (job.cancelled) await cleanup(job).catch(console.error);
    }
  }

  async function claim(id, owner, mediaFolder) {
    const job = jobs.get(id);
    if (!job || job.owner !== owner || job.state !== 'ready' || job.busy) return null;
    job.busy = true;
    job.state = 'committing';
    const directory = join(mediaFolder, 'message-' + job.id);
    try {
      await rename(job.directory, directory);
      jobs.delete(id);
      return { directory, files: job.files.map(file => ({ name: file.name, mime: file.mime, path: join(basename(directory), String(file.index)) })) };
    } catch (error) { job.busy = false; job.state = 'ready'; throw error; }
  }
  return { handle, claim };
}
