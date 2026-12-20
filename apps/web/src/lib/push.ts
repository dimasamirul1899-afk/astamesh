// Notifikasi push web (v0.24.0): Web Push lewat service worker +
// PushManager. Status selalu jujur: tidak didukung / izin ditolak /
// belum diaktifkan / aktif di perangkat ini.
import type { AstaClient } from './api';

export type WebPushState =
  | 'unsupported'
  | 'denied'
  | 'default'
  | 'subscribed'
  | 'unsubscribed';

export function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const normalized = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(normalized);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function webPushSupported(): boolean {
  return typeof window !== 'undefined'
    && 'serviceWorker' in navigator
    && 'PushManager' in window
    && 'Notification' in window;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration('/');
  if (existing) return existing;
  return navigator.serviceWorker.register('/sw.js');
}

export async function currentWebSubscription(): Promise<PushSubscription | null> {
  if (!webPushSupported()) return null;
  try {
    const reg = await registration();
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function webPushState(): Promise<WebPushState> {
  if (!webPushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const sub = await currentWebSubscription();
  if (sub) return 'subscribed';
  return Notification.permission === 'default' ? 'default' : 'unsubscribed';
}

function subscriptionKeys(sub: PushSubscription): { p256dh: string; auth: string } | null {
  const json = sub.toJSON() as { keys?: { p256dh?: string; auth?: string } };
  if (!json.keys?.p256dh || !json.keys?.auth) return null;
  return { p256dh: json.keys.p256dh, auth: json.keys.auth };
}

/**
 * Aktifkan push di perangkat ini: minta izin, subscribe PushManager
 * dengan kunci publik VAPID engine, lalu daftarkan langganan ke engine.
 */
export async function enableWebPush(client: AstaClient): Promise<WebPushState> {
  if (!webPushSupported()) return 'unsupported';
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'default';
  const { publicKey } = await client.getVapidPublicKey();
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
    });
  }
  const keys = subscriptionKeys(sub);
  if (!keys) throw new Error('Browser tidak memberikan kunci langganan push.');
  await client.registerPushSubscription({
    kind: 'webpush',
    endpoint: sub.endpoint,
    keys,
    userAgent: navigator.userAgent,
  });
  return 'subscribed';
}

/** Matikan push di perangkat ini: hapus langganan server + unsubscribe browser. */
export async function disableWebPush(client: AstaClient): Promise<WebPushState> {
  const sub = await currentWebSubscription();
  if (sub) {
    await client.unsubscribePushEndpoint(sub.endpoint).catch(() => {});
    await sub.unsubscribe().catch(() => false);
  }
  return webPushState();
}

/**
 * Sinkron ulang langganan yang sudah ada ke engine (mis. sesudah
 * pushsubscriptionchange atau login ulang). Diam-diam: kegagalan
 * tidak mengganggu aplikasi.
 */
export async function resyncWebPush(client: AstaClient): Promise<void> {
  if (!webPushSupported() || Notification.permission !== 'granted') return;
  const sub = await currentWebSubscription();
  if (!sub) return;
  const keys = subscriptionKeys(sub);
  if (!keys) return;
  await client.registerPushSubscription({
    kind: 'webpush',
    endpoint: sub.endpoint,
    keys,
    userAgent: navigator.userAgent,
  }).catch(() => {});
}
