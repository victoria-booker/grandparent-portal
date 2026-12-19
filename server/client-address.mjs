import { isIP } from 'node:net';

// Addresses a reverse proxy on the same host or private network connects from (Coolify's proxy).
// A public peer is a client talking to the server directly, so its headers are never trusted.
function isProxyPeer(address) {
  if (isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  const lower = address.toLowerCase();
  return lower === '::1' || /^f[cd][0-9a-f]{2}:/.test(lower) || /^fe[89ab][0-9a-f]:/.test(lower);
}

// Validates BOOKERS_CLIENT_IP_HEADER: the request header the trusted proxy sets to the visitor's IP.
export function clientIpHeader(env = process.env) {
  const name = env.BOOKERS_CLIENT_IP_HEADER?.trim().toLowerCase();
  if (!name) return '';
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error('Set BOOKERS_CLIENT_IP_HEADER to a header name such as cf-connecting-ip.');
  return name;
}

// The address used to tell visitors apart (for sign-in throttling). Behind a trusted proxy that sets
// `header`, this is the visitor's address; otherwise it is the connection's own address.
export function clientAddress(req, header = '') {
  const peer = (req.socket.remoteAddress ?? '').replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '');
  if (header && isProxyPeer(peer)) {
    const value = req.headers[header];
    const forwarded = (Array.isArray(value) ? value[0] : value)?.trim();
    if (forwarded && isIP(forwarded)) return forwarded;
  }
  return peer || 'local';
}
