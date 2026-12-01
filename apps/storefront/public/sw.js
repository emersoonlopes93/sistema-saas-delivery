/* PedeHub Storefront — Strict PWA Service Worker (MVP-16B Hardened, no Web Push) */
const CACHE_PREFIX = 'pedehub-storefront-';
const CACHE_NAME = 'pedehub-storefront-static-v2';
const PRECACHE_URLS = ['/offline.html', '/icons/icon-192.png', '/icons/icon-512.png'];

function isAllowlistedStaticAsset(request, url) {
  if (request.method !== 'GET') return false;
  if (url.origin !== self.location.origin) return false;
  if (request.headers.get('rsc') === '1' || url.searchParams.has('_rsc')) return false;
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/order/') ||
    url.pathname.includes('/checkout')
  ) {
    return false;
  }
  if (url.pathname.startsWith('/_next/static/')) return true;
  if (url.pathname.startsWith('/icons/')) return true;
  return url.pathname === '/offline.html';
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .catch(() => undefined),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() => caches.match('/offline.html')),
    );
    return;
  }

  if (!isAllowlistedStaticAsset(request, url)) {
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        const cc = (response.headers.get('cache-control') || '').toLowerCase();
        if (response.ok && response.type === 'basic' && !cc.includes('no-store') && !cc.includes('private')) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => undefined);
        }
        return response;
      });
    }),
  );
});
