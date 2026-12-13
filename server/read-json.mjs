export async function readObject(req) {
  let text = '';
  let overflow = false;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    text += chunk;
    if (text.length > 4096) { overflow = true; break; }
  }
  if (overflow) { req.resume(); return null; }
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
