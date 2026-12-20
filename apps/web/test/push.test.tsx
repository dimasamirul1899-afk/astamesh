// Notifikasi push web (v0.24.0): handler service worker (push +
// klik navigasi), helper langganan PushManager, label status jujur,
// dan render awal section Pengaturan → Notifikasi.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';

vi.mock('../src/lib/store', () => ({
  useStore: () => ({
    toast: () => {},
    client: {
      listPushSubscriptions: async () => ({ subscriptions: [], fcmConfigured: false }),
      getPushPreferences: async () => ({
        agentReply: true, dm: true, friendRequest: true, scheduledRun: true, marketplaceSale: true,
        quietStart: null, quietEnd: null, timezone: 'Asia/Jakarta',
      }),
      getVapidPublicKey: async () => ({ publicKey: 'BTestKey', fcmConfigured: false }),
      registerPushSubscription: async () => ({}),
      deletePushSubscription: async () => {},
      unsubscribePushEndpoint: async () => {},
      updatePushPreferences: async (p: unknown) => p,
      sendTestPush: async () => ({ subscriptions: 0, sent: 0, failed: 0, fcmConfigured: false }),
    },
  }),
}));

vi.mock('../src/lib/api', () => ({
  isNativeShell: () => false,
}));

import { PushSettingsSection, pushDeviceStatusLabel, PUSH_KIND_LABELS } from '../src/components/PushSettingsSection';
import { disableWebPush, enableWebPush, urlBase64ToUint8Array, webPushSupported } from '../src/lib/push';
import type { AstaClient } from '../src/lib/api';

// ---------- service worker ----------

interface SwHarness {
  handlers: Map<string, (event: Record<string, unknown>) => void>;
  notifications: { title: string; options: Record<string, unknown> }[];
  openedWindows: string[];
  focused: number;
  posted: unknown[];
}

function loadServiceWorker(): SwHarness {
  const swPath = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'public', 'sw.js');
  const code = readFileSync(swPath, 'utf8');
  const harness: SwHarness = { handlers: new Map(), notifications: [], openedWindows: [], focused: 0, posted: [] };
  const client = {
    url: 'https://mesh.astastore.id/',
    focus: async () => { harness.focused += 1; },
    postMessage: (msg: unknown) => { harness.posted.push(msg); },
  };
  const self = {
    location: { origin: 'https://mesh.astastore.id' },
    registration: {
      showNotification: async (title: string, options: Record<string, unknown>) => {
        harness.notifications.push({ title, options });
      },
    },
    clients: {
      matchAll: async () => [client],
      openWindow: async (url: string) => { harness.openedWindows.push(url); },
      claim: async () => {},
    },
    addEventListener: (type: string, fn: (event: Record<string, unknown>) => void) => {
      harness.handlers.set(type, fn);
    },
    skipWaiting: async () => {},
  };
  const caches = {
    open: async () => ({ add: async () => {}, put: async () => {} }),
    keys: async () => [],
    delete: async () => true,
    match: async () => undefined,
  };
  const context = createContext({ self, caches, URL, console, fetch: async () => ({ ok: true }) });
  runInContext(code, context);
  return harness;
}

function swEvent(extra: Record<string, unknown>): Record<string, unknown> & { promise: Promise<unknown> } {
  const event: Record<string, unknown> & { promise: Promise<unknown> } = {
    promise: Promise.resolve(),
    waitUntil(p: Promise<unknown>) { event.promise = p; },
    ...extra,
  };
  return event;
}

describe('service worker push', () => {
  it('event push → showNotification dengan judul, isi, ikon, data ruang', async () => {
    const sw = loadServiceWorker();
    const payload = { title: 'Agen Push', body: 'Balasan selesai', url: '/?room=r1', roomId: 'r1', kind: 'agent_reply', tag: 'agent_reply:m1' };
    const event = swEvent({ data: { json: () => payload, text: () => JSON.stringify(payload) } });
    sw.handlers.get('push')!(event);
    await event.promise;
    expect(sw.notifications).toHaveLength(1);
    expect(sw.notifications[0].title).toBe('Agen Push');
    expect(sw.notifications[0].options.body).toBe('Balasan selesai');
    expect(sw.notifications[0].options.icon).toBe('/icon-192.png');
    expect(sw.notifications[0].options.tag).toBe('agent_reply:m1');
    expect(sw.notifications[0].options.data).toMatchObject({ url: '/?room=r1', roomId: 'r1' });
  });

  it('payload rusak → notifikasi cadangan jujur tetap tampil', async () => {
    const sw = loadServiceWorker();
    const event = swEvent({
      data: {
        json: () => { throw new Error('bukan json'); },
        text: () => 'teks mentah push',
      },
    });
    sw.handlers.get('push')!(event);
    await event.promise;
    expect(sw.notifications[0].title).toBe('AstaMesh');
    expect(sw.notifications[0].options.body).toBe('teks mentah push');
  });

  it('notificationclick: klien terbuka → fokus + postMessage buka ruang', async () => {
    const sw = loadServiceWorker();
    let closed = false;
    const event = swEvent({
      notification: {
        close: () => { closed = true; },
        data: { url: '/?room=r9', roomId: 'r9', kind: 'dm' },
      },
    });
    sw.handlers.get('notificationclick')!(event);
    await event.promise;
    expect(closed).toBe(true);
    expect(sw.focused).toBe(1);
    expect(sw.posted).toEqual([{ type: 'astamesh.openRoom', roomId: 'r9', url: '/?room=r9', kind: 'dm' }]);
    expect(sw.openedWindows).toHaveLength(0);
  });

  it('pushsubscriptionchange → klien diminta sinkron ulang', async () => {
    const sw = loadServiceWorker();
    const event = swEvent({});
    sw.handlers.get('pushsubscriptionchange')!(event);
    await event.promise;
    expect(sw.posted).toEqual([{ type: 'astamesh.pushResync' }]);
  });
});

