// Muse session accounts: per-user Muse accounts driven through a
// persistent Chromium profile per account (Playwright/CDP DOM, v1).
// Every AstaMesh user connects their own Muse account; accounts are
// scoped to their owning user (user_id) and never visible to others.
//
// Hard boundaries (docs/MUSE-BRAIN-DESIGN.md): only accounts owned by the
// connecting user, logged in manually by that user. No automated account
// creation, no account selling, no referral abuse. Cookies live in the
// Chromium profile plus an encrypted vault backup; they never appear in
// API responses, UI, or logs.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { nowIso, uuidv7, type MuseAccountInfo, type MuseAccountStatus } from '@astamesh/core';
import type { Db } from './db.js';
import type { Vault } from './vault.js';
import { MuseManualBrowser } from './muse-manual-browser.js';
import {
  checkProxyReachable, fetchEgressIp, startProxyForwarder,
  type MuseProxyConfig, type ProxyForwarder,
} from './muse-proxy.js';

// ---------------------------------------------------------------- errors

export type MuseErrorCode =
  | 'session_expired'
  | 'quota_exhausted'
  | 'busy'
  | 'warming'
  | 'ui_changed'
  | 'account_missing'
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
    session_expired: 'Sesi Muse kedaluwarsa. Hubungkan ulang akun di halaman Agent → Akun Muse.',
    quota_exhausted: 'Kuota akun Muse habis. Run ditunda sampai kuota pulih atau akun diganti.',
    busy: 'Muse sedang sibuk / kena rate limit. Coba lagi sebentar lagi.',
    warming: 'Muse tidak menjawab (kemungkinan cold start). Coba kirim lagi.',
    ui_changed: 'Tampilan muse.ai berubah: elemen chat tidak ditemukan. Perbarui selector di konfigurasi agent.',
    account_missing: 'Akun Muse tidak ditemukan. Pilih akun lain di konfigurasi agent.',
    aborted: 'Run dibatalkan.',
    unknown: 'Brain Sesi Muse gagal.',
  };
  return detail ? `${base[code]} (${detail})` : base[code];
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

// ---------------------------------------------------------------- queue

/** Serializes work per key: concurrency 1 per Muse account. */
export class SerialQueue {
  private tails = new Map<string, Promise<void>>();

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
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
}

export interface MuseSendOptions {
  selectors?: MuseSelectors;
  threadMode?: 'side' | 'main';
  timeoutMs?: number;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
  onTrace?: (text: string) => void;
}

interface LiveSession {
  context: BrowserContext;
  page: Page;
  forwarder?: ProxyForwarder;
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
  proxy_mode: string | null;
  proxy_scheme: string | null;
  proxy_host: string | null;
  proxy_port: number | null;
  proxy_username: string | null;
}

const COOKIE_SECRET_PREFIX = 'muse_cookies_';
const PROXY_SECRET_PREFIX = 'muse_proxy_password_';
const MANUAL_PROFILE_MARKER = '.astamesh-manual-profile';
const CONNECT_POLL_TIMEOUT_MS = 10 * 60_000;

export function findChromiumPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const fromEnv = env.ASTAMESH_CHROMIUM_PATH?.trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const cacheRoot = join(homedir(), '.cache', 'ms-playwright');
  if (!existsSync(cacheRoot)) return undefined;
  const dirs = readdirSync(cacheRoot)
    .filter((d) => d.startsWith('chromium'))
    .sort()
    .reverse();
  const relCandidates = [
    join('chrome-linux64', 'chrome'),
    join('chrome-linux', 'headless_shell'),
    join('chrome-linux', 'chrome'),
    join('chrome-win', 'chrome.exe'),
    join('chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
  ];
  for (const dir of dirs) {
    for (const rel of relCandidates) {
      const p = join(cacheRoot, dir, rel);
      if (existsSync(p)) return p;
    }
  }
  return undefined;
}

export class MuseSessionManager {
  private live = new Map<string, LiveSession>();
  private launching = new Map<string, Promise<LiveSession>>();
  private queue = new SerialQueue();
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
    this.log = opts.log ?? (() => {});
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

