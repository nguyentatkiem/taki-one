// Service worker TAKI ONE NOTE: chỉ nhận thông báo đẩy (không cache nội dung tài liệu).
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'TAKI ONE NOTE', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'TAKI ONE NOTE', { body: d.body || '', tag: d.tag, data: { url: d.url || '/' }, icon: undefined }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) { if ('focus' in c) { await c.focus(); if ('navigate' in c && url.startsWith(self.location.origin)) await c.navigate(url); return; } }
    await self.clients.openWindow(url);
  })());
});
