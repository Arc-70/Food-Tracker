// Keeps the app working offline. App files are fetched fresh when online
// (so updates show up straight away) and served from the cache otherwise.
// Calls to Gemini and GitHub are never cached. The food databases in data/
// are large and rarely change, so they're served from the cache once
// downloaded (a new CACHE name refreshes them).

const CACHE = 'flm-v7';
const SHELL = [
  './', './index.html', './css/app.css', './manifest.webmanifest',
  './js/app.js', './js/schema.js', './js/nutrition.js', './js/gemini.js',
  './js/label.js', './js/github.js', './js/store.js', './js/images.js',
  './js/ui.js', './js/ctx.js', './js/diary.js', './js/expenditure.js', './js/insights.js',
  './js/tracker.js', './js/home.js', './js/strategy.js', './js/strategyui.js', './js/sources.js', './js/databases.js', './js/off.js', './js/charts.js', './js/xlsx.js', './js/mfimport.js',
  './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.includes('/data/')) {
    e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return res;
    })));
    return;
  }
  e.respondWith(
    fetch(e.request)
      .then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true })),
  );
});
