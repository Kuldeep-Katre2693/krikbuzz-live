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

function isWicket(value) {
  const score = number => Number.isSafeInteger(number) && number >= 0;
  const name = text => typeof text === 'string' && text.length > 0 && text.length <= 120 && !/[\u0000-\u001f\u007f]/.test(text);
  return value?.type === 'wicket' && value.matchId === 'demo'
    && score(value.seq) && value.seq > 0
    && name(value.battingTeam) && (value.dismissedPlayer === null || name(value.dismissedPlayer))
    && score(value.scoreRuns) && score(value.scoreWickets) && value.scoreWickets <= 10
    && score(value.over) && value.over >= 1 && value.over <= 20
    && score(value.ballInOver) && value.ballInOver >= 1 && value.ballInOver <= 6
    && score(value.expiresAt) && value.expiresAt > Date.now() && value.expiresAt <= Date.now() + 180_000;
}

self.addEventListener('push', event => {
  let wicket;
  try { wicket = event.data?.json(); } catch { return; }
  if (!isWicket(wicket)) return;
  const { matchId, seq, battingTeam, dismissedPlayer, scoreRuns, scoreWickets, over, ballInOver } = wicket;
  const score = `${scoreRuns}/${scoreWickets} · ${over - 1}.${ballInOver} ov · Delivery #${seq}`;
  event.waitUntil(self.registration.showNotification(`Wicket · ${battingTeam}`, {
    body: dismissedPlayer ? `${dismissedPlayer} dismissed · ${score}` : score,
    icon: '/icons/icon-192.png', tag: `krikbuzz-wicket-${matchId}-${seq}`, data: { matchId, seq },
  }));
});

self.addEventListener('notificationclick', event => {
  const notification = event.notification;
  const seq = notification.data?.seq;
  if (notification.data?.matchId !== 'demo' || !Number.isSafeInteger(seq) || seq < 1
    || notification.tag !== `krikbuzz-wicket-demo-${seq}`) return;
  notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window' });
    const existing = windows.find(client => {
      const url = new URL(client.url);
      return url.origin === self.location.origin && (url.pathname === '/index.html'
        || (!/^\/(?:api|assets|icons|ws)(?:\/|$)/.test(url.pathname) && !url.pathname.split('/').some(part => part.includes('.'))));
    });
    if (existing) {
      const focused = await existing.focus().catch(() => undefined);
      if (focused) { focused.postMessage({ type: 'open-wicket-match' }); return; }
    }
    await self.clients.openWindow(new URL('/#match', self.location.origin).href);
  })());
});
