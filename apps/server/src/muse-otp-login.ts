// Login Muse OTP native: jalur email + kode verifikasi lewat API
// native-auth muse.ai (bootstrap → send-otp → confirm-otp →
// register-completion), ditulis ulang bersih dari perilaku API yang
// teramati pada klien pihak ketiga (studi Arc Muse 18 Des 2026).
// Jalur ini deterministik — tidak menunggu rendering browser — dan
// menjadi jalur utama tambah akun Muse; login browser yang sudah
// ada tetap menjadi fallback permanen karena API ini tidak resmi
// dan dapat berubah.
//
// Batas keras modul ini:
// - Kode OTP hanya diteruskan dari input pemilik akun ke muse.ai;
//   tidak pernah disimpan, dicatat, atau dikembalikan.
// - Cookie sesi hanya hidup di jar memori selama alur berjalan lalu
//   diserahkan ke pemanggil untuk disimpan terenkripsi di vault.
// - Transport jaringan disuntikkan pemanggil (mode jaringan akun:
//   direct/proxy/VPN/server-proxy) dan fail-closed: modul ini tidak
//   pernah membuka koneksi langsung sendiri.
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect as tlsConnect } from 'node:tls';
import type { Socket } from 'node:net';
import { nowIso, uuidv7, type MuseQuotaInfo } from '@astamesh/core';

export type MuseOtpErrorCode =
  | 'otp_wrong'
  | 'otp_expired'
  | 'otp_rate_limited'
  | 'profile_incomplete'
  | 'identity_mismatch'
  | 'session_rejected'
  | 'network'
  | 'bootstrap_failed'
  | 'csrf_failed'
  | 'unknown';

export interface MuseOtpUpstreamError {
  status: number;
  type: string | null;
  title: string | null;
}

export class MuseOtpError extends Error {
  readonly upstream?: MuseOtpUpstreamError;
  readonly attemptsLeft?: number;

  constructor(
    readonly code: MuseOtpErrorCode,
    message: string,
    opts: { upstream?: MuseOtpUpstreamError; attemptsLeft?: number } = {},
  ) {
    super(message);
    this.name = 'MuseOtpError';
    this.upstream = opts.upstream;
    this.attemptsLeft = opts.attemptsLeft;
  }
}

export function museOtpErrorMessage(code: MuseOtpErrorCode): string {
  switch (code) {
    case 'otp_wrong':
      return 'Kode verifikasi salah. Periksa emailmu lalu coba lagi.';
    case 'otp_expired':
      return 'Kode verifikasi sudah kedaluwarsa. Kirim kode baru.';
    case 'otp_rate_limited':
      return 'Terlalu banyak percobaan. Tunggu beberapa menit lalu coba lagi.';
    case 'profile_incomplete':
      return 'Profil akun Muse ini belum selesai di jalur kode email. Selesaikan profil sekali lewat browser muse.ai (Login lewat browser), setelah itu login kode email bisa dipakai.';
    case 'identity_mismatch':
      return 'Kode email ini masuk ke akun Muse yang berbeda dari akun tersimpan. Sesi lama tidak ditimpa. Buat akun Muse baru untuk akun ini, atau masuk dengan email akun yang sama.';
    case 'session_rejected':
      return 'Sesi Muse hasil login kode email ditolak muse.ai. Coba login lagi atau pakai Login lewat browser.';
    case 'network':
      return 'Jaringan akun tidak bisa menjangkau muse.ai. Periksa pengaturan jaringan akun lalu coba lagi.';
    case 'bootstrap_failed':
      return 'Login kode email tidak bisa dimulai (muse.ai menolak persiapan login). Coba lagi atau pakai Login lewat browser.';
    case 'csrf_failed':
      return 'Sesi login kode email ditolak muse.ai (CSRF). Kirim kode baru atau pakai Login lewat browser.';
    default:
      return 'Login kode email gagal. Coba lagi atau pakai Login lewat browser.';
  }
}

