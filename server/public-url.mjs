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

// Identifies the portal to third-party services such as the place search provider.
export function userAgent(env = process.env) {
  const contact = publicUrl(env);
  return contact ? `GrandparentPortal/1.0 (${contact})` : 'GrandparentPortal/1.0';
}
