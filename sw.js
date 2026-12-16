const CACHE_NAME = 'lematec-erp-v144';
const CORE_ASSETS = [
  './manifest.webmanifest',
  './erp-action-receipts.js',
  './erp-purchase-ledger.js',
  './erp-workstation.js',
  './erp-themes.css?v=16',
  './icons/icon-192-v2.png',
  './icons/icon-512-v2.png',
  './icons/maskable-512-v2.png',
  './icons/apple-touch-icon-v2.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_ASSETS))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const request = event.request;

  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || /^\/(?:live|mes|manager|workstation|api)(?:\/|$)/.test(url.pathname)) return;
  // Let Chrome see launcher shortcut updates immediately, including existing installs.
  if (url.pathname === '/manifest.webmanifest' || url.pathname.startsWith('/pwa/')) return;
  const launcher = url.pathname === '/erp/' || url.pathname === '/erp/index.html';
  const home = launcher || url.pathname === '/' || url.pathname === '/index.html';
  const navigation = request.mode === 'navigate';
  if (navigation && !home) return;
  if (home || url.pathname.endsWith('.html') || /^\/erp-[\w-]+\.js$/.test(url.pathname)) {
    event.respondWith((async () => {
      const key = launcher ? './erp/index.html' : home ? './index.html' : request;
      let response;
      try {
        response = await fetch(request, { cache: 'no-store' });
      } catch {
        const saved = await caches.match(key, {cacheName:CACHE_NAME});
        if (saved) return saved;
        return new Response('目前離線，請恢復網路後重新整理 ERP。', {
          status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }
      if (!home && !response.ok) return (await caches.match(key, {cacheName:CACHE_NAME})) || response;
      if (response.ok && !response.redirected && (!home || response.headers.get('content-type')?.includes('text/html'))) {
        try { await (await caches.open(CACHE_NAME)).put(key, response.clone()); } catch { /* Quota must not block a fresh response. */ }
      }
      return response;
    })());
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const fetchPromise = fetch(request).then((response) => {
        const responseCopy = response.clone();
        if (response.ok && !response.redirected) {
          caches.open(CACHE_NAME).then((cache) => cache.put(request, responseCopy));
        }
        return response;
      }).catch(() => cached);
      return cached || fetchPromise;
    })
  );
});
