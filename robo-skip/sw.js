/**
 * Robo-Skip Service Worker
 * ========================
 * Network-first for everything (always get latest code).
 * Falls back to cache when offline.
 */

const CACHE_NAME = 'roboskip-v12';
const SHELL_ASSETS = [
    './',
    './index.html',
    './styles.css',
    './main.js',
    './engine.js',
    './data.js',
    './manifest.json',
];

// Install — cache app shell
self.addEventListener('install', (e) => {
    e.waitUntil(
        caches.open(CACHE_NAME)
            .then(cache => cache.addAll(SHELL_ASSETS))
            .then(() => self.skipWaiting())
    );
});

// Activate — clean old caches
self.addEventListener('activate', (e) => {
    e.waitUntil(
        caches.keys().then(keys =>
            Promise.all(keys.filter(k => k.startsWith('roboskip-') && k !== CACHE_NAME).map(k => caches.delete(k)))
        ).then(() => self.clients.claim())
    );
});

// Fetch — network-first everywhere, cache as offline fallback
// Door (ART-H21, house style of figma/exhale): only first-party GETs are
// intercepted, and only ok basic responses are adopted. The pre-door version
// cloned EVERY response — 404 pages, foreign CORS bodies, POST replies — into
// roboskip-*, so anything the page ever fetched became the offline answer.
// The cache version above was bumped so entries poisoned by the old worker
// are purged by the activate sweep.
self.addEventListener('fetch', (e) => {
    const request = e.request;
    if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) {
        return; // never intercept, never adopt
    }
    e.respondWith(
        fetch(request)
            .then(res => {
                // Cache a clone for offline use — successful first-party only
                if (res.ok && res.type === 'basic') {
                    const clone = res.clone();
                    caches.open(CACHE_NAME).then(cache => cache.put(request, clone));
                }
                return res;
            })
            .catch(() => caches.match(request))
    );
});
