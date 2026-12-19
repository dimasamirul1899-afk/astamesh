// Login Google di aplikasi native (Capacitor/Android).
//
// Alur: aplikasi membuat nonce acak, membuka URL mulai login engine
// (flow=mobile&nonce=…) di browser sistem/Custom Tab. Sesudah pengguna
// memilih akun Google, engine mengarahkan browser ke deep link
// id.astastore.astamesh://auth/callback?code=… sehingga Android membuka
// kembali aplikasi ini. Aplikasi menukar kode sekali pakai + nonce ke
// engine dan menerima token sesi — token tidak pernah muncul di URL.
//
// Plugin Capacitor dimuat dinamis agar bundel web biasa tidak memuatnya.
import { exchangeGoogleMobileCode, isNativeShell, type AuthResult } from './api';

const NONCE_KEY = 'astamesh.googleNonce';
const DEEP_LINK_PREFIX = 'id.astastore.astamesh://auth/callback';

export type NativeGoogleResult =
  | { kind: 'success'; auth: AuthResult }
  | { kind: 'error'; message: string }
  | { kind: 'cancelled' };

function randomNonce(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function takeNonce(): string {
  try {
    const nonce = sessionStorage.getItem(NONCE_KEY) ?? '';
    sessionStorage.removeItem(NONCE_KEY);
    return nonce;
  } catch {
    return '';
  }
}

/** Mulai login Google native: buka browser sistem ke engine. */
export async function startNativeGoogleLogin(baseUrl: string): Promise<void> {
  const nonce = randomNonce();
  try {
    sessionStorage.setItem(NONCE_KEY, nonce);
  } catch { /* abaikan: tukar kode akan gagal jujur */ }
  const url = `${baseUrl.replace(/\/$/, '')}/api/auth/google/start?flow=mobile&nonce=${encodeURIComponent(nonce)}`;
  const { Browser } = await import('@capacitor/browser');
  await Browser.open({ url });
}

/** Tangani satu URL deep link auth. Null bila URL bukan deep link auth kita. */
export async function handleNativeAuthUrl(baseUrl: string, url: string): Promise<NativeGoogleResult | null> {
  if (!url.startsWith(DEEP_LINK_PREFIX)) return null;
  let params: URLSearchParams;
  try {
    params = new URL(url).searchParams;
  } catch {
    return { kind: 'error', message: 'Tautan hasil login Google tidak sah. Silakan coba lagi.' };
  }
  try {
    const { Browser } = await import('@capacitor/browser');
    await Browser.close().catch(() => undefined);
  } catch { /* abaikan */ }
  if (params.get('error')) {
    takeNonce();
    return { kind: 'error', message: 'Login dengan Google gagal. Silakan coba lagi atau masuk dengan email.' };
  }
  const code = params.get('code') ?? '';
  const nonce = takeNonce();
  if (!code || !nonce) {
    return { kind: 'error', message: 'Hasil login Google tidak lengkap. Silakan coba masuk lagi dari aplikasi.' };
  }
  try {
    const auth = await exchangeGoogleMobileCode(baseUrl, code, nonce);
    return { kind: 'success', auth };
  } catch (err) {
    return {
      kind: 'error',
      message: err instanceof Error ? err.message : 'Login dengan Google gagal. Silakan coba lagi.',
    };
  }
}

/**
 * Daftarkan pendengar deep link aplikasi (termasuk URL peluncuran saat
 * aplikasi dibuka dari deep link) + deteksi pembatalan di browser.
 * Mengembalikan fungsi lepas pendengar. No-op di luar aplikasi native.
 */
export async function registerNativeGoogleAuth(
  getBaseUrl: () => string,
  onResult: (result: NativeGoogleResult) => void,
): Promise<() => void> {
  if (!isNativeShell()) return () => undefined;
  const [{ App }, { Browser }] = await Promise.all([
    import('@capacitor/app'),
    import('@capacitor/browser'),
  ]);
  let lastHandledUrl = '';
  const deliver = (result: NativeGoogleResult | null) => {
    if (!result) return;
    onResult(result);
  };

  const launch = await App.getLaunchUrl().catch(() => null);
  if (launch?.url) {
    lastHandledUrl = launch.url;
    deliver(await handleNativeAuthUrl(getBaseUrl(), launch.url));
  }

  const urlHandle = await App.addListener('appUrlOpen', ({ url }) => {
    if (url === lastHandledUrl) return;
    lastHandledUrl = url;
    void handleNativeAuthUrl(getBaseUrl(), url).then(deliver);
  });
  const finishedHandle = await Browser.addListener('browserFinished', () => {
    // Browser ditutup: bila login sedang berjalan (nonce masih tersimpan)
    // dan deep link sukses belum tiba, pengguna membatalkan. Beri jeda
    // singkat karena appUrlOpen bisa tiba sesaat sesudahnya.
    window.setTimeout(() => {
      let pending = false;
      try {
        pending = Boolean(sessionStorage.getItem(NONCE_KEY));
      } catch { pending = false; }
      if (pending) {
        takeNonce();
        deliver({ kind: 'cancelled' });
      }
    }, 600);
  });

  return () => {
    void urlHandle.remove();
    void finishedHandle.remove();
  };
}
