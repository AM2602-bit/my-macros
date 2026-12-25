// Offline support: serve the app shell from cache, refresh it in the background.
// Bump VERSION whenever app files change so phones pick up the update.
const VERSION = 'mm-v31';
const SHELL = [
  './',
  'index.html',
  'css/styles.css',
  'js/foods.js',
  'js/recipes.js',
  'js/planner.js',
  'js/packs.js',
  'js/week.js',
  'js/shopping.js',
  'js/myrecipes.js',
  'js/capture.js',
  'js/vendor/supabase-2.45.4.min.js',
  'js/supabase-config.js',
  'js/cloud.js',
  'js/app.js',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  // cache: 'reload' skips the browser's HTTP cache, so a new version never mixes
  // a fresh index.html with an old app.js.
  event.waitUntil(caches.open(VERSION)
    .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  // Leave Supabase (accounts and data) traffic and the admin app to the network.
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/admin/') || url.searchParams.has('capture')) return;
  event.respondWith(
    caches.match(event.request).then((cached) => {
      // Revalidate with the server rather than reuse a stale HTTP-cached copy.
      const network = (event.request.mode === 'navigate' ? fetch(event.request) : fetch(event.request, { cache: 'no-cache' }))
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(VERSION).then((c) => c.put(event.request, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
