// The address families use to reach the portal, e.g. https://portal.example.com/.
// Configured per deployment with BOOKERS_PUBLIC_URL; empty when unset (local development).
export function publicUrl(env = process.env) {
  const raw = env.BOOKERS_PUBLIC_URL?.trim();
  if (!raw) return '';
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Set BOOKERS_PUBLIC_URL to the full https:// address of the portal.');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Set BOOKERS_PUBLIC_URL to the full https:// address of the portal.');
  }
  return url.origin + url.pathname.replace(/\/*$/, '/');
}

// The VAPID contact push services require (Apple rejects tokens without one): BOOKERS_PUSH_SUBJECT
// if set, otherwise the public URL. Empty only when neither is configured.
export function pushContact(env = process.env) {
  const subject = env.BOOKERS_PUSH_SUBJECT?.trim();
  if (!subject) return publicUrl(env);
  if (/^mailto:[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(subject)) return subject;
  try {
    if (new URL(subject).protocol === 'https:') return subject;
  } catch { /* fall through */ }
  throw new Error('Set BOOKERS_PUSH_SUBJECT to a mailto: address or an https:// URL, or leave it unset.');
}

// Identifies the portal to third-party services such as the place search provider.
export function userAgent(env = process.env) {
  const contact = publicUrl(env);
  return contact ? `GrandparentPortal/1.0 (${contact})` : 'GrandparentPortal/1.0';
}