// ------------------------------------------------------------- transport

export interface MuseHttpRequest {
  method: 'GET' | 'POST';
  path: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface MuseHttpResponse {
  status: number;
  setCookies: string[];
  text: string;
  json: unknown;
}

/** Transport HTTP satu permintaan; soket disediakan pemanggil. */
export type MuseHttpTransport = (req: MuseHttpRequest) => Promise<MuseHttpResponse>;

/**
 * Header menyerupai browser untuk permintaan ke muse.ai.
 * Terverifikasi 18 Des 2026: edge Meta menolak permintaan native-auth
 * ber-UA non-browser dengan 403 {"error":"Forbidden"}, sedangkan
 * permintaan berheader browser lolos ke lapisan CSRF aplikasi.
 * Tanpa header ini login kode email tidak pernah bisa dimulai.
 */
export function museBrowserHeaders(origin: string): Record<string, string> {
  return {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept-Language': 'id-ID,id;q=0.9,en;q=0.8',
    Origin: origin,
    Referer: `${origin}/`,
    'sec-ch-ua': '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"Windows"',
    'Sec-Fetch-Site': 'same-origin',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Dest': 'empty',
  };
}

/**
 * Transport HTTP(S) ke baseUrl Muse. Bila openSocket diberikan,
 * koneksi TLS dibangun di atas soket itu (proxy/VPN akun); kegagalan
 * soket diteruskan apa adanya — tidak ada fallback koneksi langsung.
 */
export function createMuseHttpTransport(opts: {
  baseUrl: string;
  openSocket?: () => Promise<Socket | undefined>;
  timeoutMs?: number;
}): MuseHttpTransport {
  const base = new URL(opts.baseUrl);
  const timeoutMs = opts.timeoutMs ?? 15_000;
  return async (req) => {
    const url = new URL(req.path, base);
    const ssl = url.protocol === 'https:';
    const socket = opts.openSocket ? await opts.openSocket() : undefined;
    try {
      return await new Promise<MuseHttpResponse>((resolve, reject) => {
        const request = ssl ? httpsRequest : httpRequest;
        const r = request(
          {
            hostname: url.hostname,
            port: Number(url.port || (ssl ? 443 : 80)),
            path: url.pathname + url.search,
            method: req.method,
            headers: {
              Host: url.host,
              Connection: 'close',
              Accept: 'application/json',
              ...museBrowserHeaders(base.origin),
              ...(req.body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(req.body) } : {}),
              ...req.headers,
            },
            createConnection: socket
              ? () => (ssl ? tlsConnect({ socket, servername: url.hostname }) : socket)
              : undefined,
            signal: AbortSignal.timeout(timeoutMs),
          },
          (res) => {
            const chunks: Buffer[] = [];
            let size = 0;
            res.on('data', (chunk: Buffer) => {
              size += chunk.length;
              if (size > 512 * 1024) {
                res.destroy(new Error('Respons muse.ai terlalu besar.'));
                return;
              }
              chunks.push(chunk);
            });
            res.on('error', reject);
            res.on('end', () => {
              const text = Buffer.concat(chunks).toString('utf8');
              let json: unknown = null;
              try {
                json = JSON.parse(text);
              } catch {
                // Respons non-JSON tetap diteruskan sebagai teks.
              }
              const raw = res.headers['set-cookie'];
              resolve({
                status: res.statusCode ?? 0,
                setCookies: Array.isArray(raw) ? raw : raw ? [raw] : [],
                text,
                json,
              });
            });
          },
        );
        r.on('error', reject);
        if (req.body) r.write(req.body);
        r.end();
      });
    } finally {
      socket?.destroy();
    }
  };
}

// ------------------------------------------------------------- cookie jar

export interface OtpCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  expires?: number;
  sameSite?: 'Strict' | 'Lax' | 'None';
}

