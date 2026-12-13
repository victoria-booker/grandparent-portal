const base = import.meta.env.BASE_URL;

export function sitePath(path: string) {
  return base + path.replace(/^\//, '');
}

export const pagePath = '/' + location.pathname.slice(base.length);
