// Proxy bawaan untuk jalur browser Muse: profil proxy HTTP/SOCKS5 per
// pengguna (penyedia rotating proxy: host:port:username:password,
// targeting negara lewat suffix `-country-xx` pada username).
//
// Batas keamanan:
// - Password hanya hidup di vault terenkripsi (scope 'muse-proxy') dan
//   di memori sesaat saat koneksi dibuka. API profil tidak pernah
//   mengembalikan nilainya (hanya hasProxyPassword).
// - Kredensial tidak pernah masuk argv proses atau log: browser
//   Playwright menerimanya lewat opsi proxy, cek koneksi lewat header
//   Proxy-Authorization / auth SOCKS5 di soket.
// - Fail-closed: proxy terkonfigurasi tapi tak terjangkau / auth gagal
//   menghasilkan error terbaca (proxy_unreachable / proxy_auth_failed),
//   tidak pernah jatuh diam-diam ke koneksi langsung.
import { connect as netConnect, type Socket } from 'node:net';
import { SocksClient } from 'socks';
import { nowIso, uuidv7, type CreateProxyProfile, type ProxyProfileInfo, type UpdateProxyProfile } from '@astamesh/core';
import { tx, type Db } from './db.js';
import type { Vault } from './vault.js';
import { fetchIpViaSocket } from './muse-vpn.js';

export type ProxyErrorCode = 'proxy_unreachable' | 'proxy_auth_failed';

export class ProxyError extends Error {
  constructor(
    readonly code: ProxyErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ProxyError';
  }
}

export const proxyErrorMessage = (code: ProxyErrorCode, detail?: string): string => {
  const base = code === 'proxy_auth_failed'
    ? 'Autentikasi proxy ditolak (proxy_auth_failed). Periksa username/password profil proxy lalu Tes koneksi.'
    : 'Proxy tidak terjangkau (proxy_unreachable). Periksa host/port profil proxy lalu Tes koneksi.';
  return detail ? `${base} (${detail})` : base;
};

/** Proxy siap pakai: username sudah membawa suffix negara bila ada. */
export interface ResolvedProxy {
  protocol: 'http' | 'socks5';
  host: string;
  port: number;
  username?: string;
  password?: string;
  source: 'profile' | 'default' | 'env' | 'server';
  label: string;
}

const PROXY_SCOPE = 'muse-proxy';
const proxySecret = (id: string) => 'muse_proxy_password_' + id;
const CONNECT_TIMEOUT = 10_000;

export function applyCountry(username: string, country: string | null | undefined): string {
  if (!username || !country) return username;
  return `${username}-country-${country.toLowerCase()}`;
}

/** Opsi proxy Playwright; server tanpa kredensial, auth terpisah. */
export function playwrightProxy(p: ResolvedProxy): {
  server: string;
  username?: string;
  password?: string;
  bypass: string;
} {
  return {
    server: `${p.protocol}://${p.host}:${p.port}`,
    ...(p.username ? { username: p.username, password: p.password ?? '' } : {}),
    bypass: 'localhost,127.0.0.1',
  };
}

// ---------------------------------------------------------- proxy bawaan env

export type DefaultProxyParse =
  | { status: 'none' }
  | { status: 'invalid' }
  | { status: 'ok'; proxy: ResolvedProxy };

function parseProxyEnvUrl(
  raw: string | undefined,
  source: 'env' | 'server',
  label: string,
): DefaultProxyParse {
  const value = raw?.trim();
  if (!value) return { status: 'none' };
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'socks5:') return { status: 'invalid' };
    const port = Number(url.port);
    if (!url.hostname || !Number.isInteger(port) || port < 1 || port > 65535) return { status: 'invalid' };
    const username = url.username ? decodeURIComponent(url.username) : '';
    const password = url.password ? decodeURIComponent(url.password) : '';
    return {
      status: 'ok',
      proxy: {
        protocol: url.protocol === 'socks5:' ? 'socks5' : 'http',
        host: url.hostname,
        port,
        ...(username ? { username, password } : {}),
        source,
        label,
      },
    };
  } catch {
    return { status: 'invalid' };
  }
}

/**
 * ASTAMESH_DEFAULT_PROXY: URL http://user:pass@host:port atau
 * socks5://user:pass@host:port untuk pengguna pemilik engine.
 * Env terisi tapi tidak valid = 'invalid' (fail-closed, bukan direct).
 */
export function parseDefaultProxyEnv(env: NodeJS.ProcessEnv = process.env): DefaultProxyParse {
  return parseProxyEnvUrl(env.ASTAMESH_DEFAULT_PROXY, 'env', 'Proxy bawaan engine');
}

/**
 * ASTAMESH_MUSE_SERVER_PROXY: proxy terkelola operator untuk eksekusi
 * Muse di server (semua pengguna). Kredensialnya tidak pernah keluar
 * server: API hanya mengekspos boolean ketersediaan/validitas, dan
 * endpoint native menerima instruksi direct untuk login lokal.
 */
export function parseServerProxyEnv(env: NodeJS.ProcessEnv = process.env): DefaultProxyParse {
  return parseProxyEnvUrl(env.ASTAMESH_MUSE_SERVER_PROXY, 'server', 'Proxy server Muse');
}

