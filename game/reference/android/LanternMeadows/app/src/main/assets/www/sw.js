// Lantern Meadows offline cache. Network-first for navigation, cache-first for
// immutable game assets; only game-owned caches are cleaned up.
const CACHE = 'shall-game-lantern-v3-vanthor';
const ASSETS = ['/game/', '/game/game.js', '/game/style.css', '/game/manifest.webmanifest', '/game/icon.svg', '/game/icon-192.png', '/game/icon-512.png'];
self.addEventListener('install', (event) => { event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS))); self.skipWaiting(); });
self.addEventListener('activate', (event) => { event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key.startsWith('shall-game-') && key !== CACHE).map((key) => caches.delete(key)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url); if (url.origin !== self.location.origin || !url.pathname.startsWith('/game/')) return;
  // Cache-first for this immutable versioned slice: a first online visit makes
  // every game asset available offline without a failed network request.
  event.respondWith(caches.match(event.request).then((hit) => hit ?? fetch(event.request).then((response) => { if (response.ok) { const copy = response.clone(); caches.open(CACHE).then((cache) => cache.put(event.request, copy)); } return response; }).catch(() => event.request.mode === 'navigate' ? caches.match('/game/') : undefined)));
});
