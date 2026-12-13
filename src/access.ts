import { sitePath } from './paths';

export type Session =
  | { role: 'admin'; subject: string }
  | { role: 'tablet'; subject: 'v' | 'c' };

export async function accessRequest<T>(action: string, values: Record<string, string>): Promise<T> {
  const response = await fetch(sitePath(`/api/session/${action}`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Bookers-Action': '1' },
    body: JSON.stringify(values),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'The request did not go through.');
  return data as T;
}
