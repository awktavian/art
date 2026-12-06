// Kagami Orb Service Worker
// Cache version bumped past the un-doored v1 so poisoned entries are purged (ART-H21).
const CACHE_NAME = 'kagami-orb-v2';
const ASSETS = [
    './',
    './index.html',
    './viewer.html',
    './manifest.json'
];

// Install - cache assets
self.addEventListener('install', event => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(cache => cache.addAll(ASSETS))
            .then(() => self.skipWaiting())
    );
});

// Activate - clean old caches
self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys().then(keys => 
            Promise.all(keys.filter(k => k.startsWith('kagami-orb-') && k !== CACHE_NAME).map(k => caches.delete(k)))
        ).then(() => self.clients.claim())
    );
});

// Fetch - network first, fallback to cache
// Door (ART-H21): intercept and adopt first-party GETs only. The ok check
// alone let any CORS-enabled foreign body join kagami-orb-*; the jsdelivr
// skip is now just the cross-origin case of that door.
self.addEventListener('fetch', event => {
    const request = event.request;
    if (request.url.includes('cdn.jsdelivr.net')) {
        return;
    }
    if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) {
        return;
    }

    event.respondWith(
        fetch(request)
            .then(response => {
                // Cache successful first-party responses
                if (response.ok && response.type === 'basic') {
                    const clone = response.clone();
                    caches.open(CACHE_NAME).then(cache => cache.put(request, clone));
                }
                return response;
            })
            .catch(() => caches.match(request))
    );
});
