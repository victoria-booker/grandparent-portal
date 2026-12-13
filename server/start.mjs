import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { photoApi } from './photos.mjs';
import { whatsappConfig } from './send-to-phone.mjs';

const root = new URL('../dist/', import.meta.url);
const host = process.env.BOOKERS_HOST || '127.0.0.1';
const port = Number(process.env.PORT || '4173');
const base = process.env.BOOKERS_BASE_PATH || '';
if (base && !/^\/[a-z0-9-]+$/.test(base)) throw new Error('Set BOOKERS_BASE_PATH to a single URL path segment.');
const https = process.env.BOOKERS_HTTPS !== '0';
if (!https && !['localhost', '127.0.0.1', '::1'].includes(host)) {
  throw new Error('Insecure HTTP is available only on the local machine.');
}
const api = photoApi(process.env.BOOKERS_PHOTO_DB || '.bookers/photos.sqlite', {
  whatsapp: whatsappConfig(process.env),
  https, cookiePath: base ? base + '/' : '/',
  geocoderUrl: process.env.BOOKERS_GEOCODER_URL,
  tileUrl: process.env.BOOKERS_MAP_TILES,
  tileAttribution: process.env.BOOKERS_MAP_ATTRIBUTION,
});
const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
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
  const asset = /^(?:\/assets\/[\w.-]+|\/photos\/[\w.-]+)$/.test(pathname);
  const page = ['/', '/admin', '/admin/share', '/admin/note', '/pair'].includes(pathname);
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

const server = createServer((req, res) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  if (base) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === base) {
      return res.writeHead(308, { Location: base + '/' + url.search }).end();
    }
    if (!url.pathname.startsWith(base + '/')) return notFound(res);
    req.url = url.pathname.slice(base.length) + url.search;
  }
  api(req, res, () => void serve(req, res).catch(error => {
    console.error('Bookers page request failed:', error);
    if (!res.headersSent) res.writeHead(500).end();
    else res.destroy();
  }));
});
server.listen(port, host, () => console.log(`Bookers listening on ${host}:${port}`));
