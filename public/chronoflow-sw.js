// No fetch handler or cache. Calendar and account data stay out of the worker.
async function openHomeWindows() {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  return windows.filter(client => {
    const url = new URL(client.url);
    return url.origin === self.location.origin && url.pathname === '/' && client.frameType !== 'nested';
  });
}

self.addEventListener('push', event => {
  const options = {
    body: '予定のリマインダーがあります',
    icon: '/chronoflow-192.png',
    silent: false,
    lang: 'ja'
  };
  // Only use an opaque reminder identifier for coalescing duplicate deliveries.
  try {
    const tag = event.data?.json()?.tag;
    if (typeof tag === 'string' && /^cf-[a-zA-Z0-9_-]{1,96}$/.test(tag)) options.tag = tag;
  } catch {
    // Empty and malformed messages still get a visible, generic notification.
  }
  event.waitUntil((async () => {
    await self.registration.showNotification('ChronoFlow', options);
    try {
      for (const client of await openHomeWindows()) {
        client.postMessage({ type: 'cf:refresh-notifications', tag: options.tag });
      }
    } catch { /* Display succeeded even if the page has closed. */ }
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    try {
      const [client] = await openHomeWindows();
      if (client) {
        await client.focus();
        client.postMessage({ type: 'cf:open-notifications' });
        return;
      }
    } catch {
      // The tab may have been closed between listing and focusing it.
    }
    await self.clients.openWindow('/#notifications');
  })());
});