export function maskHost(host: string): string {
  if (host.length <= 5) return '***';
  return host.slice(0, 2) + '***' + host.slice(-3);
}

/** Info publik proxy bawaan: tanpa kredensial, host ter-mask. */
export function defaultProxyPublicInfo(env: NodeJS.ProcessEnv = process.env): {
  hasDefaultProxy: boolean;
  defaultProxy: { protocol: 'http' | 'socks5'; hostMasked: string; port: number } | null;
  defaultProxyInvalid: boolean;
} {
  const parsed = parseDefaultProxyEnv(env);
  if (parsed.status === 'none') return { hasDefaultProxy: false, defaultProxy: null, defaultProxyInvalid: false };
  if (parsed.status === 'invalid') return { hasDefaultProxy: true, defaultProxy: null, defaultProxyInvalid: true };
  return {
    hasDefaultProxy: true,
    defaultProxy: {
      protocol: parsed.proxy.protocol,
      hostMasked: maskHost(parsed.proxy.host),
      port: parsed.proxy.port,
    },
    defaultProxyInvalid: false,
  };
}

// ------------------------------------------------------------- profil proxy

interface ProxyProfileRow {
  id: string;
  user_id: string;
  name: string;
  protocol: string;
  host: string;
  port: number;
  username: string;
  country: string | null;
  is_default: number;
  created_at: string;
}

/** Penyimpanan profil proxy per pengguna; password di vault saja. */
export class ProxyProfiles {
  constructor(
    private db: Db,
    private vault: Vault,
  ) {}

  private row(id: string, userId: string): ProxyProfileRow | null {
    const row = this.db.prepare('SELECT * FROM proxy_profiles WHERE id = ?').get(id) as ProxyProfileRow | undefined;
    return row && row.user_id === userId ? row : null;
  }

  private toInfo(r: ProxyProfileRow): ProxyProfileInfo {
    return {
      id: r.id,
      name: r.name,
      protocol: r.protocol === 'socks5' ? 'socks5' : 'http',
      host: r.host,
      port: r.port,
      username: r.username,
      country: r.country,
      isDefault: r.is_default === 1,
      hasProxyPassword: !!this.db.prepare('SELECT 1 FROM secrets WHERE agent_id = ? AND name = ?').get(PROXY_SCOPE, proxySecret(r.id)),
      createdAt: r.created_at,
    };
  }

  list(userId: string): ProxyProfileInfo[] {
    const rows = this.db
      .prepare('SELECT * FROM proxy_profiles WHERE user_id = ? ORDER BY created_at ASC')
      .all(userId) as unknown as ProxyProfileRow[];
    return rows.map((r) => this.toInfo(r));
  }

  get(id: string, userId: string): ProxyProfileInfo | null {
    const row = this.row(id, userId);
    return row ? this.toInfo(row) : null;
  }

  defaultRow(userId: string): ProxyProfileRow | null {
    const row = this.db
      .prepare('SELECT * FROM proxy_profiles WHERE user_id = ? AND is_default = 1 ORDER BY created_at ASC LIMIT 1')
      .get(userId) as ProxyProfileRow | undefined;
    return row ?? null;
  }

  hasDefault(userId: string): boolean {
    return this.defaultRow(userId) !== null;
  }

  create(userId: string, input: CreateProxyProfile): ProxyProfileInfo {
    const id = uuidv7();
    tx(this.db, () => {
      if (input.isDefault) {
        this.db.prepare('UPDATE proxy_profiles SET is_default = 0 WHERE user_id = ?').run(userId);
      }
      this.db.prepare(
        'INSERT INTO proxy_profiles (id, user_id, name, protocol, host, port, username, country, is_default, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(
        id, userId, input.name, input.protocol, input.host, input.port,
        input.username ?? '', input.country ? input.country.toLowerCase() : null,
        input.isDefault ? 1 : 0, nowIso(),
      );
      if (input.password) this.vault.setSecret(this.db, PROXY_SCOPE, proxySecret(id), input.password);
    });
    return this.get(id, userId)!;
  }

  update(id: string, userId: string, input: UpdateProxyProfile): ProxyProfileInfo | null {
    const row = this.row(id, userId);
    if (!row) return null;
    tx(this.db, () => {
      if (input.isDefault === true) {
        this.db.prepare('UPDATE proxy_profiles SET is_default = 0 WHERE user_id = ?').run(userId);
      }
      this.db.prepare(
        'UPDATE proxy_profiles SET name = ?, protocol = ?, host = ?, port = ?, username = ?, country = ?, is_default = ? WHERE id = ?',
      ).run(
        input.name ?? row.name,
        input.protocol ?? row.protocol,
        input.host ?? row.host,
        input.port ?? row.port,
        input.username ?? row.username,
        input.country === undefined ? row.country : input.country ? input.country.toLowerCase() : null,
        input.isDefault === undefined ? row.is_default : input.isDefault ? 1 : 0,
        id,
      );
      // Password write-only: kosong = pertahankan, null = hapus.
      if (input.password === null) this.vault.deleteSecret(this.db, PROXY_SCOPE, proxySecret(id));
      else if (input.password) this.vault.setSecret(this.db, PROXY_SCOPE, proxySecret(id), input.password);
    });
    return this.get(id, userId);
  }

