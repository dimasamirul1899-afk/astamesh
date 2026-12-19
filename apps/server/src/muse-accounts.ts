// Muse session accounts: per-user Muse accounts driven through
// Chromium (Playwright/CDP DOM, v1). Every AstaMesh user connects their
// own Muse account; accounts are scoped to their owning user (user_id)
// and never visible to others.
//
// Session storage has two modes (session_mode):
// - 'cookie': the engine stores only the session cookies (encrypted
//   vault). Login happens in the user's own app on their device; the
//   brain opens an ephemeral browser per send and closes it after.
// - 'profile': a persistent Chromium profile on the engine (remote
//   login, local adoption, or a profile synced from the user's app).
//
// Hard boundaries (docs/MUSE-BRAIN-DESIGN.md): only accounts owned by the
// connecting user, logged in manually by that user. No automated account
// creation, no account selling, no referral abuse. Cookies live in the
// encrypted vault (and the profile in profile mode); they never appear
// in API responses, UI, or logs.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { nowIso, uuidv7, type CreateProxyProfile, type MuseAccountInfo, type MuseAccountStatus, type MuseAuditEntry, type MuseEgressDetail, type MuseEgressInfo, type MuseEgressVerdict, type MuseHealthStatus, type MuseIdentityInfo, type MuseNetworkUpdate, type MuseQuotaInfo, type MuseSessionMode, type ProxyProfileInfo, type UpdateProxyProfile } from '@astamesh/core';
import { bootstrapOwnerId, tx, type Db } from './db.js';
import { safeFileBaseName, validateSafeFile } from './safe-files.js';
import type { Vault } from './vault.js';
import { MuseManualBrowser, proxiedBrowserArgs } from './muse-manual-browser.js';
import { extractProfileArchive } from './muse-profile-archive.js';
import { MuseVpn, checkMuseRoute, fetchEgressIp, parseVpnProfile, type MuseRoute } from './muse-vpn.js';
import {
  ProxyError,
  ProxyProfiles,
  checkProxy,
  connectThroughProxy,
  defaultProxyPublicInfo,
  fetchEgressIpViaProxy,
  openBrowserProxy,
  parseDefaultProxyEnv,
  parseServerProxyEnv,
  proxyErrorMessage,
  type ResolvedProxy,
} from './muse-proxy.js';
import {
  MuseNativeAuth,
  MuseOtpError,
  createMuseHttpTransport,
  museOtpErrorMessage,
  type MuseHttpTransport,
  type MuseIdentity,
  type OtpCookie,
} from './muse-otp-login.js';

// ---------------------------------------------------------------- errors

export type MuseErrorCode =
  | 'session_expired'
  | 'quota_exhausted'
  | 'busy'
  | 'warming'
  | 'ui_changed'
  | 'account_missing'
  | 'proxy_unreachable'
  | 'proxy_auth_failed'
  | 'proxy_leak'
  | 'aborted'
  | 'unknown';

export class MuseBrainError extends Error {
  constructor(
    readonly code: MuseErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'MuseBrainError';
  }
}

const QUOTA_SIGNALS = [
  'quota',
  'kuota',
  'usage limit',
  'limit reached',
  'batas penggunaan',
  'out of credits',
  'kredit habis',
  'token habis',
  'usage cap',
];
const EXPIRED_SIGNALS = [
  'session expired',
  'sesi kedaluwarsa',
  'sesi berakhir',
  'login required',
  'unauthorized',
  'please log in',
  'silakan masuk kembali',
];
const BUSY_SIGNALS = ['rate limit', 'too many requests', 'terlalu banyak permintaan', 'server busy', 'server sibuk'];
const WARMING_SIGNALS = ['warming', 'cold start', 'starting up', 'sedang memulai', 'gateway timeout', 'timed out', 'timeout'];
const UI_SIGNALS = ['ui_changed', 'selector', 'element not found', 'tidak ditemukan di halaman', 'strict mode violation'];

/** Map an HTTP status / page text / error message to a structured code. */
export function classifyMuseError(input: {
  status?: number;
  text?: string;
  message?: string;
}): MuseErrorCode {
  const hay = `${input.text ?? ''}\n${input.message ?? ''}`.toLowerCase();
  if (input.status === 401 || input.status === 403) return 'session_expired';
  if (EXPIRED_SIGNALS.some((s) => hay.includes(s))) return 'session_expired';
  if (QUOTA_SIGNALS.some((s) => hay.includes(s))) return 'quota_exhausted';
  if (input.status === 429 || BUSY_SIGNALS.some((s) => hay.includes(s))) return 'busy';
  if (input.status === 502 || input.status === 503 || input.status === 504) return 'warming';
  if (UI_SIGNALS.some((s) => hay.includes(s))) return 'ui_changed';
  if (WARMING_SIGNALS.some((s) => hay.includes(s))) return 'warming';
  return 'unknown';
}

export function museErrorMessage(code: MuseErrorCode, detail?: string): string {
  const base: Record<MuseErrorCode, string> = {
    session_expired: 'Sesi Muse kedaluwarsa. Hubungkan ulang lewat Edit agent atau Pengaturan → Akun otak.',
    quota_exhausted: 'Kuota akun Muse habis. Run ditunda sampai kuota pulih atau akun diganti.',
    busy: 'Muse sedang sibuk / kena rate limit. Coba lagi sebentar lagi.',
    warming: 'Muse tidak menjawab (kemungkinan cold start). Coba kirim lagi.',
    ui_changed: 'Tampilan muse.ai berubah: elemen chat tidak ditemukan. Perbarui selector di konfigurasi agent.',
    account_missing: 'Akun Muse tidak ditemukan. Pilih akun lain di konfigurasi agent.',
    proxy_unreachable: proxyErrorMessage('proxy_unreachable'),
    proxy_auth_failed: proxyErrorMessage('proxy_auth_failed'),
    proxy_leak: 'Egress akun Muse bocor: browser keluar lewat IP langsung server, bukan lewat proxy/VPN akun. Jalankan Tes koneksi / Audit semua akun, perbaiki jaringan akun ini, lalu coba lagi.',
    aborted: 'Run dibatalkan.',
    unknown: 'Brain Sesi Muse gagal.',
  };
  return detail ? `${base[code]} (${detail})` : base[code];
}

// ---------------------------------------------------------------- leak-guard

export type MuseNetworkMode = 'direct' | 'vpn' | 'proxy' | 'server-proxy';

/**
 * Verdict leak-guard dari bukti egress 3 lapis (fungsi murni):
 * - mode direct → `direct` (bukan bocor — pilihan pengguna);
 * - probe browser/rute gagal → `error`;
 * - IP browser == IP langsung dan ≠ IP rute → `leak` (Chromium keluar
 *   tanpa proxy);
 * - IP browser == IP rute dan ≠ IP langsung → `ok`;
 * - selain itu → `warn` (rute berubah / IP proxy bergeser / rute tidak
 *   mengubah IP keluar).
 * Baseline langsung yang gagal tidak menggugurkan bukti browser==rute:
 * kecocokan lapis 3 dengan lapis 2 adalah bukti utama jalur browser.
 */
export function egressVerdict(input: {
  mode: MuseNetworkMode;
  directIp: string | null;
  routeIp: string | null;
  browserIp: string | null;
}): MuseEgressVerdict {
  if (input.mode === 'direct') return 'direct';
  const { directIp, routeIp, browserIp } = input;
  if (!browserIp || !routeIp) return 'error';
  if (browserIp === directIp && browserIp !== routeIp) return 'leak';
  if (browserIp === routeIp && browserIp !== directIp) return 'ok';
  return 'warn';
}

/**
 * Kandidat URL cek IP egress: env eksplisit menang; selain itu fallback
 * berurutan ipify → icanhazip → ifconfig.me (pola Ternak Muse).
 */
export function egressUrlCandidates(env: NodeJS.ProcessEnv): string[] {
  const explicit = env.ASTAMESH_MUSE_EGRESS_URL?.trim() || env.ASTAMESH_PROXY_EGRESS_URL?.trim();
  if (explicit) return [explicit];
  return [
    'https://api.ipify.org?format=json',
    'https://icanhazip.com',
    'https://ifconfig.me/ip',
  ];
}

/** Ambil IP dari body respons cek IP (JSON {ip} atau teks polos). */
export function extractEgressIp(body: string): string | null {
  const text = body.trim();
  try {
    const parsed = JSON.parse(text) as { ip?: unknown };
    if (typeof parsed.ip === 'string' && isIP(parsed.ip)) return parsed.ip;
  } catch { /* teks polos */ }
  return isIP(text) ? text : null;
}

/** Mode gerbang leak-guard: bawaan `warn` (peringatan saja). */
export function leakGuardMode(env: NodeJS.ProcessEnv): 'warn' | 'block' {
  return env.ASTAMESH_LEAK_GUARD?.trim().toLowerCase() === 'block' ? 'block' : 'warn';
}

// ---------------------------------------------------------------- cookies

export interface ParsedCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  expires?: number; // unix seconds
  sameSite?: 'Strict' | 'Lax' | 'None';
}

function normalizeSameSite(v: unknown): ParsedCookie['sameSite'] {
  const s = String(v ?? '').toLowerCase();
  if (s === 'strict') return 'Strict';
  if (s === 'lax') return 'Lax';
  if (s === 'none' || s === 'no_restriction') return 'None';
  return undefined;
}

/**
 * Parse a cookie export supplied by the account owner: either a JSON array
 * (browser-extension export), a JSON object with a `cookies` array, or a raw
 * `Cookie:` header string. Throws on unrecognized input.
 */
export function parseCookiesInput(input: string): ParsedCookie[] {
  const text = input.trim();
  if (!text) throw new Error('cookie kosong');
  if (text.startsWith('[') || text.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('format cookie JSON tidak valid');
    }
    const arr: unknown[] = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { cookies?: unknown }).cookies)
        ? ((parsed as { cookies: unknown[] }).cookies)
        : [parsed];
    const out: ParsedCookie[] = [];
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const c = item as Record<string, unknown>;
      const name = String(c.name ?? '').trim();
      const value = String(c.value ?? '');
      if (!name || !value) continue;
      const expiresRaw = c.expirationDate ?? c.expires;
      const expires = typeof expiresRaw === 'number' && expiresRaw > 0 ? Math.floor(expiresRaw) : undefined;
      out.push({
        name,
        value,
        domain: String(c.domain ?? '').trim().toLowerCase().replace(/^\./, ''),
        path: String(c.path ?? '/') || '/',
        secure: c.secure === true,
        httpOnly: c.httpOnly === true,
        ...(expires ? { expires } : {}),
        ...(normalizeSameSite(c.sameSite) ? { sameSite: normalizeSameSite(c.sameSite) } : {}),
      });
    }
    if (out.length === 0) throw new Error('tidak ada cookie valid di ekspor JSON');
    return out;
  }
  // Raw Cookie header: "a=b; c=d"
  const out: ParsedCookie[] = [];
  for (const part of text.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (!name || !value) continue;
    out.push({ name, value, domain: '', path: '/', secure: true, httpOnly: false });
  }
  if (out.length === 0) throw new Error('format cookie tidak dikenali');
  return out;
}

const ALLOWED_COOKIE_SUFFIXES = ['muse.ai', 'meta.com', 'facebook.com'];

/**
 * Keep only cookies for muse.ai / Meta domains (plus the configured base
 * host, so local fixtures work). Header-format cookies carry no domain and
 * are attributed to the base host. Everything else is dropped.
 */
export function filterMuseCookies(cookies: ParsedCookie[], baseUrl: string): ParsedCookie[] {
  let baseHost = '';
  try {
    baseHost = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    baseHost = '';
  }
  const suffixes = [...ALLOWED_COOKIE_SUFFIXES, ...(baseHost ? [baseHost] : [])];
  const kept = new Map<string, ParsedCookie>();
  for (const c of cookies) {
    const domain = (c.domain || baseHost).toLowerCase().replace(/^\./, '');
    if (!domain) continue;
    const allowed = suffixes.some((s) => domain === s || domain.endsWith(`.${s}`));
    if (!allowed) continue;
    const normalized = { ...c, domain };
    kept.set(`${normalized.name}|${domain}|${normalized.path}`, normalized);
  }
  return [...kept.values()];
}

export function hasHatchSession(cookies: { name: string; value: string }[]): boolean {
  return cookies.some((c) => c.name === 'hatch_sess' && c.value.length > 0);
}

/**
 * Normalisasi daftar cookie dari aplikasi pemilik akun (login lokal di
 * perangkatnya) menjadi ParsedCookie. Atribut yang tidak dikirim
 * aplikasi (mis. Android CookieManager hanya memberi name=value)
 * diberi nilai aman: domain host dasar, path /, secure untuk https.
 */
export function parseSessionCookiesInput(input: unknown, baseUrl: string): ParsedCookie[] {
  if (!Array.isArray(input)) throw new Error('daftar cookie tidak valid');
  let baseHost = '';
  let baseSecure = true;
  try {
    const url = new URL(baseUrl);
    baseHost = url.hostname.toLowerCase();
    baseSecure = url.protocol === 'https:';
  } catch { /* abaikan */ }
  const out: ParsedCookie[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const c = raw as Record<string, unknown>;
    const name = typeof c.name === 'string' ? c.name.trim() : '';
    const value = typeof c.value === 'string' ? c.value : '';
    if (!name || !value) continue;
    const domain = typeof c.domain === 'string' && c.domain.trim()
      ? c.domain.trim().replace(/^\./, '').toLowerCase()
      : baseHost;
    const expiresRaw = typeof c.expires === 'number' ? c.expires : undefined;
    out.push({
      name,
      value,
      domain,
      path: typeof c.path === 'string' && c.path.startsWith('/') ? c.path : '/',
      secure: typeof c.secure === 'boolean' ? c.secure : baseSecure,
      httpOnly: c.httpOnly === true,
      ...(expiresRaw && expiresRaw > 0 ? { expires: Math.floor(expiresRaw) } : {}),
      ...(normalizeSameSite(c.sameSite as string | undefined)
        ? { sameSite: normalizeSameSite(c.sameSite as string | undefined) }
        : {}),
    });
  }
  if (out.length === 0) throw new Error('tidak ada cookie valid dari aplikasi');
  return out;
}

// ---------------------------------------------------------------- queue

/** Serializes work per key: concurrency 1 per Muse account. */
export class SerialQueue {
  private tails = new Map<string, Promise<void>>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    // Pasang ekor antrean secara sinkron: await di sini membuka jendela
    // balapan dua run() bersamaan menimpa ekor yang sama.
    const prev = this.tails.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.tails.set(
      key,
      next.then(
        () => undefined,
        () => undefined,
      ),
    );
    return next;
  }
}

// ---------------------------------------------------------------- settle

/**
 * Turns successive snapshots of the last assistant bubble into append-only
 * deltas plus a done signal. A tail buffer is held back so small DOM
 * rewrites (markdown re-render) are absorbed before text is emitted; done
 * requires the text to be stable for `stableTicks` polls with the
 * streaming indicator gone.
 */
export class SettleTracker {
  private emitted = '';
  private lastText = '';
  private stable = 0;
  private readonly stableTicks: number;
  private readonly tailHold: number;

  constructor(opts: { stableTicks?: number; tailHold?: number } = {}) {
    this.stableTicks = opts.stableTicks ?? 2;
    this.tailHold = opts.tailHold ?? 48;
  }

  push(text: string, streaming: boolean): { delta: string; done: boolean; finalText: string } {
    if (text === this.lastText) this.stable++;
    else {
      this.stable = 0;
      this.lastText = text;
    }
    const done = !streaming && text.length > 0 && this.stable >= this.stableTicks;
    const target = done ? text : text.slice(0, Math.max(0, text.length - this.tailHold));
    let delta = '';
    if (target.startsWith(this.emitted)) {
      delta = target.slice(this.emitted.length);
      this.emitted = target;
    } else if (done) {
      // Rare divergence beyond the held tail: emit the remainder past the
      // common prefix. The hub accumulates deltas, so a rewritten prefix
      // cannot be retracted; the tail hold keeps this from happening in
      // practice for streaming markdown.
      let cp = 0;
      while (cp < this.emitted.length && cp < text.length && this.emitted[cp] === text[cp]) cp++;
      delta = text.slice(cp);
      this.emitted = text;
    }
    return { delta, done, finalText: text };
  }

  get text(): string {
    return this.lastText;
  }

  get emittedText(): string {
    return this.emitted;
  }
}

// ---------------------------------------------------------------- selectors

export interface MuseSelectors {
  composer: string[];
  sendButton: string[];
  bubble: string[];
  streaming: string[];
  newChat: string[];
  stopButton: string[];
}

export const DEFAULT_MUSE_SELECTORS: MuseSelectors = {
  composer: [
    '[data-testid="composer-input"]',
    '[data-testid="chat-input"]',
    'textarea[placeholder*="Message" i]',
    'textarea[placeholder*="Tulis" i]',
    '[contenteditable="true"][role="textbox"]',
    'textarea',
    '[contenteditable="true"]',
  ],
  sendButton: [
    '[data-testid="send-button"]',
    'button[aria-label*="Send" i]',
    'button[aria-label*="Kirim" i]',
    'button[type="submit"]',
  ],
  bubble: [
    '[data-testid="assistant-message"]',
    '[data-message-role="assistant"]',
    '.assistant-message .prose',
    '.prose',
  ],
  streaming: [
    '[data-testid="streaming-indicator"]',
    '[data-streaming="true"]',
    '.streaming-caret',
    'button[aria-label*="Stop" i]',
    'button[aria-label*="Hentikan" i]',
  ],
  newChat: [
    '[data-testid="new-chat"]',
    'button[aria-label*="New chat" i]',
    'button[aria-label*="Obrolan baru" i]',
    'a[href="/new"]',
  ],
  stopButton: ['button[aria-label*="Stop" i]', 'button[aria-label*="Hentikan" i]'],
};

export function mergeSelectors(
  override?: Partial<Record<keyof MuseSelectors, string | string[]>>,
): MuseSelectors {
  const out: MuseSelectors = { ...DEFAULT_MUSE_SELECTORS };
  if (!override) return out;
  for (const key of Object.keys(out) as (keyof MuseSelectors)[]) {
    const v = override[key];
    if (typeof v === 'string' && v.trim()) out[key] = [v];
    else if (Array.isArray(v) && v.length > 0) out[key] = v.map(String).filter(Boolean);
  }
  return out;
}

// ---------------------------------------------------------------- timing

/**
 * Pencatat durasi per tahap satu run kirim Muse. Dipakai untuk log
 * `[muse-timing]` + jejak UI agar latensi balasan bisa diaudit:
 * overhead AstaMesh (browser, muat halaman, deteksi selesai) terpisah
 * dari waktu generasi Muse sendiri (firstBubble→settle).
 */
export class MuseRunTiming {
  private t0 = Date.now();
  private last = this.t0;
  private stages = new Map<string, number>();
  warmingRetries = 0;
  polls = 0;

  /** Catat durasi sejak mark terakhir dengan nama tahap ini. */
  mark(stage: string): void {
    const now = Date.now();
    this.stages.set(stage, (this.stages.get(stage) ?? 0) + (now - this.last));
    this.last = now;
  }

  /** Catat durasi absolut sejak awal run (untuk firstBubble/firstText). */
  markFromStart(stage: string): void {
    const now = Date.now();
    this.stages.set(stage, now - this.t0);
    this.last = now;
  }

  get(stage: string): number {
    return this.stages.get(stage) ?? 0;
  }

  totalMs(): number {
    return Date.now() - this.t0;
  }

  summary(): string {
    const parts = [...this.stages.entries()].map(([k, v]) => `${k}=${v}`);
    return `total=${this.totalMs()} ${parts.join(' ')} polls=${this.polls} warming=${this.warmingRetries}`;
  }

  /** Ringkasan jejak UI (detik, 1 desimal). */
  traceText(): string {
    const s = (ms: number) => (ms / 1000).toFixed(1).replace('.', ',');
    const browser = this.get('browserLaunch') + this.get('contextCookies') + this.get('goto') + this.get('profileLaunch') + this.get('acquire');
    const page = this.get('networkidle') + this.get('composer');
    const muse = Math.max(0, this.get('settleDone') - this.get('firstBubble'));
    const first = this.get('firstBubble');
    const media = this.get('mediaCapture');
    const mediaPart = media > 0 ? ` · media ${s(media)} dtk` : '';
    return `Waktu balasan: total ${s(this.totalMs())} dtk · browser ${s(browser)} dtk · halaman ${s(page)} dtk · Muse mulai ${s(first)} dtk · Muse menulis ${s(muse)} dtk${mediaPart}.`;
  }
}

// ---------------------------------------------------------------- manager

export interface MuseManagerOptions {
  profileRoot: string;
  baseUrl?: string;
  headless?: boolean;
  chromiumPath?: string;
  env?: NodeJS.ProcessEnv;
  log?: (msg: string) => void;
  /** Poll interval for DOM settle checks (tests shrink this). */
  pollMs?: number;
  /** Umur idle pool browser hangat mode cookie (tes memendekkan). Bawaan 20 menit. */
  warmPoolTtlMs?: number;
  /**
   * Probe egress audit leak-guard (tes menyuntikkan mock). Tanpa
   * override: lapis 1 = fetch langsung server, lapis 2 = measureRoute,
   * lapis 3 = probe Chromium efemeral lewat rute akun.
   */
  egressProbes?: {
    direct?: () => Promise<string>;
    route?: (accountId: string) => Promise<string>;
    browser?: (accountId: string) => Promise<string>;
  };
  /** Umur pending login OTP (tes memendekkan ini). Bawaan 10 menit. */
  otpTtlMs?: number;
  /** Interval heartbeat sesi Muse; 0 = mati. Bawaan 15 menit. */
  heartbeatMs?: number;
  /** Batas waktu satu percobaan verifikasi browser. Bawaan 150 dtk. */
  verifyDeadlineMs?: number;
  /** Jumlah percobaan verifikasi latar (timeout/gagal diulang). Bawaan 2. */
  verifyAttempts?: number;
  /** Jeda antar percobaan verifikasi latar. Bawaan 10 dtk. */
  verifyRetryDelayMs?: number;
}

