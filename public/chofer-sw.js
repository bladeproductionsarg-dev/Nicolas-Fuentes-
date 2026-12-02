// Service worker del panel del chofer: recibe las notificaciones de nuevas reservas.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil((async () => {
    await self.registration.showNotification(d.title || 'Nueva reserva', {
      body: d.body || '',
      tag: d.tag || undefined,
      renotify: Boolean(d.tag),
      requireInteraction: true,
      icon: '/chofer/icon-192.png',
      badge: '/chofer/badge-72.png',
      data: { url: d.url || '/chofer' },
    });
    // Si el panel está abierto, se actualiza solo.
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) c.postMessage({ type: 'nueva-reserva' });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/chofer', self.location.origin).href;
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) {
      if (new URL(c.url).pathname.startsWith('/chofer')) {
        await c.focus();
        return c.navigate ? c.navigate(url) : undefined;
      }
    }
    return self.clients.openWindow(url);
  })());
});