  delete(id: string, userId: string): boolean {
    const row = this.row(id, userId);
    if (!row) return false;
    tx(this.db, () => {
      this.db.prepare('DELETE FROM proxy_profiles WHERE id = ?').run(id);
      this.db.prepare('UPDATE muse_accounts SET proxy_profile_id = NULL WHERE proxy_profile_id = ?').run(id);
      this.vault.deleteSecret(this.db, PROXY_SCOPE, proxySecret(id));
    });
    return true;
  }

  /** Proxy siap pakai dari satu profil (password dibaca dari vault). */
  resolvedFromRow(row: ProxyProfileRow, source: 'profile' | 'default'): ResolvedProxy {
    const password = this.vault.getSecret(this.db, PROXY_SCOPE, proxySecret(row.id));
    const username = applyCountry(row.username, row.country);
    return {
      protocol: row.protocol === 'socks5' ? 'socks5' : 'http',
      host: row.host,
      port: row.port,
      ...(username ? { username, password: password ?? '' } : {}),
      source,
      label: row.name,
    };
  }

  resolvedById(id: string, userId: string): ResolvedProxy | null {
    const row = this.row(id, userId);
    return row ? this.resolvedFromRow(row, 'profile') : null;
  }

  resolvedDefault(userId: string): ResolvedProxy | null {
    const row = this.defaultRow(userId);
    return row ? this.resolvedFromRow(row, 'default') : null;
  }
}

// ------------------------------------------------------------ koneksi proxy

async function connectHttpProxy(p: ResolvedProxy, host: string, port: number): Promise<Socket> {
  return new Promise<Socket>((resolve, reject) => {
    const socket = netConnect({ host: p.host, port: p.port });
    let settled = false;
    let buffer = Buffer.alloc(0);
    const fail = (code: ProxyErrorCode) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new ProxyError(code, proxyErrorMessage(code)));
    };
    socket.setTimeout(CONNECT_TIMEOUT, () => fail('proxy_unreachable'));
    socket.once('error', () => fail('proxy_unreachable'));
    socket.once('connect', () => {
      const auth = p.username
        ? `Proxy-Authorization: Basic ${Buffer.from(`${p.username}:${p.password ?? ''}`).toString('base64')}\r\n`
        : '';
      socket.write(
        `CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n${auth}Proxy-Connection: keep-alive\r\n\r\n`,
      );
    });
    socket.on('data', (chunk: Buffer) => {
      if (settled) return;
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf('\r\n\r\n');
      if (end === -1) {
        if (buffer.length > 16_384) fail('proxy_unreachable');
        return;
      }
      const head = buffer.subarray(0, end).toString('latin1');
      const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(head)?.[1] ?? 0);
      if (status === 407) return fail('proxy_auth_failed');
      if (status !== 200) return fail('proxy_unreachable');
      settled = true;
      socket.setTimeout(0);
      socket.removeAllListeners('data');
      socket.removeAllListeners('error');
      const rest = buffer.subarray(end + 4);
      if (rest.length > 0) socket.unshift(rest);
      resolve(socket);
    });
  });
}

async function connectSocks5Proxy(p: ResolvedProxy, host: string, port: number): Promise<Socket> {
  try {
    const { socket } = await SocksClient.createConnection({
      proxy: {
        host: p.host,
        port: p.port,
        type: 5,
        ...(p.username ? { userId: p.username, password: p.password ?? '' } : {}),
      },
      command: 'connect',
      timeout: CONNECT_TIMEOUT,
      destination: { host, port },
    });
    return socket;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code: ProxyErrorCode = /auth/i.test(message) ? 'proxy_auth_failed' : 'proxy_unreachable';
    throw new ProxyError(code, proxyErrorMessage(code));
  }
}

/** Buka soket TCP ke host:port lewat proxy; gagal = ProxyError. */
export async function connectThroughProxy(p: ResolvedProxy, host: string, port: number): Promise<Socket> {
  return p.protocol === 'socks5' ? connectSocks5Proxy(p, host, port) : connectHttpProxy(p, host, port);
}

/** Fail-closed: target harus terjangkau lewat proxy sebelum browser dibuka. */
export async function checkProxy(p: ResolvedProxy, target: string): Promise<void> {
  const url = new URL(target);
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  const socket = await connectThroughProxy(p, url.hostname, port);
  socket.destroy();
}

/** IP egress nyata lewat proxy (pola fetchEgressIp VPN). */
export async function fetchEgressIpViaProxy(p: ResolvedProxy, target: string): Promise<string> {
  const url = new URL(target);
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('URL cek IP tidak valid.');
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  const socket = await connectThroughProxy(p, url.hostname, port);
  try {
    return await fetchIpViaSocket(socket, target);
  } catch (err) {
    if (err instanceof ProxyError) throw err;
    throw new ProxyError('proxy_unreachable', proxyErrorMessage('proxy_unreachable'));
  }
}
