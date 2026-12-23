/* global self, caches, fetch, Request, URL, __ASSETS__ */
const cacheName = 'krikbuzz-shell-__VERSION__';
const assets = __ASSETS__; // Replaced by the production build.
const paths = new Set(assets);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    try {
      await cache.addAll(assets.map(path => new Request(path, { cache: 'reload' })));
    } catch (error) {
      await caches.delete(cacheName);
      throw error;
    }
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('krikbuzz-shell-') && key !== cacheName) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin
      || /^\/(?:api|ws)(?:\/|$)/.test(url.pathname) || event.request.headers.has('authorization')) return;
  const path = event.request.mode === 'navigate'
    && (url.pathname === '/index.html' || (!url.pathname.startsWith('/assets/')
      && !url.pathname.split('/').some(part => part.includes('.'))))
    ? '/index.html' : url.pathname;
  if (!paths.has(path)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return await cache.match(path) ?? fetch(event.request);
  })());
});
