// Notifikasi push Android (v0.24.0): FCM lewat plugin Capacitor
// @capacitor/push-notifications. Token registrasi didaftarkan ke
// engine sebagai langganan kind=fcm; engine mengirim via FCM HTTP v1.
//
// Gerbang jujur: FCM butuh proyek Firebase pemilik engine
// (google-services.json di aplikasi + service account di server).
// Tanpa itu, register() gagal/registrationError — UI menampilkan
// status apa adanya, tidak berpura-pura aktif.
//
// Plugin dimuat dinamis agar bundel web biasa tidak memuatnya.
import { isNativeShell, type AstaClient } from './api';

export type NativePushState =
  | 'unsupported'
  | 'denied'
  | 'default'
  | 'registered'
  | 'fcm_not_configured'
  | 'error';

const ENABLED_KEY = 'astamesh.pushNativeEnabled';
const TOKEN_KEY = 'astamesh.pushNativeToken';

export interface PushActionData {
  roomId: string | null;
  url: string | null;
  kind: string | null;
}

let actionHandler: ((data: PushActionData) => void) | null = null;
let listenersReady = false;

export function onNativePushAction(handler: (data: PushActionData) => void): void {
  actionHandler = handler;
}

export function nativePushEnabledFlag(): boolean {
  try {
    return localStorage.getItem(ENABLED_KEY) === '1';
  } catch {
    return false;
  }
}

export function storedNativeToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function storeToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch { /* abaikan */ }
}

function setEnabledFlag(enabled: boolean): void {
  try {
    if (enabled) localStorage.setItem(ENABLED_KEY, '1');
    else localStorage.removeItem(ENABLED_KEY);
  } catch { /* abaikan */ }
}

async function loadPlugin() {
  const mod = await import('@capacitor/push-notifications');
  return mod.PushNotifications;
}

/**
 * Pasang listener token + ketuk notifikasi (sekali). Token baru
 * (rotasi FCM) didaftarkan ulang ke engine bila push diaktifkan.
 */
export async function initNativePush(client: AstaClient): Promise<void> {
  if (!isNativeShell() || listenersReady) return;
  listenersReady = true;
  try {
    const PushNotifications = await loadPlugin();
    await PushNotifications.addListener('registration', (token) => {
      storeToken(token.value);
      if (nativePushEnabledFlag()) {
        void client.registerPushSubscription({ kind: 'fcm', token: token.value, userAgent: navigator.userAgent }).catch(() => {});
      }
    });
    await PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
      const data = (action.notification.data ?? {}) as Record<string, unknown>;
      actionHandler?.({
        roomId: typeof data.roomId === 'string' && data.roomId ? data.roomId : null,
        url: typeof data.url === 'string' && data.url ? data.url : null,
        kind: typeof data.kind === 'string' ? data.kind : null,
      });
    });
    // Token bisa berotasi saat aplikasi tertutup: daftarkan ulang
    // token tersimpan agar engine selalu punya token terkini.
    if (nativePushEnabledFlag()) {
      await PushNotifications.register().catch(() => {});
    }
  } catch {
    listenersReady = false;
  }
}

export async function nativePushState(client: AstaClient): Promise<NativePushState> {
  if (!isNativeShell()) return 'unsupported';
  try {
    const PushNotifications = await loadPlugin();
    const perm = await PushNotifications.checkPermissions();
    if (perm.receive === 'denied') return 'denied';
    if (!nativePushEnabledFlag()) return 'default';
    const token = storedNativeToken();
    if (!token) return 'default';
    const { subscriptions, fcmConfigured } = await client.listPushSubscriptions().catch(() => ({ subscriptions: [], fcmConfigured: false }));
    const mine = subscriptions.some((s) => s.kind === 'fcm' && s.endpoint === token);
    if (!mine) return 'default';
    return fcmConfigured ? 'registered' : 'fcm_not_configured';
  } catch {
    return 'error';
  }
}

/** Aktifkan push Android: izin → register FCM → daftarkan token ke engine. */
export async function enableNativePush(client: AstaClient): Promise<NativePushState> {
  if (!isNativeShell()) return 'unsupported';
  await initNativePush(client);
  let PushNotifications;
  try {
    PushNotifications = await loadPlugin();
  } catch {
    return 'error';
  }
  const perm = await PushNotifications.requestPermissions();
  if (perm.receive !== 'granted') return perm.receive === 'denied' ? 'denied' : 'default';

  const token = await new Promise<string | null>((resolve) => {
    let settled = false;
    const finish = (value: string | null) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    void PushNotifications.addListener('registration', (t) => finish(t.value));
    void PushNotifications.addListener('registrationError', () => finish(null));
    void PushNotifications.register().catch(() => finish(null));
    setTimeout(() => finish(storedNativeToken()), 15_000);
  });
  if (!token) return 'fcm_not_configured';
  storeToken(token);
  setEnabledFlag(true);
  const registered = await client.registerPushSubscription({ kind: 'fcm', token, userAgent: navigator.userAgent });
  void registered;
  const { fcmConfigured } = await client.getVapidPublicKey().catch(() => ({ fcmConfigured: false }));
  return fcmConfigured ? 'registered' : 'fcm_not_configured';
}

/** Matikan push Android di perangkat ini: hapus langganan server. */
export async function disableNativePush(client: AstaClient): Promise<NativePushState> {
  const token = storedNativeToken();
  if (token) await client.unsubscribePushEndpoint(token).catch(() => {});
  setEnabledFlag(false);
  return 'default';
}
