/* Jamio Music service worker — offline-first for the app shell; network-first for API. */
const CACHE = 'jm-v1';
const SHELL = ['/', '/icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('message', (e) => {
  if (e.data?.type === 'jm-unpin' && e.data.url) {
    e.waitUntil(caches.open('jm-audio').then((c) => c.delete(e.data.url)));
  }
  if (e.data?.type === 'jm-pin' && e.data.url) {
    e.waitUntil((async () => {
      const cache = await caches.open('jm-audio');
      if (!(await cache.match(e.data.url))) {
        try { await cache.add(e.data.url); } catch {}
      }
    })());
  }
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if ((e.request.headers.get('range') || '').length > 0) {
    e.respondWith(caches.open('jm-audio').then((c) => c.match(e.request).then((hit) => hit || fetch(e.request))));
    return;
  }
  if (url.pathname.startsWith('/api/')) return; // API: always network (real data rule)
  e.respondWith(
    caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match('/')))
  );
});
