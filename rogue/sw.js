// Cache version bumped past the un-doored v1 so poisoned entries are purged (ART-H21).
const CACHE = 'shattered-mirror-v2';
const ASSETS = ['./index.html', './manifest.json'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(k => k.startsWith('shattered-mirror-') && k !== CACHE).map(k => caches.delete(k)))
  ));
  self.clients.claim();
});

// Door (ART-H21): cache-first intercepts and adopts first-party GETs only —
// the ok check alone let any CORS-enabled foreign body join shattered-mirror-*,
// and the offline shell fallback could answer a failed cross-origin request.
self.addEventListener('fetch', e => {
  const request = e.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  e.respondWith(
    caches.match(request).then(r => r || fetch(request).then(resp => {
      if (resp.ok && resp.type === 'basic') {
        const clone = resp.clone();
        caches.open(CACHE).then(c => c.put(request, clone));
      }
      return resp;
    }).catch(() => caches.match('./index.html')))
  );
});