  isManualOnlyAccount(id: string, userId: string): boolean {
    const row = this.row(id, userId);
    return Boolean(row && existsSync(join(row.profile_dir, MANUAL_PROFILE_MARKER)));
  }

  manualLoginEnabled(): boolean {
    return this.manualBrowser.enabled();
  }

  async openManualProfile(id: string, userId: string): Promise<MuseAccountInfo> {
    const row = this.ownedRow(id, userId);
    await this.manualBrowser.open(id, row.profile_dir, this.proxyConfigOf(row));
    return this.getAccount(id, userId)!;
  }

  createAccount(label: string, userId: string, manualOnly = false): MuseAccountInfo {
    const id = uuidv7();
    const profileDir = join(this.opts.profileRoot, id);
    mkdirSync(profileDir, { recursive: true, mode: 0o700 });
    if (manualOnly) writeFileSync(join(profileDir, MANUAL_PROFILE_MARKER), '', { mode: 0o600 });
    this.db
      .prepare(
        "INSERT INTO muse_accounts (id, user_id, label, status, profile_dir, last_checked_at, last_error, created_at) VALUES (?, ?, ?, 'disconnected', ?, NULL, NULL, ?)",
      )
      .run(id, userId, label, profileDir, nowIso());
    return this.getAccount(id, userId)!;
  }

  listAccounts(userId: string): MuseAccountInfo[] {
    const rows = this.db
      .prepare('SELECT * FROM muse_accounts WHERE user_id = ? ORDER BY created_at ASC')
      .all(userId) as unknown as AccountRow[];
    return rows.map((r) => this.toInfo(r));
  }

  /**
   * Account info. When userId is given the account must belong to that
   * user (foreign ids resolve to null → 404, no leak). Without userId
   * this is the runtime lookup by accountId used by the brain.
   */
  getAccount(id: string, userId?: string): MuseAccountInfo | null {
    const row = this.row(id, userId);
    return row ? this.toInfo(row) : null;
  }

  /** Owning user id of an account (runtime checks), or null. */
  accountOwnerId(id: string): string | null {
    return this.row(id)?.user_id ?? null;
  }

  private row(id: string, userId?: string): AccountRow | null {
    if (this.closed) return null;
    const row = this.db.prepare('SELECT * FROM muse_accounts WHERE id = ?').get(id) as
      | AccountRow
      | undefined;
    if (!row) return null;
    if (userId !== undefined && row.user_id !== userId) return null;
    return row;
  }

  /** Scoped row lookup that fails as account_missing for foreign ids. */
  private ownedRow(id: string, userId?: string): AccountRow {
    const row = this.row(id, userId);
    if (!row) throw new MuseBrainError('account_missing', museErrorMessage('account_missing'));
    return row;
  }

  private toInfo(r: AccountRow): MuseAccountInfo {
    return {
      id: r.id,
      label: r.label,
      status: r.status as MuseAccountStatus,
      lastCheckedAt: r.last_checked_at,
      lastError: r.last_error,
      createdAt: r.created_at,
      proxy: {
        mode: r.proxy_mode === 'proxy' ? 'proxy' : 'direct',
        scheme: r.proxy_scheme === 'socks5' || r.proxy_scheme === 'http' ? r.proxy_scheme : null,
        host: r.proxy_host,
        port: r.proxy_port,
        username: r.proxy_username,
        hasPassword: this.vault.getSecret(this.db, null, `${PROXY_SECRET_PREFIX}${r.id}`) !== null,
      },
    };
  }

  /** Internal proxy config (includes the vault password). Never serialize. */
  private proxyConfigOf(r: AccountRow): MuseProxyConfig | undefined {
    if (r.proxy_mode !== 'proxy' || !r.proxy_host || !r.proxy_port) return undefined;
    const password = this.vault.getSecret(this.db, null, `${PROXY_SECRET_PREFIX}${r.id}`) ?? undefined;
    return {
      scheme: r.proxy_scheme === 'http' ? 'http' : 'socks5',
      host: r.proxy_host,
      port: r.proxy_port,
      ...(r.proxy_username ? { username: r.proxy_username } : {}),
      ...(password ? { password } : {}),
    };
  }

