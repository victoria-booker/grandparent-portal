import { openAsBlob } from 'node:fs';
import { json } from './http-utils.mjs';
import { albumEntries } from './album-download.mjs';
import { readObject } from './read-json.mjs';
import { sendWhatsAppTemplate, sendYCloudMessage } from './whatsapp-client.mjs';

const photoLimit = 5_000_000;
const validPhone = /^\+?[1-9]\d{7,14}$/;
const validTemplate = /^[a-z0-9_]+$/;

export function whatsappConfig(env, db) {
  const recipients = {};
  // Read phone numbers from the database (editable in admin)
  if (db) {
    try {
      const members = db.prepare('SELECT id, phone_number FROM family_members').all();
      for (const m of members) {
        if (m.phone_number) recipients[String(m.id)] = m.phone_number;
      }
    } catch { /* table may not exist yet during first startup */ }
  }
  // Fall back to env vars if database has no numbers
  if (!Object.keys(recipients).length) {
    if (env.BOOKERS_WHATSAPP_RECIPIENT_V) recipients['1'] = env.BOOKERS_WHATSAPP_RECIPIENT_V;
    if (env.BOOKERS_WHATSAPP_RECIPIENT_C) recipients['2'] = env.BOOKERS_WHATSAPP_RECIPIENT_C;
  }
  return {
    ycloudApiKey: env.BOOKERS_YCLOUD_API_KEY?.trim(),
    ycloudSender: env.BOOKERS_YCLOUD_SENDER?.trim(),
    token: env.BOOKERS_WHATSAPP_ACCESS_TOKEN,
    phoneId: env.BOOKERS_WHATSAPP_PHONE_NUMBER_ID,
    version: env.BOOKERS_WHATSAPP_API_VERSION || 'v25.0',
    photoTemplate: env.BOOKERS_WHATSAPP_PHOTO_TEMPLATE || 'family_photo_delivery',
    alertTemplate: env.BOOKERS_WHATSAPP_ALERT_TEMPLATE,
    alertMemberId: env.BOOKERS_WHATSAPP_ALERT_PROFILE === 'v' ? '1' : env.BOOKERS_WHATSAPP_ALERT_PROFILE === 'c' ? '2' : env.BOOKERS_WHATSAPP_ALERT_PROFILE,
    recipients,
    db,
  };
}

