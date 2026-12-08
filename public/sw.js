// MailFlow service worker. Deliberately small: every request it makes goes through Vercel to the
// laptop and counts against the Vercel plan.
//
// - Nothing is fetched at install. (v1 pre-fetched /, /inbox, /dashboard and /campaigns; for a
//   signed-out visitor each of those redirected to /login, so every new browser cost ~9 requests.
//   The cached copies were redirect responses, which browsers refuse to serve for a navigation,
//   so they never gave offline pages anyway.)
// - Files under /_next/static/ have a content hash in their name and never change: they are
//   kept after the first load and served from the cache without asking the network again.
// - Everything else (pages, API calls, icons) goes straight to the network / the browser's own
//   HTTP cache, which the Cache-Control headers in next.config.mjs control.
const CACHE = 'mailflow-v2';

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith('/_next/static/')) return;

  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(request);
      if (cached) return cached;
      const res = await fetch(request);
      if (res.ok) cache.put(request, res.clone());
      return res;
    })
  );
});