/** Parse satu header Set-Cookie menjadi cookie jar (murni, mudah dites). */
export function parseSetCookie(header: string): OtpCookie | null {
  const parts = header.split(';').map((p) => p.trim());
  const first = parts[0] ?? '';
  const eq = first.indexOf('=');
  if (eq <= 0) return null;
  const name = first.slice(0, eq).trim();
  const value = first.slice(eq + 1).trim();
  if (!name) return null;
  const cookie: OtpCookie = { name, value };
  for (const part of parts.slice(1)) {
    const i = part.indexOf('=');
    const key = (i >= 0 ? part.slice(0, i) : part).trim().toLowerCase();
    const val = i >= 0 ? part.slice(i + 1).trim() : '';
    if (key === 'domain' && val) cookie.domain = val.replace(/^\./, '').toLowerCase();
    else if (key === 'path' && val) cookie.path = val;
    else if (key === 'secure') cookie.secure = true;
    else if (key === 'httponly') cookie.httpOnly = true;
    else if (key === 'max-age') {
      const secs = Number(val);
      if (Number.isFinite(secs)) cookie.expires = Math.floor(Date.now() / 1000) + secs;
    } else if (key === 'expires') {
      const t = Date.parse(val);
      if (Number.isFinite(t)) cookie.expires = Math.floor(t / 1000);
    } else if (key === 'samesite') {
      const v = val.toLowerCase();
      cookie.sameSite = v === 'strict' ? 'Strict' : v === 'none' ? 'None' : 'Lax';
    }
  }
  return cookie;
}

/** Jar cookie minimal selama satu alur login OTP (memori saja). */
export class MuseCookieJar {
  private map = new Map<string, OtpCookie>();

  absorb(setCookies: string[]): void {
    for (const header of setCookies) {
      const cookie = parseSetCookie(header);
      if (!cookie) continue;
      // Cookie penghapus (nilai kosong / kedaluwarsa lampau) membuang entri.
      if (cookie.value === '' || (cookie.expires !== undefined && cookie.expires * 1000 <= Date.now())) {
        this.map.delete(cookie.name);
      } else {
        this.map.set(cookie.name, cookie);
      }
    }
  }

  seed(cookies: OtpCookie[]): void {
    for (const c of cookies) if (c.value) this.map.set(c.name, c);
  }

  get(name: string): string | null {
    return this.map.get(name)?.value ?? null;
  }

  has(name: string): boolean {
    return this.map.has(name);
  }

  header(): string {
    return [...this.map.values()].map((c) => `${c.name}=${c.value}`).join('; ');
  }

  cookies(): OtpCookie[] {
    return [...this.map.values()];
  }
}

// ------------------------------------------------------------- identitas

