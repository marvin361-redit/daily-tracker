const CACHE_NAME = 'daily-tracker-v31';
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
  './notifications.js',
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

// ---------- Web Push ----------
// La Edge Function "send-reminders" manda { title, body, url, tag }.
// iOS exige mostrar una notificación por cada push recibido.
self.addEventListener('push', event => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (e) { d = { body: event.data ? event.data.text() : '' }; }
  const title = d.title || 'Mi Daily Tracker';
  event.waitUntil(self.registration.showNotification(title, {
    body: d.body || '',
    icon: './icon-192.png',
    badge: './icon-192.png',
    tag: d.tag || undefined,
    data: { url: d.url || './' },
  }));
});

// Tocar el aviso: si la app ya está abierta, enfocarla y pedirle que vaya a la
// sección (#quick-expense, #metas, ...); si no, abrirla en esa URL.
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const raw = (event.notification.data && event.notification.data.url) || './';
  const target = new URL(raw, self.registration.scope).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find(c => c.url.startsWith(self.registration.scope));
    if (win) {
      try { await win.focus(); } catch (e) {}
      win.postMessage({ type: 'notif-open', url: target });
      return;
    }
    await self.clients.openWindow(target);
  })());
});
