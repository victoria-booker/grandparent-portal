self.addEventListener('push', event => {
  event.waitUntil(self.registration.showNotification('New special delivery', {
    body: 'Open Grandparent Portal to read your message.',
    tag: 'grandparent-portal-mailbox',
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL('?mailbox=1', self.registration.scope);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const portal = windows.find(client => {
      const current = new URL(client.url);
      return current.origin === url.origin && current.pathname === url.pathname;
    });
    if (portal) {
      await portal.focus();
      portal.postMessage({ type: 'open-mailbox' });
    } else {
      await self.clients.openWindow(url.href);
    }
  })());
});
