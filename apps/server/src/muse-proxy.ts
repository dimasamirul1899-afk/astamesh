// Per-slot Muse proxying. The browser never sees upstream credentials:
// it talks to a loopback SOCKS5 forwarder owned by the engine, and the
// forwarder authenticates to the user's upstream proxy. Fail-closed:
// when a slot is in proxy mode and the upstream cannot be reached, the
// caller must not open the browser or session at all (no direct fallback).
import { connect, createServer, type Server, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';

export interface MuseProxyConfig {
  scheme: 'socks5' | 'http';
  host: string;
  port: number;
  username?: string;
  password?: string;
}

export class MuseProxyError extends Error {}

const DEFAULT_TIMEOUT_MS = 10_000;

function fail(message: string): never {
  throw new MuseProxyError(message);
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new MuseProxyError(message)), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

/** Read exactly n bytes from a socket (buffered). */
function readExact(socket: Socket, n: number, buffer: { buf: Buffer }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const take = () => {
      if (buffer.buf.length >= n) {
        const out = buffer.buf.subarray(0, n);
        buffer.buf = buffer.buf.subarray(n);
        cleanup();
        resolve(out);
      }
    };
    const onData = (chunk: Buffer) => { buffer.buf = Buffer.concat([buffer.buf, chunk]); take(); };
    const onError = (err: Error) => { cleanup(); reject(err); };
    const onClose = () => { cleanup(); reject(new MuseProxyError('koneksi proxy tertutup')); };
    const cleanup = () => {
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
    };
    socket.on('data', onData);
    socket.on('error', onError);
    socket.on('close', onClose);
    take();
  });
}

function encodeSocksAddress(host: string, port: number): Buffer {
  const portBuf = Buffer.alloc(2);
  portBuf.writeUInt16BE(port, 0);
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) return Buffer.concat([Buffer.from([0x01, ...v4.slice(1).map(Number)]), portBuf]);
  const name = Buffer.from(host, 'utf8');
  if (name.length > 255) fail('nama host tujuan terlalu panjang');
  return Buffer.concat([Buffer.from([0x03, name.length]), name, portBuf]);
}

