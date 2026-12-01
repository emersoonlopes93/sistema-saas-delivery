/* PedeHub Merchant Web — Strict PWA Service Worker (MVP-16B Hardened) */
const CACHE_PREFIX = 'pedehub-merchant-';
const CACHE_NAME = 'pedehub-merchant-static-v2';
const PRECACHE_URLS = ['/offline.html', '/icons/icon-192.png', '/icons/icon-512.png'];

const ALLOWED_TARGET_PATHS = new Set(['/orders', '/kds', '/integrations', '/integrations/99food']);
const GENERIC_PUSH_COPY = {
  'order.created': { title: 'PedeHub', body: 'Você tem um novo pedido.' },
  'order.canceled': { title: 'PedeHub', body: 'Há um cancelamento de pedido para conferir.' },
  'order.ready': { title: 'PedeHub', body: 'Há um pedido pronto aguardando atenção.' },
  'courier.arrived_at_store': { title: 'PedeHub', body: 'Há um entregador aguardando na loja.' },
  'integration.degraded': { title: 'PedeHub', body: 'Há um alerta operacional de integração.' },
  'integration.recovered': { title: 'PedeHub', body: 'Uma integração operacional foi restabelecida.' },
};

let clearingCaches = false;

function isAllowlistedStaticAsset(request, url) {
  if (request.method !== 'GET') return false;
  if (url.origin !== self.location.origin) return false;
  if (request.headers.has('authorization') || request.headers.get('rsc') === '1') return false;
  if (url.searchParams.has('_rsc')) return false;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) return false;
  if (url.pathname.startsWith('/_next/static/')) return true;
  if (url.pathname.startsWith('/icons/')) return true;
  return url.pathname === '/offline.html';
}

function sanitizeInternalTargetPath(raw, eventType) {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('\\')) {
      const pathname = trimmed.split(/[?#]/, 1)[0] || '';
      if (ALLOWED_TARGET_PATHS.has(pathname)) return pathname;
    }
  }
  if (eventType === 'integration.degraded' || eventType === 'integration.recovered') {
    return '/integrations';
  }
  return '/orders';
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
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (data.type === 'CLEAR_USER_CACHES') {
    clearingCaches = true;
    event.waitUntil(
      caches
        .keys()
        .then((keys) => Promise.all(keys.filter((k) => k.startsWith(CACHE_PREFIX)).map((k) => caches.delete(k))))
        .finally(() => {
          clearingCaches = false;
          if (event.ports && event.ports[0]) {
            event.ports[0].postMessage({ cleared: true });
          }
        }),
    );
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
    // Always go to network for HTML navigation; never serve stale dynamic/authenticated pages.
    event.respondWith(
      fetch(request).catch(async () => {
        const offlinePage = await caches.match('/offline.html');
        if (offlinePage) return offlinePage;
        return new Response(
          '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>PedeHub Offline</title></head><body><h1>Sem conexão</h1><p>Verifique sua internet e tente novamente.</p></body></html>',
          { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
        );
      }),
    );
    return;
  }

  if (clearingCaches || !isAllowlistedStaticAsset(request, url)) {
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        const cc = (response.headers.get('cache-control') || '').toLowerCase();
        if (
          !clearingCaches &&
          response.ok &&
          response.type === 'basic' &&
          !cc.includes('no-store') &&
          !cc.includes('private')
        ) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => undefined);
        }
        return response;
      });
    }),
  );
});

self.addEventListener('push', (event) => {
  let eventType = '';
  let targetPath = '/orders';
  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.eventType === 'string' && Object.prototype.hasOwnProperty.call(GENERIC_PUSH_COPY, parsed.eventType)) {
          eventType = parsed.eventType;
        }
        targetPath = sanitizeInternalTargetPath(parsed.targetPath, eventType);
      }
    } catch {
      // Fallback to generic copy; never expose raw payload text.
    }
  }
  const copy = GENERIC_PUSH_COPY[eventType] || {
    title: 'PedeHub',
    body: 'Você tem uma atualização operacional.',
  };
  event.waitUntil(
    self.registration.showNotification(copy.title, {
      body: copy.body,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      tag: eventType ? `pedehub-${eventType}` : 'pedehub-op',
      renotify: true,
      data: { targetPath },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetPath = sanitizeInternalTargetPath(event.notification?.data?.targetPath);
  const targetUrl = new URL(targetPath, self.location.origin).toString();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientsList) => {
      for (const client of clientsList) {
        if (client.url && client.url.startsWith(self.location.origin) && 'focus' in client) {
          client.focus();
          client.postMessage({ type: 'PEDEHUB_PUSH_NAVIGATE', targetPath });
          if ('navigate' in client) {
            client.navigate(targetUrl).catch(() => {});
          }
          return undefined;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    }),
  );
});
