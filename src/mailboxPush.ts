import { mailboxRequest } from './mailboxApi';
import { sitePath } from './paths';

export function supportsMailboxPush() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export async function enableMailboxPush() {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return false;

  const { publicKey } = await mailboxRequest<{ publicKey: string }>('/api/mailbox/push');
  const key = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), character => character.charCodeAt(0));
  await navigator.serviceWorker.register(sitePath('/mailbox-worker.js'));
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription() ??
    await registration.pushManager.subscribe({ applicationServerKey: key, userVisibleOnly: true });
  await mailboxRequest('/api/mailbox/push', { endpoint: subscription.endpoint });
  return true;
}

export async function hasMailboxPush() {
  const registration = await navigator.serviceWorker.getRegistration(sitePath('/'));
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription || Notification.permission !== 'granted') return false;
  await mailboxRequest('/api/mailbox/push', { endpoint: subscription.endpoint });
  return true;
}
