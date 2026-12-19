import { createHash } from 'node:crypto';
import { readObject } from '../read-json.mjs';
import { pushEndpointUrl } from '../services/mailbox-push.mjs';

export function createMailboxPushController(repository, push, json) {
  return async (req, res, session) => {
    if (session.role !== 'tablet') return json(res, 403, { error: 'Paired tablets only.' });

    const token = (req.headers.cookie ?? '').match(/(?:^|;\s*)bookers_session=([a-f0-9]{64})(?:;|$)/)?.[1];
    if (!token) return json(res, 403, { error: 'Pair this tablet first.' });

    if (!push.enabled) return json(res, 503, { error: 'Delivery alerts are not set up on this server.' });
    if (req.method === 'GET') return json(res, 200, { publicKey: push.publicKey() });
    if (req.method !== 'POST' || req.headers['x-bookers-action'] !== '1') {
      return json(res, 405, { error: 'Notification action unavailable.' });
    }

    const input = await readObject(req);
    const endpoint = pushEndpointUrl(input?.endpoint);
    if (!endpoint) return json(res, 400, { error: 'This browser’s notification provider is unsupported.' });

    const sessionHash = createHash('sha256').update(token).digest('hex');
    repository.saveDevice(endpoint.href, sessionHash);
    return json(res, 200, {});
  };
}
