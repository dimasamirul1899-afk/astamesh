// Service worker AstaMesh (v0.17 Skala): shell + aset ber-hash
// cache-first agar aplikasi terbuka cepat di jaringan lemot; API dan
// WebSocket selalu jaringan (data tidak pernah basi dari cache).
// v0.24.0: Web Push — event push menampilkan notifikasi, klik membuka
// ruang terkait (fokus klien + postMessage, atau jendela baru).
const CACHE = 'astamesh-shell-v2';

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

// --- Web Push (v0.24.0) ---

function parsePushPayload(event) {
  const fallback = { title: 'AstaMesh', body: 'Ada aktivitas baru di AstaMesh.', url: '/', roomId: null, kind: 'test', tag: 'astamesh' };
  if (!event.data) return fallback;
  try {
    const data = event.data.json();
    return {
      title: typeof data.title === 'string' && data.title ? data.title : fallback.title,
      body: typeof data.body === 'string' && data.body ? data.body : fallback.body,
      url: typeof data.url === 'string' && data.url.startsWith('/') ? data.url : fallback.url,
      roomId: typeof data.roomId === 'string' ? data.roomId : null,
      kind: typeof data.kind === 'string' ? data.kind : fallback.kind,
      tag: typeof data.tag === 'string' && data.tag ? data.tag : fallback.tag,
    };
  } catch {
    try {
      const text = event.data.text();
      return { ...fallback, body: text.slice(0, 120) || fallback.body };
    } catch {
      return fallback;
    }
  }
}

self.addEventListener('push', (event) => {
  const payload = parsePushPayload(event);
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: payload.tag,
      data: { url: payload.url, roomId: payload.roomId, kind: payload.kind },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const url = typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/';
  const roomId = typeof data.roomId === 'string' ? data.roomId : null;
  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const target = clients.find((c) => new URL(c.url).origin === self.location.origin) || clients[0];
      if (target) {
        await target.focus();
        target.postMessage({ type: 'astamesh.openRoom', roomId, url, kind: data.kind || null });
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});

self.addEventListener('pushsubscriptionchange', (event) => {
  // Langganan berubah (rotasi endpoint browser): minta klien terbuka
  // mendaftar ulang ke engine; bila tidak ada klien, sinkronisasi
  // berikutnya saat aplikasi dibuka menutup celah ini.
  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clients) client.postMessage({ type: 'astamesh.pushResync' });
    })(),
  );
});
