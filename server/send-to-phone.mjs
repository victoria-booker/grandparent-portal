import { openAsBlob } from 'node:fs';
import { json } from './http-utils.mjs';
import { albumEntries } from './album-download.mjs';
import { readObject } from './read-json.mjs';
import { sendWhatsAppTemplate } from './whatsapp-client.mjs';

const photoLimit = 5_000_000;
const validPhone = /^\+?[1-9]\d{7,14}$/;
const validTemplate = /^[a-z0-9_]+$/;

export function whatsappConfig(env) {
  return {
    token: env.BOOKERS_WHATSAPP_ACCESS_TOKEN,
    phoneId: env.BOOKERS_WHATSAPP_PHONE_NUMBER_ID,
    version: env.BOOKERS_WHATSAPP_API_VERSION || 'v25.0',
    photoTemplate: env.BOOKERS_WHATSAPP_PHOTO_TEMPLATE || 'family_photo_delivery',
    alertTemplate: env.BOOKERS_WHATSAPP_ALERT_TEMPLATE,
    alertProfile: env.BOOKERS_WHATSAPP_ALERT_PROFILE,
    recipients: { v: env.BOOKERS_WHATSAPP_RECIPIENT_V, c: env.BOOKERS_WHATSAPP_RECIPIENT_C },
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
  const activeProfiles = new Set();
  const recent = new Map();
  const isConfigured = profile => Boolean(
    config.token && /^\d{5,30}$/.test(config.phoneId ?? '') &&
    validPhone.test(config.recipients?.[profile]?.trim() ?? '') && /^v\d+\.\d+$/.test(config.version ?? '') &&
    validTemplate.test(config.photoTemplate ?? '') &&
    (config.alertProfile !== profile || validTemplate.test(config.alertTemplate ?? ''))
  );
  return async (db, req, res, session, mediaDir) => {
    if (req.method === 'GET') {
      const profile = new URL(req.url, 'http://localhost').searchParams.get('granny');
      if (!['v', 'c'].includes(profile) || (session.role === 'tablet' && session.subject !== profile)) {
        return json(res, 403, { error: 'This account cannot check that profile.' });
      }
      return json(res, 200, { ready: isConfigured(profile) });
    }
    if (req.method !== 'POST' || req.headers['x-bookers-action'] !== '1' ||
        !req.headers['content-type']?.startsWith('application/json')) {
      return json(res, 405, { error: 'Use the Send to Phone button in the portal.' });
    }
    const input = await readObject(req);
    const profile = session.role === 'tablet' ? session.subject : input?.profile;
    if (!['v', 'c'].includes(profile) || input?.profile !== profile) {
      return json(res, 403, { error: 'This account cannot send photos for that profile.' });
    }
    const recipient = config.recipients?.[profile]?.trim();
    const wantsAlert = config.alertProfile === profile;
    if (!isConfigured(profile)) {
      return json(res, 503, { error: 'Ask your family to connect your phone.' });
    }
    if (typeof input?.image !== 'string') return json(res, 400, { error: 'Choose a photo first.' });
    if (activeProfiles.has(profile)) return json(res, 409, { error: 'A photo is already sending. Give it a moment.' });

    const last = recent.get(profile);
    if (last?.image === input.image && Date.now() - last.at < 30_000) {
      return json(res, 409, { error: 'This photo was just sent. Check WhatsApp first.' });
    }
    activeProfiles.add(profile);
    let photoAccepted = false;
    try {
      const entries = await albumEntries(db, [input.image], profile, mediaDir);
      const photo = entries?.[0];
      if (!photo?.mime.startsWith('image/')) return json(res, 404, { error: 'This photo is unavailable.' });
      const photoBlob = await deliveryPhoto(db, photo);
      const sender = { token: config.token, phoneId: config.phoneId, version: config.version, recipient };
      await sendWhatsAppTemplate({ ...sender, photoBlob, templateName: config.photoTemplate }, config.request);
      photoAccepted = true;
      recent.set(profile, { image: input.image, at: Date.now() });
      if (wantsAlert) {
        await sendWhatsAppTemplate({ ...sender, templateName: config.alertTemplate }, config.request);
      }
      return json(res, 200, { status: 'accepted' });
    } catch (error) {
      if (photoAccepted) return json(res, 200, { status: 'photo-accepted-alert-unconfirmed' });
      const rejected = /^WhatsApp \/(?:media|messages) returned HTTP \d+/.test(error.message);
      return json(res, 502, { error: rejected
        ? 'WhatsApp couldn’t accept this send. Ask your family to check the delivery setup.'
        : 'We couldn’t confirm the send. Check WhatsApp before trying again.' });
    } finally {
      activeProfiles.delete(profile);
    }
  };
}