export interface MuseIdentity {
  id: string | null;
  email: string | null;
  /** Kunci perbandingan stabil: id bila ada, selain itu email kecil. */
  key: string;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function pickString(obj: Record<string, unknown> | null, keys: string[]): string | null {
  if (!obj) return null;
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return null;
}

/**
 * Ekstrak identitas akun Muse dari respons /api/session (toleran
 * terhadap beberapa bentuk payload) + cookie c_user Meta bila ada.
 * Mengembalikan null bila tidak ada identitas yang bisa dipercaya —
 * pemanggil tidak boleh menebak.
 */
export function extractIdentity(json: unknown, jar?: MuseCookieJar): MuseIdentity | null {
  const root = asRecord(json);
  const user = asRecord(root?.user) ?? asRecord(root?.account) ?? asRecord(root?.profile);
  const id =
    pickString(user, ['id', 'user_id', 'userId', 'sub', 'account_id', 'accountId']) ??
    pickString(root, ['user_id', 'userId', 'id', 'sub', 'account_id', 'accountId']);
  const emailRaw =
    pickString(user, ['email', 'contact_point', 'contactPoint']) ??
    pickString(root, ['email', 'contact_point', 'contactPoint']);
  const email = emailRaw && emailRaw.includes('@') ? emailRaw.toLowerCase() : null;
  const metaId = jar?.get('c_user') ?? null;
  const finalId = id ?? (metaId ? `meta:${metaId}` : null);
  if (!finalId && !email) return null;
  return { id: finalId, email, key: finalId ?? `email:${email}` };
}

// ------------------------------------------------------------- kuota

interface NumericLeaf {
  key: string;
  value: number;
}

function collectNumericLeaves(v: unknown, depth: number, out: NumericLeaf[]): void {
  if (depth > 4 || out.length > 200) return;
  const rec = asRecord(v);
  if (!rec) return;
  for (const [k, val] of Object.entries(rec)) {
    if (typeof val === 'number' && Number.isFinite(val)) out.push({ key: k, value: val });
    else if (val !== null && typeof val === 'object') collectNumericLeaves(val, depth + 1, out);
  }
}

/**
 * Normalisasi respons kuota/subscription Muse menjadi angka nyata.
 * Hanya field numerik yang benar-benar ada yang diisi; payload tanpa
 * angka kuota yang masuk akal menghasilkan null (fallback jujur).
 */
export function extractQuota(json: unknown, source: string, checkedAt = nowIso()): MuseQuotaInfo | null {
  const leaves: NumericLeaf[] = [];
  collectNumericLeaves(json, 0, leaves);
  if (leaves.length === 0) return null;
  const isPct = (k: string) => /pct|percent|percentage|ratio/i.test(k);
  const find = (re: RegExp, excludePct = true): number | null => {
    const hit = leaves.find((l) => re.test(l.key) && (!excludePct || !isPct(l.key)));
    return hit ? hit.value : null;
  };
  // Field *LeftTokens (additional/extra) dijumlahkan sebagai sisa.
  const leftTokens = leaves.filter((l) => /left_?tokens?|tokens?_?left|remaining_?tokens?/i.test(l.key));
  let remaining = leftTokens.length > 0 ? leftTokens.reduce((s, l) => s + l.value, 0) : find(/remaining|available|balance|left/i);
  if (remaining !== null && remaining < 0) remaining = null;
  const limit = find(/limit|allowance|cap|total_?tokens?|quota_?total/i);
  const used = find(/used|consumed|spent/i);
  let usedPct = find(/used_?pct|used_?percent|usage_?pct|pct_?used/i, false) ?? find(/pct|percent/i, false);
  if (usedPct !== null) {
    if (usedPct <= 1 && usedPct > 0) usedPct = Math.round(usedPct * 1000) / 10;
    if (usedPct < 0 || usedPct > 100) usedPct = null;
  }
  if (remaining === null && limit === null && used === null && usedPct === null) return null;
  return {
    remainingTokens: remaining !== null ? Math.round(remaining) : null,
    limitTokens: limit !== null ? Math.round(limit) : null,
    usedTokens: used !== null ? Math.round(used) : null,
    usedPct,
    checkedAt,
    source,
  };
}

// ------------------------------------------------------------- klien native-auth

const QUOTA_CANDIDATES = [
  '/api/settings/subscription/balance',
  '/api/subscription',
  '/api/usage',
  '/api/cvm/subscription/balance',
  '/api/auth/native/quota',
];

interface UpstreamErrorInfo extends MuseOtpUpstreamError {
  detail: string;
  combined: string;
}

function sanitizeLogToken(value: string | null): string {
  if (!value) return '-';
  const clean = value.replace(/[^A-Za-z0-9 _.-]/g, '').trim().slice(0, 80);
  return clean || '-';
}

/**
 * Ringkasan error muse.ai yang aman untuk klasifikasi/log: hanya
 * status + type/title/detail pendek dari payload error. Nilai kode,
 * cookie, token CSRF, dan email tidak pernah masuk ke sini.
 */
function upstreamErrorInfo(res: MuseHttpResponse): UpstreamErrorInfo {
  const rec = asRecord(res.json);
  const nested = asRecord(rec?.error);
  const type =
    pickString(rec, ['type', 'error_code', 'code']) ??
    pickString(nested, ['type', 'error_code', 'code']) ??
    pickString(rec, ['error']);
  const title = pickString(rec, ['title']) ?? pickString(nested, ['title']);
  const detail =
    pickString(rec, ['detail', 'message']) ??
    pickString(nested, ['detail', 'message']) ??
    pickString(rec, ['error']) ??
    res.text.slice(0, 300);
  const combined = [type, title, detail].filter(Boolean).join(' ');
  return { status: res.status, type, title, detail, combined };
}

function upstreamOf(info: UpstreamErrorInfo): MuseOtpUpstreamError {
  return { status: info.status, type: info.type, title: info.title };
}

function errorText(json: unknown, text: string): string {
  return upstreamErrorInfo({ status: 0, setCookies: [], text, json }).combined.slice(0, 300);
}

function looksProfileIncomplete(status: number, json: unknown, text: string): boolean {
  const rec = asRecord(json);
  if (!rec) return false;
  const flags = ['needs_registration', 'needsRegistration', 'registration_required', 'profile_incomplete', 'needs_profile_completion'];
  if (flags.some((f) => rec[f] === true)) return true;
  const next = pickString(rec, ['next_step', 'nextStep', 'next', 'redirect']);
  if (next && /register|profile|complete/i.test(next)) return true;
  if (status >= 400 && /register|profile.*(incomplete|complete)|complete.*(profile|registration)/i.test(errorText(json, text))) return true;
  return false;
}

/**
 * Klien native-auth Muse untuk satu alur login. Transport dan jar
 * disuntikkan; kelas ini tidak menyentuh DB/vault/jaringan langsung.
 */
export class MuseNativeAuth {
  readonly jar = new MuseCookieJar();
  private csrf: string | null = null;
  private readonly waterfall = uuidv7();
  private readonly log: (msg: string) => void;

