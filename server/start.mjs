import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join } from 'node:path';
import { openDatabase } from './db/schema.mjs';
import { createSessionRepository } from './db/session-repo.mjs';
import { createPhotoRepository } from './db/photo-repo.mjs';
import { createSettingsRepository } from './db/settings-repo.mjs';
import { createMailboxPushRepository } from './db/mailbox-push-repo.mjs';
import { createMailboxPushController } from './controllers/mailbox-push-controller.mjs';
import { createMailboxPush } from './services/mailbox-push.mjs';
import { createMailboxRepository } from './db/mailbox-repo.mjs';
import { createTravelRepository } from './db/travel-repo.mjs';
import { createCommentRepository } from './db/comment-repo.mjs';
import { createSessionController } from './controllers/session-controller.mjs';
import { json } from './http-utils.mjs';
import { createPhotoController } from './controllers/photo-controller.mjs';
import { createSettingsController } from './controllers/settings-controller.mjs';
import { createMailboxController } from './controllers/mailbox-controller.mjs';
import { createTravelController } from './controllers/travel-controller.mjs';
import { whatsappConfig } from './send-to-phone.mjs';
import { phoneDelivery } from './send-to-phone.mjs';
import { albumDownload } from './album-download.mjs';
import { publicUrl, pushContact } from './public-url.mjs';
import { clientIpHeader } from './client-address.mjs';

const root = new URL('../dist/', import.meta.url);
const host = process.env.BOOKERS_HOST || '127.0.0.1';
const port = Number(process.env.PORT || '4173');
const base = process.env.BOOKERS_BASE_PATH || '';
if (base && !/^\/[a-z0-9-]+$/.test(base)) throw new Error('Set BOOKERS_BASE_PATH to a single URL path segment.');
const https = process.env.BOOKERS_HTTPS !== '0';
if (!https && !['localhost', '127.0.0.1', '::1'].includes(host)) {
  throw new Error('Insecure HTTP is available only on the local machine.');
}
// GP-OD-03: a portal reachable from other devices must know its public https:// address,
// so Web Push is never left silently misconfigured. Malformed values fail here, not on first use.
const siteUrl = publicUrl();
const contact = pushContact();
if (!['localhost', '127.0.0.1', '::1'].includes(host) && !siteUrl) {
  throw new Error('Set BOOKERS_PUBLIC_URL to the portal\'s public https:// address.');
}
if (!contact) console.warn('Delivery alerts are off: set BOOKERS_PUBLIC_URL to turn them on.');
const ipHeader = clientIpHeader();
if (!ipHeader && !['localhost', '127.0.0.1', '::1'].includes(host)) {
  console.warn('Sign-in limits use each connection\'s address. Behind a reverse proxy, set BOOKERS_CLIENT_IP_HEADER.');
}

// --- Database and repositories ---
const dbPath = process.env.BOOKERS_PHOTO_DB || '.bookers/photos.sqlite';
const db = openDatabase(dbPath);
const mediaDir = join(dirname(dbPath), 'media');

const sessionRepo = createSessionRepository(db);
const photoRepo = createPhotoRepository(db, mediaDir);
const settingsRepo = createSettingsRepository(db);
const mailboxRepo = createMailboxRepository(db);
const mailboxPushRepo = createMailboxPushRepository(db);
const travelRepo = createTravelRepository(db);
const commentRepo = createCommentRepository(db);

// --- Controllers ---
const cookiePath = base ? base + '/' : '/';
const sessionCtrl = createSessionController(sessionRepo, { https, cookiePath, clientIpHeader: ipHeader });
const photoCtrl = createPhotoController(photoRepo, travelRepo, settingsRepo, commentRepo, json, mailboxRepo);
const settingsCtrl = createSettingsController(settingsRepo, json, {
  callNumber: process.env.BOOKERS_YCLOUD_SENDER?.trim() || '',
});
const mailboxPush = createMailboxPush(mailboxPushRepo, contact);
const mailboxPushCtrl = createMailboxPushController(mailboxPushRepo, mailboxPush, json);
const mailboxCtrl = createMailboxController(mailboxRepo, json, mailboxPush.notify, commentRepo, settingsRepo);
const travelCtrl = createTravelController(travelRepo, json, {
  geocoderUrl: process.env.BOOKERS_GEOCODER_URL,
  tileUrl: process.env.BOOKERS_MAP_TILES,
  tileAttribution: process.env.BOOKERS_MAP_ATTRIBUTION,
});

const sendToPhone = phoneDelivery(whatsappConfig(process.env, db));

// --- Static file serving ---
const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

function notFound(res) {
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Page unavailable.');
}

