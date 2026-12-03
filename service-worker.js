const CACHE_NAME = 'daily-tracker-v28';
const APP_SHELL = [
  './index.html',
  './style.css',
  './utils.js',
  './storage.js',
  './habits.js',
  './streak.js',
  './english.js',
  './finance.js',
  './quick-expense.js',
  './bloc-marvin.js',
  './schedule.js',
  './goals.js',
  './reports.js',
  './backup.js',
  './app.js',
  './supabase-config.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './favicon.png',
  './apple-touch-icon.png',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache =>
      // cache.addAll() is all-or-nothing: a single 404/network hiccup on any
      // one asset would otherwise abort caching of every other asset too.
      Promise.all(APP_SHELL.map(url => cache.add(url).catch(() => {})))
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// Estrategia: app shell (mismo origen) = cache-first con actualización en segundo plano.
// Todo lo demás (Supabase, CDNs) = red directa, sin interceptar.
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (event.request.method !== 'GET') return;

  event.respondWith(
    caches.match(event.request).then(cached => {
      const networkFetch = fetch(event.request)
        .then(response => {
          if (response && response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});