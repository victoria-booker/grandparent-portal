import { photoMime } from './media-types.mjs';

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
    const mime = photoMime(Buffer.from(await photoBlob.slice(0, 12).arrayBuffer()));
    if (!['image/jpeg', 'image/png'].includes(mime) || photoBlob.size > 5_000_000) {
      throw new Error('Choose a JPEG or PNG photo up to 5 MB.');
    }
    const form = new FormData();
    form.set('messaging_product', 'whatsapp');
    form.set('file', photoBlob.slice(0, photoBlob.size, mime), mime === 'image/png' ? 'photo.png' : 'photo.jpg');
    const uploaded = await post('/media', form);
    if (typeof uploaded.id !== 'string' || !uploaded.id) throw new Error('Meta did not return a media ID.');
    template.components = [{ type: 'header', parameters: [{ type: 'image', image: { id: uploaded.id } }] }];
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