  constructor(
    private readonly transport: MuseHttpTransport,
    opts: { log?: (msg: string) => void } = {},
  ) {
    this.log = opts.log ?? (() => {});
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    const cookie = this.jar.header();
    return {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(this.csrf ? { 'x-hatch-csrf-token': this.csrf } : {}),
      'x-hatch-waterfall-id': this.waterfall,
      'x-hatch-caa-reg-entry-point': 'login_home',
      ...extra,
    };
  }

  private async call(req: MuseHttpRequest): Promise<MuseHttpResponse> {
    let res: MuseHttpResponse;
    try {
      res = await this.transport({ ...req, headers: { ...this.headers(), ...req.headers } });
    } catch {
      throw new MuseOtpError('network', museOtpErrorMessage('network'));
    }
    this.jar.absorb(res.setCookies);
    // Token CSRF yang sah untuk header x-hatch-csrf-token pada alur
    // web adalah csrf_token dari BODY /restart. Nilai cookie
    // hatch_native_auth_csrf berbeda dan TIDAK boleh menimpa token
    // body setelah send-otp — penimpaan itu membuat confirm-otp
    // ditolak csrfFailed (terverifikasi ke muse.ai 18 Des 2026).
    // Cookie hanya dipakai bila belum ada token body (fallback
    // bootstrap mobile).
    const bodyCsrf = pickString(asRecord(res.json), ['csrf_token', 'csrfToken', 'csrf']);
    if (bodyCsrf) this.csrf = bodyCsrf;
    else if (!this.csrf) {
      const csrfCookie = this.jar.get('hatch_native_auth_csrf');
      if (csrfCookie) this.csrf = csrfCookie;
    }
    return res;
  }