export interface MuseSendOptions {
  selectors?: MuseSelectors;
  threadMode?: 'side' | 'main';
  timeoutMs?: number;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
  onTrace?: (text: string) => void;
}

/** Media yang terdeteksi di gelembung balasan Muse (dari DOM). */
export interface MuseMediaItem {
  url: string;
  kind: 'image' | 'video' | 'audio' | 'file';
  /** true bila dari elemen img/video/audio; false bila tautan unduhan. */
  fromElement: boolean;
  name?: string;
  /** Teks tautan (judul artefak) untuk penamaan berkas. */
  title?: string;
}

/** Blok kode di gelembung balasan Muse (cadangan tangkap berkas). */
export interface MuseCodeBlock {
  lang: string;
  text: string;
  truncated: boolean;
}

/** Media yang berhasil diunduh dari balasan Muse. */
export interface MuseDownloadedMedia {
  name: string;
  mimeType: string;
  data: Buffer;
}

/** Hasil satu kiriman ke Muse: teks + media hasil generate yang tertangkap. */
export interface MuseSendResult {
  text: string;
  media: MuseDownloadedMedia[];
  /** Media terdeteksi tetapi gagal diunduh — dilaporkan jujur ke user. */
  mediaFailed: { kind: string; reason: string }[];
  /** URL thread Muse saat balasan selesai (tautan buka di Muse). */
  threadUrl: string;
}

/** Batas unduhan media Muse: sama dengan batas lampiran AstaMesh. */
export const MUSE_MEDIA_MAX_BYTES = 25 * 1024 * 1024;
/** Maksimum media yang diunduh per balasan. */
export const MUSE_MEDIA_MAX_ITEMS = 4;

/**
 * Gerbang keamanan unduhan media Muse. URL wajib berasal dari DOM
 * gelembung balasan (bukan teks): elemen media (img/video/audio)
 * atau tautan unduhan di dalam gelembung itu. https diizinkan untuk
 * host mana pun yang dirujuk DOM tersebut (CDN Muse); http hanya
 * host dasar yang sama (fixture lokal); data:/blob: hanya elemen
 * media. Validasi content-type + batas ukuran tetap dilakukan saat
 * unduhan sebagai gerbang keras.
 */
export function isAllowedMuseMediaUrl(raw: string, baseUrl: string, fromElement: boolean): boolean {
  if (raw.startsWith('data:')) {
    return fromElement && /^data:(image|video|audio)\//i.test(raw);
  }
  // blob: URL hanya hidup di konteks halaman Muse itu sendiri —
  // terverifikasi DOM secara definisi; diunduh lewat fetch in-page.
  if (raw.startsWith('blob:')) return fromElement;
  let u: URL;
  let base: URL;
  try {
    u = new URL(raw);
    base = new URL(baseUrl);
  } catch {
    return false;
  }
  const sameHost = u.hostname === base.hostname;
  if (u.protocol !== 'https:' && !sameHost) return false;
  // URL berasal dari DOM gelembung balasan (elemen media atau tautan
  // unduhan di dalamnya): host https mana pun adalah CDN yang dirujuk
  // Muse sendiri. Gerbang kerasnya adalah validasi content-type
  // media + batas ukuran saat unduhan. Tautan teks biasa tidak pernah
  // dikumpulkan, jadi URL arbitrer dari teks tidak bisa masuk.
  return true;
}

/** Host URL untuk catatan kegagalan (tanpa query/token). */
export function museMediaHost(raw: string): string {
  try {
    return new URL(raw).hostname || raw.split(':')[0];
  } catch {
    return raw.split(':')[0].slice(0, 40);
  }
}

/** Media baru sejak snapshot sebelum kirim (dedupe per URL tanpa fragmen). */
export function newMuseMedia(before: MuseMediaItem[], after: MuseMediaItem[]): MuseMediaItem[] {
  const key = (u: string) => u.split('#')[0];
  const seen = new Set(before.map((m) => key(m.url)));
  const out: MuseMediaItem[] = [];
  for (const m of after) {
    const k = key(m.url);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(m);
  }
  return out;
}

const MIME_EXT: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
  'image/svg+xml': 'svg', 'video/mp4': 'mp4', 'video/webm': 'webm',
  'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
  'text/html': 'html', 'text/markdown': 'md', 'text/plain': 'txt',
  'application/json': 'json', 'text/csv': 'csv', 'text/css': 'css',
  'text/javascript': 'js', 'application/javascript': 'js', 'text/x-python': 'py',
  'application/pdf': 'pdf', 'application/zip': 'zip',
};

/** Nama berkas lampiran dari URL/media; fallback muse-<jenis>-<n>.<ext>. */
export function museMediaFileName(item: MuseMediaItem, mimeType: string, index: number): string {
  const clean = (s: string) => s.replace(/[^\w.\- ]+/g, '_').slice(0, 120);
  if (item.name && /\.[a-z0-9]{2,5}$/i.test(item.name)) return clean(item.name);
  try {
    const base = new URL(item.url).pathname.split('/').filter(Boolean).pop() ?? '';
    if (/\.[a-z0-9]{2,5}$/i.test(base)) return clean(decodeURIComponent(base));
  } catch { /* data: URL */ }
  const ext = MIME_EXT[mimeType] ?? (item.kind === 'image' ? 'png' : item.kind === 'video' ? 'mp4' : item.kind === 'audio' ? 'mp3' : 'bin');
  return `muse-${item.kind}-${index + 1}.${ext}`;
}

/** Content-type yang diterima sebagai media Muse. */
export function isMuseMediaMime(mimeType: string): boolean {
  const m = mimeType.split(';')[0].trim().toLowerCase();
  return m.startsWith('image/') || m.startsWith('video/') || m.startsWith('audio/');
}

/** Nama berkas untuk tautan artefak/berkas Muse. */
export function museFileName(item: MuseMediaItem, mimeType: string, index: number, dispositionName?: string): string {
  const ext = MIME_EXT[mimeType] ?? 'bin';
  const candidates = [dispositionName, item.name];
  for (const c of candidates) {
    if (c && /\.[a-z0-9]{2,5}$/i.test(c)) return safeFileBaseName(c, ext);
  }
  try {
    const base = new URL(item.url).pathname.split('/').filter(Boolean).pop() ?? '';
    if (/\.[a-z0-9]{2,5}$/i.test(base)) return safeFileBaseName(decodeURIComponent(base), ext);
  } catch { /* abaikan */ }
  const title = (item.title ?? '').trim();
  if (title) {
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    if (slug) return `${slug}.${ext}`;
  }
  return ext === 'html' ? 'index.html' : `muse-file-${index + 1}.${ext}`;
}

/**
 * Halaman aplikasi Muse (SPA shell) bukan berkas artefak: tautan
 * artefak yang membuka UI Muse tidak boleh disimpan sebagai .html.
 */
export function looksLikeMuseAppShell(html: string): boolean {
  const head = html.slice(0, 4000);
  return /id="root"/.test(head) && /<script[^>]+src="[^"]*(\/assets\/|muse)/i.test(head) && !/<!DOCTYPE html>[\s\S]{0,200}<title>[^<]*(menu|web|halaman|app)/i.test(head);
}

/** Nama berkas dari header Content-Disposition (RFC 5987 sederhana). */
export function dispositionFileName(disposition: string): string | undefined {
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (star) {
    try { return decodeURIComponent(star[1].trim()); } catch { /* lanjut */ }
  }
  const plain = /filename="?([^";]+)"?/i.exec(disposition);
  return plain ? plain[1].trim() : undefined;
}

/** Blok kode Muse menjadi berkas (cadangan bila tak ada tautan berkas). */
export function museCodeBlockFile(block: MuseCodeBlock, index: number): { name: string; mimeType: string; data: Buffer } | null {
  if (block.truncated) return null;
  const text = block.text;
  const lang = block.lang;
  const isHtml = lang === 'html' || /^\s*(<!DOCTYPE html>|<html[\s>])/i.test(text);
  if (isHtml) return { name: 'index.html', mimeType: 'text/html', data: Buffer.from(text, 'utf8') };
  const byLang: Record<string, { name: string; mimeType: string }> = {
    javascript: { name: 'kode.js', mimeType: 'text/javascript' },
    js: { name: 'kode.js', mimeType: 'text/javascript' },
    typescript: { name: 'kode.ts', mimeType: 'text/typescript' },
    ts: { name: 'kode.ts', mimeType: 'text/typescript' },
    python: { name: 'kode.py', mimeType: 'text/x-python' },
    py: { name: 'kode.py', mimeType: 'text/x-python' },
    json: { name: 'data.json', mimeType: 'application/json' },
    css: { name: 'gaya.css', mimeType: 'text/css' },
    markdown: { name: 'dokumen.md', mimeType: 'text/markdown' },
    md: { name: 'dokumen.md', mimeType: 'text/markdown' },
  };
  const hit = byLang[lang];
  if (hit) return { ...hit, data: Buffer.from(text, 'utf8') };
  if (!lang) return null;
  return { name: `kode-${index + 1}.txt`, mimeType: 'text/plain', data: Buffer.from(text, 'utf8') };
}

/**
 * Jaringan siap pakai untuk satu browser Muse: opsi proxy Playwright
 * (jembatan SOCKS VPN lokal atau proxy HTTP/SOCKS5 pengguna) plus
 * penutup sumber dayanya. Mode langsung = tanpa handle.
 */
export interface MuseNetworkHandle {
  proxyOption?: { server: string; username?: string; password?: string; bypass: string };
  /** Port jembatan SOCKS VPN (jalur spawn browser manual). */
  vpnPort?: number;
  /** Proxy pengguna teresolusi (jalur manual Playwright + login native). */
  proxy?: ResolvedProxy;
  /** true = VPN/proxy: argumen anti-bocor DNS/QUIC ikut dipakai. */
  proxied: boolean;
  close(): Promise<void>;
}

interface LiveSession {
  context: BrowserContext;
  page: Page;
  route?: MuseNetworkHandle;
  /** Error navigasi terakhir (mis. net::ERR_PROXY_CONNECTION_FAILED). */
  navError?: string;
}

interface AccountRow {
  id: string;
  user_id: string | null;
  label: string;
  status: string;
  profile_dir: string;
  last_checked_at: string | null;
  last_error: string | null;
  created_at: string;
  network_mode: string;
  session_mode?: string | null;
  proxy_profile_id?: string | null;
  egress_ip?: string | null;
  egress_verdict?: string | null;
  egress_checked_at?: string | null;
  egress_detail?: string | null;
  identity_id?: string | null;
  identity_email?: string | null;
  health_status?: string | null;
  quota_json?: string | null;
  quota_checked_at?: string | null;
}

// Reserved, non-agent namespace. Generic brain API key lookups also read
// global secrets, so WireGuard profiles must never be stored as globals.
const VPN_SCOPE = 'muse-vpn';
const slotVpn = (id: string) => 'muse_vpn_slot_' + id;
const defaultVpn = (user: string) => 'muse_vpn_default_' + user;
// Cookie sesi Muse hidup di namespace vault internal khusus, bukan
// secret global: lookup API key generik tidak pernah bisa membacanya.
// Nama secret lama dipertahankan agar migrasi cukup memindahkan scope.
const COOKIE_SCOPE = 'muse-cookies';
const COOKIE_SECRET_PREFIX = 'muse_cookies_';
const PROXY_SECRET_PREFIX = 'muse_proxy_password_';
const MANUAL_PROFILE_MARKER = '.astamesh-manual-profile';
const CONNECT_POLL_TIMEOUT_MS = 10 * 60_000;

export interface ChromiumDiscoveryOptions {
  platform?: NodeJS.Platform;
  home?: string;
  localAppData?: string;
  programFiles?: string;
  programFilesX86?: string;
  pathExists?: (p: string) => boolean;
  readDir?: (p: string) => string[];
}

/**
 * Temukan browser Chromium untuk jalur Muse: override env, lalu cache
 * Playwright per platform, lalu Chrome/Edge/Chromium terpasang.
 * Tidak pernah mengunduh browser diam-diam; tidak ada = undefined dan
 * pemanggil menampilkan error jujur.
 */
