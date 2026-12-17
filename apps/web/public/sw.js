// Service worker AstaMesh (v0.17 Skala): shell + aset ber-hash
// cache-first agar aplikasi terbuka cepat di jaringan lemot; API dan
// WebSocket selalu jaringan (data tidak pernah basi dari cache).
const CACHE = 'astamesh-shell-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.add('/')).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws') || url.pathname.startsWith('/downloads/')) {
    return; // network-only
  }
  if (event.request.mode === 'navigate') {
    // Navigasi: jaringan dulu, jatuh ke shell tercache saat offline.
    event.respondWith(
      fetch(event.request).catch(() => caches.match('/', { ignoreSearch: true })),
    );
    return;
  }
  // Aset statis (ber-hash di /assets, ikon, font): cache-first.
  event.respondWith(
    caches.match(event.request).then(
      (cached) =>
        cached ??
        fetch(event.request).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            void caches.open(CACHE).then((cache) => cache.put(event.request, copy));
          }
          return res;
        }),
    ),
  );
});