  private logConfirmFailure(info: UpstreamErrorInfo, code: MuseOtpErrorCode): void {
    this.log(
      `[muse-otp] confirm gagal status=${info.status} type=${sanitizeLogToken(info.type)} title=${sanitizeLogToken(info.title)} classified=${code}`,
    );
  }

  /**
   * Langkah 1: siapkan sesi native-auth (token CSRF).
   * Alur web muse.ai memulai dari POST /api/auth/native/restart yang
   * mengembalikan csrf_token di body + cookie hatch_native_auth_*;
   * tanpa langkah ini send-otp ditolak 403 csrfFailed (terverifikasi
   * 18 Des 2026). Endpoint /bootstrap milik klien mobile dan 404 di
   * web — dipakai hanya sebagai fallback bila restart tidak ada.
   */
  async bootstrap(): Promise<void> {
    const res = await this.call({ method: 'POST', path: '/api/auth/native/restart', body: '{}' });
    if (res.status === 404) {
      const legacy = await this.call({ method: 'POST', path: '/api/auth/native/bootstrap', body: '{}' });
      const legacyCsrf = pickString(asRecord(legacy.json), ['csrf_token', 'csrfToken', 'csrf']);
      if (legacyCsrf) this.csrf = legacyCsrf;
      if (legacy.status >= 400) {
        throw new MuseOtpError('bootstrap_failed', museOtpErrorMessage('bootstrap_failed'));
      }
      return;
    }
    const csrfBody = pickString(asRecord(res.json), ['csrf_token', 'csrfToken', 'csrf']);
    if (csrfBody) this.csrf = csrfBody;
    if (res.status >= 400) {
      throw new MuseOtpError('bootstrap_failed', museOtpErrorMessage('bootstrap_failed'));
    }
  }

  /** Langkah 2: kirim kode OTP ke email pemilik akun. */
  async sendOtp(email: string): Promise<void> {
    const res = await this.call({
      method: 'POST',
      path: '/api/auth/native/send-otp',
      body: JSON.stringify({ contact_point: email, region: 'US' }),
    });
    if (res.status === 429) throw new MuseOtpError('otp_rate_limited', museOtpErrorMessage('otp_rate_limited'), { upstream: upstreamOf(upstreamErrorInfo(res)) });
    if (res.status >= 400) {
      const info = upstreamErrorInfo(res);
      if (/csrf/i.test(info.combined)) throw new MuseOtpError('csrf_failed', museOtpErrorMessage('csrf_failed'), { upstream: upstreamOf(info) });
      if (/rate|too many|throttl/i.test(info.combined)) throw new MuseOtpError('otp_rate_limited', museOtpErrorMessage('otp_rate_limited'), { upstream: upstreamOf(info) });
      throw new MuseOtpError('unknown', `Kode verifikasi gagal dikirim. ${info.detail ? `(${info.detail})` : ''}`.trim(), { upstream: upstreamOf(info) });
    }
  }

