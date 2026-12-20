/* PURPLE STUDIO AUTO - service worker.
   Caches the app shell, the Arabic fonts and the vendor scripts so the UI opens
   offline. Everything is relative to this file, so it works from a sub-path
   (GitHub Pages project sites live at /<repo>/). */

const VERSION = 'psa-v10';
const SHELL = [
  './',
  './index.html',
  './app.css',
  './manifest.webmanifest',
  './js/app.js',
  './js/core.js',
  './js/media.js',
  './js/timeline.js',
  './js/transcribe.js',
  './js/captions.js',
  './js/fonts.js',
  './js/aac.js',
  './js/audio.js',
  './js/overlays.js',
  './js/scenes.js',
  './js/oneclick.js',
  './vendor/mp4-muxer.mjs',
  './vendor/ffmpeg/index.js',
  './vendor/ffmpeg/classes.js',
  './vendor/ffmpeg/worker.js',
  './vendor/ffmpeg/const.js',
  './vendor/ffmpeg/errors.js',
  './vendor/ffmpeg/types.js',
  './vendor/ffmpeg/utils.js',
  './vendor/fonts/NotoKufiArabic-Bold.woff2',
  './vendor/fonts/NotoNaskhArabic-Bold.woff2',
  './demo/demo.mp4',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
  './shots/app-narrow.png',
  './shots/app-wide.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    // cache what exists; one missing file must not break the whole install
    await Promise.all(SHELL.map(async (url) => {
      try { await cache.add(new Request(url, { cache: 'reload' })); } catch (e) { /* skip */ }
    }));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // never touch cross-origin requests (the ffmpeg core comes from a CDN)
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        return await fetch(req);
      } catch (e) {
        const cache = await caches.open(VERSION);
        return (await cache.match('./index.html')) || (await cache.match('./')) || Response.error();
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    try {
      const res = await fetch(req);
      if (res && res.status === 200 && res.type === 'basic') cache.put(req, res.clone());
      return res;
    } catch (e) {
      return hit || Response.error();
    }
  })());
});