async function socks5Connect(cfg: MuseProxyConfig, targetHost: string, targetPort: number, timeoutMs: number): Promise<Socket> {
  const socket = connect(cfg.port, cfg.host);
  const buffer = { buf: Buffer.alloc(0) };
  try {
    await withTimeout(new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('error', reject);
    }), timeoutMs, 'proxy tidak terjangkau');
    const methods = cfg.username ? [0x00, 0x02] : [0x00];
    socket.write(Buffer.from([0x05, methods.length, ...methods]));
    const greeting = await withTimeout(readExact(socket, 2, buffer), timeoutMs, 'proxy tidak merespons');
    if (greeting[0] !== 0x05) fail('proxy bukan SOCKS5');
    if (greeting[1] === 0x02) {
      if (!cfg.username) fail('proxy meminta autentikasi tetapi username kosong');
      const user = Buffer.from(cfg.username, 'utf8');
      const pass = Buffer.from(cfg.password ?? '', 'utf8');
      socket.write(Buffer.concat([Buffer.from([0x01, user.length]), user, Buffer.from([pass.length]), pass]));
      const auth = await withTimeout(readExact(socket, 2, buffer), timeoutMs, 'autentikasi proxy tidak merespons');
      if (auth[1] !== 0x00) fail('autentikasi proxy ditolak');
    } else if (greeting[1] !== 0x00) {
      fail('proxy menolak metode koneksi');
    }
    socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), encodeSocksAddress(targetHost, targetPort)]));
    const head = await withTimeout(readExact(socket, 4, buffer), timeoutMs, 'proxy tidak merespons CONNECT');
    if (head[1] !== 0x00) fail(`proxy menolak koneksi ke ${targetHost}:${targetPort} (kode ${head[1]})`);
    const atyp = head[3];
    const addrLen = atyp === 0x01 ? 4 : atyp === 0x04 ? 16 : atyp === 0x03 ? (await readExact(socket, 1, buffer))[0] : fail('balasan proxy tidak valid');
    await readExact(socket, addrLen + 2, buffer);
    if (buffer.buf.length > 0) socket.unshift(buffer.buf);
    return socket;
  } catch (err) {
    socket.destroy();
    throw err instanceof MuseProxyError ? err : new MuseProxyError(`proxy SOCKS5 gagal: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function httpConnect(cfg: MuseProxyConfig, targetHost: string, targetPort: number, timeoutMs: number): Promise<Socket> {
  const socket = connect(cfg.port, cfg.host);
  try {
    await withTimeout(new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('error', reject);
    }), timeoutMs, 'proxy tidak terjangkau');
    const lines = [
      `CONNECT ${targetHost}:${targetPort} HTTP/1.1`,
      `Host: ${targetHost}:${targetPort}`,
      'Proxy-Connection: keep-alive',
    ];
    if (cfg.username) {
      const token = Buffer.from(`${cfg.username}:${cfg.password ?? ''}`, 'utf8').toString('base64');
      lines.push(`Proxy-Authorization: Basic ${token}`);
    }
    socket.write(lines.join('\r\n') + '\r\n\r\n');
    const head = await withTimeout(new Promise<Buffer>((resolve, reject) => {
      let data = Buffer.alloc(0);
      const onData = (chunk: Buffer) => {
        data = Buffer.concat([data, chunk]);
        const end = data.indexOf('\r\n\r\n');
        if (end >= 0) {
          socket.off('data', onData);
          const rest = data.subarray(end + 4);
          if (rest.length > 0) socket.unshift(rest);
          resolve(data.subarray(0, end));
        }
      };
      socket.on('data', onData);
      socket.once('error', reject);
      socket.once('close', () => reject(new MuseProxyError('proxy menutup koneksi')));
    }), timeoutMs, 'proxy tidak merespons CONNECT');
    const statusLine = head.toString('latin1').split('\r\n')[0] ?? '';
    const status = Number(statusLine.match(/HTTP\/\d\.\d (\d{3})/)?.[1] ?? 0);
    if (status !== 200) fail(`proxy menolak CONNECT ke ${targetHost}:${targetPort} (HTTP ${status || '?'})`);
    return socket;
  } catch (err) {
    socket.destroy();
    throw err instanceof MuseProxyError ? err : new MuseProxyError(`proxy HTTP gagal: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Open a TCP tunnel to target through the upstream proxy. */
export function connectViaProxy(cfg: MuseProxyConfig, targetHost: string, targetPort: number, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Socket> {
  return cfg.scheme === 'socks5'
    ? socks5Connect(cfg, targetHost, targetPort, timeoutMs)
    : httpConnect(cfg, targetHost, targetPort, timeoutMs);
}

/**
 * Fail-closed reachability check: the upstream proxy must be able to
 * open a tunnel to the target (default muse.ai:443) before any
 * browser or session for the slot is started.
 */
export async function checkProxyReachable(cfg: MuseProxyConfig, targetHost = 'muse.ai', targetPort = 443): Promise<void> {
  const socket = await connectViaProxy(cfg, targetHost, targetPort);
  socket.destroy();
}

/** Egress IP through the proxy (or direct when cfg is null). Honest errors. */
export async function fetchEgressIp(cfg: MuseProxyConfig | null, egressUrl: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<string> {
  const url = new URL(egressUrl);
  const isTls = url.protocol === 'https:';
  const port = Number(url.port || (isTls ? 443 : 80));
  let socket: Socket;
  if (cfg) {
    socket = await connectViaProxy(cfg, url.hostname, port, timeoutMs);
  } else {
    socket = connect(port, url.hostname);
    await withTimeout(new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('error', reject);
    }), timeoutMs, 'layanan cek IP tidak terjangkau');
  }
  try {
    const stream: Socket = isTls
      ? tlsConnect({ socket, servername: url.hostname })
      : socket;
    if (isTls) {
      await withTimeout(new Promise<void>((resolve, reject) => {
        stream.once('secureConnect', resolve);
        stream.once('error', reject);
      }), timeoutMs, 'TLS ke layanan cek IP gagal');
    }
    const path = url.pathname + url.search;
    stream.write(`GET ${path} HTTP/1.1\r\nHost: ${url.host}\r\nUser-Agent: AstaMesh/0.6\r\nConnection: close\r\n\r\n`);
    const body = await withTimeout(new Promise<string>((resolve, reject) => {
      let data = '';
      stream.on('data', (c: Buffer) => { data += c.toString('utf8'); });
      stream.once('end', () => resolve(data));
      stream.once('error', reject);
    }), timeoutMs, 'layanan cek IP tidak merespons');
    const payload = body.split('\r\n\r\n').slice(1).join('\r\n\r\n');
    const jsonIp = payload.match(/"ip"\s*:\s*"([0-9a-fA-F:.]+)"/)?.[1];
    const plainIp = payload.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/)?.[0]
      ?? payload.match(/\b[0-9a-fA-F]{0,4}(?::[0-9a-fA-F]{0,4}){2,}\b/)?.[0];
    const ip = (jsonIp ?? plainIp ?? '').trim();
    if (!ip || ip.length < 3 || ip.length > 45) {
      fail('layanan cek IP mengembalikan respons tidak dikenal');
    }
    return ip;
  } finally {
    socket.destroy();
  }
}

export interface ProxyForwarder {
  port: number;
  close(): Promise<void>;
}

/**
 * Loopback SOCKS5 forwarder (no-auth, CONNECT only) that tunnels through
 * the upstream proxy. Chromium points at 127.0.0.1:<port>; upstream
 * credentials never appear in browser arguments.
 */
export function startProxyForwarder(cfg: MuseProxyConfig): Promise<ProxyForwarder> {
  const sockets = new Set<Socket>();
  const server: Server = createServer((client) => {
    sockets.add(client);
    client.on('close', () => sockets.delete(client));
    client.on('error', () => client.destroy());
    void handleClient(client, cfg).catch(() => client.destroy());
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new MuseProxyError('forwarder proxy gagal dimulai'));
        return;
      }
      resolve({
        port: address.port,
        close: () => new Promise<void>((done) => {
          for (const s of sockets) s.destroy();
          server.close(() => done());
        }),
      });
    });
  });
}

