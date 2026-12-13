import { sitePath } from './paths';

export async function travelRequest<T>(path: string, body?: object): Promise<T> {
  const response = await fetch(sitePath(path), body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Bookers-Upload': '1' },
    body: JSON.stringify(body),
  } : undefined);
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Could not connect to places. Try again.');
  return result as T;
}