  updateProxy(
    id: string,
    userId: string,
    input: {
      mode: 'direct' | 'proxy';
      scheme?: 'socks5' | 'http';
      host?: string;
      port?: number;
      username?: string;
      password?: string;
      clearPassword?: boolean;
    },
  ): MuseAccountInfo {
    const row = this.ownedRow(id, userId);
    if (this.manualBrowser.isOpen(id) || this.live.has(id)) {
      throw new MuseBrainError('busy', 'Tutup browser/sesi akun itu sebelum mengubah jaringan slot.');
    }
    if (input.mode === 'proxy' && (!input.scheme || !input.host || !input.port)) {
      throw new MuseBrainError('unknown', 'Mode proxy butuh skema, host, dan port.');
    }
    this.db.prepare(
      'UPDATE muse_accounts SET proxy_mode = ?, proxy_scheme = ?, proxy_host = ?, proxy_port = ?, proxy_username = ? WHERE id = ?',
    ).run(
      input.mode,
      input.mode === 'proxy' ? input.scheme! : row.proxy_scheme,
      input.mode === 'proxy' ? input.host! : row.proxy_host,
      input.mode === 'proxy' ? input.port! : row.proxy_port,
      input.username !== undefined ? (input.username || null) : row.proxy_username,
      id,
    );
    if (input.clearPassword) {
      this.vault.deleteSecret(this.db, null, `${PROXY_SECRET_PREFIX}${id}`);
    } else if (input.password) {
      this.vault.setSecret(this.db, null, `${PROXY_SECRET_PREFIX}${id}`, input.password);
    }
    return this.getAccount(id, userId)!;
  }

  /** Egress IP check through the slot's route (proxy or direct). */
  async testProxyEgress(id: string, userId: string): Promise<{ mode: 'direct' | 'proxy'; egressIp: string }> {
    const row = this.ownedRow(id, userId);
    const cfg = this.proxyConfigOf(row);
    const egressUrl = this.env.ASTAMESH_PROXY_EGRESS_URL?.trim() || 'https://api.ipify.org?format=json';
    const egressIp = await fetchEgressIp(cfg ?? null, egressUrl);
    return { mode: cfg ? 'proxy' : 'direct', egressIp };
  }

  private setStatus(id: string, status: MuseAccountStatus, error: string | null = null): void {
    if (this.closed) return;
    this.db
      .prepare('UPDATE muse_accounts SET status = ?, last_error = ?, last_checked_at = ? WHERE id = ?')
      .run(status, error ? error.slice(0, 500) : null, nowIso(), id);
  }

  // ---- browser lifecycle ----

  /** Dedupe concurrent launches (connect poll + cookie import race). */
  private launch(id: string): Promise<LiveSession> {
    const existing = this.live.get(id);
    if (existing && !existing.page.isClosed()) return Promise.resolve(existing);
    const inFlight = this.launching.get(id);
    if (inFlight) return inFlight;
    const promise = this.doLaunch(id).finally(() => {
      this.launching.delete(id);
    });
    this.launching.set(id, promise);
    return promise;
  }

