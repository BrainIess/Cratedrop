// Makes CrateDrop installable. Nothing is cached, so private files never stay on a device through this.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('fetch', e => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => new Response('CrateDrop cannot be reached. Check your connection and try again.',
    { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })));
});
