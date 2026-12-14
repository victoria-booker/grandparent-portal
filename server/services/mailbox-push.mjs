import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';

const deliveryTtlSeconds = 3600;
const defaultContact = 'https://agent-platform-9iwa.onrender.com/grandparent-portal/';

export function pushEndpointUrl(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 2048) return null;
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) return null;
  if (url.hostname === 'fcm.googleapis.com' && url.pathname.startsWith('/fcm/send/')) return url;
  if (url.hostname === 'updates.push.services.mozilla.com' && url.pathname.startsWith('/wpush/')) return url;
  if (url.hostname === 'web.push.apple.com' || url.hostname.endsWith('.web.push.apple.com')) return url;
  return null;
}

function encodeClaims(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function pushAuthorization(url, credentials, contact) {
  const header = encodeClaims({ typ: 'JWT', alg: 'ES256' });
  const claims = encodeClaims({
    aud: url.origin,
    exp: Math.floor(Date.now() / 1000) + deliveryTtlSeconds,
    sub: contact,
  });
  const token = header + '.' + claims;
  const signature = sign('sha256', Buffer.from(token), {
    key: credentials.privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
  return `vapid t=${token}.${signature}, k=${credentials.publicKey}`;
}

export function createMailboxPush(repository, contact = process.env.BOOKERS_PUSH_SUBJECT || defaultContact) {
  function credentials() {
    let storedKey = repository.getKey();
    if (!storedKey) {
      const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      repository.saveKey(JSON.stringify(privateKey.export({ format: 'jwk' })));
      storedKey = repository.getKey();
    }

    const jwk = JSON.parse(storedKey);
    const publicKey = Buffer.concat([
      Buffer.from([4]),
      Buffer.from(jwk.x, 'base64url'),
      Buffer.from(jwk.y, 'base64url'),
    ]).toString('base64url');
    return { publicKey, privateKey: createPrivateKey({ key: jwk, format: 'jwk' }) };
  }

  async function notifyDevice(device, keys) {
    const url = pushEndpointUrl(device.endpoint);
    if (!url) return;

    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: pushAuthorization(url, keys, contact), TTL: String(deliveryTtlSeconds) },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (response.status === 404 || response.status === 410) {
      repository.removeDevice(device.endpoint, device.session_hash);
    }
    await response.body?.cancel();
  }

  return {
    publicKey: () => credentials().publicKey,

    async notify(recipients) {
      const now = Date.now();
      repository.removeExpiredDevices(now);
      const devices = repository.activeDevices(now).filter(device => recipients.includes(String(device.subject)));
      if (!devices.length) return;

      const keys = credentials();
      await Promise.allSettled(devices.map(device => notifyDevice(device, keys)));
    },
  };
}
