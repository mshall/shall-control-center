// Vanthor Remote — offline shell service worker (scope: /remote/).
// Only the static shell is cached. /api/ responses are NEVER cached or served
// offline: a phone must not be able to show a stale "executed" receipt.
const CACHE = 'vanthor-remote-shell-v2';
const SHELL = ['/remote/', '/remote/app.js', '/remote/style.css', '/remote/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => (key.startsWith('shall-remote-shell-') || key.startsWith('vanthor-remote-shell-')) && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // APIs always live — never cache, never fake a receipt
  if (!url.pathname.startsWith('/remote')) return;
  event.respondWith(
    fetch(request).then((response) => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
      }
      return response;
    }).catch(async () => {
      const hit = await caches.match(request);
      if (hit) return hit;
      const shell = await caches.match('/remote/');
      if (shell) return shell;
      return new Response('Offline — the Vanthor Remote shell is not cached yet.', {
        status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }),
  );
});