// ---------- helper PushManager ----------

describe('helper web push', () => {
  it('urlBase64ToUint8Array mengubah kunci VAPID base64url', () => {
    const bytes = urlBase64ToUint8Array('AQIDBA');
    expect([...bytes]).toEqual([1, 2, 3, 4]);
    expect(urlBase64ToUint8Array('').length).toBe(0);
  });

  it('webPushSupported false tanpa serviceWorker/PushManager', () => {
    expect(webPushSupported()).toBe(false);
  });

  it('enableWebPush: izin → subscribe → daftar ke engine; disable: hapus + unsubscribe', async () => {
    const registered: unknown[] = [];
    const unsubscribed: string[] = [];
    let browserUnsubscribed = false;
    const fakeSub = {
      endpoint: 'https://push.example.test/send/uji',
      toJSON: () => ({ keys: { p256dh: 'p256dh-uji', auth: 'auth-uji' } }),
      unsubscribe: async () => { browserUnsubscribed = true; return true; },
    };
    const registration = {
      pushManager: {
        getSubscription: async () => (browserUnsubscribed ? null : fakeSub),
        subscribe: async () => fakeSub,
      },
    };
    const g = globalThis as Record<string, unknown>;
    const prevWindow = g.window;
    const prevNotification = g.Notification;
    const prevPushManager = g.PushManager;
    g.window = globalThis;
    // Node 24: navigator hanya getter — timpa lewat defineProperty.
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        userAgent: 'Uji',
        serviceWorker: {
          getRegistration: async () => registration,
          register: async () => registration,
        },
      },
      configurable: true,
      writable: true,
    });
    g.PushManager = class {};
    g.Notification = { permission: 'default', requestPermission: async () => 'granted' };
    try {
      const client = {
        getVapidPublicKey: async () => ({ publicKey: 'AQIDBA', fcmConfigured: false }),
        registerPushSubscription: async (input: unknown) => { registered.push(input); return {}; },
        unsubscribePushEndpoint: async (endpoint: string) => { unsubscribed.push(endpoint); },
      } as unknown as AstaClient;
      const state = await enableWebPush(client);
      expect(state).toBe('subscribed');
      expect(registered).toEqual([{
        kind: 'webpush',
        endpoint: 'https://push.example.test/send/uji',
        keys: { p256dh: 'p256dh-uji', auth: 'auth-uji' },
        userAgent: 'Uji',
      }]);
      const afterDisable = await disableWebPush(client);
      expect(unsubscribed).toEqual(['https://push.example.test/send/uji']);
      expect(browserUnsubscribed).toBe(true);
      expect(afterDisable).toBe('default');
    } finally {
      delete (globalThis as Record<string, unknown>).navigator;
      g.window = prevWindow;
      g.Notification = prevNotification;
      g.PushManager = prevPushManager;
    }
  });
});

// ---------- UI section ----------

describe('PushSettingsSection', () => {
  it('label status jujur untuk tiap keadaan', () => {
    expect(pushDeviceStatusLabel('subscribed', false)).toBe('Aktif di perangkat ini');
    expect(pushDeviceStatusLabel('registered', true)).toBe('Aktif di perangkat ini');
    expect(pushDeviceStatusLabel('denied', false)).toBe('Izin notifikasi ditolak');
    expect(pushDeviceStatusLabel('unsupported', false)).toBe('Tidak didukung di perangkat ini');
    expect(pushDeviceStatusLabel('fcm_not_configured', true)).toBe('Menunggu konfigurasi Firebase di engine');
    expect(pushDeviceStatusLabel('default', false)).toBe('Belum diaktifkan di browser ini');
    expect(pushDeviceStatusLabel('default', true)).toBe('Belum diaktifkan di perangkat ini');
  });

  it('lima jenis kejadian terdaftar lengkap', () => {
    expect(PUSH_KIND_LABELS.map((k) => k.key)).toEqual(['agentReply', 'dm', 'friendRequest', 'scheduledRun', 'marketplaceSale']);
  });

  it('render awal: judul, tombol aktifkan, dan notifikasi uji tampil', () => {
    const out = renderToString(<PushSettingsSection />);
    expect(out).toContain('Notifikasi');
    expect(out).toContain('Aktifkan notifikasi');
    expect(out).toContain('Kirim notifikasi uji');
    expect(out).toContain('Memeriksa status');
  });
});
