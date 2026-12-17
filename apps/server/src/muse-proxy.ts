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
import { connect as netConnect, createServer as createNetServer, type Socket } from 'node:net';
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
    // WHATWG URL mengosongkan port default (http:80) — port kosong
    // berarti port bawaan protokol, bukan konfigurasi rusak.
    const port = url.port === '' ? (url.protocol === 'socks5:' ? 1080 : 80) : Number(url.port);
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

  private async row(id: string, userId: string): Promise<ProxyProfileRow | null> {
    const row = (await this.db.get('SELECT * FROM proxy_profiles WHERE id = ?', [id])) as ProxyProfileRow | undefined;
    return row && row.user_id === userId ? row : null;
  }

  private async toInfo(r: ProxyProfileRow): Promise<ProxyProfileInfo> {
    return {
      id: r.id,
      name: r.name,
      protocol: r.protocol === 'socks5' ? 'socks5' : 'http',
      host: r.host,
      port: r.port,
      username: r.username,
      country: r.country,
      isDefault: r.is_default === 1,
      hasProxyPassword: !!(await this.db.get('SELECT 1 FROM secrets WHERE agent_id = ? AND name = ?', [PROXY_SCOPE, proxySecret(r.id)])),
      createdAt: r.created_at,
    };
  }

  async list(userId: string): Promise<ProxyProfileInfo[]> {
    const rows = (await this.db.all('SELECT * FROM proxy_profiles WHERE user_id = ? ORDER BY created_at ASC', [userId])) as unknown as ProxyProfileRow[];
    return Promise.all(rows.map(async (r) => (await this.toInfo(r))));
  }

  async get(id: string, userId: string): Promise<ProxyProfileInfo | null> {
    const row = (await this.row(id, userId));
    return row ? (await this.toInfo(row)) : null;
  }

  async defaultRow(userId: string): Promise<ProxyProfileRow | null> {
    const row = (await this.db.get('SELECT * FROM proxy_profiles WHERE user_id = ? AND is_default = 1 ORDER BY created_at ASC LIMIT 1', [userId])) as ProxyProfileRow | undefined;
    return row ?? null;
  }

  async hasDefault(userId: string): Promise<boolean> {
    return (await this.defaultRow(userId)) !== null;
  }

  async create(userId: string, input: CreateProxyProfile): Promise<ProxyProfileInfo> {
    const id = uuidv7();
    (await tx(this.db, async () => {
            if (input.isDefault) {
              (await (await this.db.run('UPDATE proxy_profiles SET is_default = 0 WHERE user_id = ?', [userId])));
            }
            (await (await this.db.run('INSERT INTO proxy_profiles (id, user_id, name, protocol, host, port, username, country, is_default, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [id, userId, input.name, input.protocol, input.host, input.port, input.username ?? '', input.country ? input.country.toLowerCase() : null, input.isDefault ? 1 : 0, nowIso()])));
            if (input.password) (await this.vault.setSecret(this.db, PROXY_SCOPE, proxySecret(id), input.password));
          }));
    return (await this.get(id, userId))!;
  }

  async update(id: string, userId: string, input: UpdateProxyProfile): Promise<ProxyProfileInfo | null> {
    const row = (await this.row(id, userId));
    if (!row) return null;
    (await tx(this.db, async () => {
            if (input.isDefault === true) {
              (await (await this.db.run('UPDATE proxy_profiles SET is_default = 0 WHERE user_id = ?', [userId])));
            }
            (await (await this.db.run('UPDATE proxy_profiles SET name = ?, protocol = ?, host = ?, port = ?, username = ?, country = ?, is_default = ? WHERE id = ?', [input.name ?? row.name, input.protocol ?? row.protocol, input.host ?? row.host, input.port ?? row.port, input.username ?? row.username, input.country === undefined ? row.country : input.country ? input.country.toLowerCase() : null, input.isDefault === undefined ? row.is_default : input.isDefault ? 1 : 0, id])));
            // Password write-only: kosong = pertahankan, null = hapus.
            if (input.password === null) (await this.vault.deleteSecret(this.db, PROXY_SCOPE, proxySecret(id)));
            else if (input.password) (await this.vault.setSecret(this.db, PROXY_SCOPE, proxySecret(id), input.password));
          }));
    return (await this.get(id, userId));
  }

  async delete(id: string, userId: string): Promise<boolean> {
    const row = (await this.row(id, userId));
    if (!row) return false;
    (await tx(this.db, async () => {
            (await (await this.db.run('DELETE FROM proxy_profiles WHERE id = ?', [id])));
            (await (await this.db.run('UPDATE muse_accounts SET proxy_profile_id = NULL WHERE proxy_profile_id = ?', [id])));
            (await this.vault.deleteSecret(this.db, PROXY_SCOPE, proxySecret(id)));
          }));
    return true;
  }

  /** Proxy siap pakai dari satu profil (password dibaca dari vault). */
  async resolvedFromRow(row: ProxyProfileRow, source: 'profile' | 'default'): Promise<ResolvedProxy> {
    const password = (await this.vault.getSecret(this.db, PROXY_SCOPE, proxySecret(row.id)));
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

  async resolvedById(id: string, userId: string): Promise<ResolvedProxy | null> {
    const row = (await this.row(id, userId));
    return row ? (await this.resolvedFromRow(row, 'profile')) : null;
  }

  async resolvedDefault(userId: string): Promise<ResolvedProxy | null> {
    const row = (await this.defaultRow(userId));
    return row ? (await this.resolvedFromRow(row, 'default')) : null;
  }
}

// ------------------------------------------------------------ koneksi proxy

const MAX_PROXY_HEADER_BYTES = 16_384;

async function connectHttpProxy(
  p: ResolvedProxy,
  host: string,
  port: number,
  opts: { timeoutMs?: number } = {},
): Promise<Socket> {
  const timeoutMs = opts.timeoutMs ?? CONNECT_TIMEOUT;
  return new Promise<Socket>(async (resolve, reject) => {
    const socket = netConnect({ host: p.host, port: p.port });
    let settled = false;
    let buffer = Buffer.alloc(0);
    // Deadline absolut untuk connect + handshake: socket yang diam di
    // tengah header tidak boleh menggantung pemanggil selamanya.
    const deadline = setTimeout(async () => (await fail('proxy_unreachable')), timeoutMs);
    const cleanup = () => {
      clearTimeout(deadline);
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('end', onEnd);
      socket.removeListener('close', onEnd);
      socket.removeListener('connect', onConnect);
    };
    const fail = (code: ProxyErrorCode) => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(new ProxyError(code, proxyErrorMessage(code)));
    };
    const onError = async () => (await fail('proxy_unreachable'));
    const onEnd = async () => (await fail('proxy_unreachable'));
    const onConnect = async () => {
      const auth = p.username
        ? `Proxy-Authorization: Basic ${Buffer.from(`${p.username}:${p.password ?? ''}`).toString('base64')}\r\n`
        : '';
      socket.write(
        `CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n${auth}Proxy-Connection: keep-alive\r\n\r\n`,
        async (err) => { if (err) (await fail('proxy_unreachable')); },
      );
    };
    const onData = async (chunk: Buffer) => {
      if (settled) return;
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf('\r\n\r\n');
      if (end === -1) {
        if (buffer.length > MAX_PROXY_HEADER_BYTES) (await fail('proxy_unreachable'));
        return;
      }
      const head = buffer.subarray(0, end).toString('latin1');
      const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(head)?.[1] ?? 0);
      if (status === 407) return (await fail('proxy_auth_failed'));
      if (status !== 200) return (await fail('proxy_unreachable'));
      settled = true;
      cleanup();
      // Penjaga error pasca-tunnel: listener konsumen tetap menerima
      // event-nya, tetapi soket tanpa listener error tidak menjatuhkan
      // proses dengan unhandled 'error'.
      socket.on('error', () => {});
      const rest = buffer.subarray(end + 4);
      if (rest.length > 0) {
        // Pause dulu: unshift dalam mode mengalir bisa mengemisi byte
        // sebelum pemanggil memasang listener data (byte hilang).
        // Soket kembali dalam keadaan paused; konsumen pipe/HTTP/TLS
        // me-resume-nya, byte tunnel tidak hilang.
        socket.pause();
        socket.unshift(rest);
      }
      resolve(socket);
    };
    socket.on('error', onError);
    socket.on('end', onEnd);
    socket.on('close', onEnd);
    socket.once('connect', onConnect);
    socket.on('data', onData);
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
export async function connectThroughProxy(
  p: ResolvedProxy,
  host: string,
  port: number,
  opts: { timeoutMs?: number } = {},
): Promise<Socket> {
  return p.protocol === 'socks5' ? (await connectSocks5Proxy(p, host, port)) : (await connectHttpProxy(p, host, port, opts));
}

// ------------------------------------------------- adapter proxy browser

export interface BrowserProxyAdapter {
  proxyOption: { server: string; username?: string; password?: string; bypass: string };
  close: () => Promise<void>;
}

/**
 * Adapter proxy untuk browser Playwright. Proxy HTTP dan SOCKS5 tanpa
 * auth langsung menjadi opsi Playwright. SOCKS5 berpassword tidak
 * didukung Chromium, jadi dibuka relay HTTP loopback (127.0.0.1 saja)
 * yang meneruskan CONNECT dan permintaan bentuk absolut lewat
 * connectThroughProxy — kredensial SOCKS tidak pernah sampai browser,
 * dan kegagalan upstream dijawab 502 tanpa trafik langsung.
 */
export async function openBrowserProxy(p: ResolvedProxy): Promise<BrowserProxyAdapter> {
  if (p.protocol === 'http' || !p.username) {
    return { proxyOption: playwrightProxy(p), close: async () => {} };
  }
  const sockets = new Set<Socket>();
  const server = createNetServer(async (client) => {
    client.on('error', () => {});
    sockets.add(client);
    client.once('close', async () => sockets.delete(client));
    void handleRelayClient(p, client, sockets);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as { port: number }).port;
  let closed = false;
  return {
    proxyOption: { server: `http://127.0.0.1:${port}`, bypass: 'localhost,127.0.0.1' },
    close: async () => {
      if (closed) return;
      closed = true;
      for (const socket of sockets) socket.destroy();
      await new Promise<void>(async (resolve) => (await server.close(() => resolve())));
    },
  };
}

function readRelayHeader(client: Socket): Promise<{ head: string; rest: Buffer } | null> {
  return new Promise((resolve) => {
    let buffer = Buffer.alloc(0);
    const timer = setTimeout(() => done(null), CONNECT_TIMEOUT);
    const done = (value: { head: string; rest: Buffer } | null) => {
      clearTimeout(timer);
      client.removeListener('data', onData);
      client.removeListener('end', onEnd);
      client.removeListener('close', onEnd);
      resolve(value);
    };
    const onEnd = () => done(null);
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf('\r\n\r\n');
      if (end === -1) {
        if (buffer.length > MAX_PROXY_HEADER_BYTES) done(null);
        return;
      }
      done({ head: buffer.subarray(0, end).toString('latin1'), rest: buffer.subarray(end + 4) });
    };
    client.on('data', onData);
    client.once('end', onEnd);
    client.once('close', onEnd);
  });
}

async function handleRelayClient(p: ResolvedProxy, client: Socket, sockets: Set<Socket>): Promise<void> {
  const request = await readRelayHeader(client);
  if (!request) { client.destroy(); return; }
  const lines = request.head.split('\r\n');
  const requestLine = lines[0] ?? '';

  const pipePair = async (upstream: Socket) => {
    // Klien bisa pergi saat upstream masih menyambung: jangan biarkan
    // upstream menggantung tanpa pasangan.
    if (client.destroyed) {
      upstream.destroy();
      return;
    }
    sockets.add(upstream);
    upstream.on('error', () => client.destroy());
    upstream.once('close', async () => { sockets.delete(upstream); client.destroy(); });
    client.once('close', () => upstream.destroy());
    upstream.pipe(client);
    client.pipe(upstream);
  };

  const connectMatch = /^CONNECT ([^:\s]+):(\d+) HTTP\/1\.[01]$/.exec(requestLine);
  if (connectMatch) {
    let upstream: Socket;
    try {
      upstream = await connectThroughProxy(p, connectMatch[1], Number(connectMatch[2]));
    } catch {
      client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      return;
    }
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (request.rest.length > 0) upstream.write(request.rest);
    (await pipePair(upstream));
    return;
  }

  const absoluteMatch = /^([A-Z]+) (https?:\/\/\S+) HTTP\/1\.[01]$/.exec(requestLine);
  if (absoluteMatch) {
    let target: URL;
    try {
      target = new URL(absoluteMatch[2]);
    } catch {
      client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    if (target.protocol !== 'http:') {
      client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    let upstream: Socket;
    try {
      upstream = await connectThroughProxy(p, target.hostname, Number(target.port || 80));
    } catch {
      client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      return;
    }
    const originForm = `${absoluteMatch[1]} ${target.pathname || '/'}${target.search} HTTP/1.1`;
    const headers = lines.slice(1).filter((line) => !/^proxy-(authorization|connection):/i.test(line));
    upstream.write(`${originForm}\r\n${(await headers.join('\r\n'))}\r\n\r\n`);
    if (request.rest.length > 0) upstream.write(request.rest);
    (await pipePair(upstream));
    return;
  }

  client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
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