async function handleClient(client: Socket, cfg: MuseProxyConfig): Promise<void> {
  const buffer = { buf: Buffer.alloc(0) };
  const greeting = await readExact(client, 2, buffer);
  if (greeting[0] !== 0x05) return fail('bukan SOCKS5');
  await readExact(client, greeting[1], buffer);
  client.write(Buffer.from([0x05, 0x00]));
  const head = await readExact(client, 4, buffer);
  if (head[0] !== 0x05 || head[1] !== 0x01) {
    client.write(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
    return;
  }
  const atyp = head[3];
  let host: string;
  if (atyp === 0x01) {
    const b = await readExact(client, 4, buffer);
    host = [...b].join('.');
  } else if (atyp === 0x03) {
    const len = (await readExact(client, 1, buffer))[0];
    host = (await readExact(client, len, buffer)).toString('utf8');
  } else if (atyp === 0x04) {
    const b = await readExact(client, 16, buffer);
    const parts: string[] = [];
    for (let i = 0; i < 16; i += 2) parts.push(b.readUInt16BE(i).toString(16));
    host = parts.join(':');
  } else {
    client.write(Buffer.from([0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
    return;
  }
  const port = (await readExact(client, 2, buffer)).readUInt16BE(0);
  let upstream: Socket;
  try {
    upstream = await connectViaProxy(cfg, host, port);
  } catch {
    client.write(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
    client.destroy();
    return;
  }
  client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
  if (buffer.buf.length > 0) upstream.write(buffer.buf);
  upstream.on('error', () => client.destroy());
  client.pipe(upstream);
  upstream.pipe(client);
}