export function findChromiumPath(
  env: NodeJS.ProcessEnv = process.env,
  opts: ChromiumDiscoveryOptions = {},
): string | undefined {
  const platform = opts.platform ?? process.platform;
  const pathExists = opts.pathExists ?? existsSync;
  const readDir = opts.readDir ?? ((p: string) => {
    try { return readdirSync(p); } catch { return []; }
  });
  const j = platform === 'win32' ? win32.join : posix.join;
  const home = opts.home ?? homedir();

  const fromEnv = env.ASTAMESH_CHROMIUM_PATH?.trim() || env.ASTAMESH_MUSE_BROWSER_PATH?.trim();
  if (fromEnv && pathExists(fromEnv)) return fromEnv;

  // Cache Playwright per platform (layout berbeda-beda).
  const localAppData = opts.localAppData ?? env.LOCALAPPDATA;
  const cacheRoots: string[] = platform === 'win32'
    ? [
        ...(localAppData ? [j(localAppData, 'ms-playwright')] : []),
        j(home, '.cache', 'ms-playwright'),
      ]
    : platform === 'darwin'
      ? [j(home, 'Library', 'Caches', 'ms-playwright'), j(home, '.cache', 'ms-playwright')]
      : [j(home, '.cache', 'ms-playwright')];
  const relCandidates: string[][] = platform === 'win32'
    ? [
        ['chrome-win', 'chrome.exe'],
        ['chrome-win64', 'chrome.exe'],
        ['chrome-headless-shell-win64', 'chrome-headless-shell.exe'],
      ]
    : platform === 'darwin'
      ? [
          ['chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'],
          ['chrome-mac-arm64', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'],
          ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell'],
          ['chrome-headless-shell-mac-x64', 'chrome-headless-shell'],
        ]
      : [
          ['chrome-linux64', 'chrome'],
          ['chrome-linux', 'chrome'],
          ['chrome-linux', 'headless_shell'],
          ['chrome-headless-shell-linux64', 'chrome-headless-shell'],
        ];
  for (const cacheRoot of cacheRoots) {
    if (!pathExists(cacheRoot)) continue;
    const dirs = readDir(cacheRoot)
      .filter((d) => d.startsWith('chromium'))
      .sort()
      .reverse();
    for (const dir of dirs) {
      for (const rel of relCandidates) {
        const p = j(cacheRoot, dir, ...rel);
        if (pathExists(p)) return p;
      }
    }
  }

  // Browser terpasang di sistem.
  const installed: string[] = platform === 'win32'
    ? [
        j(opts.programFiles ?? env.ProgramFiles ?? 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        j(opts.programFilesX86 ?? env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        ...(localAppData ? [j(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')] : []),
        j(opts.programFiles ?? env.ProgramFiles ?? 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        j(opts.programFilesX86 ?? env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        ...(localAppData ? [j(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe')] : []),
      ]
    : platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
        ]
      : [
          '/usr/bin/google-chrome',
          '/usr/bin/google-chrome-stable',
          '/usr/bin/chromium',
          '/usr/bin/chromium-browser',
          '/usr/bin/microsoft-edge',
        ];
  for (const p of installed) {
    if (pathExists(p)) return p;
  }
  return undefined;
}

export class MuseSessionManager {
  private readonly vpn = new MuseVpn();
  readonly proxies: ProxyProfiles;
  private testing = new Map<string, Promise<{ mode: 'vpn' | 'direct' | 'proxy' | 'server-proxy'; egressIp: string; elapsedMs: number; verdict: MuseEgressVerdict; directIp: string | null; routeIp: string | null; browserIp: string | null; checkedAt: string; detail: MuseEgressDetail }>>();
  /** Audit leak-guard yang sedang berjalan per akun (dedupe). */
  private auditing = new Map<string, Promise<{ entry: MuseAuditEntry; routeError: unknown; checkedAt: string }>>();
  /** Cache baseline IP langsung server (lapis 1), 5 menit per proses. */
  private directEgressCache: { ip: string; at: number } | null = null;
  private directEgressInflight: Promise<string> | null = null;
  private live = new Map<string, LiveSession>();
  private ephemeralOpen = new Set<string>();
  /**
   * Pool browser hangat akun mode cookie: browser+konteks+halaman Muse
   * dipertahankan antar-kirim (idle TTL) agar balasan tidak membayar
   * cold start Chromium + muat halaman setiap pesan. Ditutup saat idle
   * lewat TTL, saat akun dihapus, atau saat engine berhenti.
   */
  private warmPool = new Map<string, {
    session: LiveSession;
    browser: Browser;
    routeKey: string;
    idleTimer: ReturnType<typeof setTimeout> | null;
  }>();
  private launching = new Map<string, Promise<LiveSession>>();
  private remoteLoginOpen = new Set<string>();
  /** Akun dengan verifikasi browser latar yang sedang berjalan. */
  private verifying = new Set<string>();
  private queue = new SerialQueue();
  /** Pending login OTP per pendingId (memori saja; kode tidak disimpan). */
  private otpPending = new Map<string, {
    userId: string;
    accountId: string;
    email: string;
    auth: MuseNativeAuth;
    attempts: number;
    expiresAt: number;
    /** Status akun sebelum login OTP dimulai (dipulihkan saat ditolak). */
    prevStatus: MuseAccountStatus;
    closeTransport: () => Promise<void>;
  }>();
  /** Jejak mulai OTP per pengguna untuk rate-limit (timestamp ms). */
  private otpStarts = new Map<string, number[]>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatRunning = false;
  private connectAbort = new Map<string, AbortController>();
  private closed = false;
  private readonly env: NodeJS.ProcessEnv;
  private readonly manualBrowser: MuseManualBrowser;
  private readonly log: (msg: string) => void;

  constructor(
    private db: Db,
    private vault: Vault,
    private opts: MuseManagerOptions,
  ) {
    this.env = opts.env ?? process.env;
    this.manualBrowser = new MuseManualBrowser(this.env);
    this.proxies = new ProxyProfiles(db, vault);
    this.log = opts.log ?? (() => {});
    this.ready = this.migrateLegacyCookies();
  }

  /** Migrasi cookie startup selesai; pemanggil menunggu ini sebelum melayani. */
  readonly ready: Promise<void>;

  // ---- cookie sesi: namespace internal + migrasi dari global lama ----

  private cookieSecretName(id: string): string {
    return `${COOKIE_SECRET_PREFIX}${id}`;
  }

  /**
   * Pindahkan satu cookie global lama ke namespace internal secara
   * transaksional: salinan global hanya dihapus setelah pengganti
   * terenkripsi terbaca kembali. Idempoten — tanpa global lama,
   * fungsi ini no-op.
   */
  private async migrateCookieSecret(name: string): Promise<void> {
    (await tx(this.db, async () => {
            const legacy = (await this.vault.getSecret(this.db, null, name));
            if (legacy === null) return;
            const existing = (await this.vault.getSecret(this.db, COOKIE_SCOPE, name));
            if (existing === null) {
              (await this.vault.setSecret(this.db, COOKIE_SCOPE, name, legacy));
              if ((await this.vault.getSecret(this.db, COOKIE_SCOPE, name)) !== legacy) {
                throw new Error('migrasi cookie gagal diverifikasi');
              }
            }
            (await this.vault.deleteSecret(this.db, null, name));
          }));
  }

  /** Migrasi startup: semua cookie Muse global lama → muse-cookies. */
  private async migrateLegacyCookies(): Promise<void> {
    try {
      const rows = (await this.db.all("SELECT name FROM secrets WHERE agent_id IS NULL AND name LIKE ?", [`${COOKIE_SECRET_PREFIX}%`])) as { name: string }[];
      for (const row of rows) (await this.migrateCookieSecret(row.name));
    } catch {
      // Baca cookie memakai migrasi read-through di bawah, jadi kegagalan
      // startup tidak menghilangkan sesi; catat tanpa nilai cookie.
      this.log('[muse] migrasi cookie lama belum tuntas; dilanjutkan saat cookie dibaca');
    }
  }

  /** Baca cookie sesi akun dari namespace internal (migrasi read-through). */
  private async readCookieSecret(id: string): Promise<string | null> {
    const name = this.cookieSecretName(id);
    const scoped = (await this.vault.getSecret(this.db, COOKIE_SCOPE, name));
    if (scoped !== null) return scoped;
    try {
      (await this.migrateCookieSecret(name));
    } catch {
      return null;
    }
    return (await this.vault.getSecret(this.db, COOKIE_SCOPE, name));
  }

  private async writeCookieSecret(id: string, value: string): Promise<void> {
    (await this.vault.setSecret(this.db, COOKIE_SCOPE, this.cookieSecretName(id), value));
  }

  private async deleteCookieSecret(id: string): Promise<void> {
    (await this.vault.deleteSecret(this.db, COOKIE_SCOPE, this.cookieSecretName(id)));
    (await this.vault.deleteSecret(this.db, null, this.cookieSecretName(id)));
  }

  /** Pemilik engine (bootstrap owner / allowlist env) — pola auth.ts. */
  private async isEngineOwner(userId: string | null): Promise<boolean> {
    if (!userId) return false;
    if (userId === (await bootstrapOwnerId(this.db))) return true;
    const allow = (this.env.ASTAMESH_ENGINE_OWNER_EMAILS ?? '')
      .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (allow.length === 0) return false;
    const row = (await this.db.get('SELECT email FROM users WHERE id = ?', [userId])) as { email: string } | undefined;
    return !!row && allow.includes(row.email.toLowerCase());
  }

  baseUrl(): string {
    return (this.opts.baseUrl ?? this.env.ASTAMESH_MUSE_BASE_URL ?? 'https://muse.ai').replace(/\/$/, '');
  }

  private headless(): boolean {
    if (this.opts.headless !== undefined) return this.opts.headless;
    if (this.env.ASTAMESH_MUSE_HEADLESS === '1') return true;
    if (this.env.ASTAMESH_MUSE_HEADED === '1') return false;
    const hasDisplay =
      process.platform === 'win32' || process.platform === 'darwin' || Boolean(this.env.DISPLAY);
    return !hasDisplay;
  }

  // ---- CRUD (scoped to the owning user) ----

  async isManualOnlyAccount(id: string, userId: string): Promise<boolean> {
    const row = (await this.row(id, userId));
    return Boolean(row && existsSync((await join(row.profile_dir, MANUAL_PROFILE_MARKER))));
  }

  manualLoginEnabled(): boolean {
    return this.manualBrowser.enabled();
  }

  async openManualProfile(id: string, userId: string): Promise<MuseAccountInfo> {
    const row = (await this.ownedRow(id, userId));
    await this.manualBrowser.open(id, row.profile_dir, async () => (await this.prepareNetwork(row, 'https://muse.ai/', 'local-login')));
    return (await this.getAccount(id, userId))!;
  }

  async createAccount(label: string, userId: string, manualOnly = false): Promise<MuseAccountInfo> {
    const id = uuidv7();
    const profileDir = (await join(this.opts.profileRoot, id));
    mkdirSync(profileDir, { recursive: true, mode: 0o700 });
    if (manualOnly) writeFileSync((await join(profileDir, MANUAL_PROFILE_MARKER)), '', { mode: 0o600 });
    // Akun brain mewarisi jaringan default pengguna (initialNetworkMode);
    // slot manual mempertahankan bawaan VPN.
    (await this.db.run("INSERT INTO muse_accounts (id, user_id, label, status, profile_dir, last_checked_at, last_error, created_at, network_mode) VALUES (?, ?, ?, 'disconnected', ?, NULL, NULL, ?, ?)", [id, userId, label, profileDir, nowIso(), (await this.initialNetworkMode(userId, manualOnly))]));
    return (await this.getAccount(id, userId))!;
  }

  /**
   * Mode jaringan awal akun baru. Urutan: slot manual tetap VPN lokal;
   * profil default pribadi menang; lalu proxy server terkelola
   * (terkonfigurasi, termasuk invalid — eksekusi fail-closed); lalu
   * proxy bawaan env pemilik engine; terakhir direct.
   */
  private async initialNetworkMode(userId: string, manualOnly: boolean): Promise<'direct' | 'vpn' | 'proxy' | 'server-proxy'> {
    if (manualOnly) return 'vpn';
    if ((await this.proxies.hasDefault(userId))) return 'proxy';
    if (parseServerProxyEnv(this.env).status !== 'none') return 'server-proxy';
    if ((await this.isEngineOwner(userId)) && parseDefaultProxyEnv(this.env).status !== 'none') return 'proxy';
    return 'direct';
  }

  async listAccounts(userId: string): Promise<MuseAccountInfo[]> {
    const rows = (await this.db.all('SELECT * FROM muse_accounts WHERE user_id = ? ORDER BY created_at ASC', [userId])) as unknown as AccountRow[];
    return Promise.all(rows.map(async (r) => (await this.toInfo(r))));
  }

  /**
   * Account info. When userId is given the account must belong to that
   * user (foreign ids resolve to null → 404, no leak). Without userId
   * this is the runtime lookup by accountId used by the brain.
   */
  async getAccount(id: string, userId?: string): Promise<MuseAccountInfo | null> {
    const row = (await this.row(id, userId));
    return row ? (await this.toInfo(row)) : null;
  }

  /** Owning user id of an account (runtime checks), or null. */
  async accountOwnerId(id: string): Promise<string | null> {
    return (await this.row(id))?.user_id ?? null;
  }

  private async row(id: string, userId?: string): Promise<AccountRow | null> {
    if (this.closed) return null;
    const row = (await this.db.get('SELECT * FROM muse_accounts WHERE id = ?', [id])) as
      | AccountRow
      | undefined;
    if (!row) return null;
    if (userId !== undefined && row.user_id !== userId) return null;
    return row;
  }

  /** Scoped row lookup that fails as account_missing for foreign ids. */
  private async ownedRow(id: string, userId?: string): Promise<AccountRow> {
    const row = (await this.row(id, userId));
    if (!row) throw new MuseBrainError('account_missing', museErrorMessage('account_missing'));
    return row;
  }

  private sessionModeOf(r: AccountRow): MuseSessionMode {
    return r.session_mode === 'cookie' ? 'cookie' : 'profile';
  }

  private async setSessionMode(id: string, mode: MuseSessionMode): Promise<void> {
    if (this.closed) return;
    (await this.db.run('UPDATE muse_accounts SET session_mode = ? WHERE id = ?', [mode, id]));
  }

  private networkModeOf(r: AccountRow): MuseNetworkMode {
    return r.network_mode === 'direct' ? 'direct'
      : r.network_mode === 'proxy' ? 'proxy'
      : r.network_mode === 'server-proxy' ? 'server-proxy' : 'vpn';
  }

  private egressInfoOf(r: AccountRow): MuseEgressInfo {
    let detail: MuseEgressDetail | null = null;
    if (r.egress_detail) {
      try {
        const parsed = JSON.parse(r.egress_detail) as Partial<MuseEgressDetail>;
        detail = {
          directIp: typeof parsed.directIp === 'string' ? parsed.directIp : null,
          routeIp: typeof parsed.routeIp === 'string' ? parsed.routeIp : null,
          browserIp: typeof parsed.browserIp === 'string' ? parsed.browserIp : null,
          mode: parsed.mode === 'direct' || parsed.mode === 'proxy' || parsed.mode === 'server-proxy' ? parsed.mode : 'vpn',
          ...(typeof parsed.error === 'string' ? { error: parsed.error } : {}),
          ...(typeof parsed.warnedAt === 'string' ? { warnedAt: parsed.warnedAt } : {}),
        };
      } catch { detail = null; }
    }
    const verdict = r.egress_verdict === 'ok' || r.egress_verdict === 'leak' || r.egress_verdict === 'warn'
      || r.egress_verdict === 'error' || r.egress_verdict === 'direct' ? r.egress_verdict : null;
    return {
      ip: r.egress_ip ?? null,
      verdict,
      checkedAt: r.egress_checked_at ?? null,
      detail,
    };
  }

  private identityOf(r: AccountRow): MuseIdentityInfo | null {
    if (!r.identity_id && !r.identity_email) return null;
    return { id: r.identity_id ?? null, email: r.identity_email ?? null };
  }

  private quotaOf(r: AccountRow): MuseQuotaInfo | null {
    if (!r.quota_json) return null;
    try {
      const q = JSON.parse(r.quota_json) as Partial<MuseQuotaInfo>;
      if (typeof q.checkedAt !== 'string' || typeof q.source !== 'string') return null;
      return {
        remainingTokens: typeof q.remainingTokens === 'number' ? q.remainingTokens : null,
        limitTokens: typeof q.limitTokens === 'number' ? q.limitTokens : null,
        usedTokens: typeof q.usedTokens === 'number' ? q.usedTokens : null,
        usedPct: typeof q.usedPct === 'number' ? q.usedPct : null,
        checkedAt: q.checkedAt,
        source: q.source,
      };
    } catch {
      return null;
    }
  }

  private async toInfo(r: AccountRow): Promise<MuseAccountInfo> {
    return {
      id: r.id,
      label: r.label,
      status: r.status as MuseAccountStatus,
      manualOnly: existsSync((await join(r.profile_dir, MANUAL_PROFILE_MARKER))),
      sessionMode: this.sessionModeOf(r),
      lastCheckedAt: r.last_checked_at,
      lastError: r.last_error,
      createdAt: r.created_at,
      network: {
        mode: this.networkModeOf(r),
        profile: (await this.hasProfile(slotVpn(r.id))) ? 'slot'
          : r.user_id && (await this.hasDefaultVpn(r.user_id)) ? 'default' : null,
        proxy: (await this.proxyInfoOf(r)),
      },
      egress: this.egressInfoOf(r),
      identity: this.identityOf(r),
      health: {
        status: r.health_status === 'ok' || r.health_status === 'dead' || r.health_status === 'unknown'
          ? (r.health_status as MuseHealthStatus)
          : null,
        checkedAt: r.last_checked_at,
      },
      quota: this.quotaOf(r),
    };
  }

  private async hasProfile(name: string): Promise<boolean> {
    return !!(await this.db.get('SELECT 1 FROM secrets WHERE agent_id = ? AND name = ?', [VPN_SCOPE, name]));
  }

  async hasDefaultVpn(userId: string): Promise<boolean> {
    return (await this.hasProfile(defaultVpn(userId)));
  }

  private isBusy(id: string): boolean {
    return this.manualBrowser.isOpen(id) || this.live.has(id) || this.launching.has(id) || this.testing.has(id) || this.auditing.has(id) || this.remoteLoginOpen.has(id) || this.ephemeralOpen.has(id);
  }

  private ensureIdle(id: string, wasBusy = false): void {
    if (wasBusy || this.isBusy(id)) {
      throw new MuseBrainError('busy', 'Tunggu tes selesai dan tutup browser slot sebelum mengubah jaringan.');
    }
  }

  private async saveProfile(name: string, config: string | null): Promise<void> {
    if (config === null) (await this.vault.deleteSecret(this.db, VPN_SCOPE, name));
    else (await this.vault.setSecret(this.db, VPN_SCOPE, name, JSON.stringify((await parseVpnProfile(config)))));
  }

  async setDefaultVpn(userId: string, config: string | null): Promise<void> {
    // Snapshot kesibukan saat pemanggilan: tes yang berjalan sekarang
    // tetap memblokir walau selesai selama listAccounts di-await.
    const busyAtCall = new Set([...this.testing.keys(), ...this.auditing.keys()]);
    for (const account of (await this.listAccounts(userId))) {
      if (account.network.mode === 'vpn' && account.network.profile !== 'slot') this.ensureIdle(account.id, busyAtCall.has(account.id));
    }
    (await this.saveProfile(defaultVpn(userId), config));
  }

  async updateNetwork(id: string, userId: string, input: MuseNetworkUpdate): Promise<MuseAccountInfo> {
    const wasBusy = this.isBusy(id);
    (await this.ownedRow(id, userId));
    this.ensureIdle(id, wasBusy);
    if (input.mode === 'proxy' && input.proxyProfileId && !(await this.proxies.get(input.proxyProfileId, userId))) {
      throw new Error('Profil proxy tidak ditemukan.');
    }
    (await tx(this.db, async () => {
            if ('config' in input) (await this.saveProfile(slotVpn(id), input.config));
            if ('useDefault' in input && input.useDefault) (await this.saveProfile(slotVpn(id), null));
            (await (await this.db.run('UPDATE muse_accounts SET network_mode = ?, proxy_profile_id = ? WHERE id = ?', [input.mode, input.mode === 'proxy' ? (input.proxyProfileId ?? null) : null, id])));
          }));
    return (await this.getAccount(id, userId))!;
  }

  // ---- profil proxy per pengguna ----

  async listProxyProfiles(userId: string): Promise<ProxyProfileInfo[]> {
    return (await this.proxies.list(userId));
  }

  async getProxyProfile(id: string, userId: string): Promise<ProxyProfileInfo | null> {
    return (await this.proxies.get(id, userId));
  }

  async createProxyProfile(userId: string, input: CreateProxyProfile): Promise<ProxyProfileInfo> {
    if (input.isDefault) (await this.ensureProxyDefaultIdle(userId, null));
    return (await this.proxies.create(userId, input));
  }

  async updateProxyProfile(id: string, userId: string, input: UpdateProxyProfile): Promise<ProxyProfileInfo | null> {
    const existing = (await this.proxies.get(id, userId));
    if (!existing) return null;
    // Perubahan profil yang sedang dipakai akun (eksplisit/default)
    // menunggu browser akun itu idle, sama seperti ubah jaringan.
    (await this.ensureProxyProfileIdle(id, userId));
    if (input.isDefault === true && !existing.isDefault) (await this.ensureProxyDefaultIdle(userId, id));
    return (await this.proxies.update(id, userId, input));
  }

  async deleteProxyProfile(id: string, userId: string): Promise<boolean> {
    if (!(await this.proxies.get(id, userId))) return false;
    (await this.ensureProxyProfileIdle(id, userId));
    return (await this.proxies.delete(id, userId));
  }

  private async ensureProxyProfileIdle(profileId: string, userId: string): Promise<void> {
    for (const account of (await this.listAccounts(userId))) {
      if (account.network.mode === 'proxy' && account.network.proxy.profileId === profileId) {
        this.ensureIdle(account.id);
      }
    }
  }

  private async ensureProxyDefaultIdle(userId: string, exceptProfileId: string | null): Promise<void> {
    for (const account of (await this.listAccounts(userId))) {
      if (account.network.mode === 'proxy' && account.network.proxy.source === 'default'
        && account.network.proxy.profileId !== exceptProfileId) {
        this.ensureIdle(account.id);
      }
    }
  }

  /** Info proxy bawaan engine untuk pengguna ini (owner saja). */
  async proxyConfig(userId: string): Promise<{
      hasDefaultProxy: boolean;
      defaultProxy: { protocol: 'http' | 'socks5'; hostMasked: string; port: number } | null;
      defaultProxyInvalid: boolean;
      hasDefaultProxyProfile: boolean;
      hasServerProxy: boolean;
      serverProxyInvalid: boolean;
    }> {
    const env = (await this.isEngineOwner(userId))
      ? defaultProxyPublicInfo(this.env)
      : { hasDefaultProxy: false, defaultProxy: null, defaultProxyInvalid: false };
    // Proxy server terkelola: hanya boolean yang keluar server — host
    // dan kredensial penyedia tidak pernah diekspos ke API/UI.
    const server = parseServerProxyEnv(this.env);
    return {
      ...env,
      hasDefaultProxyProfile: (await this.proxies.hasDefault(userId)),
      hasServerProxy: server.status !== 'none',
      serverProxyInvalid: server.status === 'invalid',
    };
  }

  /** Tes satu profil proxy: IP egress nyata lewat profil itu. */
  async testProxyProfile(id: string, userId: string): Promise<{ egressIp: string; elapsedMs: number }> {
    const resolved = (await this.proxies.resolvedById(id, userId));
    if (!resolved) throw new Error('Profil proxy tidak ditemukan.');
    const start = Date.now();
    const url = this.env.ASTAMESH_MUSE_EGRESS_URL?.trim() || this.env.ASTAMESH_PROXY_EGRESS_URL?.trim() || 'https://api.ipify.org?format=json';
    try {
      const egressIp = await fetchEgressIpViaProxy(resolved, url);
      return { egressIp, elapsedMs: Date.now() - start };
    } catch (err) {
      throw this.asMuseProxyError(err);
    }
  }

  /**
   * Proxy teresolusi untuk login native di perangkat pemilik akun.
   * Hanya dipanggil aplikasi pemilik (token sesi pemilik); mode bukan
   * proxy mengembalikan proxy null. Gagal resolusi = fail-closed.
   */
  async nativeProxy(id: string, userId: string): Promise<{ mode: 'direct' | 'vpn' | 'proxy'; proxy: ResolvedProxy | null; serverManaged: boolean }> {
    const row = (await this.ownedRow(id, userId));
    // Akun terkelola: login lokal memakai koneksi perangkat; proxy
    // server hanya untuk eksekusi di server dan kredensialnya tidak
    // pernah dikirim ke perangkat. Instruksi ini tetap sah walau
    // konfigurasi server hilang/invalid (eksekusi yang fail-closed).
    if (row.network_mode === 'server-proxy') {
      return { mode: 'direct', proxy: null, serverManaged: true };
    }
    if (row.network_mode !== 'proxy') {
      return { mode: row.network_mode === 'direct' ? 'direct' : 'vpn', proxy: null, serverManaged: false };
    }
    return { mode: 'proxy', proxy: (await this.resolveProxy(row)), serverManaged: false };
  }

  private async proxyInfoOf(r: AccountRow): Promise<MuseAccountInfo['network']['proxy']> {
    const none = { profileId: null, source: null, label: null } as const;
    if (r.network_mode === 'server-proxy') return { profileId: null, source: 'server', label: 'Proxy server Muse' };
    if (r.network_mode !== 'proxy' || !r.user_id) return { ...none };
    if (r.proxy_profile_id) {
      const profile = (await this.proxies.get(r.proxy_profile_id, r.user_id));
      return { profileId: r.proxy_profile_id, source: 'profile', label: profile?.name ?? null };
    }
    const def = (await this.proxies.defaultRow(r.user_id));
    if (def) return { profileId: def.id, source: 'default', label: def.name };
    if ((await this.isEngineOwner(r.user_id)) && parseDefaultProxyEnv(this.env).status !== 'none') {
      return { profileId: null, source: 'env', label: 'Proxy bawaan engine' };
    }
    return { ...none };
  }

  /** Resolusi proxy akun mode proxy/server-proxy; gagal = MuseBrainError proxy_*. */
  private async resolveProxy(row: AccountRow): Promise<ResolvedProxy> {
    if (row.network_mode === 'server-proxy') {
      const parsed = parseServerProxyEnv(this.env);
      if (parsed.status === 'ok') return parsed.proxy;
      if (parsed.status === 'invalid') {
        throw new MuseBrainError('proxy_unreachable', proxyErrorMessage('proxy_unreachable', 'ASTAMESH_MUSE_SERVER_PROXY tidak valid'));
      }
      throw new MuseBrainError('proxy_unreachable', proxyErrorMessage('proxy_unreachable', 'proxy server Muse belum dikonfigurasi'));
    }
    if (!row.user_id) {
      throw new MuseBrainError('proxy_unreachable', proxyErrorMessage('proxy_unreachable', 'akun tanpa pemilik'));
    }
    if (row.proxy_profile_id) {
      const resolved = (await this.proxies.resolvedById(row.proxy_profile_id, row.user_id));
      if (!resolved) {
        throw new MuseBrainError('proxy_unreachable', proxyErrorMessage('proxy_unreachable', 'profil proxy akun tidak ditemukan'));
      }
      return resolved;
    }
    const def = (await this.proxies.resolvedDefault(row.user_id));
    if (def) return def;
    if ((await this.isEngineOwner(row.user_id))) {
      const parsed = parseDefaultProxyEnv(this.env);
      if (parsed.status === 'ok') return parsed.proxy;
      if (parsed.status === 'invalid') {
        throw new MuseBrainError('proxy_unreachable', proxyErrorMessage('proxy_unreachable', 'ASTAMESH_DEFAULT_PROXY tidak valid'));
      }
    }
    throw new MuseBrainError('proxy_unreachable', proxyErrorMessage('proxy_unreachable', 'proxy belum diatur untuk akun ini'));
  }

  private asMuseProxyError(err: unknown): unknown {
    if (err instanceof ProxyError) return new MuseBrainError(err.code, err.message);
    return err;
  }

  private async prepareNetwork(
    row: AccountRow,
    target: string,
    purpose: 'execution' | 'local-login' = 'execution',
  ): Promise<MuseNetworkHandle | undefined> {
    if (row.network_mode === 'direct') return undefined;
    // Login lokal (browser slot di perangkat pemilik engine) memakai
    // koneksi perangkat; proxy server hanya untuk eksekusi di server.
    if (row.network_mode === 'server-proxy' && purpose === 'local-login') return undefined;
    if (row.network_mode === 'proxy' || row.network_mode === 'server-proxy') {
      const proxy = (await this.resolveProxy(row));
      try {
        await checkProxy(proxy, target);
      } catch (err) {
        throw this.asMuseProxyError(err);
      }
      if (this.closed) throw new Error('Engine dihentikan.');
      // Adapter dimiliki pemanggil lewat handle.close(): SOCKS5
      // berpassword membuka relay loopback selama browser hidup.
      const adapter = await openBrowserProxy(proxy);
      if (this.closed) {
        await adapter.close();
        throw new Error('Engine dihentikan.');
      }
      return {
        proxyOption: adapter.proxyOption,
        proxy,
        proxied: true,
        close: async () => (await adapter.close()),
      };
    }
    if (!row.user_id) throw new Error('Profil VPN memerlukan pemilik slot.');
    const name = (await this.hasProfile(slotVpn(row.id))) ? slotVpn(row.id) : defaultVpn(row.user_id);
    const profile = (await this.vault.getSecret(this.db, VPN_SCOPE, name));
    if (!profile) throw new Error('Profil VPN belum tersedia. Impor file WireGuard .conf di Slot login Muse.');
    const route: MuseRoute = await this.vpn.open(row.user_id, JSON.parse(profile));
    try {
      await checkMuseRoute(route, target);
      if (this.closed) throw new Error('Engine dihentikan.');
      return {
        proxyOption: { server: `socks5://127.0.0.1:${route.port}`, bypass: 'localhost,127.0.0.1' },
        vpnPort: route.port,
        proxied: true,
        close: async () => (await route.close()),
      };
    } catch (err) {
      await route.close();
      throw err;
    }
  }

  /**
   * Tes koneksi akun = audit leak-guard 3 lapis. Field lama
   * (mode/egressIp/elapsedMs) dipertahankan; kegagalan rute (proxy
   * auth/unreachable, profil VPN hilang) tetap dilempar seperti
   * sebelumnya setelah verdict error tersimpan.
   */
  async testNetwork(id: string, userId: string) {
    // Daftarkan tes secara sinkron sebelum await pertama: ensureIdle
    // pemanggil lain harus melihat tes berjalan sejak fungsi ini kembali.
    const pending = this.testing.get(id);
    if (pending) return pending;
    const test = (async () => {
      const row = await this.ownedRow(id, userId);
      const { entry, routeError, checkedAt } = await this.runAuditDeduped(row);
      if (routeError) throw routeError;
      return {
        mode: entry.detail.mode,
        egressIp: entry.egressIp ?? '',
        elapsedMs: entry.elapsedMs,
        verdict: entry.verdict,
        directIp: entry.detail.directIp,
        routeIp: entry.detail.routeIp,
        browserIp: entry.detail.browserIp,
        checkedAt,
        detail: entry.detail,
      };
    })().finally(async () => this.testing.delete(id));
    // Cabang penangkap agar penolakan tidak menjadi unhandled bila
    // pemanggil sudah pergi (mis. engine menutup); pemanggil yang
    // menunggu tetap menerima penolakan dari promise yang sama.
    void test.catch(() => {});
    this.testing.set(id, test);
    return test;
  }

  // ---- leak-guard: audit egress 3 lapis ----

  /**
   * Audit satu akun: lapis 1 IP langsung server (cache 5 menit),
   * lapis 2 IP via rute akun (measureRoute), lapis 3 IP dari dalam
   * Chromium efemeral lewat rute yang sama dengan jalur kirim.
   * Hasil disimpan sebagai keadaan egress terakhir akun.
   */
  async auditAccount(id: string, userId: string): Promise<MuseAuditEntry> {
    const row = (await this.ownedRow(id, userId));
    return (await this.runAuditDeduped(row)).entry;
  }

  /**
   * Audit semua akun pengguna, berurutan (satu probe Chromium per
   * waktu agar VPS/proxy tidak kewalahan), plus cek sesi ringan per
   * akun. Satu akun gagal tidak menggagalkan sisanya.
   */
  async auditAll(userId: string): Promise<{
    accounts: MuseAuditEntry[];
    summary: { total: number; ok: number; leak: number; warn: number; error: number; direct: number; expired: number };
  }> {
    const rows = (await this.db.all('SELECT * FROM muse_accounts WHERE user_id = ? ORDER BY created_at ASC', [userId])) as unknown as AccountRow[];
    const accounts: MuseAuditEntry[] = [];
    for (const row of rows) {
      let entry: MuseAuditEntry;
      try {
        entry = await this.auditAccount(row.id, userId);
      } catch (err) {
        entry = {
          id: row.id,
          label: row.label,
          sessionStatus: (row.status as MuseAccountStatus) ?? 'error',
          verdict: 'error',
          egressIp: null,
          elapsedMs: 0,
          detail: {
            directIp: null, routeIp: null, browserIp: null, mode: this.networkModeOf(row),
            error: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
          },
        };
      }
      // Cek sesi ringan; slot manual tidak punya sesi brain untuk dicek.
      if (existsSync((await join(row.profile_dir, MANUAL_PROFILE_MARKER)))) {
        entry.sessionStatus = (await this.getAccount(row.id))?.status ?? entry.sessionStatus;
      } else {
        try {
          entry.sessionStatus = (await this.quickCheck(row.id)).status;
        } catch (err) {
          entry.sessionStatus = (await this.getAccount(row.id))?.status ?? 'error';
          entry.sessionError = err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300);
        }
      }
      accounts.push(entry);
    }
    const summary = { total: accounts.length, ok: 0, leak: 0, warn: 0, error: 0, direct: 0, expired: 0 };
    for (const a of accounts) {
      summary[a.verdict]++;
      if (a.sessionStatus === 'expired') summary.expired++;
    }
    return { accounts, summary };
  }

  private async runAuditDeduped(row: AccountRow): Promise<{ entry: MuseAuditEntry; routeError: unknown; checkedAt: string }> {
    const pending = this.auditing.get(row.id);
    if (pending) return pending;
    const audit = this.runAudit(row).finally(async () => this.auditing.delete(row.id));
    void audit.catch(() => {});
    this.auditing.set(row.id, audit);
    return audit;
  }

  private async runAudit(row: AccountRow): Promise<{ entry: MuseAuditEntry; routeError: unknown; checkedAt: string }> {
    const start = Date.now();
    const mode = this.networkModeOf(row);
    const errors: string[] = [];
    const errText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300);

    // Lapis 2 dulu (rute akun): rute gagal → verdict error tanpa
    // probe lain. Baseline + browser hanya bermakna di samping rute
    // yang bekerja, dan urutan ini menjaga Tes koneksi tetap cepat
    // gagal (proxy auth/unreachable, profil VPN hilang).
    let routeIp: string | null = null;
    let routeError: unknown = null;
    try {
      routeIp = this.opts.egressProbes?.route
        ? await this.opts.egressProbes.route(row.id)
        : (await this.measureRoute(row)).egressIp;
    } catch (err) {
      routeError = err;
      errors.push(`rute: ${errText(err)}`);
    }

    let directIp: string | null = null;
    let browserIp: string | null = null;
    if (!routeError) {
      // Lapis 1 (baseline langsung) dan lapis 3 (browser) sejajar.
      const [direct, browser] = await Promise.all([
        this.probeDirectEgress().then(
          (ip) => ({ ip, err: null as unknown }),
          (err: unknown) => ({ ip: null, err }),
        ),
        (this.opts.egressProbes?.browser
          ? this.opts.egressProbes.browser(row.id)
          : this.probeBrowserEgress(row)
        ).then(
          (ip) => ({ ip, err: null as unknown }),
          (err: unknown) => ({ ip: null, err }),
        ),
      ]);
      directIp = direct.ip;
      if (direct.err) errors.push(`baseline langsung: ${errText(direct.err)}`);
      browserIp = browser.ip;
      if (browser.err) errors.push(`browser: ${errText(browser.err)}`);
    }

    const verdict = egressVerdict({ mode, directIp, routeIp, browserIp });
    const detail: MuseEgressDetail = { directIp, routeIp, browserIp, mode };
    if (verdict === 'error') {
      detail.error = errors[0] ?? 'probe egress gagal';
    } else if (verdict === 'leak') {
      detail.error = 'IP browser sama dengan IP langsung server — Chromium keluar tanpa proxy/VPN akun.';
    } else if (verdict === 'warn') {
      detail.error = browserIp === routeIp
        ? 'Rute tidak mengubah IP keluar (IP rute sama dengan IP langsung server).'
        : 'IP browser tidak cocok dengan IP rute maupun IP langsung — rute berubah atau IP proxy bergeser.';
    } else if (verdict === 'ok' && directIp === null && errors.length > 0) {
      detail.error = `Baseline langsung gagal (${errors[0]}); bukti browser == rute tetap berlaku.`;
    }
    const egressIp = browserIp ?? routeIp ?? directIp;
    const checkedAt = nowIso();
    if (!this.closed) {
      try {
        (await this.db.run('UPDATE muse_accounts SET egress_ip = ?, egress_verdict = ?, egress_checked_at = ?, egress_detail = ? WHERE id = ?', [egressIp, verdict, checkedAt, JSON.stringify(detail), row.id]));
      } catch (err) {
        // Penutupan engine bisa balapan dengan audit yang berjalan;
        // gagal menyimpan verdict tidak boleh menolak audit.
        this.log(`[muse] simpan verdict audit akun ${row.id} gagal: ${errText(err)}`);
      }
    }
    const entry: MuseAuditEntry = {
      id: row.id,
      label: row.label,
      sessionStatus: row.status as MuseAccountStatus,
      verdict,
      egressIp,
      elapsedMs: Date.now() - start,
      detail,
    };
    return { entry, routeError, checkedAt };
  }

  /** Lapis 1: IP publik server tanpa rute, cache 5 menit per proses. */
  private async probeDirectEgress(): Promise<string> {
    if (this.opts.egressProbes?.direct) return this.opts.egressProbes.direct();
    if (this.directEgressCache && Date.now() - this.directEgressCache.at < 5 * 60_000) {
      return this.directEgressCache.ip;
    }
    if (this.directEgressInflight) return this.directEgressInflight;
    const probe = (async () => {
      let lastErr: unknown;
      // Anggaran total 12 dtk: jaringan yang menghitamkan koneksi
      // tidak boleh menahan audit berlama-lama.
      const deadline = Date.now() + 12_000;
      for (const url of egressUrlCandidates(this.env)) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        try {
          const ip = await Promise.race([
            fetchEgressIp(undefined, url),
            new Promise<never>((_resolve, reject) => {
              setTimeout(() => reject(new Error('probe IP langsung timeout')), remaining);
            }),
          ]);
          this.directEgressCache = { ip, at: Date.now() };
          return ip;
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error('probe IP langsung gagal');
    })().finally(() => {
      this.directEgressInflight = null;
    });
    this.directEgressInflight = probe;
    return probe;
  }

  /**
   * Lapis 3: IP yang benar-benar dilihat Chromium akun. Konteks
   * efemeral tanpa cookie/profil akun — probe jaringan saja, dengan
   * rute + argumen yang sama persis dengan jalur kirim.
   */
  private async probeBrowserEgress(row: AccountRow): Promise<string> {
    let chromium: typeof import('playwright-core').chromium;
    try {
      chromium = (await import('playwright-core')).chromium;
    } catch {
      throw new MuseBrainError('unknown', 'playwright-core tidak tersedia di engine');
    }
    const target = existsSync((await join(row.profile_dir, MANUAL_PROFILE_MARKER))) ? 'https://muse.ai/' : this.baseUrl();
    const route = await this.prepareNetwork(row, target);
    const executablePath = this.opts.chromiumPath ?? findChromiumPath(this.env);
    let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
    try {
      browser = await chromium.launch({
        timeout: 45_000,
        headless: true,
        ...(executablePath ? { executablePath } : {}),
        args: ['--no-sandbox', '--disable-dev-shm-usage', ...(route?.proxied ? (await proxiedBrowserArgs(route.proxyOption?.server)) : [])],
      });
      const context = await browser.newContext({
        ...(route?.proxyOption ? { proxy: route.proxyOption } : {}),
      });
      const page = await context.newPage();
      const deadline = Date.now() + 20_000;
      let lastErr: unknown;
      for (const url of egressUrlCandidates(this.env)) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        try {
          await page.goto(url, { waitUntil: 'domcontentloaded', timeout: remaining });
          const body = await page.evaluate(() => document.body?.innerText ?? '').catch(() => '');
          const ip = extractEgressIp(body);
          if (ip) return ip;
          lastErr = new Error('respons cek IP dari browser tidak valid');
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error('probe egress browser gagal');
    } finally {
      await browser?.close().catch(() => {});
      await route?.close().catch(() => {});
    }
  }

  /** Audit latar belakang (gerbang kirim menemukan verdict basi). */
  private async auditInBackground(id: string, userId?: string): Promise<void> {
    if (this.closed || !userId || this.auditing.has(id)) return;
    void this.auditAccount(id, userId).catch((err) => {
      this.log(`[muse] audit latar belakang akun ${id} gagal: ${String(err).slice(0, 200)}`);
    });
  }

  /**
   * Gerbang leak-guard di awal kirim. Mode bawaan `warn` (keputusan
   * Bung): verdict leak diteruskan dengan peringatan tercatat
   * (egress_detail.warnedAt + log server) dan audit latar belakang
   * bila verdict basi >1 jam. `ASTAMESH_LEAK_GUARD=block` menolak
   * kiriman akun bocor dengan proxy_leak. Mode direct tidak pernah
   * digerbang.
   */
  private async leakGuardGate(id: string): Promise<void> {
    if (this.closed) return;
    const row = (await this.row(id));
    if (!row || this.networkModeOf(row) === 'direct') return;
    const checkedAt = row.egress_checked_at ? Date.parse(row.egress_checked_at) : NaN;
    const stale = !Number.isFinite(checkedAt) || Date.now() - checkedAt > 3600_000;
    if (row.egress_verdict === 'leak') {
      if (leakGuardMode(this.env) === 'block') {
        throw new MuseBrainError('proxy_leak', museErrorMessage('proxy_leak'));
      }
      this.log(
        `[muse] PERINGATAN leak-guard: akun ${id} (${row.label}) verdict leak — kiriman diteruskan (mode warn). ` +
        `IP browser ${this.egressInfoOf(row).detail?.browserIp ?? '?'} sama dengan IP langsung server; perbaiki proxy/VPN akun ini.`,
      );
      (await this.recordLeakWarning(row));
    }
    if (stale) (await this.auditInBackground(id, row.user_id ?? undefined));
  }

  /** Catat peringatan gerbang ke egress_detail tanpa menghapus 3 lapis. */
  private async recordLeakWarning(row: AccountRow): Promise<void> {
    try {
      const detail: MuseEgressDetail = {
        ...(this.egressInfoOf(row).detail ?? {
          directIp: null, routeIp: null, browserIp: null, mode: this.networkModeOf(row),
        }),
        warnedAt: nowIso(),
      };
      (await this.db.run('UPDATE muse_accounts SET egress_detail = ? WHERE id = ?', [JSON.stringify(detail), row.id]));
    } catch {
      // Pencatatan peringatan tidak boleh menggagalkan kiriman.
    }
  }

  private async measureRoute(row: AccountRow) {
    const start = Date.now();
    const target = existsSync((await join(row.profile_dir, MANUAL_PROFILE_MARKER))) ? 'https://muse.ai/' : this.baseUrl();
    const url = this.env.ASTAMESH_MUSE_EGRESS_URL?.trim() || this.env.ASTAMESH_PROXY_EGRESS_URL?.trim() || 'https://api.ipify.org?format=json';
    if (row.network_mode === 'proxy' || row.network_mode === 'server-proxy') {
      const proxy = (await this.resolveProxy(row));
      try {
        const egressIp = await fetchEgressIpViaProxy(proxy, url);
        return {
          mode: row.network_mode === 'server-proxy' ? 'server-proxy' as const : 'proxy' as const,
          egressIp,
          elapsedMs: Date.now() - start,
        };
      } catch (err) {
        throw this.asMuseProxyError(err);
      }
    }
    const handle = await this.prepareNetwork(row, target);
    try {
      // fetchEgressIp menerima MuseRoute VPN; handle VPN membungkusnya.
      const route = handle?.vpnPort ? { port: handle.vpnPort, close: handle.close } : undefined;
      const egressIp = await fetchEgressIp(route, url);
      return { mode: handle ? 'vpn' as const : 'direct' as const, egressIp, elapsedMs: Date.now() - start };
    } finally {
      await handle?.close();
    }
  }

  private async setStatus(id: string, status: MuseAccountStatus, error: string | null = null): Promise<void> {
    if (this.closed) return;
    (await this.db.run('UPDATE muse_accounts SET status = ?, last_error = ?, last_checked_at = ? WHERE id = ?', [status, error ? error.slice(0, 500) : null, nowIso(), id]));
  }

  // ---- browser lifecycle ----

  /** Dedupe concurrent launches (connect poll + cookie import race). */
  private async launch(id: string): Promise<LiveSession> {
    const existing = this.live.get(id);
    if (existing && !existing.page.isClosed()) return Promise.resolve(existing);
    const inFlight = this.launching.get(id);
    if (inFlight) return inFlight;
    const promise = (async () => {
      if (existing) {
        await existing.context.close().catch(() => {});
        await existing.route?.close();
        this.live.delete(id);
      }
      return (await this.doLaunch(id));
    })().finally(async () => {
      this.launching.delete(id);
    });
    this.launching.set(id, promise);
    return promise;
  }

  private async doLaunch(id: string): Promise<LiveSession> {
    if (this.closed) throw new MuseBrainError('aborted', museErrorMessage('aborted'));
    const row = (await this.row(id));
    if (!row) throw new MuseBrainError('account_missing', museErrorMessage('account_missing'));
    if (existsSync((await join(row.profile_dir, MANUAL_PROFILE_MARKER)))) {
      throw new MuseBrainError('unknown', 'Slot login manual tidak dapat digunakan sebagai otak agent. Gunakan akun mode otak agent — login dari form Tambah Agent.');
    }
    mkdirSync(row.profile_dir, { recursive: true });

    let chromium: typeof import('playwright-core').chromium;
    try {
      chromium = (await import('playwright-core')).chromium;
    } catch {
      throw new MuseBrainError('unknown', 'playwright-core tidak tersedia di engine');
    }
    const executablePath = this.opts.chromiumPath ?? findChromiumPath(this.env);
    const route = await this.prepareNetwork(row, this.baseUrl());
    let context: BrowserContext;
    try {
      context = await chromium.launchPersistentContext(row.profile_dir, {
        timeout: 45_000,
        headless: this.headless(),
        ...(executablePath ? { executablePath } : {}),
        ...(route?.proxyOption ? { proxy: route.proxyOption } : {}),
        viewport: { width: 1280, height: 900 },
        acceptDownloads: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage', ...(route?.proxied ? (await proxiedBrowserArgs(route.proxyOption?.server)) : [])],
      });
    } catch (err) {
      await route?.close();
      throw new MuseBrainError(
        'unknown',
        `Chromium gagal diluncurkan (${String(err).slice(0, 200)}). Set ASTAMESH_CHROMIUM_PATH bila perlu.`,
      );
    }
    context.once('close', async () => {
      if (this.live.get(id)?.context === context) this.live.delete(id);
      void route?.close();
    });
    const page = context.pages()[0] ?? (await context.newPage().catch(async err => {
      await context.close().catch(() => {});
      await route?.close();
      throw err;
    }));
    const session: LiveSession = { context, page, route };
    this.live.set(id, session);

    // Restore the encrypted cookie backup when the profile lost its session.
    const cookies = await context.cookies().catch(() => []);
    if (!hasHatchSession(cookies)) {
      const backup = (await this.readCookieSecret(id));
      if (backup) {
        try {
          const restored = filterMuseCookies(parseCookiesInput(backup), this.baseUrl());
          if (restored.length > 0) await context.addCookies(restored.map((c) => this.toPlaywrightCookie(c)));
        } catch {
          this.log(`[muse] cadangan cookie akun ${id} tidak bisa dipulihkan`);
        }
      }
    }
    await this.gotoMuse(page);
    return session;
  }

  /**
   * Browser efemeral untuk akun mode cookie: konteks baru tanpa profil
   * persisten, cookie sesi dimuat dari vault. Browser hasil peluncuran
   * masuk pool hangat (lihat acquireSession) dan ditutup saat idle.
   * Engine tidak menyimpan profil Chromium untuk akun mode ini.
   */
  private async launchEphemeral(id: string, timing?: MuseRunTiming): Promise<{ session: LiveSession; browser: Browser }> {
    if (this.closed) throw new MuseBrainError('aborted', museErrorMessage('aborted'));
    const row = (await this.row(id));
    if (!row) throw new MuseBrainError('account_missing', museErrorMessage('account_missing'));
    if (existsSync((await join(row.profile_dir, MANUAL_PROFILE_MARKER)))) {
      throw new MuseBrainError('unknown', 'Slot login manual tidak dapat digunakan sebagai otak agent. Gunakan akun mode otak agent — login dari form Tambah Agent.');
    }
    let chromium: typeof import('playwright-core').chromium;
    try {
      chromium = (await import('playwright-core')).chromium;
    } catch {
      throw new MuseBrainError('unknown', 'playwright-core tidak tersedia di engine');
    }
    const executablePath = this.opts.chromiumPath ?? findChromiumPath(this.env);
    const route = await this.prepareNetwork(row, this.baseUrl());
    let browser: Awaited<ReturnType<typeof chromium.launch>>;
    try {
      browser = await chromium.launch({
        timeout: 45_000,
        headless: true,
        ...(executablePath ? { executablePath } : {}),
        args: ['--no-sandbox', '--disable-dev-shm-usage', ...(route?.proxied ? (await proxiedBrowserArgs(route.proxyOption?.server)) : [])],
      });
    } catch (err) {
      await route?.close();
      throw new MuseBrainError(
        'unknown',
        `Chromium gagal diluncurkan (${String(err).slice(0, 200)}). Set ASTAMESH_CHROMIUM_PATH bila perlu.`,
      );
    }
    this.ephemeralOpen.add(id);
    timing?.mark('browserLaunch');
    let context: BrowserContext;
    try {
      context = await browser.newContext({
        viewport: { width: 1280, height: 900 },
        acceptDownloads: true,
        ...(route?.proxyOption ? { proxy: route.proxyOption } : {}),
      });
      const backup = (await this.readCookieSecret(id));
      if (backup) {
        try {
          const restored = filterMuseCookies(parseCookiesInput(backup), this.baseUrl());
          if (restored.length > 0) await context.addCookies(restored.map((c) => this.toPlaywrightCookie(c)));
        } catch {
          this.log(`[muse] cookie sesi akun ${id} tidak bisa dimuat`);
        }
      }
      const page = await context.newPage();
      timing?.mark('contextCookies');
      await this.gotoMuse(page);
      timing?.mark('goto');
      return { session: { context, page, route }, browser };
    } catch (err) {
      this.ephemeralOpen.delete(id);
      await browser.close().catch(() => {});
      await route?.close().catch(() => {});
      throw err;
    }
  }

  /** Kunci rute pool: berubah bila mode jaringan/profil proxy akun berubah. */
  private warmRouteKey(row: AccountRow): string {
    return `${row.network_mode}|${row.proxy_profile_id ?? ''}`;
  }

  /** Tutup entri pool hangat akun (browser + rute). Aman dipanggil berulang. */
  private async closeWarmEntry(id: string): Promise<void> {
    const entry = this.warmPool.get(id);
    if (!entry) return;
    this.warmPool.delete(id);
    this.ephemeralOpen.delete(id);
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    await entry.session.context.close().catch(() => {});
    await entry.browser.close().catch(() => {});
    await entry.session.route?.close().catch(() => {});
  }

  /** Jadwalkan penutupan pool setelah idle TTL; sentuhan berikutnya membatalkannya. */
  private scheduleWarmIdleClose(id: string): void {
    const entry = this.warmPool.get(id);
    if (!entry) return;
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    const ttl = this.opts.warmPoolTtlMs ?? 20 * 60_000;
    entry.idleTimer = setTimeout(() => {
      void this.closeWarmEntry(id);
    }, ttl);
    entry.idleTimer.unref?.();
  }

  /** Perpanjang umur pool (dipanggil heartbeat saat sesi terbukti hidup). */
  private touchWarmPool(id: string): void {
    if (this.warmPool.has(id)) this.scheduleWarmIdleClose(id);
  }

  /**
   * Panaskan pool untuk akun cookie yang connected (dipanggil saat
   * engine mulai): peluncuran berurutan agar pesan pertama pengguna
   * tidak membayar cold start. Kegagalan satu akun tidak menggagalkan
   * yang lain; kirim pertama tetap bisa meluncurkan sendiri.
   */
  async warmConnectedAccounts(): Promise<void> {
    if (this.closed) return;
    const rows = (await this.db.all(
      `SELECT id FROM muse_accounts WHERE status = 'connected' AND session_mode = 'cookie'`,
    ).catch(() => [])) as { id: string }[];
    for (const r of rows) {
      if (this.closed) return;
      try {
        const acquired = await this.acquireSession(r.id);
        await acquired.release();
      } catch {
        this.log(`[muse] pemanasan pool akun ${r.id.slice(0, 8)} gagal; diluncurkan saat kirim pertama`);
      }
    }
  }

  /**
   * Ambil sesi browser sesuai mode akun. Mode profil memakai sesi live
   * persisten (release = no-op). Mode cookie memakai pool hangat:
   * browser yang sudah terbuka dipakai ulang; release hanya menjadwalkan
   * penutupan idle, bukan menutup seketika.
   */
  private async acquireSession(id: string, timing?: MuseRunTiming): Promise<{ session: LiveSession; release: () => Promise<void> }> {
    const row = (await this.row(id));
    if (!row) throw new MuseBrainError('account_missing', museErrorMessage('account_missing'));
    if (this.sessionModeOf(row) === 'cookie') {
      const routeKey = this.warmRouteKey(row);
      const pooled = this.warmPool.get(id);
      if (pooled && pooled.routeKey === routeKey && !pooled.session.page.isClosed()) {
        if (pooled.idleTimer) clearTimeout(pooled.idleTimer);
        pooled.idleTimer = null;
        timing?.mark('poolHit');
        return {
          session: pooled.session,
          release: async () => this.scheduleWarmIdleClose(id),
        };
      }
      if (pooled) await this.closeWarmEntry(id);
      const launched = await this.launchEphemeral(id, timing);
      this.warmPool.set(id, { session: launched.session, browser: launched.browser, routeKey, idleTimer: null });
      return {
        session: launched.session,
        release: async () => this.scheduleWarmIdleClose(id),
      };
    }
    const session = await this.launch(id);
    timing?.mark('profileLaunch');
    return { session, release: async () => {} };
  }

  /** Cookie sesi tersimpan di vault untuk akun ini (mode cookie). */
  private async vaultSessionCookies(id: string): Promise<ParsedCookie[]> {
    const backup = (await this.readCookieSecret(id));
    if (!backup) return [];
    try {
      return filterMuseCookies(parseCookiesInput(backup), this.baseUrl());
    } catch {
      return [];
    }
  }

  private toPlaywrightCookie(c: ParsedCookie): {
    name: string;
    value: string;
    url?: string;
    domain?: string;
    path?: string;
    secure?: boolean;
    httpOnly?: boolean;
    expires?: number;
    sameSite?: 'Strict' | 'Lax' | 'None';
  } {
    let baseHost = '';
    try {
      baseHost = new URL(this.baseUrl()).hostname.toLowerCase();
    } catch {
      baseHost = '';
    }
    const base = {
      name: c.name,
      value: c.value,
      secure: c.secure,
      httpOnly: c.httpOnly,
      ...(c.expires ? { expires: c.expires } : {}),
      ...(c.sameSite ? { sameSite: c.sameSite } : {}),
    };
    // Cookies for the base host go in by URL (works for localhost fixtures).
    if (!c.domain || c.domain === baseHost) return { ...base, url: `${this.baseUrl()}/` };
    return { ...base, domain: `.${c.domain}`, path: c.path || '/' };
  }

  private async backupCookies(id: string, session: LiveSession): Promise<void> {
    try {
      const raw = await session.context.cookies();
      const filtered = filterMuseCookies(
        raw.map((c) => ({
          name: c.name,
          value: c.value,
          domain: c.domain.replace(/^\./, ''),
          path: c.path,
          secure: c.secure,
          httpOnly: c.httpOnly,
          ...(c.expires && c.expires > 0 ? { expires: Math.floor(c.expires) } : {}),
          ...(normalizeSameSite(c.sameSite) ? { sameSite: normalizeSameSite(c.sameSite) } : {}),
        })),
        this.baseUrl(),
      );
      if (hasHatchSession(filtered)) {
        (await this.writeCookieSecret(id, JSON.stringify(filtered)));
      }
    } catch {
      this.log(`[muse] gagal mencadangkan cookie akun ${id}`);
    }
  }

  // ---- connect flows ----

  /**
   * Launch the account browser and poll for a manual login. On a desktop
   * engine the window is visible for the owner to log in; on a headless
   * server this only prepares the profile (cookie import is the path).
   */
  async startConnect(id: string, userId?: string): Promise<MuseAccountInfo> {
    (await this.ownedRow(id, userId));
    // Jalur ini membuka browser pada profil engine (engine lokal).
    (await this.setSessionMode(id, 'profile'));
    (await this.setStatus(id, 'connecting'));
    this.connectAbort.get(id)?.abort();
    const abort = new AbortController();
    this.connectAbort.set(id, abort);
    void this.connectPoll(id, abort.signal).catch(async (err) => {
      (await this.setStatus(id, 'error', String(err).slice(0, 300)));
    });
    return (await this.getAccount(id, userId))!;
  }

  private async connectPoll(id: string, signal: AbortSignal): Promise<void> {
    const session = await this.launch(id);
    const deadline = Date.now() + CONNECT_POLL_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (signal.aborted) return;
      if (session.page.isClosed()) {
        (await this.setStatus(id, 'disconnected', 'Jendela login ditutup sebelum selesai.'));
        return;
      }
      const cookies = await session.context.cookies().catch(() => []);
      if (hasHatchSession(cookies)) {
        await this.verify(id);
        return;
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
    (await this.setStatus(id, 'disconnected', 'Login belum selesai dalam 10 menit. Coba hubungkan lagi atau impor cookie.'));
  }

  async importCookies(id: string, input: string, userId?: string): Promise<MuseAccountInfo> {
    (await this.ownedRow(id, userId));
    const filtered = filterMuseCookies(parseCookiesInput(input), this.baseUrl());
    return (await this.importParsedCookies(id, filtered));
  }

  /**
   * Shared tail of cookie import: simpan cookie ke vault, jadikan akun
   * mode cookie, lalu verifikasi lewat browser efemeral. Verifikasi
   * inilah bukti cookie bisa dipakai engine; bila muse.ai menolaknya
   * (sesi terikat profil perangkat), status menjadi expired dan
   * aplikasi menawarkan sinkron profil.
   */
  private async importParsedCookies(id: string, filtered: ParsedCookie[]): Promise<MuseAccountInfo> {
    if (!hasHatchSession(filtered)) {
      throw new Error(
        'Cookie sesi hatch_sess untuk muse.ai tidak ditemukan di impor. Ekspor cookie dari browser yang sudah login muse.ai lalu coba lagi.',
      );
    }
    await this.closeLiveSession(id);
    (await this.writeCookieSecret(id, JSON.stringify(filtered)));
    (await this.setSessionMode(id, 'cookie'));
    return (await this.startVerification(id));
  }

  /**
   * Impor sesi dari aplikasi pemilik akun: cookie hasil login lokal di
   * perangkat user. Cookie hanya disimpan terenkripsi di vault dan
   * tidak pernah dicatat atau dikembalikan.
   */
  async importSessionCookies(id: string, input: unknown, userId?: string): Promise<MuseAccountInfo> {
    (await this.ownedRow(id, userId));
    const filtered = filterMuseCookies(parseSessionCookiesInput(input, this.baseUrl()), this.baseUrl());
    return (await this.importParsedCookies(id, filtered));
  }

  // ---- login OTP native + heartbeat + kuota nyata ----

  /**
   * Transport HTTP Muse untuk satu akun sesuai mode jaringannya.
   * Fail-closed: mode proxy/VPN yang gagal tidak pernah jatuh ke
   * koneksi langsung. close() menutup rute VPN bila dibuka.
   */
  private async museTransportFor(row: AccountRow): Promise<{ transport: MuseHttpTransport; close: () => Promise<void> }> {
    const baseUrl = this.baseUrl();
    if (row.network_mode === 'direct') {
      return { transport: createMuseHttpTransport({ baseUrl }), close: async () => {} };
    }
    if (row.network_mode === 'proxy' || row.network_mode === 'server-proxy') {
      const proxy = (await this.resolveProxy(row));
      try {
        await checkProxy(proxy, baseUrl);
      } catch (err) {
        throw this.asMuseProxyError(err);
      }
      const url = new URL(baseUrl);
      const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
      return {
        transport: createMuseHttpTransport({
          baseUrl,
          openSocket: async () => {
            try {
              return await connectThroughProxy(proxy, url.hostname, port);
            } catch (err) {
              throw this.asMuseProxyError(err);
            }
          },
        }),
        close: async () => {},
      };
    }
    // VPN: buka rute WireGuard akun, soket lewat SOCKS loopback rute.
    if (!row.user_id) throw new Error('Profil VPN memerlukan pemilik slot.');
    const name = (await this.hasProfile(slotVpn(row.id))) ? slotVpn(row.id) : defaultVpn(row.user_id);
    const profile = (await this.vault.getSecret(this.db, VPN_SCOPE, name));
    if (!profile) throw new Error('Profil VPN belum tersedia. Impor file WireGuard .conf di Slot login Muse.');
    const route: MuseRoute = await this.vpn.open(row.user_id, JSON.parse(profile));
    try {
      await checkMuseRoute(route, baseUrl);
    } catch (err) {
      await route.close();
      throw err;
    }
    const url = new URL(baseUrl);
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    const socks: ResolvedProxy = { protocol: 'socks5', host: '127.0.0.1', port: route.port, source: 'profile', label: 'VPN' };
    return {
      transport: createMuseHttpTransport({
        baseUrl,
        openSocket: async () => connectThroughProxy(socks, url.hostname, port),
      }),
      close: async () => (await route.close()),
    };
  }

  private identityKeyOf(id: string | null, email: string | null): string | null {
    if (id) return id;
    if (email) return `email:${email.toLowerCase()}`;
    return null;
  }

  /**
   * Bandingkan identitas tersimpan vs identitas sesi baru. Beda hanya
   * dinyatakan bila kedua sisi punya bukti yang sebanding (id vs id,
   * atau email vs email) dan nilainya berbeda — bentuk kunci yang
   * berbeda (id vs email) tidak dianggap beda akun.
   */
  private identityMismatch(row: AccountRow, fresh: MuseIdentity): boolean {
    if (row.identity_id && fresh.id && row.identity_id !== fresh.id) return true;
    if (row.identity_email && fresh.email && row.identity_email.toLowerCase() !== fresh.email.toLowerCase()) return true;
    return false;
  }

  private async storeIdentity(id: string, identity: MuseIdentity): Promise<void> {
    if (this.closed) return;
    (await this.db.run('UPDATE muse_accounts SET identity_id = ?, identity_email = ? WHERE id = ?', [
      identity.id,
      identity.email,
      id,
    ]));
  }

  /**
   * Tangkap identitas sesi dari cookie vault (probe /api/session via
   * transport akun). Mengembalikan 'mismatch' bila identitas live
   * terbukti akun lain dari yang tersimpan; identitas baru disimpan
   * hanya bila belum ada atau cocok.
   */
  private async captureIdentity(id: string): Promise<'stored' | 'match' | 'mismatch' | 'none'> {
    const row = (await this.row(id));
    if (!row) return 'none';
    const cookies = (await this.vaultSessionCookies(id));
    if (!hasHatchSession(cookies)) return 'none';
    const { transport, close } = await this.museTransportFor(row);
    try {
      const auth = new MuseNativeAuth(transport);
      const probe = await auth.probeSession(cookies as OtpCookie[]);
      if (probe.status !== 'ok' || !probe.identity) return 'none';
      if (this.identityMismatch(row, probe.identity)) return 'mismatch';
      const had = this.identityOf(row);
      await this.storeIdentity(id, probe.identity);
      return had ? 'match' : 'stored';
    } catch {
      return 'none';
    } finally {
      await close().catch(() => {});
    }
  }

  /**
   * Mulai login OTP native: bootstrap + kirim kode ke email pemilik.
   * Tanpa accountId, akun otak baru dibuat (status connecting) agar
   * mode jaringannya jelas sejak awal. Pending berumur maks 10 menit.
   */
  async startOtpLogin(userId: string, email: string, opts: { accountId?: string; label?: string } = {}): Promise<{
    pendingId: string;
    expiresInSec: number;
    sentAt: string;
    account: MuseAccountInfo;
  }> {
    const now = Date.now();
    const starts = (this.otpStarts.get(userId) ?? []).filter((t) => now - t < 10 * 60_000);
    if (starts.length >= 3) {
      throw new MuseOtpError('otp_rate_limited', museOtpErrorMessage('otp_rate_limited'));
    }
    starts.push(now);
    this.otpStarts.set(userId, starts);

    let account: MuseAccountInfo;
    if (opts.accountId) {
      const existing = (await this.getAccount(opts.accountId, userId));
      if (!existing) throw new MuseBrainError('account_missing', museErrorMessage('account_missing'));
      if (existing.manualOnly) throw new Error('Login kode email hanya untuk akun mode otak agent. Slot manual memakai browser lokal pemilik engine.');
      account = existing;
    } else {
      const label = opts.label?.trim() || email.split('@')[0] || 'Muse';
      account = await this.createAccount(label.slice(0, 80), userId, false);
    }
    const row = (await this.ownedRow(account.id, userId));
    const { transport, close } = await this.museTransportFor(row);
    const auth = new MuseNativeAuth(transport, { log: this.log });
    try {
      await auth.bootstrap();
      await auth.sendOtp(email);
    } catch (err) {
      await close().catch(() => {});
      if (err instanceof MuseOtpError) {
        (await this.setStatus(account.id, 'error', err.message));
      }
      throw err;
    }
    const ttlMs = this.opts.otpTtlMs ?? 10 * 60_000;
    const pendingId = uuidv7();
    this.otpPending.set(pendingId, {
      userId,
      accountId: account.id,
      email: email.toLowerCase(),
      auth,
      attempts: 0,
      expiresAt: now + ttlMs,
      prevStatus: row.status as MuseAccountStatus,
      closeTransport: close,
    });
    (await this.setStatus(account.id, 'connecting'));
    return { pendingId, expiresInSec: Math.floor(ttlMs / 1000), sentAt: nowIso(), account: (await this.getAccount(account.id, userId))! };
  }

  /**
   * Konfirmasi kode OTP: sesi baru diverifikasi identitasnya sebelum
   * menimpa simpanan. Beda identitas → penolakan tanpa menimpa.
   * Sukses → cookie ke vault (mode cookie) + verifikasi penuh.
   */
  async confirmOtpLogin(userId: string, pendingId: string, code: string): Promise<MuseAccountInfo> {
    const pending = this.otpPending.get(pendingId);
    if (!pending || pending.userId !== userId) {
      throw new MuseOtpError('otp_expired', 'Sesi login kode email tidak ditemukan atau sudah berakhir. Kirim kode baru.');
    }
    const cancel = async () => {
      this.otpPending.delete(pendingId);
      await pending.closeTransport().catch(() => {});
    };
    if (Date.now() > pending.expiresAt) {
      await cancel();
      throw new MuseOtpError('otp_expired', museOtpErrorMessage('otp_expired'));
    }
    try {
      await pending.auth.confirmOtp(code);
    } catch (err) {
      if (err instanceof MuseOtpError && err.code === 'otp_wrong') {
        pending.attempts += 1;
        if (pending.attempts >= 5) {
          await cancel();
          throw new MuseOtpError('otp_expired', 'Kode salah 5 kali — sesi login dibatalkan. Kirim kode baru.');
        }
        throw new MuseOtpError('otp_wrong', `${err.message} Sisa percobaan: ${5 - pending.attempts}.`, {
          upstream: err.upstream,
          attemptsLeft: 5 - pending.attempts,
        });
      }
      if (err instanceof MuseOtpError && err.code === 'profile_incomplete') {
        (await this.setStatus(pending.accountId, 'error', err.message));
        await cancel();
      }
      throw err;
    }

    const jarCookies = pending.auth.jar.cookies();
    const probe = await pending.auth.probeSession(jarCookies);
    if (probe.status !== 'ok') {
      await cancel();
      (await this.setStatus(pending.accountId, 'error', museOtpErrorMessage('session_rejected')));
      throw new MuseOtpError('session_rejected', museOtpErrorMessage('session_rejected'));
    }
    // Identitas: probe sesi adalah bukti utama; email OTP adalah
    // bukti kepemilikan email (kode hanya sampai ke email itu).
    const fresh: MuseIdentity = probe.identity
      ? { ...probe.identity, email: probe.identity.email ?? pending.email }
      : { id: null, email: pending.email, key: `email:${pending.email}` };
    const row = (await this.ownedRow(pending.accountId, userId));
    if (this.identityMismatch(row, fresh)) {
      await cancel();
      // Sesi lama utuh: pulihkan status sebelum percobaan login ini
      // (connecting hanya status transien selama OTP berjalan).
      (await this.setStatus(pending.accountId, pending.prevStatus === 'connecting' ? 'connected' : pending.prevStatus));
      throw new MuseOtpError('identity_mismatch', museOtpErrorMessage('identity_mismatch'));
    }

    const filtered = filterMuseCookies(
      jarCookies.map((c) => ({
        name: c.name,
        value: c.value,
        domain: (c.domain ?? new URL(this.baseUrl()).hostname).replace(/^\./, ''),
        path: c.path ?? '/',
        secure: c.secure ?? true,
        httpOnly: c.httpOnly ?? false,
        ...(c.expires ? { expires: c.expires } : {}),
        ...(c.sameSite ? { sameSite: c.sameSite } : {}),
      })),
      this.baseUrl(),
    );
    if (!hasHatchSession(filtered)) {
      await cancel();
      throw new MuseOtpError('session_rejected', museOtpErrorMessage('session_rejected'));
    }
    await this.closeLiveSession(pending.accountId);
    (await this.writeCookieSecret(pending.accountId, JSON.stringify(filtered)));
    (await this.setSessionMode(pending.accountId, 'cookie'));
    await this.storeIdentity(pending.accountId, fresh);
    await cancel();
    // Verifikasi browser berjalan di latar belakang: request confirm
    // tidak boleh menahan koneksi sampai 150 dtk (Cloudflare memutus
    // di ~100 dtk → 524, padahal sesi sudah tersimpan dan hidup).
    return (await this.startVerification(pending.accountId, userId));
  }

  /**
   * Segarkan kuota nyata akun dari Muse (best effort). Kegagalan
   * tidak mengubah status akun; kuota lama dipertahankan apa adanya.
   */
  async refreshQuota(id: string): Promise<MuseQuotaInfo | null> {
    const row = (await this.row(id));
    if (!row) return null;
    const cookies = (await this.vaultSessionCookies(id));
    if (!hasHatchSession(cookies)) return this.quotaOf(row);
    const { transport, close } = await this.museTransportFor(row);
    try {
      const auth = new MuseNativeAuth(transport);
      const quota = await auth.probeQuota(cookies as OtpCookie[]);
      if (quota) {
        (await this.db.run('UPDATE muse_accounts SET quota_json = ?, quota_checked_at = ? WHERE id = ?', [
          JSON.stringify(quota),
          quota.checkedAt,
          id,
        ]));
        return quota;
      }
      return this.quotaOf(row);
    } finally {
      await close().catch(() => {});
    }
  }

  /**
   * Heartbeat satu akun: probe /api/session dengan cookie vault.
   * Sesi ditolak (401/403) → status expired + health dead. Kegagalan
   * jaringan → health unknown, status tidak diubah (proxy macet
   * bukan bukti sesi mati).
   */
  async heartbeatAccount(id: string, userId?: string): Promise<MuseAccountInfo> {
    const row = (await this.ownedRow(id, userId));
    const cookies = (await this.vaultSessionCookies(id));
    const stamp = async (health: MuseHealthStatus) => {
      (await this.db.run('UPDATE muse_accounts SET health_status = ?, last_checked_at = ? WHERE id = ?', [health, nowIso(), id]));
    };
    if (!hasHatchSession(cookies)) {
      await stamp('unknown');
      return (await this.getAccount(id, userId))!;
    }
    let transport: MuseHttpTransport;
    let close: () => Promise<void>;
    try {
      ({ transport, close } = await this.museTransportFor(row));
    } catch {
      await stamp('unknown');
      return (await this.getAccount(id, userId))!;
    }
    try {
      const auth = new MuseNativeAuth(transport);
      const probe = await auth.probeSession(cookies as OtpCookie[]);
      if (probe.status === 'expired') {
        await stamp('dead');
        (await this.setStatus(id, 'expired', 'Sesi Muse sudah tidak berlaku (heartbeat). Hubungkan lagi dengan kode email atau browser.'));
        return (await this.getAccount(id, userId))!;
      }
      if (probe.status === 'ok') {
        await stamp('ok');
        this.touchWarmPool(id);
        if (probe.identity && !this.identityMismatch(row, probe.identity)) {
          await this.storeIdentity(id, probe.identity);
        }
        // Probe hidup memulihkan akun 'expired' (cookie kembali),
        // tetapi akun 'error' (verifikasi gagal/timeout) hanya pulih
        // lewat "Verifikasi ulang" — connected butuh bukti balasan tes.
        if (row.status === 'expired') {
          (await this.setStatus(id, 'connected'));
        }
        await this.refreshQuota(id).catch(() => null);
        return (await this.getAccount(id, userId))!;
      }
      await stamp('unknown');
      return (await this.getAccount(id, userId))!;
    } finally {
      await close().catch(() => {});
    }
  }

  /** Mulai heartbeat berkala untuk akun connected (idempoten). */
  startHeartbeat(): void {
    const intervalMs = this.opts.heartbeatMs ?? 15 * 60_000;
    if (intervalMs <= 0 || this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      if (this.closed || this.heartbeatRunning) return;
      this.heartbeatRunning = true;
      void (async () => {
        try {
          const rows = (await this.db.all("SELECT id FROM muse_accounts WHERE status = 'connected' ORDER BY created_at ASC")) as { id: string }[];
          for (const r of rows) {
            if (this.closed) break;
            await this.heartbeatAccount(r.id).catch(() => {});
          }
        } catch {
          // Heartbeat gagal total tidak boleh menjatuhkan engine.
        } finally {
          this.heartbeatRunning = false;
        }
      })();
    }, intervalMs);
    this.heartbeatTimer.unref?.();
  }

  stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  /**
   * Sinkron profil Chromium dari aplikasi pemilik akun (cadangan bila
   * cookie saja tidak diterima muse.ai). Arsip diekstrak ke staging,
   * isinya menukar profil brain akun; folder manual-browser dipertahankan.
   */
  async syncProfile(id: string, archive: Buffer, userId?: string): Promise<MuseAccountInfo> {
    const row = (await this.ownedRow(id, userId));
    if (existsSync((await join(row.profile_dir, MANUAL_PROFILE_MARKER)))) {
      throw new Error('Sinkron profil tidak tersedia untuk akun slot manual. Gunakan akun mode otak agent.');
    }
    this.connectAbort.get(id)?.abort();
    this.connectAbort.delete(id);
    await this.manualBrowser.close(id).catch(() => {});
    await this.closeLiveSession(id);
    await this.closeWarmEntry(id);
    if (this.ephemeralOpen.has(id) || this.launching.has(id) || this.remoteLoginOpen.has(id)) {
      throw new MuseBrainError('busy', 'Tunggu aktivitas browser akun ini selesai sebelum sinkron profil.');
    }
    const staging = `${row.profile_dir}.sync-${uuidv7()}`;
    try {
      mkdirSync(staging, { recursive: true, mode: 0o700 });
      (await extractProfileArchive(archive, staging));
      (await this.setStatus(id, 'connecting'));
      mkdirSync(row.profile_dir, { recursive: true });
      for (const entry of readdirSync(row.profile_dir)) {
        if (entry === 'manual-browser' || entry === MANUAL_PROFILE_MARKER) continue;
        rmSync((await join(row.profile_dir, entry)), { recursive: true, force: true });
      }
      cpSync(staging, row.profile_dir, { recursive: true });
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
    (await this.setSessionMode(id, 'profile'));
    return (await this.startVerification(id));
  }

  /**
   * Adopt the login session from this account's manual browser profile
   * (profileDir/manual-browser) into its brain profile. The manual
   * browser is closed first so the profile is not locked. Cookies stay
   * inside the engine: they are never returned or logged.
   */
  async adoptManualSession(id: string, userId: string): Promise<MuseAccountInfo> {
    const row = (await this.ownedRow(id, userId));
    if (existsSync((await join(row.profile_dir, MANUAL_PROFILE_MARKER)))) {
      throw new Error('Akun slot manual tidak bisa diadopsi menjadi otak agent. Buat akun mode otak agent dari form Tambah Agent.');
    }
    await this.manualBrowser.close(id);
    const manualDir = (await join(row.profile_dir, 'manual-browser'));
    const noSession = () => new Error('Belum ada sesi login di browser slot. Login dulu di muse.ai lalu coba lagi.');
    if (!existsSync(manualDir)) throw noSession();
    let chromium: typeof import('playwright-core').chromium;
    try {
      chromium = (await import('playwright-core')).chromium;
    } catch {
      throw new MuseBrainError('unknown', 'playwright-core tidak tersedia di engine');
    }
    const executablePath = this.opts.chromiumPath ?? findChromiumPath(this.env);
    let context: BrowserContext;
    try {
      context = await chromium.launchPersistentContext(manualDir, {
        headless: true,
        ...(executablePath ? { executablePath } : {}),
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
      });
    } catch {
      throw noSession();
    }
    let filtered: ParsedCookie[];
    try {
      const raw = await context.cookies().catch(() => []);
      filtered = filterMuseCookies(
        raw.map((c) => ({
          name: c.name,
          value: c.value,
          domain: c.domain.replace(/^\./, ''),
          path: c.path,
          secure: c.secure,
          httpOnly: c.httpOnly,
          ...(c.expires && c.expires > 0 ? { expires: Math.floor(c.expires) } : {}),
          ...(normalizeSameSite(c.sameSite) ? { sameSite: normalizeSameSite(c.sameSite) } : {}),
        })),
        this.baseUrl(),
      );
    } finally {
      await context.close().catch(() => {});
    }
    if (!hasHatchSession(filtered)) {
      // muse.ai native-auth leaves hatch_native_auth_* cookies while the
      // account picker / email-code step is still unfinished; tell the user
      // exactly what remains instead of a generic "no session".
      if (filtered.some((c) => c.name.startsWith('hatch_native_auth_'))) {
        throw new Error('Login Muse di browser slot belum selesai. Buka browser lagi, klik Log in pada akunmu dan selesaikan kode verifikasi bila diminta, lalu klik Saya sudah login.');
      }
      throw noSession();
    }
    // Adopt by copying the whole manual-browser profile into the brain
    // profile. Cookie-only transfer loses muse.ai's native-auth session
    // state (session cookies are dropped when a browser restarts), while a
    // profile copy preserves cookies, local storage and session storage
    // exactly as the logged-in browser left them.
    const live = this.live.get(id);
    if (live) {
      this.live.delete(id);
      await live.context.close().catch(() => {});
      await live.route?.close().catch(() => {});
    }
    (await this.setStatus(id, 'connecting'));
    const skip = new Set(['SingletonLock', 'SingletonCookie', 'SingletonSocket', 'lockfile']);
    for (const entry of readdirSync(row.profile_dir)) {
      if (entry === 'manual-browser' || entry === MANUAL_PROFILE_MARKER) continue;
      rmSync((await join(row.profile_dir, entry)), { recursive: true, force: true });
    }
    cpSync(manualDir, row.profile_dir, {
      recursive: true,
      filter: (src) => !skip.has(src.split(/[\\/]/).pop() ?? ''),
    });
    (await this.writeCookieSecret(id, JSON.stringify(filtered)));
    (await this.setSessionMode(id, 'profile'));
    return (await this.startVerification(id));
  }

  // ---- remote login (browser engine ditayangkan ke pemilik akun) ----

  private async closeLiveSession(id: string): Promise<void> {
    const live = this.live.get(id);
    if (!live) return;
    this.live.delete(id);
    await live.context.close().catch(() => {});
    await live.route?.close().catch(() => {});
  }

  /**
   * Buka konteks browser khusus login jarak jauh pada profil akun otak
   * agent: viewport 960×600, headless, rute jaringan akun dihormati.
   * Sesi brain live dan browser slot akun yang sama ditutup dulu agar
   * profil tidak terkunci dua proses. Pemanggil wajib memanggil close()
   * pada handle yang dikembalikan.
   */
  async openRemoteLoginContext(id: string, userId: string): Promise<{
    context: BrowserContext;
    page: Page;
    close: () => Promise<void>;
  }> {
    const row = (await this.ownedRow(id, userId));
    if (existsSync((await join(row.profile_dir, MANUAL_PROFILE_MARKER)))) {
      throw new MuseBrainError('unknown', 'Login jarak jauh hanya untuk akun mode otak agent. Slot manual memakai browser lokal pemilik engine.');
    }
    if (this.remoteLoginOpen.has(id)) {
      throw new MuseBrainError('busy', 'Sesi login jarak jauh untuk akun ini sedang berjalan.');
    }
    this.connectAbort.get(id)?.abort();
    this.connectAbort.delete(id);
    await this.manualBrowser.close(id).catch(() => {});
    await this.closeLiveSession(id);
    mkdirSync(row.profile_dir, { recursive: true });

    let chromium: typeof import('playwright-core').chromium;
    try {
      chromium = (await import('playwright-core')).chromium;
    } catch {
      throw new MuseBrainError('unknown', 'playwright-core tidak tersedia di engine');
    }
    const executablePath = this.opts.chromiumPath ?? findChromiumPath(this.env);
    const route = await this.prepareNetwork(row, this.baseUrl());
    let context: BrowserContext;
    try {
      context = await chromium.launchPersistentContext(row.profile_dir, {
        headless: true,
        ...(executablePath ? { executablePath } : {}),
        ...(route?.proxyOption ? { proxy: route.proxyOption } : {}),
        viewport: { width: 960, height: 600 },
        acceptDownloads: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage', ...(route?.proxied ? (await proxiedBrowserArgs(route.proxyOption?.server)) : [])],
      });
    } catch (err) {
      await route?.close();
      throw new MuseBrainError(
        'unknown',
        `Chromium gagal diluncurkan (${String(err).slice(0, 200)}). Set ASTAMESH_CHROMIUM_PATH bila perlu.`,
      );
    }
    this.remoteLoginOpen.add(id);
    (await this.setStatus(id, 'connecting'));
    let closed = false;
    const close = async (): Promise<void> => {
      if (closed) return;
      closed = true;
      this.remoteLoginOpen.delete(id);
      await context.close().catch(() => {});
      await route?.close().catch(() => {});
    };
    try {
      const page = context.pages()[0] ?? (await context.newPage());
      await this.gotoMuse(page);
      return { context, page, close };
    } catch (err) {
      await close();
      throw err;
    }
  }

  /** Selesaikan login jarak jauh: sesi hidup di profil engine. */
  async completeRemoteLogin(id: string, userId: string): Promise<MuseAccountInfo> {
    (await this.setSessionMode(id, 'profile'));
    return (await this.startVerification(id, userId));
  }

  /**
   * Simpan cadangan cookie sesi (terenkripsi) dari konteks login jarak
   * jauh sebelum konteks ditutup: cookie sesi hilang saat browser
   * restart, cadangan ini dipulihkan launch() pada verifikasi.
   */
  async backupSessionCookies(id: string, raw: Array<Record<string, unknown>>): Promise<void> {
    const filtered = filterMuseCookies(
      raw.map((c) => ({
        name: String(c.name ?? ''),
        value: String(c.value ?? ''),
        domain: String(c.domain ?? '').replace(/^\./, ''),
        path: typeof c.path === 'string' ? c.path : '/',
        secure: Boolean(c.secure),
        httpOnly: Boolean(c.httpOnly),
        ...(typeof c.expires === 'number' && c.expires > 0 ? { expires: Math.floor(c.expires) } : {}),
        ...(normalizeSameSite(c.sameSite as string | undefined) ? { sameSite: normalizeSameSite(c.sameSite as string | undefined) } : {}),
      })),
      this.baseUrl(),
    );
    if (hasHatchSession(filtered)) {
      (await this.writeCookieSecret(id, JSON.stringify(filtered)));
    }
  }

  async markRemoteLoginCancelled(id: string): Promise<void> {
    const info = (await this.getAccount(id));
    if (info?.status === 'connecting') {
      (await this.setStatus(id, 'disconnected', 'Login Muse dibatalkan sebelum selesai.'));
    }
  }

  async markRemoteLoginTimeout(id: string): Promise<void> {
    const info = (await this.getAccount(id));
    if (info?.status === 'connecting') {
      (await this.setStatus(id, 'disconnected', 'Login belum selesai dalam 10 menit. Coba hubungkan lagi.'));
    }
  }

  async markRemoteLoginError(id: string, message: string): Promise<void> {
    const info = (await this.getAccount(id));
    if (info?.status === 'connecting') {
      (await this.setStatus(id, 'error', message.slice(0, 300)));
    }
  }

  // ---- verification ----

  private async probeSession(session: LiveSession): Promise<'ok' | 'expired' | 'unknown'> {
    const { page } = session;
    try {
      // Fetch di dalam halaman wajib berbatas waktu: koneksi proxy yang
      // macet membuat evaluate menggantung selamanya dan verifikasi
      // tidak pernah selesai (status "connecting" abadi).
      const status = await page.evaluate(async (url: string) => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 8000);
        try {
          const r = await fetch(url, { credentials: 'include', signal: ctrl.signal });
          return r.status;
        } finally {
          clearTimeout(timer);
        }
      }, `${this.baseUrl()}/api/session`);
      if (status === 200) return 'ok';
      if (status === 401 || status === 403) return 'expired';
    } catch {
      // fall through to DOM probe
    }
    const composer = await this.findFirst(page, DEFAULT_MUSE_SELECTORS.composer, 2500);
    if (composer) return 'ok';
    const bodyText = await page
      .evaluate(() => document.body?.innerText?.slice(0, 2000) ?? '')
      .catch(() => '');
    if (/log in|sign in|masuk untuk|login/i.test(bodyText)) return 'expired';
    return 'unknown';
  }

  /**
   * Mulai verifikasi browser di latar belakang dan balas segera.
   * Request HTTP tidak boleh menahan koneksi selama verifikasi
   * (150 dtk): Cloudflare memutus di ~100 dtk (524) padahal sesi
   * sudah tersimpan. Status akun 'verifying' selama berjalan;
   * UI memantau lewat polling daftar akun. Idempoten: panggilan
   * kedua saat verifikasi berjalan tidak menggandakan pekerjaan.
   */
  async startVerification(id: string, userId?: string): Promise<MuseAccountInfo> {
    (await this.ownedRow(id, userId));
    (await this.setStatus(id, 'verifying'));
    if (!this.verifying.has(id)) {
      this.verifying.add(id);
      void this.runVerification(id)
        .catch(() => {})
        .finally(() => this.verifying.delete(id));
    }
    return (await this.getAccount(id, userId))!;
  }

  /**
   * Verifikasi latar: percobaan penuh (batas verifyDeadlineMs) yang
   * diulang sekali bila gagal/timeout — di VPS berbeban satu
   * percobaan bisa timeout padahal sesi hidup. Status akhir yang
   * tidak diulang: connected, expired, quota_exhausted.
   */
  private async runVerification(id: string): Promise<void> {
    const attempts = this.opts.verifyAttempts ?? 2;
    // Pagar terakhir: satu percobaan tidak boleh menahan status
    // 'verifying' selamanya, apa pun yang macet di dalam verify().
    const attemptCapMs = (this.opts.verifyDeadlineMs ?? 150_000) + 30_000;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (this.closed) return;
      const result = await Promise.race([
        this.verify(id).catch(() => null),
        new Promise<null>((r) => setTimeout(() => r(null), attemptCapMs)),
      ]);
      if (result?.status === 'connected') {
        await this.refreshQuota(id).catch(() => null);
        return;
      }
      if (result && (result.status === 'expired' || result.status === 'quota_exhausted')) return;
      if (!result) {
        await this.setStatus(
          id,
          'error',
          'Verifikasi melewati batas waktu (server sibuk atau jaringan lambat). Sesi sudah tersimpan — klik "Verifikasi ulang" untuk mencoba lagi tanpa login ulang.',
        ).catch(() => {});
      }
      if (attempt < attempts) {
        (await this.setStatus(id, 'verifying'));
        await new Promise((r) => setTimeout(r, this.opts.verifyRetryDelayMs ?? 10_000));
      }
    }
  }

  /** Verify session + a real test reply. Updates and returns account status. */
  async verify(id: string, userId?: string): Promise<MuseAccountInfo> {
    (await this.ownedRow(id, userId));
    return (await this.queue.run(id, async () => {
          // Holder agar TS tidak menyempitkan ke null (penugasan di closure async).
          const releaseBox: { current: (() => Promise<void>) | null } = { current: null };
          const sessionBox: { current: LiveSession | null } = { current: null };
          // Batas waktu total verifikasi: tanpa ini satu langkah browser
          // yang macet membuat status "connecting" dan request impor sesi
          // menggantung selamanya. Saat batas tercapai, sesi ditutup agar
          // pekerjaan yang tertinggal ikut berhenti, lalu status error
          // dilaporkan apa adanya.
          let timedOut = false;
          const setStatusLive = async (status: MuseAccountStatus, error?: string) => {
            if (!timedOut) (await this.setStatus(id, status, error));
          };
          const work = (async (): Promise<MuseAccountInfo> => {
            try {
              const acquired = await this.acquireSession(id);
              releaseBox.current = acquired.release;
              const session = acquired.session;
              sessionBox.current = session;
              const cookies = await session.context.cookies().catch(() => []);
              if (!hasHatchSession(cookies)) {
                (await setStatusLive('expired', museErrorMessage('session_expired')));
                return (await this.getAccount(id))!;
              }
              const probe = await this.probeSession(session);
              if (probe === 'expired') {
                (await setStatusLive('expired', museErrorMessage('session_expired')));
                return (await this.getAccount(id))!;
              }
              const reply = await this.doSend(id, 'Balas persis: OK', {
                threadMode: 'side',
                timeoutMs: 75_000,
              }, session);
              if (!/\bOK\b/.test(reply.text)) {
                (await setStatusLive('error', 'Pesan tes tidak dijawab sesuai harapan.'));
                return (await this.getAccount(id))!;
              }
              await this.backupCookies(id, session);
              // Identitas sesi dicatat agar login berikutnya bisa
              // menolak penimpaan akun lain. Beda identitas terbukti
              // (id/email sebanding) = sesi ini akun lain: tandai
              // error jujur, jangan klaim connected.
              const identityResult = await this.captureIdentity(id).catch(() => 'none' as const);
              if (identityResult === 'mismatch') {
                (await setStatusLive('error', museOtpErrorMessage('identity_mismatch')));
                return (await this.getAccount(id))!;
              }
              (await setStatusLive('connected'));
              return (await this.getAccount(id))!;
            } catch (err) {
              if (sessionBox.current && !timedOut) await this.captureDebug(sessionBox.current.page, id, 'verify-failed');
              const code = err instanceof MuseBrainError ? err.code : classifyMuseError({ message: String(err) });
              const status: MuseAccountStatus =
                code === 'session_expired' ? 'expired' : code === 'quota_exhausted' ? 'quota_exhausted' : 'error';
              (await setStatusLive(status, err instanceof Error ? err.message : String(err)));
              return (await this.getAccount(id))!;
            } finally {
              await releaseBox.current?.().catch(() => {});
            }
          })();
          const deadline = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), this.opts.verifyDeadlineMs ?? 150_000));
          const winner = await Promise.race([work, deadline]);
          if (winner !== 'timeout') return winner;
          timedOut = true;
          if (sessionBox.current) await this.captureDebug(sessionBox.current.page, id, 'verify-timeout').catch(() => {});
          (await this.setStatus(id, 'error', 'Verifikasi melewati batas waktu (server sibuk atau jaringan lambat). Sesi sudah tersimpan — klik "Verifikasi ulang" untuk mencoba lagi tanpa login ulang.'));
          // Penutupan sesi dibatasi waktu: di server berbeban context.close
          // bisa menggantung dan menahan percobaan verifikasi berikutnya.
          const bounded = async (p: Promise<void> | undefined) => {
            if (!p) return;
            await Promise.race([p.catch(() => {}), new Promise<void>((r) => setTimeout(r, 5000))]);
          };
          await bounded(releaseBox.current?.());
          await bounded(this.closeLiveSession(id));
          // Mode cookie: tutup paksa entri pool agar pekerjaan verify
          // yang macet ikut berhenti (release hanya menjadwalkan idle).
          await bounded(this.closeWarmEntry(id));
          return (await this.getAccount(id))!;
        }));
  }

  /** Lightweight pre-run check: session cookie still present? */
  async quickCheck(id: string): Promise<MuseAccountInfo> {
    const info = (await this.getAccount(id));
    if (!info) throw new MuseBrainError('account_missing', museErrorMessage('account_missing'));
    if (info.status === 'quota_exhausted') return info;
    // Akun yang sedang diverifikasi tidak dipakai agent sampai
    // verifikasi membuktikan sesi + balasan tes (status connected).
    if (info.status === 'verifying') {
      throw new MuseBrainError('busy', 'Akun Muse sedang diverifikasi. Tunggu sampai statusnya terhubung, lalu coba lagi.');
    }
    // Mode cookie: cukup periksa vault — tidak perlu membuka browser
    // hanya untuk cek awal; kirim efemeral yang membuktikan sesi hidup.
    if (info.sessionMode === 'cookie') {
      if (!hasHatchSession((await this.vaultSessionCookies(id)))) {
        (await this.setStatus(id, 'expired', museErrorMessage('session_expired')));
        return (await this.getAccount(id))!;
      }
      if (info.status === 'expired' || info.status === 'error') {
        (await this.setStatus(id, 'connected'));
        return (await this.getAccount(id))!;
      }
      return info;
    }
    try {
      const session = await this.launch(id);
      const cookies = await session.context.cookies().catch(() => []);
      if (!hasHatchSession(cookies)) {
        (await this.setStatus(id, 'expired', museErrorMessage('session_expired')));
        return (await this.getAccount(id))!;
      }
      if (info.status === 'expired' || info.status === 'error') {
        // Cookie came back (e.g. restored backup): let the run prove it.
        (await this.setStatus(id, 'connected'));
        return (await this.getAccount(id))!;
      }
      return info;
    } catch (err) {
      if (err instanceof MuseBrainError) throw err;
      throw new MuseBrainError('unknown', String(err).slice(0, 300));
    }
  }

  // ---- sending ----

  async send(id: string, prompt: string, opts: MuseSendOptions = {}): Promise<MuseSendResult> {
    try {
      const reply = await this.queue.run(id, async () => (await this.doSend(id, prompt, opts)));
      (await this.recordUsage(id, Math.ceil(prompt.length / 4), Math.ceil(reply.text.length / 4)));
      return reply;
    } catch (err) {
      (await this.recordUsage(id, Math.ceil(prompt.length / 4), 0));
      throw err;
    }
  }

  /** Daily usage aggregate (estimates: chars/4). Recorded for every run,
   * success or failure. Muse provides no verified remaining-quota API,
   * so "sisa" is never invented — only this measured usage is shown. */
  private async recordUsage(id: string, tokensIn: number, tokensOut: number): Promise<void> {
    if (this.closed) return;
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
    try {
      (await this.db.run(`INSERT INTO muse_usage_daily (account_id, date, tokens_in_est, tokens_out_est, messages, last_active_at)
         VALUES (?, ?, ?, ?, 1, ?)
         ON CONFLICT(account_id, date) DO UPDATE SET
           tokens_in_est = muse_usage_daily.tokens_in_est + excluded.tokens_in_est,
           tokens_out_est = muse_usage_daily.tokens_out_est + excluded.tokens_out_est,
           messages = muse_usage_daily.messages + 1,
           last_active_at = excluded.last_active_at`, [id, date, tokensIn, tokensOut, nowIso()]));
    } catch {
      this.log(`[muse] pencatatan usage akun ${id} gagal`);
    }
  }

  async usageSummary(id: string, userId: string): Promise<{
      today: { tokensIn: number; tokensOut: number; messages: number };
      last7Days: { tokensIn: number; tokensOut: number; messages: number };
      total: { tokensIn: number; tokensOut: number; messages: number };
      lastActiveAt: string | null;
    }> {
    (await this.ownedRow(id, userId));
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
    const weekAgo = new Date(Date.now() - 6 * 24 * 3600_000);
    const weekStart = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(weekAgo);
    const sum = async (from: string | null) => {
      const row = (await this.db.get(`SELECT COALESCE(SUM(tokens_in_est),0) AS ti, COALESCE(SUM(tokens_out_est),0) AS to_, COALESCE(SUM(messages),0) AS m
         FROM muse_usage_daily WHERE account_id = ? ${from ? 'AND date >= ?' : ''}`, [...(from ? [id, from] : [id])])) as { ti: number; to_: number; m: number };
      return { tokensIn: row.ti, tokensOut: row.to_, messages: row.m };
    };
    const last = (await this.db.get('SELECT MAX(last_active_at) AS la FROM muse_usage_daily WHERE account_id = ?', [id])) as { la: string | null };
    return {
      today: (await sum(today)),
      last7Days: (await sum(weekStart)),
      total: (await sum(null)),
      lastActiveAt: last.la,
    };
  }

  /** Best-effort failure capture (screenshot + page text) for diagnosis. Never throws. */
  /** Error navigasi terakhir per halaman, untuk diagnosis jujur. */
  private navErrors = new WeakMap<object, string>();

  /** Navigasi ke Muse; error dicatat, tidak ditelan diam-diam. */
  private async gotoMuse(page: Page): Promise<void> {
    try {
      await page.goto(`${this.baseUrl()}/`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      this.navErrors.delete(page);
    } catch (err) {
      const text = String(err);
      const net = text.match(/net::[A-Z_]+/)?.[0];
      this.navErrors.set(page, net ?? text.split('\n')[0].slice(0, 200));
    }
  }

  private async captureDebug(page: Page, id: string, tag: string): Promise<void> {
    // Semua langkah capture dibatasi waktu: evaluate/screenshot pada
    // halaman macet tidak boleh menahan jalur timeout verifikasi.
    const bounded = async <T>(p: Promise<T>, fallback: T): Promise<T> =>
      Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), 5000))]);
    try {
      const dir = (await join(this.opts.profileRoot, '..', 'muse-debug'));
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const stamp = `${id}-${tag}-${Date.now()}`;
      const sessionStatus = await bounded(
        page.evaluate(async (url: string) => {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 4000);
          try {
            const r = await fetch(url, { credentials: 'include', signal: ctrl.signal });
            return r.status;
          } finally {
            clearTimeout(timer);
          }
        }, `${this.baseUrl()}/api/session`),
        -1,
      );
      const bodyText = await bounded(
        page.evaluate(() => document.body?.innerText?.slice(0, 3000) ?? ''),
        '',
      );
      const meta = {
        at: new Date().toISOString(),
        tag,
        url: page.url(),
        title: await bounded(page.title(), ''),
        sessionStatus,
        navError: this.navErrors.get(page) ?? null,
        bodyText,
      };
      writeFileSync((await join(dir, `${stamp}.json`)), JSON.stringify(meta, null, 2), { mode: 0o600 });
      await bounded(page.screenshot({ path: (await join(dir, `${stamp}.png`)) }), undefined);
      this.opts.log?.(`muse-debug capture ${stamp} session=${sessionStatus} url=${meta.url}`);
    } catch {
      // diagnosis must never break the flow it observes
    }
  }

  private async findFirst(page: Page, selectors: string[], timeoutMs: number) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      for (const sel of selectors) {
        const loc = page.locator(sel).first();
        if ((await loc.count().catch(() => 0)) > 0 && (await loc.isVisible().catch(() => false))) {
          return loc;
        }
      }
      if (Date.now() >= deadline) return null;
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  /**
   * Klik elemen pertama yang cocok+terlihat dalam SATU evaluate.
   * findFirst+click Playwright memakan banyak roundtrip CDP yang di
   * host sibuk masing-masing ratusan ms; evaluate tunggal jauh lebih
   * cepat dan cukup untuk tombol SPA biasa.
   */
  private async clickFirstByEvaluate(page: Page, selectors: string[]): Promise<boolean> {
    return page
      .evaluate((sels: string[]) => {
        for (const sel of sels) {
          const el = document.querySelector(sel) as HTMLElement | null;
          if (!el) continue;
          if (el.offsetParent === null && el.getClientRects().length === 0) continue;
          if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') continue;
          el.click();
          return true;
        }
        return false;
      }, selectors)
      .catch(() => false);
  }

  private async readBubble(
    page: Page,
    selectors: MuseSelectors,
  ): Promise<{ text: string; count: number; streaming: boolean; media: MuseMediaItem[]; codeBlocks: MuseCodeBlock[]; cards: string[] }> {
    // Renderer yang macet membuat evaluate menggantung; batasi 5 detik
    // agar loop polling tetap berjalan dan batas waktu kirim tercapai.
    const evaluated = page
      .evaluate(
        ({ bubble, streaming }) => {
          let text = '';
          let count = 0;
          const media: { url: string; kind: string; fromElement: boolean; name?: string; title?: string }[] = [];
          const codeBlocks: { lang: string; text: string; truncated: boolean }[] = [];
          const cards: string[] = [];
          for (const sel of bubble) {
            const els = document.querySelectorAll(sel);
            if (els.length > 0) {
              count = els.length;
              const last = els[els.length - 1] as HTMLElement;
              text = last.innerText ?? '';
              // Media hasil generate Muse hidup sebagai elemen di dalam
              // gelembung balasan (img/video/audio) atau tautan unduhan.
              last.querySelectorAll('img, video, audio, source').forEach((el) => {
                const tag = el.tagName;
                const src = (el as HTMLMediaElement).currentSrc || (el as HTMLImageElement).src || el.getAttribute('src') || '';
                if (!src) return;
                if (tag === 'IMG') {
                  const img = el as HTMLImageElement;
                  // Lewati spacer/tracking 1-2px yang termuat; gambar
                  // rusak (naturalWidth 0) tetap dicoba diunduh agar
                  // kegagalannya dilaporkan, bukan hilang diam-diam.
                  if (img.complete && img.naturalWidth >= 1 && img.naturalWidth <= 2 && img.naturalHeight <= 2) return;
                }
                media.push({
                  url: src,
                  kind: tag === 'IMG' ? 'image' : tag === 'VIDEO' ? 'video' : tag === 'AUDIO' ? 'audio' : 'file',
                  fromElement: true,
                });
              });
              last.querySelectorAll('a[download], a[href*="download"]').forEach((a) => {
                const href = (a as HTMLAnchorElement).href;
                if (href) media.push({ url: href, kind: 'file', fromElement: false, name: a.getAttribute('download') ?? undefined, title: (a.textContent ?? '').trim().slice(0, 80) || undefined });
              });
              // Tautan artefak/berkas Muse (kartu Space/artefak hasil
              // generate): se-origin dengan halaman Muse, atau berujung
              // ekstensi berkas aman. Tautan sumber eksternal biasa
              // tidak dikumpulkan.
              last.querySelectorAll('a[href]').forEach((a) => {
                const anchor = a as HTMLAnchorElement;
                const href = anchor.href;
                if (!href || media.some((m) => m.url === href)) return;
                let u: URL;
                try { u = new URL(href); } catch { return; }
                const path = u.pathname.toLowerCase();
                const fileExt = /\.(html?|md|txt|json|csv|xml|js|mjs|ts|css|py|pdf|zip|png|jpe?g|webp|gif|svg|mp3|wav|ogg|mp4|webm)$/.test(path);
                const artifactPath = /(artifact|space|file|export|attachment)/.test(path);
                const sameOrigin = u.origin === location.origin;
                if (!fileExt && !(sameOrigin && artifactPath)) return;
                media.push({ url: href, kind: 'file', fromElement: false, name: anchor.getAttribute('download') ?? undefined, title: (anchor.textContent ?? '').trim().slice(0, 80) || undefined });
              });
              // Blok kode besar (cadangan: Muse menulis berkas sebagai
              // blok kode di teks balasan).
              last.querySelectorAll('pre').forEach((pre) => {
                if (codeBlocks.length >= 2) return;
                const codeEl = pre.querySelector('code');
                const raw = (codeEl?.textContent ?? pre.textContent ?? '');
                if (raw.trim().length < 200) return;
                const cls = `${codeEl?.className ?? ''} ${pre.className ?? ''}`;
                const langMatch = /language-([\w-]+)/.exec(cls);
                codeBlocks.push({
                  lang: (langMatch?.[1] ?? '').toLowerCase(),
                  text: raw.slice(0, 100_000),
                  truncated: raw.length > 100_000,
                });
              });
              // Kartu artefak Muse (chip berkas hasil generate, mis.
              // "menu-sederhana.html HTML"): bukan tautan — diklik
              // untuk membuka penampil artefak saat tangkap berkas.
              // Elemen kartu bisa div/span polos: ambil elemen
              // terkecil yang memuat nama berkas (kliknya merambat
              // ke handler kartu).
              {
                const fileRe = /([\w][\w.-]*\.(?:html?|md|txt|json|csv|xml|js|mjs|ts|css|py|pdf|zip))\b/i;
                const byName = new Map<string, number>();
                last.querySelectorAll('*').forEach((el) => {
                  const t = (el.textContent ?? '').trim();
                  if (!t || t.length > 160) return;
                  // Kartu artefak: teks pendek (nama berkas + label
                  // jenis), bukan kalimat yang menyebut nama berkas.
                  if (t.split(/\s+/).length > 6) return;
                  const m = fileRe.exec(t);
                  if (!m) return;
                  const name = m[1];
                  const prev = byName.get(name);
                  if (prev === undefined || t.length < prev) byName.set(name, t.length);
                });
                for (const name of byName.keys()) cards.push(name);
              }
              break;
            }
          }
          let isStreaming = false;
          for (const sel of streaming) {
            const el = document.querySelector(sel);
            if (el && (el as HTMLElement).offsetParent !== null) {
              isStreaming = true;
              break;
            }
          }
          return { text, count, streaming: isStreaming, media, codeBlocks, cards };
        },
        { bubble: selectors.bubble, streaming: selectors.streaming },
      )
      .catch(() => ({ text: '', count: 0, streaming: false, media: [] as MuseMediaItem[], codeBlocks: [] as MuseCodeBlock[], cards: [] as string[] }));
    return Promise.race([
      evaluated as Promise<{ text: string; count: number; streaming: boolean; media: MuseMediaItem[]; codeBlocks: MuseCodeBlock[]; cards: string[] }>,
      new Promise<{ text: string; count: number; streaming: boolean; media: MuseMediaItem[]; codeBlocks: MuseCodeBlock[]; cards: string[] }>((resolve) =>
        setTimeout(() => resolve({ text: '', count: 0, streaming: false, media: [], codeBlocks: [], cards: [] }), 2500),
      ),
    ]);
  }

  /**
   * Unduh media baru dari gelembung balasan terakhir melalui konteks
   * request terautentikasi yang sama (cookie sesi akun ikut). Setiap
   * berkas divalidasi: gerbang URL, status 200, content-type
   * gambar/video/audio, ukuran ≤25MB. Kegagalan dicatat per berkas
   * agar pemanggil bisa melaporkannya jujur — tidak diam-diam hilang.
   */
  /**
   * Unduh satu berkas media: fetch in-page lebih dulu (kredensial
   * sesi + menangani blob: URL yang hanya hidup di halaman), lalu
   * request context Playwright sebagai cadangan. Mengembalikan
   * mimeType + data; melempar Error dengan alasan singkat bila gagal.
   */
  private async downloadMuseMedia(session: LiveSession, item: MuseMediaItem): Promise<{ mimeType: string; data: Buffer; fileName?: string }> {
    if (item.url.startsWith('data:')) {
      const m = /^data:([^;,]+)(;base64)?,([\s\S]*)$/.exec(item.url);
      if (!m) throw new Error('data URL tidak valid');
      const data = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'utf8');
      return { mimeType: m[1].toLowerCase(), data };
    }
    const inPage = await session.page.evaluate(async (url: string) => {
      try {
        const res = await fetch(url, { credentials: 'include' });
        if (!res.ok) return { ok: false as const, error: `HTTP ${res.status}` };
        const buf = new Uint8Array(await res.arrayBuffer());
        let bin = '';
        const CHUNK = 0x8000;
        for (let i = 0; i < buf.length; i += CHUNK) {
          bin += String.fromCharCode(...buf.subarray(i, i + CHUNK));
        }
        return {
          ok: true as const,
          mimeType: (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase(),
          disposition: res.headers.get('content-disposition') ?? '',
          base64: btoa(bin),
          finalUrl: res.url,
        };
      } catch (err) {
        return { ok: false as const, error: String(err).slice(0, 160) };
      }
    }, item.url).catch((err) => ({ ok: false as const, error: String(err).slice(0, 160) }));
    if (inPage.ok) {
      if (!isAllowedMuseMediaUrl(inPage.finalUrl || item.url, this.baseUrl(), item.fromElement)) {
        throw new Error(`redirect media ke luar gerbang (${museMediaHost(inPage.finalUrl)})`);
      }
      return { mimeType: inPage.mimeType, data: Buffer.from(inPage.base64, 'base64'), fileName: dispositionFileName(inPage.disposition) };
    }
    if (item.url.startsWith('blob:')) throw new Error(`unduh in-page gagal: ${inPage.error}`);
    const res = await session.context.request.get(item.url, { timeout: 30_000, maxRedirects: 3 });
    if (!isAllowedMuseMediaUrl(res.url(), this.baseUrl(), item.fromElement)) {
      throw new Error(`redirect media ke luar gerbang (${museMediaHost(res.url())})`);
    }
    if (!res.ok()) throw new Error(`HTTP ${res.status()}`);
    const mimeType = (res.headers()['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    const len = Number(res.headers()['content-length'] ?? 0);
    if (len > MUSE_MEDIA_MAX_BYTES) throw new Error('berkas melebihi 25MB');
    return { mimeType, data: await res.body(), fileName: dispositionFileName(res.headers()['content-disposition'] ?? '') };
  }

  private async captureReplyMedia(
    session: LiveSession,
    selectors: MuseSelectors,
    beforeMedia: MuseMediaItem[],
    timing?: MuseRunTiming,
    beforeCodeBlocks: MuseCodeBlock[] = [],
  ): Promise<{ media: MuseDownloadedMedia[]; mediaFailed: { kind: string; reason: string }[]; finalText: string }> {
    const { page } = session;
    // Media/berkas bisa muncul sesaat setelah teks settle (gambar atau
    // kartu artefak selesai dirender belakangan): polling singkat
    // sampai daftarnya stabil.
    const sigOf = (s: { media: MuseMediaItem[]; codeBlocks: MuseCodeBlock[]; cards: string[] }) =>
      `${s.media.map((m) => m.url).join('|')}#${s.codeBlocks.map((b) => `${b.lang}:${b.text.length}`).join('|')}#${s.cards.join('|')}`;
    let snap = await this.readBubble(page, selectors);
    let sig = sigOf(snap);
    const deadline = Date.now() + 8000;
    let stable = 0;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 500));
      const next = await this.readBubble(page, selectors);
      const nextSig = sigOf(next);
      snap = next;
      if (nextSig === sig) {
        stable++;
        if (stable >= 2) break;
      } else {
        stable = 0;
        sig = nextSig;
      }
      if (sig === '##' && stable >= 1) break;
    }
    const fresh = newMuseMedia(beforeMedia, snap.media).slice(0, MUSE_MEDIA_MAX_ITEMS);
    const media: MuseDownloadedMedia[] = [];
    const mediaFailed: { kind: string; reason: string }[] = [];
    let fileCaptured = false;
    for (let i = 0; i < fresh.length; i++) {
      const item = fresh[i];
      try {
        if (!isAllowedMuseMediaUrl(item.url, this.baseUrl(), item.fromElement)) {
          mediaFailed.push({ kind: item.kind, reason: `URL media di luar gerbang keamanan (${museMediaHost(item.url)})` });
          continue;
        }
        const { mimeType, data, fileName } = await this.downloadMuseMedia(session, item);
        if (data.length > MUSE_MEDIA_MAX_BYTES) throw new Error('berkas melebihi 25MB');
        if (data.length === 0) throw new Error('berkas kosong');
        if (item.kind === 'file') {
          const name = museFileName(item, mimeType, i, fileName);
          const valid = validateSafeFile(name, mimeType);
          if (!valid.ok) throw new Error(valid.reason);
          if (valid.ext === 'html' && looksLikeMuseAppShell(data.toString('utf8', 0, 8192))) {
            throw new Error('tautan artefak membuka halaman aplikasi Muse, bukan berkas');
          }
          media.push({ name: safeFileBaseName(name, valid.ext), mimeType: valid.mimeType, data });
          fileCaptured = true;
        } else {
          if (!isMuseMediaMime(mimeType)) throw new Error(`content-type bukan media (${mimeType || 'kosong'})`);
          media.push({ name: museMediaFileName(item, mimeType, i), mimeType, data });
        }
      } catch (err) {
        mediaFailed.push({ kind: item.kind, reason: String(err instanceof Error ? err.message : err).slice(0, 160) });
      }
    }
    // Cadangan blok kode: Muse menulis berkas sebagai blok kode di
    // teks (tanpa tautan artefak). Hanya bila tidak ada berkas dari
    // tautan yang tertangkap, agar tidak dobel.
    if (!fileCaptured && media.length < MUSE_MEDIA_MAX_ITEMS) {
      const beforeTexts = new Set(beforeCodeBlocks.map((b) => b.text));
      const freshBlocks = snap.codeBlocks.filter((b) => !beforeTexts.has(b.text));
      for (let i = 0; i < freshBlocks.length && media.length < MUSE_MEDIA_MAX_ITEMS; i++) {
        const file = museCodeBlockFile(freshBlocks[i], i);
        if (!file) continue;
        const valid = validateSafeFile(file.name, file.mimeType);
        if (!valid.ok) continue;
        media.push(file);
        fileCaptured = true;
      }
    }
    // Kartu artefak Muse: klik kartu membuka penampil artefak;
    // berkas diambil dari tombol unduh penampil atau dokumen
    // pratinjau iframe-nya. Hanya bila belum ada berkas tertangkap.
    if (!fileCaptured && snap.cards.length > 0 && media.length < MUSE_MEDIA_MAX_ITEMS) {
      for (const filename of snap.cards.slice(0, 2)) {
        try {
          const got = await this.captureArtifactCard(session, selectors, filename);
          const valid = validateSafeFile(got.name, got.mimeType);
          if (!valid.ok) throw new Error(valid.reason);
          if (valid.ext === 'html' && looksLikeMuseAppShell(got.data.toString('utf8', 0, 8192))) {
            throw new Error('penampil artefak membuka halaman aplikasi Muse, bukan berkas');
          }
          media.push({ name: safeFileBaseName(got.name, valid.ext), mimeType: valid.mimeType, data: got.data });
          fileCaptured = true;
          break;
        } catch (err) {
          mediaFailed.push({ kind: 'file', reason: `kartu artefak ${filename}: ${String(err instanceof Error ? err.message : err).slice(0, 140)}` });
          await this.dumpArtifactDebug(session, selectors, filename).catch(() => {});
        }
      }
    }
    // Diagnosis: teks balasan menyebut nama berkas tetapi tidak ada
    // berkas tertangkap — simpan HTML gelembung agar struktur kartu
    // artefak Muse bisa diperiksa dari muse-debug.
    if (!fileCaptured) {
      const named = /([\w][\w.-]*\.(?:html?|md|txt|json|csv|xml|js|mjs|ts|css|py|pdf|zip))\b/i.exec(snap.text);
      if (named) await this.dumpArtifactDebug(session, selectors, named[1]).catch(() => {});
    }
    timing?.mark('mediaCapture');
    return { media, mediaFailed, finalText: snap.text };
  }

  /** Klik kartu artefak Muse lalu ambil berkasnya dari penampil. */
  private async captureArtifactCard(
    session: LiveSession,
    selectors: MuseSelectors,
    filename: string,
  ): Promise<{ name: string; mimeType: string; data: Buffer }> {
    const { page } = session;
    const clicked = await page
      .evaluate((args: { bubble: string[]; filename: string }) => {
        const findIn = (root: Element | Document): HTMLElement | null => {
          let best: HTMLElement | null = null;
          root.querySelectorAll('*').forEach((el) => {
            const t = (el.textContent ?? '').trim();
            if (!t.includes(args.filename) || t.length > 160) return;
            const current = best as HTMLElement | null;
            if (!current || t.length < (current.textContent ?? '').trim().length) best = el as HTMLElement;
          });
          return best as HTMLElement | null;
        };
        let last: Element | null = null;
        for (const sel of args.bubble) {
          const els = document.querySelectorAll(sel);
          if (els.length > 0) { last = els[els.length - 1]; break; }
        }
        const target = (last ? findIn(last) : null) ?? findIn(document);
        if (!target) return false;
        target.click();
        return true;
      }, { bubble: selectors.bubble, filename })
      .catch(() => false);
    if (!clicked) throw new Error('kartu artefak tidak ditemukan untuk diklik');

    // Tunggu penampil artefak: tombol unduh, tautan unduhan, atau
    // iframe pratinjau dokumen artefak.
    const deadline = Date.now() + 8000;
    let viewer: { downloadHref: string; iframeSrc: string; hasDownloadButton: boolean } = { downloadHref: '', iframeSrc: '', hasDownloadButton: false };
    while (Date.now() < deadline) {
      viewer = await page
        .evaluate(() => {
          let downloadHref = '';
          let iframeSrc = '';
          let hasDownloadButton = false;
          document.querySelectorAll('a[download], a[href*="download"]').forEach((a) => {
            const href = (a as HTMLAnchorElement).href;
            if (href && !downloadHref) downloadHref = href;
          });
          document.querySelectorAll('iframe[src]').forEach((f) => {
            const src = (f as HTMLIFrameElement).src;
            if (src && !iframeSrc) iframeSrc = src;
          });
          document.querySelectorAll('button, [role="button"], a').forEach((el) => {
            const label = `${el.getAttribute('aria-label') ?? ''} ${el.textContent ?? ''}`.toLowerCase();
            if (/\b(download|unduh)\b/.test(label)) hasDownloadButton = true;
          });
          return { downloadHref, iframeSrc, hasDownloadButton };
        })
        .catch(() => viewer);
      if (viewer.downloadHref || viewer.iframeSrc || viewer.hasDownloadButton) break;
      await new Promise((r) => setTimeout(r, 500));
    }

    if (viewer.hasDownloadButton) {
      const downloadPromise = page.waitForEvent('download', { timeout: 15_000 }).catch(() => null);
      await page
        .evaluate(() => {
          let target: HTMLElement | null = null;
          document.querySelectorAll('button, [role="button"], a').forEach((el) => {
            const label = `${el.getAttribute('aria-label') ?? ''} ${el.textContent ?? ''}`.toLowerCase();
            const current = target as HTMLElement | null;
            if (!current && /\b(download|unduh)\b/.test(label)) target = el as HTMLElement;
          });
          const btn = target as HTMLElement | null;
          btn?.click();
        })
        .catch(() => {});
      const download = await downloadPromise;
      if (download) {
        const path = await download.path().catch(() => null);
        if (path) {
          const data = readFileSync(path);
          if (data.length > MUSE_MEDIA_MAX_BYTES) throw new Error('berkas melebihi 25MB');
          const suggested = download.suggestedFilename() || filename;
          const valid = validateSafeFile(suggested, '');
          return { name: suggested, mimeType: valid.ok ? valid.mimeType : '', data };
        }
      }
    }
    if (viewer.downloadHref) {
      const { mimeType, data, fileName } = await this.downloadMuseMedia(session, {
        url: viewer.downloadHref, kind: 'file', fromElement: false, name: filename,
      });
      return { name: fileName ?? filename, mimeType, data };
    }
    if (viewer.iframeSrc) {
      const { mimeType, data } = await this.downloadMuseMedia(session, {
        url: viewer.iframeSrc, kind: 'file', fromElement: false, name: filename,
      });
      return { name: filename, mimeType, data };
    }
    throw new Error('penampil artefak tidak menyediakan unduhan/pratinjau');
  }

  /** Simpan HTML gelembung balasan untuk diagnosis kartu artefak gagal. */
  private async dumpArtifactDebug(session: LiveSession, selectors: MuseSelectors, filename: string): Promise<void> {
    const html = await session.page
      .evaluate((bubble: string[]) => {
        for (const sel of bubble) {
          const els = document.querySelectorAll(sel);
          if (els.length > 0) return (els[els.length - 1] as HTMLElement).outerHTML.slice(0, 200_000);
        }
        return '';
      }, selectors.bubble)
      .catch(() => '');
    if (!html) return;
    const dir = join(this.opts.profileRoot, '..', 'muse-debug');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, `artifact-${Date.now()}-${filename.replace(/[^\w.-]+/g, '_')}.html`), html, { mode: 0o600 });
    this.opts.log?.(`muse-debug artifact dump untuk ${filename}`);
  }

  private async typeAndSend(
    page: Page,
    prompt: string,
    selectors: MuseSelectors,
    accountId = 'unknown',
    timing?: MuseRunTiming,
  ): Promise<void> {
    // Navigasi awal gagal (mis. proxy sesaat): coba muat ulang sekali
    // sebelum menyimpulkan apa pun tentang UI.
    if (this.navErrors.has(page) || page.url().startsWith('chrome-error:')) {
      await this.gotoMuse(page);
    }
    // Composer adalah sinyal kesiapan sebenarnya: halaman hangat dari
    // pool sudah punya composer — jangan bakar waktu menunggu
    // networkidle (SPA Muse bisa tidak pernah idle). Networkidle hanya
    // jalur cadangan bila composer belum muncul.
    let composer: Awaited<ReturnType<typeof this.findFirst>> = await this.findFirst(page, selectors.composer, 3000);
    if (!composer) {
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
    }
    timing?.mark('networkidle');
    // Aplikasi Muse kadang menampilkan batas error ("Something went
    // wrong / Try again") pada muatan pertama di konteks baru, dan di
    // server yang sibuk pemulihan satu kali sering belum cukup. Ulangi
    // sampai 3 putaran: klik Try again → tunggu composer → muat ulang.
    for (let round = 0; round < 3 && !composer; round++) {
      const bodyNow = await page.evaluate(() => document.body?.innerText ?? '').catch(() => '');
      if (!/something went wrong/i.test(bodyNow)) break;
      const retry = page.getByRole('button', { name: /try again/i }).first();
      if (await retry.count().catch(() => 0)) await retry.click({ timeout: 5000 }).catch(() => {});
      composer = await this.findFirst(page, selectors.composer, 10_000);
      if (composer) break;
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {});
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
      composer = await this.findFirst(page, selectors.composer, 8_000);
    }
    if (!composer) composer = await this.findFirst(page, selectors.composer, 12_000);
    if (!composer) {
      // Root may land on a home view without a composer: open a new chat first.
      const newChat = await this.findFirst(page, selectors.newChat, 2_500);
      if (newChat) {
        await newChat.click({ timeout: 5000 }).catch(() => {});
        composer = await this.findFirst(page, selectors.composer, 15_000);
      }
    }
    if (!composer) {
      await this.captureDebug(page, accountId, 'composer-missing');
      const probe = await this.probeSession({ context: page.context(), page });
      if (probe === 'expired') throw new MuseBrainError('session_expired', museErrorMessage('session_expired'));
      // Halaman tidak termuat sama sekali = kegagalan jaringan/proxy,
      // bukan perubahan UI. Laporkan apa adanya.
      const navError = this.navErrors.get(page);
      if (navError || page.url().startsWith('chrome-error:') || page.url() === 'about:blank') {
        throw new MuseBrainError(
          'proxy_unreachable',
          `Halaman Muse tidak termuat${navError ? ` (${navError})` : ''}. Periksa koneksi/proxy akun ini lalu coba lagi.`,
        );
      }
      throw new MuseBrainError('ui_changed', museErrorMessage('ui_changed'));
    }
    timing?.mark('composer');
    await composer.click({ timeout: 5000 }).catch(() => {});
    // Isi prompt seketika: insertText mengirim peristiwa input yang
    // diterima composer React tanpa mengetik per karakter (prompt
    // ribuan karakter; ketik per karakter memakan puluhan detik).
    // Textarea/input memakai fill(); contenteditable langsung
    // insertText. Ketik manual hanya jalan terakhir dengan delay 0.
    const promptHead = prompt.slice(0, 20);
    const composerHasPrompt = async (): Promise<boolean> => {
      const entered = await composer
        .evaluate((el) => (el as HTMLInputElement).value ?? el.textContent ?? '')
        .catch(() => '');
      return entered.includes(promptHead);
    };
    const isContentEditable = await composer
      .evaluate((el) => (el as HTMLElement).isContentEditable === true)
      .catch(() => false);
    let enteredOk = false;
    if (isContentEditable) {
      await page.keyboard.insertText(prompt).catch(() => {});
      enteredOk = await composerHasPrompt();
    } else {
      try {
        await composer.fill(prompt, { timeout: 5000 });
        enteredOk = await composerHasPrompt();
      } catch {
        enteredOk = false;
      }
      if (!enteredOk) {
        await page.keyboard.insertText(prompt).catch(() => {});
        enteredOk = await composerHasPrompt();
      }
    }
    if (!enteredOk) {
      await composer.click({ timeout: 5000 }).catch(() => {});
      await page.keyboard.type(prompt, { delay: 0 }).catch(() => {});
    }
    // Klik kirim satu evaluate; Enter adalah cadangan terverifikasi.
    let sent = await this.clickFirstByEvaluate(page, selectors.sendButton);
    if (!sent) {
      const sendBtn = await this.findFirst(page, selectors.sendButton, 1500);
      if (sendBtn && (await sendBtn.isEnabled().catch(() => false))) {
        sent = await sendBtn
          .click({ timeout: 4000 })
          .then(() => true)
          .catch(() => false);
      }
    }
    if (!sent) {
      await page.keyboard.press('Enter').catch(() => {});
    }
    // Verifikasi pengiriman: composer kosong atau tombol berubah jadi
    // tombol berhenti. Polling singkat — keluar begitu composer kosong,
    // bukan menunggu tetap. Bila teks masih utuh, laporkan dengan tangkapan.
    let stillThere = true;
    const verifyDeadline = Date.now() + 1500;
    while (Date.now() < verifyDeadline) {
      const after = await composer
        .evaluate((el) => (el as HTMLInputElement).value ?? el.textContent ?? '')
        .catch(() => '');
      if (!after.includes(promptHead)) {
        stillThere = false;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    if (stillThere) {
      // Klik evaluate mungkin tidak terdaftar React: coba Enter sekali.
      await page.keyboard.press('Enter').catch(() => {});
      const retryDeadline = Date.now() + 1000;
      while (Date.now() < retryDeadline) {
        const after = await composer
          .evaluate((el) => (el as HTMLInputElement).value ?? el.textContent ?? '')
          .catch(() => '');
        if (!after.includes(promptHead)) {
          stillThere = false;
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    if (stillThere) {
      await this.captureDebug(page, accountId, 'send-failed');
      throw new MuseBrainError('ui_changed', museErrorMessage('ui_changed'));
    }
    timing?.mark('fillSend');
  }

  private async doSend(id: string, prompt: string, opts: MuseSendOptions, provided?: LiveSession): Promise<MuseSendResult> {
    const timing = new MuseRunTiming();
    // Gerbang leak-guard sebelum sesi browser dibuka (jalur send);
    // sesi dari verify sudah terbuka, gerbang tetap menilai verdict.
    (await this.leakGuardGate(id));
    timing.mark('leakGuard');
    const selectors = opts.selectors ?? DEFAULT_MUSE_SELECTORS;
    const timeoutMs = opts.timeoutMs ?? 240_000;
    const pollMs = this.opts.pollMs ?? 350;
    // Mode cookie: browser efemeral per kirim, ditutup di finally.
    // Mode profil: sesi live persisten. Sesi yang diberikan pemanggil
    // (verify) tidak ditutup di sini.
    const acquired = provided ? null : await this.acquireSession(id, timing);
    timing.mark('acquire');
    const session = provided ?? acquired!.session;
    try {
      const reply = await this.doSendOnSession(id, prompt, opts, session, selectors, timeoutMs, pollMs, timing);
      this.log(`[muse-timing] akun ${id.slice(0, 8)} ${timing.summary()}`);
      opts.onTrace?.(timing.traceText());
      return reply;
    } catch (err) {
      this.log(`[muse-timing] akun ${id.slice(0, 8)} GAGAL ${timing.summary()}`);
      throw err;
    } finally {
      await acquired?.release().catch(() => {});
    }
  }

  private async doSendOnSession(
    id: string,
    prompt: string,
    opts: MuseSendOptions,
    session: LiveSession,
    selectors: MuseSelectors,
    timeoutMs: number,
    pollMs: number,
    timing?: MuseRunTiming,
  ): Promise<MuseSendResult> {
    const { page } = session;

    const cookies = await session.context.cookies().catch(() => []);
    if (!hasHatchSession(cookies)) {
      (await this.setStatus(id, 'expired', museErrorMessage('session_expired')));
      throw new MuseBrainError('session_expired', museErrorMessage('session_expired'));
    }

    let retried = false;
    for (;;) {
      let before: { text: string; count: number; streaming: boolean; media: MuseMediaItem[]; codeBlocks: MuseCodeBlock[]; cards: string[] };
      if ((opts.threadMode ?? 'side') === 'side') {
        const clicked = await this.clickFirstByEvaluate(page, selectors.newChat);
        if (clicked) {
          // Tunggu thread berganti (gelembung lama hilang) agar snapshot
          // "before" tidak membaca thread lama — teks balasan baru yang
          // kebetulan sama dengan balasan lama tidak boleh terlewat.
          const switchDeadline = Date.now() + 2000;
          before = await this.readBubble(page, selectors);
          while (before.count > 0 && Date.now() < switchDeadline) {
            await new Promise((r) => setTimeout(r, 100));
            before = await this.readBubble(page, selectors);
          }
        } else {
          before = await this.readBubble(page, selectors);
        }
      } else {
        before = await this.readBubble(page, selectors);
      }
      timing?.mark('newChatBefore');
      await this.typeAndSend(page, prompt, selectors, id, timing);

      const tracker = new SettleTracker();
      const startedAt = Date.now();
      const warmingDeadline = startedAt + 25_000;
      let sawReply = false;
      let sawText = false;
      let sawStreaming = false;
      let lastText = '';
      // Balasan media-saja (gambar tanpa teks) tidak pernah memenuhi
      // settle teks; media yang stabil + streaming berhenti = selesai.
      let lastMediaSig = '';
      let mediaStable = 0;
      let sawMedia = false;
      const finishWithMedia = async (text: string): Promise<MuseSendResult> => {
        const captured = await this.captureReplyMedia(session, selectors, before.media, timing, before.codeBlocks);
        // Teks keterangan bisa tiba sesudah settle (mis. caption di
        // bawah gambar): pancarkan selisihnya sebagai delta agar pesan
        // final hub memuat teks lengkap, bukan hanya bagian awal.
        let finalText = text;
        if (captured.finalText.length > text.length && captured.finalText.startsWith(tracker.emittedText)) {
          const lateDelta = captured.finalText.slice(tracker.emittedText.length);
          if (lateDelta) opts.onDelta?.(lateDelta);
          finalText = captured.finalText;
        }
        void this.backupCookies(id, session).catch(() => {});
        timing?.mark('backupCookies');
        if ((await this.getAccount(id))?.status !== 'connected') (await this.setStatus(id, 'connected'));
        return { text: finalText, media: captured.media, mediaFailed: captured.mediaFailed, threadUrl: page.url() };
      };
      for (;;) {
        if (opts.signal?.aborted) {
          const stop = await this.findFirst(page, selectors.stopButton, 800);
          await stop?.click({ timeout: 2000 }).catch(() => {});
          throw new MuseBrainError('aborted', museErrorMessage('aborted'));
        }
        if (timing) timing.polls++;
        const snap = await this.readBubble(page, selectors);
        if (snap.streaming) sawStreaming = true;
        const freshMedia = newMuseMedia(before.media, snap.media);
        const mediaSig = freshMedia.map((m) => m.url).join('|');
        if (mediaSig !== '' && mediaSig === lastMediaSig) mediaStable++;
        else mediaStable = 0;
        lastMediaSig = mediaSig;
        if (freshMedia.length > 0) sawMedia = true;
        const isNew = snap.count > before.count || (snap.text !== '' && snap.text !== before.text) || freshMedia.length > 0;
        if (isNew) {
          if (!sawReply) timing?.markFromStart('firstBubble');
          sawReply = true;
          if (snap.text !== '' && !sawText) {
            sawText = true;
            timing?.markFromStart('firstText');
          }
          lastText = snap.text;
          const quotaCode = classifyMuseError({ text: snap.text });
          if (quotaCode === 'quota_exhausted' && !snap.streaming) {
            (await this.setStatus(id, 'quota_exhausted', museErrorMessage('quota_exhausted')));
            throw new MuseBrainError('quota_exhausted', museErrorMessage('quota_exhausted'));
          }
          const { delta, done } = tracker.push(snap.text, snap.streaming);
          if (delta) opts.onDelta?.(delta);
          const mediaDone = !snap.streaming && freshMedia.length > 0 && mediaStable >= 3;
          if (done || mediaDone) {
            timing?.markFromStart('settleDone');
            // Cadangan cookie di latar: balasan tidak menunggu enkripsi
            // + tulis vault. Konteks pool/live tetap hidup sesudahnya.
            return finishWithMedia(tracker.text);
          }
        } else if (!retried && !sawStreaming && Date.now() > warmingDeadline) {
          // Cold start: nothing appeared and Muse shows no streaming
          // sign — the send likely never landed. Reload once and resend.
          // Bila indikator streaming pernah terlihat, Muse sedang
          // bekerja: jangan kirim ulang (prompt ganda).
          retried = true;
          if (timing) timing.warmingRetries++;
          opts.onTrace?.('Muse belum menjawab (cold start) — memuat ulang dan mencoba sekali lagi.');
          await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {});
          break;
        }
        if (Date.now() - startedAt > timeoutMs) {
          if (!sawReply) {
            throw new MuseBrainError('warming', museErrorMessage('warming'));
          }
          if (lastText.trim() || sawMedia) return finishWithMedia(lastText);
          throw new MuseBrainError('unknown', 'Muse tidak menyelesaikan jawaban dalam batas waktu.');
        }
        await new Promise((r) => setTimeout(r, pollMs));
      }
      // warming retry loop continues
    }
  }

  // ---- teardown ----

  async deleteAccount(id: string, userId?: string): Promise<boolean> {
    const row = (await this.row(id, userId));
    if (!row) return false;
    await this.closeWarmEntry(id);
    if (this.manualBrowser.isOpen(id) || this.launching.has(id) || this.testing.has(id) || this.auditing.has(id) || this.remoteLoginOpen.has(id) || this.ephemeralOpen.has(id)) throw new MuseBrainError('busy', 'Tutup jendela browser akun itu sebelum menghapus profil.');
    this.connectAbort.get(id)?.abort();
    this.connectAbort.delete(id);
    const session = this.live.get(id);
    if (session) {
      await session.context.close().catch(() => {});
      await session.route?.close();
      this.live.delete(id);
    }
    rmSync(row.profile_dir, { recursive: true, force: true });
    (await this.deleteCookieSecret(id));
    (await this.vault.deleteSecret(this.db, null, `${PROXY_SECRET_PREFIX}${id}`));
    (await this.vault.deleteSecret(this.db, VPN_SCOPE, slotVpn(id)));
    (await this.db.run('DELETE FROM muse_usage_daily WHERE account_id = ?', [id]));
    (await this.db.run('DELETE FROM muse_accounts WHERE id = ?', [id]));
    return true;
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    this.stopHeartbeat();
    for (const pending of this.otpPending.values()) await pending.closeTransport().catch(() => {});
    this.otpPending.clear();
    for (const abort of this.connectAbort.values()) abort.abort();
    this.connectAbort.clear();
    await this.manualBrowser.closeAll();
    await Promise.allSettled([...this.testing.values(), ...this.auditing.values(), ...this.launching.values()]);
    for (const id of [...this.warmPool.keys()]) await this.closeWarmEntry(id);
    for (const session of this.live.values()) {
      await session.context.close().catch(() => {});
      await session.route?.close();
    }
    this.live.clear();
  }
}
