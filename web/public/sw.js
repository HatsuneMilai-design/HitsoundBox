/*
 * osu! Sound Library app-shell service worker.
 * 只缓存同源静态壳和哈希资源；API、音频流、封面和跨域资源一律走网络，
 * 避免把权限相关内容或大文件写进 Cache Storage。
 */
const VERSION = 'osl-pwa-v81';
const SHELL = ['/', '/manifest.webmanifest', '/favicon.svg', '/official-library-badge.svg', '/site-library-badge.svg'];
const HASHED_PREFIX = '/assets/';
const STATIC_PREFIXES = ['/fonts/', '/icons/', '/skins/'];
const STATIC_FILES = new Set(['/favicon.svg', '/official-library-badge.svg', '/site-library-badge.svg', '/manifest.webmanifest', '/THIRD-PARTY-NOTICES.txt']);
const BYPASS_PREFIXES = ['/api/', '/community/', '/sounds/', '/sounds-extra/', '/samples/'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('osl-pwa-v') && key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

const isHashedAsset = (url) => url.pathname.startsWith(HASHED_PREFIX);
const isStatic = (url) => isHashedAsset(url) || STATIC_FILES.has(url.pathname) || STATIC_PREFIXES.some((prefix) => url.pathname.startsWith(prefix));
const bypass = (url) => BYPASS_PREFIXES.some((prefix) => url.pathname.startsWith(prefix));
const isHtml = (response) => (response.headers.get('content-type') || '').includes('text/html');
const cacheableStatic = (response) => response.ok && !isHtml(response);

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || bypass(url)) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok && isHtml(response)) {
            const copy = response.clone();
            const write = caches.open(VERSION).then((cache) => cache.put('/', copy)).catch(() => {});
            event.waitUntil?.(write);
          }
          return response;
        })
        .catch(async () => (await caches.match('/')) ?? (await caches.match(request)) ?? Response.error()),
    );
    return;
  }

  if (!isStatic(url)) return;
  if (isHashedAsset(url)) {
    event.respondWith(
      caches.match(request).then((cached) => cached ?? fetch(request).then((response) => {
        if (cacheableStatic(response)) {
          const copy = response.clone();
          const write = caches.open(VERSION).then((cache) => cache.put(request, copy)).catch(() => {});
          event.waitUntil?.(write);
        }
        return response;
      })),
    );
    return;
  }

  // 非哈希静态资源（字体、图标、manifest、svg）使用 stale-while-revalidate，避免长期锁死旧资源。
  event.respondWith(
    caches.match(request).then((cached) => {
      const revalidate = fetch(request).then((response) => {
        if (cacheableStatic(response)) {
          const copy = response.clone();
          const write = caches.open(VERSION).then((cache) => cache.put(request, copy)).catch(() => {});
          event.waitUntil?.(write);
        }
        return response;
      });
      if (cached) {
        event.waitUntil?.(revalidate.catch(() => {}));
        return cached;
      }
      return revalidate;
    }),
  );
});