  /**
   * Langkah 3: konfirmasi kode OTP. Sukses = cookie hatch_sess di
   * jar. Profil belum lengkap dicoba diselesaikan lewat
   * register-completion; bila tetap belum ada sesi, dilempar
   * profile_incomplete agar UI mengarahkan ke browser.
   */
  async confirmOtp(code: string): Promise<void> {
    const res = await this.call({
      method: 'POST',
      path: '/api/auth/native/confirm-otp',
      body: JSON.stringify({ otp_code: code }),
    });
    if (this.jar.has('hatch_sess')) return;
    if (res.status >= 400) {
      const info = upstreamErrorInfo(res);
      const upstream = upstreamOf(info);
      const fail = (code: MuseOtpErrorCode, message = museOtpErrorMessage(code)): never => {
        this.logConfirmFailure(info, code);
        throw new MuseOtpError(code, message, { upstream });
      };
      if (res.status === 429 || /rate|too many|throttl/i.test(info.combined)) fail('otp_rate_limited');
      // Urutan penting: tipe error muse.ai (invalidCode/csrfFailed)
      // harus dikenali dari type+title+detail sekaligus — detail
      // generik "Refresh the page..." tidak boleh menutupi type.
      if (/csrf/i.test(info.combined)) fail('csrf_failed');
      if (/expired|timeout|timed out|kedaluwarsa/i.test(info.combined)) fail('otp_expired');
      if (looksProfileIncomplete(res.status, res.json, res.text)) {
        const completed = await this.registerCompletion().catch(() => false);
        if (completed && this.jar.has('hatch_sess')) return;
        fail('profile_incomplete');
      }
      if (/invalidcode|otp|code|invalid|incorrect|wrong|mismatch|tidak valid/i.test(info.combined) || res.status === 400 || res.status === 401 || res.status === 422) {
        fail('otp_wrong');
      }
      fail('unknown');
    }
    // 2xx tanpa sesi: profil belum lengkap bila ada penandanya atau
    // cookie native-auth selain CSRF (alur pendaftaran menggantung).
    const pendingNative = this.jar.cookies().some(
      (c) => c.name.startsWith('hatch_native_auth_') && c.name !== 'hatch_native_auth_csrf',
    );
    if (looksProfileIncomplete(res.status, res.json, res.text) || pendingNative) {
      const completed = await this.registerCompletion().catch(() => false);
      if (completed && this.jar.has('hatch_sess')) return;
      throw new MuseOtpError('profile_incomplete', museOtpErrorMessage('profile_incomplete'));
    }
    // 2xx tanpa sesi dan tanpa penanda native-auth: sesi ditolak.
    throw new MuseOtpError('session_rejected', museOtpErrorMessage('session_rejected'));
  }

  /** Langkah 4 (bila perlu): selesaikan pendaftaran akun baru. */
  async registerCompletion(): Promise<boolean> {
    const res = await this.call({ method: 'POST', path: '/api/auth/native/register-completion', body: '{}' });
    return res.status < 400;
  }

  /**
   * Probe sesi deterministik: GET /api/session dengan cookie jar
   * (atau cookie yang diberikan). 200 + identitas = sesi hidup.
   */
  async probeSession(cookies?: OtpCookie[]): Promise<{ status: 'ok' | 'expired' | 'unknown'; identity: MuseIdentity | null }> {
    const jar = new MuseCookieJar();
    if (cookies) jar.seed(cookies);
    else jar.seed(this.jar.cookies());
    let res: MuseHttpResponse;
    try {
      res = await this.transport({
        method: 'GET',
        path: '/api/session',
        headers: { Cookie: jar.header(), 'x-hatch-waterfall-id': this.waterfall },
      });
    } catch {
      return { status: 'unknown', identity: null };
    }
    jar.absorb(res.setCookies);
    if (res.status === 401 || res.status === 403) return { status: 'expired', identity: null };
    if (res.status !== 200) return { status: 'unknown', identity: null };
    return { status: 'ok', identity: extractIdentity(res.json, jar) };
  }

  /**
   * Probe kuota nyata: coba kandidat endpoint berurutan dengan
   * cookie sesi; kembalikan angka pertama yang masuk akal, atau
   * null (pemanggil menampilkan fallback jujur).
   */
  async probeQuota(cookies: OtpCookie[]): Promise<MuseQuotaInfo | null> {
    const jar = new MuseCookieJar();
    jar.seed(cookies);
    for (const path of QUOTA_CANDIDATES) {
      let res: MuseHttpResponse;
      try {
        res = await this.transport({
          method: 'GET',
          path,
          headers: { Cookie: jar.header(), 'x-hatch-waterfall-id': this.waterfall },
        });
      } catch {
        continue;
      }
      if (res.status !== 200) continue;
      const quota = extractQuota(res.json, path);
      if (quota) return quota;
    }
    return null;
  }
}
