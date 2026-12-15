// Login Muse lokal di aplikasi (desktop Tauri / Android Capacitor).
//
// Browser login hidup di perangkat user: aplikasi membuka muse.ai
// secara native, mendeteksi cookie sesi hatch_sess, lalu menyerahkan
// cookie itu ke web untuk diimpor ke engine (session-import). Bila
// cookie ditolak server, aplikasi desktop dapat menyinkronkan profil
// browsernya (profile-sync). Di web biasa modul ini tidak aktif —
// jendela jarak jauh tetap menjadi jalur login.

export interface NativeCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expires?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: string;
}

export type NativeAppKind = 'tauri' | 'capacitor';

interface TauriInternals {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  Plugins?: Record<string, Record<string, (args?: Record<string, unknown>) => Promise<unknown>>>;
}

function tauriInternals(): TauriInternals | null {
  const w = window as unknown as { __TAURI_INTERNALS__?: TauriInternals };
  return w.__TAURI_INTERNALS__?.invoke ? w.__TAURI_INTERNALS__ : null;
}

export function isTauriApp(): boolean {
  return tauriInternals() !== null;
}

/** Panggil command Tauri; mengembalikan null di luar aplikasi desktop. */
export async function tauriInvoke(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  const tauri = tauriInternals();
  if (!tauri) return null;
  return tauri.invoke(cmd, args);
}

function capacitor(): CapacitorGlobal | null {
  const w = window as unknown as { Capacitor?: CapacitorGlobal };
  const cap = w.Capacitor;
  return cap?.isNativePlatform?.() ? cap : null;
}

/** Jenis aplikasi native yang menjalankan UI ini, atau null di web biasa. */
export function detectNativeApp(): NativeAppKind | null {
  if (tauriInternals()) return 'tauri';
  if (capacitor()) return 'capacitor';
  return null;
}

/** Sinkron profil hanya tersedia di aplikasi desktop (profil Chromium). */
export function nativeProfileSyncAvailable(): boolean {
  return detectNativeApp() === 'tauri';
}

function normalizeCookies(raw: unknown): NativeCookie[] {
  if (!Array.isArray(raw)) throw new Error('Aplikasi tidak mengembalikan cookie sesi.');
  const cookies: NativeCookie[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    if (typeof c.name !== 'string' || typeof c.value !== 'string' || !c.name || !c.value) continue;
    cookies.push({
      name: c.name,
      value: c.value,
      ...(typeof c.domain === 'string' ? { domain: c.domain } : {}),
      ...(typeof c.path === 'string' ? { path: c.path } : {}),
      ...(typeof c.expires === 'number' ? { expires: c.expires } : {}),
      ...(typeof c.httpOnly === 'boolean' ? { httpOnly: c.httpOnly } : {}),
      ...(typeof c.secure === 'boolean' ? { secure: c.secure } : {}),
      ...(typeof c.sameSite === 'string' ? { sameSite: c.sameSite } : {}),
    });
  }
  if (!cookies.some((c) => c.name === 'hatch_sess')) {
    throw new Error('Login Muse belum selesai di aplikasi. Selesaikan login lalu coba lagi.');
  }
  return cookies;
}

export interface NativeProxyHandoff {
  engineUrl: string;
  token: string;
}

/**
 * Buka login Muse native di aplikasi dan tunggu sampai sesi terbentuk.
 * Mengembalikan cookie muse.ai milik user (tidak pernah ditampilkan).
 * Bila handoff diberikan, aplikasi mengambil proxy akun langsung dari
 * engine dengan token sesi pemilik — password proxy tidak melewati JS.
 */
export async function nativeLoginCookies(accountId: string, handoff?: NativeProxyHandoff): Promise<NativeCookie[]> {
  const tauri = tauriInternals();
  if (tauri) {
    const raw = await tauri.invoke('muse_login_cookies', {
      accountId,
      engineUrl: handoff?.engineUrl ?? null,
      token: handoff?.token ?? null,
    });
    return normalizeCookies(raw);
  }
  const cap = capacitor();
  const plugin = cap?.Plugins?.MuseLogin;
  if (plugin?.login) {
    const result = (await plugin.login({
      url: 'https://muse.ai/',
      accountId,
      engineUrl: handoff?.engineUrl ?? '',
      token: handoff?.token ?? '',
    })) as { cookies?: unknown };
    return normalizeCookies(result?.cookies);
  }
  throw new Error('Login lokal tidak tersedia di aplikasi ini.');
}

/** Batalkan login native yang sedang berjalan (bila didukung aplikasi). */
export async function nativeLoginCancel(accountId: string): Promise<void> {
  const tauri = tauriInternals();
  if (tauri) {
    await tauri.invoke('muse_login_cancel', { accountId }).catch(() => {});
    return;
  }
  const plugin = capacitor()?.Plugins?.MuseLogin;
  await plugin?.cancel?.({}).catch(() => {});
}

/**
 * Sinkron profil browser aplikasi desktop ke engine. Aplikasi yang
 * mengunggah arsipnya langsung; token sesi hanya diteruskan ke
 * aplikasi sendiri untuk permintaan itu.
 */
export async function nativeProfileSync(accountId: string, engineUrl: string, token: string): Promise<void> {
  const tauri = tauriInternals();
  if (!tauri) throw new Error('Sinkron profil hanya tersedia di aplikasi desktop.');
  await tauri.invoke('muse_profile_sync', { accountId, engineUrl, token });
}
