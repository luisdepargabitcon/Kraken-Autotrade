// ORIÓN service worker — recepción push con la app cerrada + clic enfoca la app.
// Sin caché de datos financieros: los datos sensibles no se almacenan fuera de la app.
self.addEventListener('install', (e) => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { title: 'ORIÓN', body: event.data ? event.data.text() : '' }; }
  const title = data.title || 'ORIÓN';
  const options = {
    body: data.body || '',
    tag: data.eventKey || undefined,
    renotify: false,
    data: { eventKey: data.eventKey, kind: data.kind, url: data.url || '/' },
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (all.length) {
      const c = all[0];
      await c.focus();
      c.postMessage({ type: 'orion-notification-open', eventKey: event.notification.data?.eventKey });
      return;
    }
    await self.clients.openWindow('./');
  })());
});