  private async doLaunch(id: string): Promise<LiveSession> {
    if (this.closed) throw new MuseBrainError('aborted', museErrorMessage('aborted'));
    const row = this.row(id);
    if (!row) throw new MuseBrainError('account_missing', museErrorMessage('account_missing'));
    if (existsSync(join(row.profile_dir, MANUAL_PROFILE_MARKER))) {
      throw new MuseBrainError('unknown', 'Slot login manual tidak dapat digunakan sebagai brain otomatis. Gunakan API model resmi.');
    }
    mkdirSync(row.profile_dir, { recursive: true });

    let chromium: typeof import('playwright-core').chromium;
    try {
      chromium = (await import('playwright-core')).chromium;
    } catch {
      throw new MuseBrainError('unknown', 'playwright-core tidak tersedia di engine');
    }
    const executablePath = this.opts.chromiumPath ?? findChromiumPath(this.env);
    // Per-slot proxy: fail-closed. The upstream must reach the Muse base
    // host before any session starts; never fall back to direct.
    const proxyCfg = this.proxyConfigOf(row);
    let forwarder: ProxyForwarder | undefined;
    if (proxyCfg) {
      try {
        const base = new URL(this.baseUrl());
        await checkProxyReachable(proxyCfg, base.hostname, Number(base.port || (base.protocol === 'https:' ? 443 : 80)));
        forwarder = await startProxyForwarder(proxyCfg);
      } catch (err) {
        throw new MuseBrainError('unknown', `Proxy slot Muse tidak bisa dipakai: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    let context: BrowserContext;
    try {
      context = await chromium.launchPersistentContext(row.profile_dir, {
        headless: this.headless(),
        ...(executablePath ? { executablePath } : {}),
        ...(forwarder ? { proxy: { server: `socks5://127.0.0.1:${forwarder.port}`, bypass: 'localhost,127.0.0.1' } } : {}),
        viewport: { width: 1280, height: 900 },
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
      });
    } catch (err) {
      await forwarder?.close();
      throw new MuseBrainError(
        'unknown',
        `Chromium gagal diluncurkan (${String(err).slice(0, 200)}). Set ASTAMESH_CHROMIUM_PATH bila perlu.`,
      );
    }
    const page = context.pages()[0] ?? (await context.newPage());
    const session: LiveSession = { context, page, forwarder };
    this.live.set(id, session);

    // Restore the encrypted cookie backup when the profile lost its session.
    const cookies = await context.cookies().catch(() => []);
    if (!hasHatchSession(cookies)) {
      const backup = this.vault.getSecret(this.db, null, `${COOKIE_SECRET_PREFIX}${id}`);
      if (backup) {
        try {
          const restored = filterMuseCookies(parseCookiesInput(backup), this.baseUrl());
          if (restored.length > 0) await context.addCookies(restored.map((c) => this.toPlaywrightCookie(c)));
        } catch {
          this.log(`[muse] cadangan cookie akun ${id} tidak bisa dipulihkan`);
        }
      }
    }
    await page.goto(`${this.baseUrl()}/`, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {});
    return session;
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
        this.vault.setSecret(this.db, null, `${COOKIE_SECRET_PREFIX}${id}`, JSON.stringify(filtered));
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
    this.ownedRow(id, userId);
    this.setStatus(id, 'connecting');
    this.connectAbort.get(id)?.abort();
    const abort = new AbortController();
    this.connectAbort.set(id, abort);
    void this.connectPoll(id, abort.signal).catch((err) => {
      this.setStatus(id, 'error', String(err).slice(0, 300));
    });
    return this.getAccount(id, userId)!;
  }

