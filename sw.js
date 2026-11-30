// Service worker: makes the game work offline.
// Network first, so a new version is picked up whenever the device is online;
// the cache is only a fallback. Bump VERSION when the file list changes.

const VERSION = 'city-chase-v2';
const FILES = [
  './',
  'index.html',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
  'src/ui/app.js',
  'src/ui/online.js',
  'src/ui/style.css',
  'src/online/room.js',
  'src/online/config.js',
  'src/online/loopback.js',
  'src/engine/game.js',
  'src/engine/graph.js',
  'src/engine/rng.js',
  'src/mapgen/generate.js',
  'src/bots/bots.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(FILES))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(VERSION).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request, { ignoreSearch: true }).then((hit) => hit || Response.error())),
  );
});
