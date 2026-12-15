import { setTimeout as delay } from 'node:timers/promises';
import { photoMime } from './media-types.mjs';

async function photoUploadForm(photoBlob) {
  const mime = photoMime(Buffer.from(await photoBlob.slice(0, 12).arrayBuffer()));
  if (!['image/jpeg', 'image/png'].includes(mime) || photoBlob.size > 5_000_000) {
    throw new Error('Choose a JPEG or PNG photo up to 5 MB.');
  }
  const form = new FormData();
  form.set('file', photoBlob.slice(0, photoBlob.size, mime), mime === 'image/png' ? 'photo.png' : 'photo.jpg');
  return form;
}

function imageHeader(id) {
  return [{ type: 'header', parameters: [{ type: 'image', image: { id } }] }];
}

export async function sendYCloudMessage({ apiKey, from, recipient, templateName, photoBlob }, request = fetch) {
  async function post(path, body, headers = {}, messageType) {
    const response = await request('https://api.ycloud.com/v2/whatsapp' + path, {
      method: 'POST',
      headers: { ...headers, 'X-API-Key': apiKey },
      body,
      signal: AbortSignal.timeout(30_000),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(`YCloud ${path} returned HTTP ${response.status}.`);
      error.whatsAppCode = String(result.error?.whatsappApiError?.code ?? '');
      error.ycloudCode = result.error?.code;
      error.ycloudRequestId = result.error?.requestId ?? response.headers.get('YCloud-Request-ID');
      error.ycloudTarget = result.error?.target;
      error.messageType = messageType;
      throw error;
    }
    return result;
  }

  const template = { name: templateName, language: { code: 'en_US' } };
  let serviceMessage = { type: 'text', text: { body: 'The photo you requested from the Family Portal has been sent!' } };
  if (photoBlob) {
    const form = await photoUploadForm(photoBlob);
    const uploaded = await post(`/media/${encodeURIComponent(from)}/upload`, form);
    if (typeof uploaded.id !== 'string' || !uploaded.id) throw new Error('YCloud did not return a media ID.');
    template.components = imageHeader(uploaded.id);
    serviceMessage = { type: 'image', image: { id: uploaded.id, caption: 'Here’s the photo you requested from the Family Portal.' } };
  }

  async function send(message) {
    const result = await post('/messages/sendDirectly', JSON.stringify({
      from, to: '+' + recipient.replace(/^\+/, ''), ...message,
    }), { 'Content-Type': 'application/json' }, message.type);
    const status = typeof result.status === 'string' ? result.status.toLowerCase() : '';
    if (typeof result.id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(result.id)) {
      const reportedStatus = ['accepted', 'sent', 'delivered', 'read', 'failed'].includes(status) ? status : 'unknown';
      console.info(`Send to Phone YCloud response: message type ${message.type}, status ${reportedStatus}, message ID ${result.id}`);
    }
    if (typeof result.id !== 'string' || !result.id) {
      throw new Error('YCloud did not confirm acceptance of the message.');
    }
    if (status === 'failed') {
      throw Object.assign(new Error('YCloud reported a failed message.'), {
        whatsAppCode: String(result.errorCode ?? ''),
      });
    }
    return { id: result.id, status };
  }

  try {
    const { id, status } = await send(serviceMessage);
    if (status === 'accepted' || status === 'sent') {
      // Acceptance can precede a WhatsApp rejection. Only retry after a confirmed failure.
      for (const waitMs of [0, 750, 1500]) {
        if (waitMs) await delay(waitMs);
        let result;
        try {
          const response = await request(`https://api.ycloud.com/v2/whatsapp/messages/${encodeURIComponent(id)}`, {
            method: 'GET', headers: { 'X-API-Key': apiKey }, signal: AbortSignal.timeout(1000),
          });
          if (!response.ok) continue;
          result = await response.json();
        } catch {
          continue;
        }
        if (result?.status === 'delivered' || result?.status === 'read') break;
        if (result?.status === 'failed') {
          const code = String(result.errorCode ?? '');
          if (/^\d{1,12}$/.test(code)) console.warn(`Send to Phone YCloud delivery failed: WhatsApp code ${code}`);
          throw Object.assign(new Error('YCloud reported a failed message.'), { whatsAppCode: code });
        }
      }
    }
  } catch (error) {
    // Only a definitive rejection for a closed window can safely trigger a billable resend.
    if (error.whatsAppCode !== '131047') throw error;
    await send({ type: 'template', template });
  }
}

export async function sendWhatsAppTemplate({
  token, phoneId, version, recipient, templateName, photoBlob,
}, request = fetch) {
  const endpoint = `https://graph.facebook.com/${version}/${phoneId}`;

  async function post(path, body, headers = {}) {
    const response = await request(endpoint + path, {
      method: 'POST',
      headers: { ...headers, Authorization: 'Bearer ' + token },
      body,
      signal: AbortSignal.timeout(30_000),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const code = Number.isInteger(result.error?.code) ? `, Meta code ${result.error.code}` : '';
      throw new Error(`WhatsApp ${path} returned HTTP ${response.status}${code}.`);
    }
    return result;
  }

  const template = { name: templateName, language: { code: 'en_US' } };
  if (photoBlob) {
    const form = await photoUploadForm(photoBlob);
    form.set('messaging_product', 'whatsapp');
    const uploaded = await post('/media', form);
    if (typeof uploaded.id !== 'string' || !uploaded.id) throw new Error('Meta did not return a media ID.');
    template.components = imageHeader(uploaded.id);
  }

  const result = await post('/messages', JSON.stringify({
    messaging_product: 'whatsapp',
    to: recipient.replace(/^\+/, ''),
    type: 'template',
    template,
  }), { 'Content-Type': 'application/json' });
  if (typeof result.messages?.[0]?.id !== 'string' || !result.messages[0].id) {
    throw new Error('Meta did not confirm acceptance of the message.');
  }
}