  private async connectPoll(id: string, signal: AbortSignal): Promise<void> {
    const session = await this.launch(id);
    const deadline = Date.now() + CONNECT_POLL_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (signal.aborted) return;
      if (session.page.isClosed()) {
        this.setStatus(id, 'disconnected', 'Jendela login ditutup sebelum selesai.');
        return;
      }
      const cookies = await session.context.cookies().catch(() => []);
      if (hasHatchSession(cookies)) {
        await this.verify(id);
        return;
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
    this.setStatus(id, 'disconnected', 'Login belum selesai dalam 10 menit. Coba hubungkan lagi atau impor cookie.');
  }

  async importCookies(id: string, input: string, userId?: string): Promise<MuseAccountInfo> {
    this.ownedRow(id, userId);
    const parsed = parseCookiesInput(input);
    const filtered = filterMuseCookies(parsed, this.baseUrl());
    if (!hasHatchSession(filtered)) {
      throw new Error(
        'Cookie sesi hatch_sess untuk muse.ai tidak ditemukan di impor. Ekspor cookie dari browser yang sudah login muse.ai lalu coba lagi.',
      );
    }
    this.setStatus(id, 'connecting');
    const session = await this.launch(id);
    await session.context.addCookies(filtered.map((c) => this.toPlaywrightCookie(c)));
    this.vault.setSecret(this.db, null, `${COOKIE_SECRET_PREFIX}${id}`, JSON.stringify(filtered));
    await session.page.goto(`${this.baseUrl()}/`, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {});
    return this.verify(id);
  }

  // ---- verification ----

  private async probeSession(session: LiveSession): Promise<'ok' | 'expired' | 'unknown'> {
    const { page } = session;
    try {
      const status = await page.evaluate(async (url: string) => {
        const r = await fetch(url, { credentials: 'include' });
        return r.status;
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

  /** Verify session + a real test reply. Updates and returns account status. */
  async verify(id: string, userId?: string): Promise<MuseAccountInfo> {
    this.ownedRow(id, userId);
    return this.queue.run(id, async () => {
      try {
        const session = await this.launch(id);
        const cookies = await session.context.cookies().catch(() => []);
        if (!hasHatchSession(cookies)) {
          this.setStatus(id, 'expired', museErrorMessage('session_expired'));
          return this.getAccount(id)!;
        }
        const probe = await this.probeSession(session);
        if (probe === 'expired') {
          this.setStatus(id, 'expired', museErrorMessage('session_expired'));
          return this.getAccount(id)!;
        }
        const reply = await this.doSend(id, 'Balas persis: OK', {
          threadMode: 'side',
          timeoutMs: 90_000,
        });
        if (!/\bOK\b/.test(reply)) {
          this.setStatus(id, 'error', 'Pesan tes tidak dijawab sesuai harapan.');
          return this.getAccount(id)!;
        }
        await this.backupCookies(id, session);
        this.setStatus(id, 'connected');
        return this.getAccount(id)!;
      } catch (err) {
        const code = err instanceof MuseBrainError ? err.code : classifyMuseError({ message: String(err) });
        const status: MuseAccountStatus =
          code === 'session_expired' ? 'expired' : code === 'quota_exhausted' ? 'quota_exhausted' : 'error';
        this.setStatus(id, status, err instanceof Error ? err.message : String(err));
        return this.getAccount(id)!;
      }
    });
  }

  /** Lightweight pre-run check: session cookie still present? */
  async quickCheck(id: string): Promise<MuseAccountInfo> {
    const info = this.getAccount(id);
    if (!info) throw new MuseBrainError('account_missing', museErrorMessage('account_missing'));
    if (info.status === 'quota_exhausted') return info;
    try {
      const session = await this.launch(id);
      const cookies = await session.context.cookies().catch(() => []);
      if (!hasHatchSession(cookies)) {
        this.setStatus(id, 'expired', museErrorMessage('session_expired'));
        return this.getAccount(id)!;
      }
      if (info.status === 'expired' || info.status === 'error') {
        // Cookie came back (e.g. restored backup): let the run prove it.
        this.setStatus(id, 'connected');
        return this.getAccount(id)!;
      }
      return info;
    } catch (err) {
      if (err instanceof MuseBrainError) throw err;
      throw new MuseBrainError('unknown', String(err).slice(0, 300));
    }
  }

  // ---- sending ----

  async send(id: string, prompt: string, opts: MuseSendOptions = {}): Promise<string> {
    try {
      const reply = await this.queue.run(id, () => this.doSend(id, prompt, opts));
      this.recordUsage(id, Math.ceil(prompt.length / 4), Math.ceil(reply.length / 4));
      return reply;
    } catch (err) {
      this.recordUsage(id, Math.ceil(prompt.length / 4), 0);
      throw err;
    }
  }

  /** Daily usage aggregate (estimates: chars/4). Recorded for every run,
   * success or failure. Muse provides no verified remaining-quota API,
   * so "sisa" is never invented — only this measured usage is shown. */
  private recordUsage(id: string, tokensIn: number, tokensOut: number): void {
    if (this.closed) return;
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
    try {
      this.db.prepare(
        `INSERT INTO muse_usage_daily (account_id, date, tokens_in_est, tokens_out_est, messages, last_active_at)
         VALUES (?, ?, ?, ?, 1, ?)
         ON CONFLICT(account_id, date) DO UPDATE SET
           tokens_in_est = tokens_in_est + excluded.tokens_in_est,
           tokens_out_est = tokens_out_est + excluded.tokens_out_est,
           messages = messages + 1,
           last_active_at = excluded.last_active_at`,
      ).run(id, date, tokensIn, tokensOut, nowIso());
    } catch {
      this.log(`[muse] pencatatan usage akun ${id} gagal`);
    }
  }

  usageSummary(id: string, userId: string): {
    today: { tokensIn: number; tokensOut: number; messages: number };
    last7Days: { tokensIn: number; tokensOut: number; messages: number };
    total: { tokensIn: number; tokensOut: number; messages: number };
    lastActiveAt: string | null;
  } {
    this.ownedRow(id, userId);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
    const weekAgo = new Date(Date.now() - 6 * 24 * 3600_000);
    const weekStart = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(weekAgo);
    const sum = (from: string | null) => {
      const row = this.db.prepare(
        `SELECT COALESCE(SUM(tokens_in_est),0) AS ti, COALESCE(SUM(tokens_out_est),0) AS to_, COALESCE(SUM(messages),0) AS m
         FROM muse_usage_daily WHERE account_id = ? ${from ? 'AND date >= ?' : ''}`,
      ).get(...(from ? [id, from] : [id])) as { ti: number; to_: number; m: number };
      return { tokensIn: row.ti, tokensOut: row.to_, messages: row.m };
    };
    const last = this.db.prepare(
      'SELECT MAX(last_active_at) AS la FROM muse_usage_daily WHERE account_id = ?',
    ).get(id) as { la: string | null };
    return {
      today: sum(today),
      last7Days: sum(weekStart),
      total: sum(null),
      lastActiveAt: last.la,
    };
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

  private async readBubble(
    page: Page,
    selectors: MuseSelectors,
  ): Promise<{ text: string; count: number; streaming: boolean }> {
    return page
      .evaluate(
        ({ bubble, streaming }) => {
          let text = '';
          let count = 0;
          for (const sel of bubble) {
            const els = document.querySelectorAll(sel);
            if (els.length > 0) {
              count = els.length;
              text = (els[els.length - 1] as HTMLElement).innerText ?? '';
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
          return { text, count, streaming: isStreaming };
        },
        { bubble: selectors.bubble, streaming: selectors.streaming },
      )
      .catch(() => ({ text: '', count: 0, streaming: false }));
  }

  private async typeAndSend(
    page: Page,
    prompt: string,
    selectors: MuseSelectors,
  ): Promise<void> {
    const composer = await this.findFirst(page, selectors.composer, 12_000);
    if (!composer) {
      const probe = await this.probeSession({ context: page.context(), page });
      if (probe === 'expired') throw new MuseBrainError('session_expired', museErrorMessage('session_expired'));
      throw new MuseBrainError('ui_changed', museErrorMessage('ui_changed'));
    }
    await composer.click({ timeout: 5000 }).catch(() => {});
    try {
      await composer.fill(prompt, { timeout: 5000 });
    } catch {
      await page.keyboard.insertText(prompt);
    }
    const sendBtn = await this.findFirst(page, selectors.sendButton, 2500);
    if (sendBtn && (await sendBtn.isEnabled().catch(() => false))) {
      await sendBtn.click({ timeout: 5000 });
    } else {
      await page.keyboard.press('Enter');
    }
  }

  private async doSend(id: string, prompt: string, opts: MuseSendOptions): Promise<string> {
    const selectors = opts.selectors ?? DEFAULT_MUSE_SELECTORS;
    const timeoutMs = opts.timeoutMs ?? 240_000;
    const pollMs = this.opts.pollMs ?? 350;
    const session = await this.launch(id);
    const { page } = session;

    const cookies = await session.context.cookies().catch(() => []);
    if (!hasHatchSession(cookies)) {
      this.setStatus(id, 'expired', museErrorMessage('session_expired'));
      throw new MuseBrainError('session_expired', museErrorMessage('session_expired'));
    }

    let retried = false;
    for (;;) {
      if ((opts.threadMode ?? 'side') === 'side') {
        const newChat = await this.findFirst(page, selectors.newChat, 1500);
        if (newChat) {
          await newChat.click({ timeout: 3000 }).catch(() => {});
          await new Promise((r) => setTimeout(r, 600));
        }
      }
      const before = await this.readBubble(page, selectors);
      await this.typeAndSend(page, prompt, selectors);

      const tracker = new SettleTracker();
      const startedAt = Date.now();
      const warmingDeadline = startedAt + 25_000;
      let sawReply = false;
      let lastText = '';
      for (;;) {
        if (opts.signal?.aborted) {
          const stop = await this.findFirst(page, selectors.stopButton, 800);
          await stop?.click({ timeout: 2000 }).catch(() => {});
          throw new MuseBrainError('aborted', museErrorMessage('aborted'));
        }
        const snap = await this.readBubble(page, selectors);
        const isNew = snap.count > before.count || (snap.text !== '' && snap.text !== before.text);
        if (isNew) {
          sawReply = true;
          lastText = snap.text;
          const quotaCode = classifyMuseError({ text: snap.text });
          if (quotaCode === 'quota_exhausted' && !snap.streaming) {
            this.setStatus(id, 'quota_exhausted', museErrorMessage('quota_exhausted'));
            throw new MuseBrainError('quota_exhausted', museErrorMessage('quota_exhausted'));
          }
          const { delta, done } = tracker.push(snap.text, snap.streaming);
          if (delta) opts.onDelta?.(delta);
          if (done) {
            await this.backupCookies(id, session);
            if (this.getAccount(id)?.status !== 'connected') this.setStatus(id, 'connected');
            return tracker.text;
          }
        } else if (!retried && Date.now() > warmingDeadline) {
          // Cold start: nothing appeared. Reload once and resend.
          retried = true;
          opts.onTrace?.('Muse belum menjawab (cold start) — memuat ulang dan mencoba sekali lagi.');
          await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {});
          break;
        }
        if (Date.now() - startedAt > timeoutMs) {
          if (!sawReply) {
            throw new MuseBrainError('warming', museErrorMessage('warming'));
          }
          if (lastText.trim()) return lastText;
          throw new MuseBrainError('unknown', 'Muse tidak menyelesaikan jawaban dalam batas waktu.');
        }
        await new Promise((r) => setTimeout(r, pollMs));
      }
      // warming retry loop continues
    }
  }

  // ---- teardown ----

  async deleteAccount(id: string, userId?: string): Promise<boolean> {
    const row = this.row(id, userId);
    if (!row) return false;
    if (this.manualBrowser.isOpen(id)) throw new MuseBrainError('busy', 'Tutup jendela browser akun itu sebelum menghapus profil.');
    this.connectAbort.get(id)?.abort();
    this.connectAbort.delete(id);
    const session = this.live.get(id);
    if (session) {
      await session.context.close().catch(() => {});
      await session.forwarder?.close();
      this.live.delete(id);
    }
    rmSync(row.profile_dir, { recursive: true, force: true });
    this.vault.deleteSecret(this.db, null, `${COOKIE_SECRET_PREFIX}${id}`);
    this.vault.deleteSecret(this.db, null, `${PROXY_SECRET_PREFIX}${id}`);
    this.db.prepare('DELETE FROM muse_usage_daily WHERE account_id = ?').run(id);
    this.db.prepare('DELETE FROM muse_accounts WHERE id = ?').run(id);
    return true;
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    for (const abort of this.connectAbort.values()) abort.abort();
    this.connectAbort.clear();
    for (const session of this.live.values()) {
      await session.context.close().catch(() => {});
      await session.forwarder?.close();
    }
    this.live.clear();
  }
}
