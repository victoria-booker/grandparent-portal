import { sitePath } from './paths';

export interface MailboxNote {
  id: number;
  sender: string;
  subject: string;
  message: string;
  created: string;
  read: boolean;
  attachments: { id: number; name: string; mime: string }[];
}

export function mailboxAttachmentPath(id: number, profile: 'c' | 'v') {
  return `/api/mailbox/attachments/${id}?granny=${profile}`;
}

export async function mailboxRequest<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const multipart = body instanceof FormData;
  const response = await fetch(sitePath(path), body ? {
    method: 'POST',
    headers: multipart ? { 'X-Bookers-Action': '1' }
      : { 'Content-Type': 'application/json', 'X-Bookers-Action': '1' },
    body: multipart ? body : JSON.stringify(body),
    signal,
  } : { signal });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Could not connect to the mailbox.');
  return result as T;
}
