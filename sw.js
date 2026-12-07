// ============================================
// TONUCONTROLE SERVICE WORKER
// ============================================

// NOTA: Sincronizar CACHE_NAME com a versão a cada release
const CACHE_NAME = 'tonucontrole-v3.3.22';

const RELATIVE_ASSETS = [
  './',
  './index.html',
  './index-mobile.html',
  './manifest.json',
  './css/design-system.css',
  './css/theme.css',
  './css/dark-theme.css',
  './css/sidebar-patch.css',
  './css/dashboard.css',
  './css/desktop-redesign.css',
  './css/transactions.css',
  './css/transactions-redesign.css',
  './css/goals.css',
  './css/goals-redesign.css',
  './css/investments.css',
  './css/settings.css',
  './css/settings-redesign.css',
  './css/bills.css',
  './css/bills-redesign.css',
  './css/sync-status.css',
  './css/notifications.css',
  './css/sync.css',
  './css/mobile.css',
  './css/post-login-transition.css',
  './css/tutorial.css',
  './icons/favicon.svg',
  './icons/logo.png',
  './icons/logo-natal.png',
  './icons/icon-natal-192x192.png',
  './icons/icon-72x72.png',
  './icons/icon-96x96.png',
  './icons/icon-128x128.png',
  './icons/icon-144x144.png',
  './icons/icon-152x152.png',
  './icons/icon-192x192.png',
  './icons/icon-256x256.png',
  './icons/icon-384x384.png',
  './icons/icon-512x512.png',
  './icons/icon-maskable-192x192.png',
  './icons/icon-maskable-512x512.png',
  './icons/preview/goal-travel.jpg',
  './icons/preview/goal-car.jpg',
  './icons/preview/goal-house.jpg',
  './js/device-router.js',
  './js/supabase.js',
  './js/core.js',
  './js/auth.js',
  './js/security.js',
  './js/validators.js',
  './js/financial-tools.js',
  './js/sync.js',
  './js/notifications.js',
  './js/dashboard.js',
  './js/transactions.js',
  './js/bills.js',
  './js/goals.js',
  './js/investments.js',
  './js/settings.js',
  './js/sw-register.js',
  './js/a11y.js',
  './js/tutorial.js',
  './js/pagination.js',
  './js/post-login-transition.js',
  './js/data/cnpj-base.js',
  './js/reports/ir-report.js',
  './js/migrations/recompute-positions.js',
  './js/mobile/ui.js',
  './js/mobile/dashboard.js',
  './pages/dashboard.html',
  './pages/transactions.html',
  './pages/bills.html',
  './pages/goals.html',
  './pages/investments.html',
  './pages/settings.html',
  './pages/onboarding.html',
  './pages/404.html',
  './pages/mobile/dashboard.html',
  './pages/mobile/transactions.html',
  './pages/mobile/bills.html',
  './pages/mobile/goals.html',
  './pages/mobile/investments.html',
  './pages/mobile/settings.html'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      const urlsToCache = RELATIVE_ASSETS.map(asset => new URL(asset, self.registration.scope).href);
      return cache.addAll(urlsToCache).catch((err) => {
        console.warn('SW pre-cache warning:', err);
      });
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((name) => {
          if (name !== CACHE_NAME) {
            return caches.delete(name);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// Helper universal para Badging API no Service Worker (WebKit / Safari iOS 16.4+ usa self.navigator, Chromium usa self.navigator / self.registration)
async function setSWAppBadge(count) {
  const num = Math.min(Math.max(0, Number(count) || 0), 99);
  try {
    if (num > 0) {
      if (typeof self.navigator !== 'undefined' && 'setAppBadge' in self.navigator) {
        await self.navigator.setAppBadge(num);
      } else if (self.registration && 'setAppBadge' in self.registration) {
        await self.registration.setAppBadge(num);
      }
    } else {
      await clearSWAppBadge();
    }
  } catch (err) {
    console.warn('[SW] Falha ao definir App Badge:', err);
  }
}

async function clearSWAppBadge() {
  try {
    if (typeof self.navigator !== 'undefined' && 'clearAppBadge' in self.navigator) {
      await self.navigator.clearAppBadge();
    }
    if (self.registration && 'clearAppBadge' in self.registration) {
      await self.registration.clearAppBadge();
    }
  } catch (err) {
    console.warn('[SW] Falha ao limpar App Badge:', err);
  }
}

self.addEventListener('message', (event) => {
  if (
    event.data === 'SKIP_WAITING' ||
    event.data === 'skipWaiting' ||
    (event.data && event.data.type === 'SKIP_WAITING')
  ) {
    self.skipWaiting();
  } else if (event.data === 'CLEAR_APP_BADGE' || (event.data && event.data.type === 'CLEAR_APP_BADGE')) {
    clearSWAppBadge();
  } else if (event.data && event.data.type === 'SET_APP_BADGE') {
    setSWAppBadge(event.data.count);
  } else if (event.data && event.data.type === 'GET_SW_VERSION' && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ version: CACHE_NAME });
  }
});

// ============================================
// BACKGROUND SYNC EVENT LISTENER
// ============================================
self.addEventListener('sync', (event) => {
  console.log('⚡ Service Worker sync event disparado:', event.tag);
  if (event.tag === 'tonu-sync-queue' || event.tag === 'tonucontrole-sync') {
    event.waitUntil(
      self.clients.matchAll({ includeUncontrolled: true, type: 'window' }).then((clients) => {
        if (clients && clients.length > 0) {
          clients.forEach((client) => {
            client.postMessage({ type: 'TRIGGER_SYNC' });
          });
        }
      })
    );
  }
});

// ============================================
// PUSH & NOTIFICATION CLICK LISTENERS
// ============================================
self.addEventListener('push', (event) => {
  const isDecember = new Date().getMonth() === 11;
  const defaultIconPath = isDecember ? './icons/icon-natal-192x192.png?v=3.3.3' : './icons/icon-192x192.png?v=3.2.2';
  const defaultIcon = new URL(defaultIconPath, self.registration.scope).href;
  const defaultBadge = new URL('./icons/icon-96x96.png?v=3.2.2', self.registration.scope).href;
  let data = { title: 'TonuControle', body: 'Você tem uma notificação', icon: defaultIcon };
  if (event.data) {
    try { data = event.data.json(); } catch (e) { data.body = event.data.text(); }
  }

  const resolvedIcon = (data.icon && typeof data.icon === 'string')
    ? new URL(data.icon.replace(/^\/+/, ''), self.registration.scope).href
    : defaultIcon;
  const badgeCount = Number(data.badgeCount || data.badge_count || 1);
  const tagValue = data.tag || ('tonu-notification-' + Date.now());
  const isUpdateAnnouncement = data.type === 'app_update' || data.type === 'app-update' || data.checkUpdate === true || String(tagValue).includes('app-update');

  // Exibição imediata dentro de event.waitUntil para garantir ciclo de vida no iOS WebKit / Android
  const notificationPromise = self.registration.showNotification(data.title || 'TonuControle', {
    body: data.body || '',
    icon: resolvedIcon,
    badge: defaultBadge,
    tag: tagValue,
    renotify: true,
    requireInteraction: isUpdateAnnouncement,
    data: {
      url: data.url || './',
      badgeCount: badgeCount,
      type: data.type || (isUpdateAnnouncement ? 'app_update' : 'general'),
      checkUpdate: isUpdateAnnouncement
    }
  });

  const badgePromise = setSWAppBadge(badgeCount).catch(() => {});

  const clientNotifyPromise = isUpdateAnnouncement
    ? self.clients.matchAll({ includeUncontrolled: true, type: 'window' }).then((clients) => {
        clients.forEach((client) => {
          client.postMessage({ type: 'PWA_PUSH_UPDATE_ANNOUNCEMENT', payload: data });
        });
      }).catch(() => {})
    : Promise.resolve();

  event.waitUntil(Promise.all([notificationPromise, badgePromise, clientNotifyPromise]));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const rawUrl = event.notification.data?.url || './';
  const shouldCheckUpdate = !!event.notification.data?.checkUpdate;
  // Garante que URLs relativas resolvam contra o escopo do PWA (ex: /tonucontrole/)
  let sanitizedUrl = (typeof rawUrl === 'string' && rawUrl.startsWith('/') && !rawUrl.startsWith('//'))
    ? rawUrl.replace(/^\/+/, '')
    : rawUrl;
  if (shouldCheckUpdate && typeof sanitizedUrl === 'string' && !sanitizedUrl.includes('pwa_update=')) {
    sanitizedUrl += (sanitizedUrl.includes('?') ? '&' : '?') + 'pwa_update=1';
  }
  const targetUrl = new URL(sanitizedUrl || './', self.registration.scope).href;

  event.waitUntil(
    (async () => {
      // Limpar App Badge nativo com garantia de conclusão antes de fechar o handler
      await clearSWAppBadge();
      if (shouldCheckUpdate && self.registration && typeof self.registration.update === 'function') {
        try { await self.registration.update(); } catch (_) {}
      }

      const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clientList) {
        if (client.url.includes(self.registration.scope) && 'focus' in client) {
          if (shouldCheckUpdate) {
            client.postMessage({ type: 'PWA_PUSH_UPDATE_ANNOUNCEMENT', payload: event.notification.data });
          }
          client.navigate(targetUrl);
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })()
  );
});

self.addEventListener('fetch', (event) => {
  // Ignora requisições de API ou métodos não-GET
  if (event.request.method !== 'GET' || event.request.url.includes('/api/')) {
    return;
  }

  // Bypass de requisições externas (cross-origin) para que sejam tratadas diretamente pelo documento sob suas diretivas CSP (script-src, style-src, font-src)
  try {
    const requestUrl = new URL(event.request.url);
    if (requestUrl.origin !== self.location.origin) {
      return;
    }
  } catch (e) {
    return;
  }

  // Scripts, estilos e documentos: Rede primeiro (Network-First) com fallback para cache
  const url = event.request.url;
  const isCodeOrDoc = event.request.destination === 'script' ||
                      event.request.destination === 'style' ||
                      event.request.destination === 'document' ||
                      url.includes('.js') ||
                      url.includes('.css') ||
                      url.includes('.html');

  if (isCodeOrDoc) {
    const isScriptOrStyle = event.request.destination === 'script' ||
                            event.request.destination === 'style' ||
                            /\.(js|mjs|css)(\?|$)/i.test(url);

    event.respondWith(
      fetch(event.request).then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200) {
          const contentType = (networkResponse.headers.get('content-type') || '').toLowerCase();
          if (!(isScriptOrStyle && contentType.includes('text/html'))) {
            const responseToCache = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(event.request, responseToCache);
            });
          }
        }
        return networkResponse;
      }).catch(() => {
        return caches.match(event.request, { ignoreSearch: true }).then((cached) => {
          if (cached) {
            const cachedType = (cached.headers.get('content-type') || '').toLowerCase();
            if (!(isScriptOrStyle && cachedType.includes('text/html'))) {
              return cached;
            }
          }
          if (!isScriptOrStyle && event.request.headers.get('accept')?.includes('text/html')) {
            const fallbackIndex = new URL('./index.html', self.registration.scope).href;
            const fallbackRoot = new URL('./', self.registration.scope).href;
            return caches.match(fallbackIndex, { ignoreSearch: true }).then(res => res || caches.match(fallbackRoot, { ignoreSearch: true }));
          }
        });
      })
    );
    return;
  }

  // Demais arquivos (imagens, fontes): Cache-First com atualização em segundo plano
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((cachedResponse) => {
      if (cachedResponse) {
        fetch(event.request).then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(event.request, networkResponse);
            });
          }
        }).catch(() => {});
        return cachedResponse;
      }

      return fetch(event.request).then((networkResponse) => {
        if (!networkResponse || networkResponse.status !== 200 || networkResponse.type !== 'basic') {
          return networkResponse;
        }

        const responseToCache = networkResponse.clone();
        caches.open(CACHE_NAME).then((cache) => {
          cache.put(event.request, responseToCache);
        });

        return networkResponse;
      });
    })
  );
});