async function deliveryPhoto(db, photo) {
  const blob = photo.path ? await openAsBlob(photo.path, { type: photo.mime })
    : new Blob([db.prepare(`SELECT bytes FROM ${photo.table} WHERE id = ?`).get(photo.id).bytes], { type: photo.mime });
  if (['image/jpeg', 'image/png'].includes(photo.mime) && blob.size <= photoLimit) return blob;

  const { default: sharp } = await import('sharp');
  const reduced = await sharp(Buffer.from(await blob.arrayBuffer()))
    .autoOrient()
    .resize(2048, 2048, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#fff' })
    .jpeg({ quality: 82 })
    .toBuffer();
  return new Blob([reduced], { type: 'image/jpeg' });
}

export function phoneDelivery(config = {}) {
  const activeMembers = new Set();
  const recent = new Map();
  const useYCloud = Boolean(config.ycloudApiKey || config.ycloudSender);
  const sender = useYCloud
    ? { apiKey: config.ycloudApiKey, from: config.ycloudSender }
    : { token: config.token, phoneId: config.phoneId, version: config.version };
  const sendMessage = useYCloud ? sendYCloudMessage : sendWhatsAppTemplate;
  const senderReady = useYCloud
    ? Boolean(sender.apiKey && sender.from?.startsWith('+') && validPhone.test(sender.from))
    : Boolean(sender.token && /^\d{5,30}$/.test(sender.phoneId ?? '') && /^v\d+\.\d+$/.test(sender.version ?? ''));
  function getRecipient(memberId) {
    // Re-read from DB each time so admin changes take effect immediately
    if (config.db) {
      try {
        const row = config.db.prepare('SELECT phone_number FROM family_members WHERE id = ?').get(memberId);
        if (row?.phone_number) return row.phone_number;
      } catch { /* fall through */ }
    }
    return config.recipients?.[String(memberId)]?.trim() ?? '';
  }
  const isConfigured = memberId => Boolean(
    senderReady && validPhone.test(getRecipient(memberId)) &&
    validTemplate.test(config.photoTemplate ?? '') &&
    (config.alertMemberId !== String(memberId) || validTemplate.test(config.alertTemplate ?? ''))
  );
  return async (db, req, res, session, mediaDir) => {
    if (req.method === 'GET') {
      const memberId = session.role === 'tablet' ? Number(session.subject)
        : Number(new URL(req.url, 'http://localhost').searchParams.get('memberId'));
      if (!memberId || (session.role === 'tablet' && memberId !== Number(session.subject))) {
        return json(res, 403, { error: 'This account cannot check that member.' });
      }
      return json(res, 200, { ready: isConfigured(memberId) });
    }
    if (req.method !== 'POST' || req.headers['x-bookers-action'] !== '1' ||
        !req.headers['content-type']?.startsWith('application/json')) {
      return json(res, 405, { error: 'Use the Send to Phone button in the portal.' });
    }
    const input = await readObject(req);
    const memberId = session.role === 'tablet' ? Number(session.subject) : Number(input?.memberId);
    if (!memberId || (session.role === 'tablet' && memberId !== Number(session.subject))) {
      return json(res, 403, { error: 'This account cannot send photos for that member.' });
    }
    const recipient = getRecipient(memberId);
    const wantsAlert = config.alertMemberId === String(memberId);
    if (!isConfigured(memberId)) {
      return json(res, 503, { error: 'Ask your family to connect your phone.' });
    }
    if (typeof input?.image !== 'string') return json(res, 400, { error: 'Choose a photo first.' });
    if (activeMembers.has(memberId)) return json(res, 409, { error: 'A photo is already sending. Give it a moment.' });

    const last = recent.get(memberId);
    if (last?.image === input.image && Date.now() - last.at < 30_000) {
      return json(res, 409, { error: 'This photo was just sent. Check WhatsApp first.' });
    }
    activeMembers.add(memberId);
    let photoAccepted = false;
    try {
      const entries = await albumEntries(db, [input.image], memberId, mediaDir);
      const photo = entries?.[0];
      if (!photo?.mime.startsWith('image/')) return json(res, 404, { error: 'This photo is unavailable.' });
      const photoBlob = await deliveryPhoto(db, photo);
      await sendMessage({ ...sender, recipient, photoBlob, templateName: config.photoTemplate }, config.request);
      photoAccepted = true;
      recent.set(memberId, { image: input.image, at: Date.now() });
      if (wantsAlert) {
        await sendMessage({ ...sender, recipient, templateName: config.alertTemplate }, config.request);
      }
      return json(res, 200, { status: 'accepted' });
    } catch (error) {
      const rejection = /^(WhatsApp|YCloud) (\/(?:media|messages))(?:\/\S+)? returned HTTP (\d{3})/.exec(error.message);
      if (rejection) {
        const [, provider, endpoint, status] = rejection;
        const code = error.whatsAppCode || /, Meta code (\d+)\.$/.exec(error.message)?.[1];
        const details = [`Send to Phone rejected by ${provider} ${endpoint}: HTTP ${status}`];
        if (/^\d{1,12}$/.test(code ?? '')) details.push(`WhatsApp code ${code}`);
        if (/^[A-Z][A-Z0-9_]{1,63}$/.test(error.ycloudCode ?? '')) details.push(`YCloud code ${error.ycloudCode}`);
        if (['image', 'text', 'template'].includes(error.messageType)) details.push(`message type ${error.messageType}`);
        if (/^(?:from|to|recipient|type|image(?:\.(?:id|link|caption))?|text(?:\.body)?|template(?:\.(?:name|language(?:\.code)?|components))?|file)$/.test(error.ycloudTarget ?? '')) {
          details.push(`field ${error.ycloudTarget}`);
        }
        if (/^req_[A-Za-z0-9_-]{1,80}$/.test(error.ycloudRequestId ?? '')) details.push(`request ID ${error.ycloudRequestId}`);
        console.warn(details.join(', '));
      }
      if (photoAccepted) return json(res, 200, { status: 'photo-accepted-alert-unconfirmed' });
      return json(res, 502, { error: rejection
        ? "WhatsApp couldn't accept this send. Ask your family to check the delivery setup."
        : "We couldn't confirm the send. Check WhatsApp before trying again." });
    } finally {
      activeMembers.delete(memberId);
    }
  };
}
