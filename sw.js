/* Offline support: keeps the app itself, the trail data and saved or recently seen USGS images.
   VERSION and FILES are written by scripts/stamp.mjs. */
const VERSION = '989ae093c8';
const FILES = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'js/app.js',
  'js/data.js',
  'js/elev.js',
  'js/engine.js',
  'js/gaps.js',
  'js/guide.js',
  'js/live.js',
  'js/map.js',
  'js/traced.js',
  'js/tracts.js',
  'js/ui.js',
  'fonts/bc-600.woff2',
  'fonts/bc-700.woff2',
  'fonts/bsc-400.woff2',
  'fonts/bsc-500.woff2',
  'fonts/bsc-600.woff2',
  'fonts/bsc-700.woff2',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'vendor/maplibre-gl.css',
  'vendor/maplibre-gl.js'
];
const SHELL = `rio35-shell-${VERSION}`;
const DATA = 'rio35-data';
const SAVED = 'rio35-tiles'; // chosen by the rider, never trimmed
const RECENT = 'rio35-recent'; // seen lately, trimmed
const RECENT_MAX = 1500;
/* Public-domain sources only. Esri and OpenStreetMap images stay out of here, as their terms ask. */
const PUBLIC = ['basemap.nationalmap.gov', 's3.amazonaws.com'];

self.addEventListener('install', (e) => {
  /* No skipWaiting here: a new version takes over on the next launch, or when it is asked to, so files never mix mid-ride. */
  e.waitUntil((async () => {
    const shell = await caches.open(SHELL);
    await shell.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })));
    /* Fetch the trails that go with it too, so the first ride with a new version doesn't need a signal. */
    const data = await caches.open(DATA);
    await data.addAll(['data/trails.json', 'data/land.json'].map((f) => new Request(f, { cache: 'reload' }))).catch(() => {});
  })());
});

/* The app asks for this when the person taps Restart. */
self.addEventListener('message', (e) => {
  if (e.data === 'take over') self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('rio35-shell-') && k !== SHELL) await caches.delete(k);
    await self.clients.claim();
  })());
});

async function app(request) {
  const c = await caches.open(SHELL);
  const hit = await c.match(request.mode === 'navigate' ? './index.html' : request, { ignoreSearch: true });
  return hit || fetch(request);
}

/** Trail and land files: answer from the device at once, pick up a newer copy for next time. */
async function data(request, event) {
  const c = await caches.open(DATA);
  const hit = await c.match(request, { ignoreSearch: true });
  const fresh = fetch(request).then((r) => {
    if (r.ok) return c.put(request, r.clone()).then(() => r);
    return r;
  });
  if (!hit) return fresh;
  event.waitUntil(fresh.catch(() => {}));
  return hit;
}

let sinceTrim = 0;
async function tile(request) {
  const saved = await caches.match(request.url, { cacheName: SAVED });
  if (saved) return saved;
  const c = await caches.open(RECENT);
  const hit = await c.match(request.url);
  if (hit) return hit;
  const r = await fetch(request);
  if (r.ok && r.type !== 'opaque') {
    c.put(request.url, r.clone()).then(async () => {
      if (++sinceTrim < 60) return;
      sinceTrim = 0;
      const keys = await c.keys();
      for (const k of keys.slice(0, Math.max(0, keys.length - RECENT_MAX))) await c.delete(k);
    }).catch(() => {});
  }
  return r;
}

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const u = new URL(e.request.url);
  if (u.origin === self.location.origin) e.respondWith(u.pathname.includes('/data/') ? data(e.request, e) : app(e.request));
  else if (PUBLIC.includes(u.hostname)) e.respondWith(tile(e.request));
});