async function serve(req, res) {
  if (!['GET', 'HEAD'].includes(req.method)) return notFound(res);
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
  const asset = pathname === '/mailbox-worker.js' || pathname === '/sw.js' || pathname === '/manifest.json' ||
    /^(?:\/assets\/[\w.-]+|\/photos\/[\w.-]+|\/icons\/[\w.-]+)$/.test(pathname);
  const page = pathname === '/' || pathname === '/pair' || pathname.startsWith('/admin');
  if (!asset && !page) return notFound(res);
  const filename = asset ? pathname.slice(1) : 'index.html';
  const type = contentTypes[extname(filename)];
  if (!type) return notFound(res);
  const file = new URL(join('.', filename), root);
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return notFound(res);
  res.writeHead(200, {
    'Content-Type': type, 'Content-Length': info.size, 'X-Content-Type-Options': 'nosniff',
    'Cache-Control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') return res.end();
  const stream = createReadStream(file);
  res.on('close', () => stream.destroy());
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

// --- Health check (unauthenticated, for the hosting platform) ---
function health(req, res) {
  if (!['GET', 'HEAD'].includes(req.method)) return notFound(res);
  let ok = false;
  try {
    ok = db.prepare('SELECT 1 AS ok').get()?.ok === 1;
  } catch (error) {
    console.error('Health check failed:', error);
  }
  const body = JSON.stringify({ status: ok ? 'ok' : 'unavailable' });
  res.writeHead(ok ? 200 : 503, {
    'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

// --- Request routing ---
async function handleApi(req, res) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (!url.pathname.startsWith('/api/')) return false;

  try {
    if (url.pathname === '/api/session' || url.pathname.startsWith('/api/session/')) {
      return await sessionCtrl.handle(req, res, url.pathname), true;
    }

    const session = sessionCtrl.getSession(req);
    if (!session) { json(res, 401, { error: 'Sign in or pair this tablet first.' }); return true; }

    if (url.pathname === '/api/send-to-phone') {
      await sendToPhone(db, req, res, session, mediaDir);
      return true;
    }
    if (url.pathname === '/api/album-download') {
      await albumDownload(db, req, res, session, mediaDir);
      return true;
    }
    if (url.pathname === '/api/travel' || url.pathname.startsWith('/api/admin/travel/')) {
      await travelCtrl(req, res, url, session);
      return true;
    }
    if (url.pathname === '/api/mailbox/push') {
      await mailboxPushCtrl(req, res, session);
      return true;
    }
    if (url.pathname === '/api/mailbox' || url.pathname.startsWith('/api/mailbox/') || (url.pathname === '/api/admin/mailbox' || url.pathname.startsWith('/api/admin/mailbox/uploads'))) {
      await mailboxCtrl(req, res, url, session, join(mediaDir, 'mailbox'));
      return true;
    }
    if (url.pathname === '/api/settings' || url.pathname === '/api/settings/trip-cover' || url.pathname === '/api/settings/profile-photo' ||
        url.pathname.startsWith('/api/admin/settings') || url.pathname.startsWith('/api/admin/trip-cover') ||
        url.pathname.startsWith('/api/admin/members')) {
      await settingsCtrl(req, res, url, session);
      return true;
    }
    if (url.pathname.startsWith('/api/photos') || url.pathname.startsWith('/api/admin/photos') ||
        url.pathname === '/api/admin/videos' ||
        url.pathname === '/api/admin/albums' || url.pathname.match(/^\/api\/admin\/albums\/\d+(?:\/cover)?$/)) {
      await photoCtrl(req, res, url, session);
      return true;
    }

    json(res, 404, { error: 'Page unavailable.' });
    return true;
  } catch (error) {
    console.error('API request failed:', error);
    if (!res.headersSent) json(res, 500, { error: 'Something went wrong. Try again.' });
    else res.end();
    return true;
  }
}

const server = createServer((req, res) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
  if (pathname === '/health' || (base && pathname === base + '/health')) return health(req, res);
  if (base) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === base) {
      return res.writeHead(308, { Location: base + '/' + url.search }).end();
    }
    if (!url.pathname.startsWith(base + '/')) return notFound(res);
    req.url = url.pathname.slice(base.length) + url.search;
  }
  handleApi(req, res).then(handled => {
    if (!handled) return serve(req, res);
  }).catch(error => {
    console.error('Bookers request failed:', error);
    if (!res.headersSent) res.writeHead(500).end();
    else res.destroy();
  });
});
server.listen(port, host, () => console.log(`Bookers listening on ${host}:${port}`));

// Close the database on stop (Coolify/Docker send SIGTERM) so /data holds one checkpointed file.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => {
    server.close();
    try { db.close(); } catch { /* already closed */ }
    process.exit(0);
  });
}

