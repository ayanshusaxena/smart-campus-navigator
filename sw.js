const CACHE = 'cns-v6-campus';
const PRECACHE = [
  './',
  './index.html',
  './admin.html',
  './path-builder.html',
  './manifest.json',
  './css/style.css?v=20261221-campus-view',
  './js/app.js?v=20261221-campus-view',
  './js/auth.js?v=20261221-firebase2',
  './js/firebase.js?v=20261221-firebase2',
  './js/adminmap.js?v=20261221-firebase2',
  './js/firebase.local.js',
  './js/mapbox.local.js',
  './js/routing.js',
  './js/locations.js',
  './js/userLocation.js?v=20261221-campus-view',
  './js/proximity.js',
  './js/lang.js',
  './map.geojson?v=2',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon.svg',
  './street-view/',
  './street-view/index.html',
  './street-view/sv-app.js',
  './street-view/sv-style.css',
  ...Array.from({ length: 7 }, (_, index) => `./street-view/photos/img${index + 1}.jpeg`)
];
const ASSETS = new Set(PRECACHE.map(asset => new URL(asset, self.registration.scope).href));

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll([...ASSETS])));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('cns-') && key !== CACHE)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const canonical = url.origin + url.pathname;
  const isPage = request.mode === 'navigate' && ASSETS.has(canonical);
  if (url.origin !== self.location.origin || (!ASSETS.has(url.href) && !isPage)) return;

  // Prefer the network for current release files and public client configuration.
  // The cache is the offline fallback; requests to Firebase and Mapbox bypass it.
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(request);
      if (response.ok) await cache.put(isPage ? canonical : request, response.clone());
      return response;
    } catch {
      const cached = await cache.match(isPage ? canonical : request);
      return cached || Response.error();
    }
  })());
});
