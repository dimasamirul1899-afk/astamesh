// Transport proxy Muse: siklus hidup koneksi HTTP CONNECT harus
// terbatas (deadline absolut, EOF dini gagal cepat, header dibatasi,
// byte sisa header selamat sebagai data tunnel) dan relay loopback
// untuk SOCKS5 berpassword harus meneruskan CONNECT + bentuk absolut
// tanpa pernah jatuh ke koneksi langsung saat auth gagal.
// Kredensial di sini fixture tes, bukan kredensial asli.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { connect as netConnect, createServer as createNetServer, type Server as NetServer, type Socket } from 'node:net';
import {
  ProxyError,
  connectThroughProxy,
  openBrowserProxy,
  parseDefaultProxyEnv,
  parseServerProxyEnv,
  type ResolvedProxy,
} from '../src/muse-proxy.js';

const httpProxy = (port: number): ResolvedProxy => ({
  protocol: 'http', host: '127.0.0.1', port, username: 'u1', password: 'p1', source: 'profile', label: 'fixture',
});
const socksProxy = (port: number, password = 'rahasia-socks-1'): ResolvedProxy => ({
  protocol: 'socks5', host: '127.0.0.1', port, username: 'socksuser', password, source: 'profile', label: 'fixture',
});

function listen(server: NetServer | HttpServer): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
  });
}

/** Server TCP sekali pakai dengan perilaku scripted per koneksi. */
async function scriptedServer(onSocket: (s: Socket) => void): Promise<{ port: number; close: () => void }> {
  const server = createNetServer((s) => { s.on('error', () => {}); onSocket(s); });
  const port = await listen(server);
  return { port, close: async () => (await server.close()) };
}

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'resolved';
  } catch (err) {
    return err instanceof ProxyError ? err.code : `other:${(err as Error).message}`;
  }
};

describe('parse port default env proxy', () => {
  it('HTTP tanpa port dan port 80 eksplisit diterima sebagai 80', () => {
    for (const raw of ['http://u:p@host.example', 'http://u:p@host.example:80']) {
      const parsed = parseServerProxyEnv({ ASTAMESH_MUSE_SERVER_PROXY: raw });
      expect(parsed.status).toBe('ok');
      if (parsed.status === 'ok') expect(parsed.proxy.port).toBe(80);
    }
  });

  it('SOCKS5 tanpa port diterima sebagai 1080', () => {
    const parsed = parseDefaultProxyEnv({ ASTAMESH_DEFAULT_PROXY: 'socks5://u:p@host.example' });
    expect(parsed.status).toBe('ok');
    if (parsed.status === 'ok') expect(parsed.proxy.port).toBe(1080);
  });

  it('URL rusak tetap invalid', () => {
    for (const raw of ['bukan-url', 'ftp://host.example:21', 'http://host.example:0', 'http://host.example:99999', 'http://:8080']) {
      expect(parseServerProxyEnv({ ASTAMESH_MUSE_SERVER_PROXY: raw }).status).toBe('invalid');
    }
  });
});

describe('siklus hidup CONNECT HTTP', async () => {
  it('EOF dini sebelum respons: gagal cepat proxy_unreachable', async () => {
    const fx = await scriptedServer((s) => s.end());
    const started = Date.now();
    await expect(codeOf(connectThroughProxy(httpProxy(fx.port), 'echo.test', 443))).resolves.toBe('proxy_unreachable');
    expect(Date.now() - started).toBeLessThan(3000);
    (await fx.close());
  });

  it('soket dihancurkan sebelum respons: proxy_unreachable', async () => {
    const fx = await scriptedServer((s) => s.destroy());
    await expect(codeOf(connectThroughProxy(httpProxy(fx.port), 'echo.test', 443))).resolves.toBe('proxy_unreachable');
    (await fx.close());
  });

  it('status non-200: proxy_unreachable; 407: proxy_auth_failed', async () => {
    const fx502 = await scriptedServer((s) => s.on('data', () => s.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')));
    await expect(codeOf(connectThroughProxy(httpProxy(fx502.port), 'echo.test', 443))).resolves.toBe('proxy_unreachable');
    (await fx502.close());
    const fx407 = await scriptedServer((s) => s.on('data', () => s.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n')));
    await expect(codeOf(connectThroughProxy(httpProxy(fx407.port), 'echo.test', 443))).resolves.toBe('proxy_auth_failed');
    (await fx407.close());
  });

  it('header parsial lalu diam: deadline absolut menolak', async () => {
    const fx = await scriptedServer((s) => s.on('data', () => s.write('HTTP/1.1 200 Connection Established\r\n')));
    const started = Date.now();
    await expect(codeOf(connectThroughProxy(httpProxy(fx.port), 'echo.test', 443, { timeoutMs: 300 }))).resolves.toBe('proxy_unreachable');
    expect(Date.now() - started).toBeLessThan(3000);
    (await fx.close());
  });

  it('header melebihi batas: proxy_unreachable', async () => {
    const fx = await scriptedServer((s) => s.on('data', () => s.write(Buffer.alloc(20_000, 0x61))));
    await expect(codeOf(connectThroughProxy(httpProxy(fx.port), 'echo.test', 443))).resolves.toBe('proxy_unreachable');
    (await fx.close());
  });

  it('byte setelah header selamat sebagai data tunnel', async () => {
    const fx = await scriptedServer((s) => s.on('data', () => s.write('HTTP/1.1 200 Connection Established\r\n\r\nHELLO-TUNNEL')));
    const socket = await connectThroughProxy(httpProxy(fx.port), 'echo.test', 443);
    const received = await new Promise<string>((resolve) => {
      let data = '';
      socket.on('data', (c: Buffer) => { data += c.toString(); if (data.includes('HELLO-TUNNEL')) resolve(data); });
      // Soket dengan byte tunnel ter-buffer kembali paused; konsumen
      // pipe/HTTP/TLS me-resume otomatis, listener mentah resume manual.
      socket.resume();
    });
    expect(received).toContain('HELLO-TUNNEL');
    socket.destroy();
    (await fx.close());
  });

  it('error tidak membocorkan kredensial', async () => {
    const fx = await scriptedServer((s) => s.end());
    const err = await connectThroughProxy(httpProxy(fx.port), 'echo.test', 443).catch((e: Error) => e);
    expect(err).toBeInstanceOf(ProxyError);
    expect((err as Error).message).not.toContain('p1');
    expect((err as Error).message).not.toContain('u1');
    (await fx.close());
  });
});

// ---------- fixture SOCKS5 + target ----------

interface SocksFixture { port: number; auths: string[]; connects: string[]; active: number; close: () => void }

async function startSocks5(expectedPass: string, greetingDelayMs = 0): Promise<SocksFixture> {
  const fixture: SocksFixture = { port: 0, auths: [], connects: [], active: 0, close: () => {} };
  const server = createNetServer(async (client) => {
    fixture.active++;
    client.once('close', () => { fixture.active--; });
    client.on('error', () => {});
    let stage = 0;
    let buffer = Buffer.alloc(0);
    const onData = async (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (stage === 0) {
        if (buffer.length < 2) return;
        const nMethods = buffer[1];
        if (buffer.length < 2 + nMethods) return;
        buffer = buffer.subarray(2 + nMethods);
        stage = 1;
        if (greetingDelayMs > 0) {
          setTimeout(() => { if (!client.destroyed) client.write(Buffer.from([0x05, 0x02])); }, greetingDelayMs);
        } else {
          client.write(Buffer.from([0x05, 0x02]));
        }
      }
      if (stage === 1) {
        if (buffer.length < 2) return;
        const ulen = buffer[1];
        if (buffer.length < 2 + ulen + 1) return;
        const plen = buffer[2 + ulen];
        if (buffer.length < 2 + ulen + 1 + plen) return;
        const username = buffer.subarray(2, 2 + ulen).toString();
        const password = buffer.subarray(3 + ulen, 3 + ulen + plen).toString();
        fixture.auths.push(username);
        buffer = buffer.subarray(3 + ulen + plen);
        if (password !== expectedPass) { client.end(Buffer.from([0x01, 0x01])); return; }
        client.write(Buffer.from([0x01, 0x00]));
        stage = 2;
      }
      if (stage === 2) {
        if (buffer.length < 4) return;
        const atyp = buffer[3];
        let host = '';
        let offset = 4;
        if (atyp === 0x01) { host = (await [...buffer.subarray(4, 8)].join('.')); offset = 8; }
        else if (atyp === 0x03) { const len = buffer[4]; host = buffer.subarray(5, 5 + len).toString(); offset = 5 + len; }
        else { client.end(Buffer.from([0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0])); return; }
        if (buffer.length < offset + 2) return;
        const port = buffer.readUInt16BE(offset);
        fixture.connects.push(`${host}:${port}`);
        const destHost = host === 'echo.test' || host === 'muse.test' ? '127.0.0.1' : host;
        const upstream = netConnect(port, destHost, () => {
          client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
          client.removeListener('data', onData);
          const rest = buffer.subarray(offset + 2);
          if (rest.length > 0) upstream.write(rest);
          upstream.pipe(client);
          client.pipe(upstream);
        });
        upstream.on('error', () => client.end(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0])));
      }
    };
    client.on('data', onData);
  });
  fixture.port = await listen(server);
  fixture.close = async () => (await server.close());
  return fixture;
}

let socks: SocksFixture;
let echoPort: number;
let echoServer: NetServer;
let echoConnections = 0;
let httpTarget: HttpServer;
let httpPort: number;
let lastRequestLine = '';
let lastHeaders: Record<string, string | string[] | undefined> = {};
let httpConnections = 0;

beforeAll(async () => {
  socks = await startSocks5('rahasia-socks-1');
  echoServer = createNetServer((s) => {
    echoConnections++;
    s.on('error', () => {});
    s.pipe(s);
  });
  echoPort = await listen(echoServer);
  httpTarget = createHttpServer((req, res) => {
    lastRequestLine = `${req.method} ${req.url}`;
    lastHeaders = req.headers;
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('target-ok');
  });
  httpTarget.on('connection', () => { httpConnections++; });
  httpPort = await listen(httpTarget);
});

afterAll(async () => {
  (await socks.close());
  (await echoServer.close());
  (await httpTarget.close());
});

function relayPortOf(option: { server: string }): number {
  return Number(new URL(option.server).port);
}

async function rawRequest(port: number, payload: string): Promise<string> {
  const socket = netConnect(port, '127.0.0.1');
  await once(socket, 'connect');
  socket.write(payload);
  let data = '';
  socket.on('data', (c: Buffer) => { data += c.toString(); });
  await Promise.race([
    once(socket, 'end').catch(() => {}),
    new Promise((r) => setTimeout(r, 2500)),
  ]);
  socket.destroy();
  return data;
}

describe('relay loopback SOCKS5 berpassword', async () => {
  it('openBrowserProxy: HTTP dan SOCKS tanpa auth langsung; SOCKS berpassword lewat relay loopback', async () => {
    const httpAdapter = await openBrowserProxy(httpProxy(8080));
    expect(httpAdapter.proxyOption.server).toBe('http://127.0.0.1:8080');
    expect(httpAdapter.proxyOption.username).toBe('u1');
    await httpAdapter.close();

    const noAuth = await openBrowserProxy({ protocol: 'socks5', host: '127.0.0.1', port: socks.port, source: 'profile', label: 'x' });
    expect(noAuth.proxyOption.server).toBe(`socks5://127.0.0.1:${socks.port}`);
    await noAuth.close();

    const relay = await openBrowserProxy(socksProxy(socks.port));
    expect(relay.proxyOption.server).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(relay.proxyOption.username).toBeUndefined();
    expect(relay.proxyOption.password).toBeUndefined();
    await relay.close();
  });

  it('CONNECT lewat relay mencapai target dengan auth SOCKS tercatat', async () => {
    const relay = await openBrowserProxy(socksProxy(socks.port));
    const port = relayPortOf(relay.proxyOption);
    const authsBefore = socks.auths.length;
    const socket = netConnect(port, '127.0.0.1');
    await once(socket, 'connect');
    socket.write(`CONNECT echo.test:${echoPort} HTTP/1.1\r\nHost: echo.test:${echoPort}\r\n\r\n`);
    let data = '';
    socket.on('data', (c: Buffer) => { data += c.toString(); });
    await new Promise((r) => setTimeout(r, 300));
    expect(data).toContain('200');
    socket.write('ping-relay');
    await new Promise((r) => setTimeout(r, 300));
    expect(data).toContain('ping-relay');
    expect(socks.auths.slice(authsBefore)).toContain('socksuser');
    expect(socks.connects.at(-1)).toBe(`echo.test:${echoPort}`);
    socket.destroy();
    await relay.close();
  });

  it('bentuk absolut diteruskan sebagai origin-form tanpa header proxy', async () => {
    const relay = await openBrowserProxy(socksProxy(socks.port));
    const port = relayPortOf(relay.proxyOption);
    const response = await rawRequest(port,
      `GET http://echo.test:${httpPort}/halo?x=1 HTTP/1.1\r\nHost: echo.test:${httpPort}\r\nProxy-Authorization: Basic dTp1\r\nProxy-Connection: keep-alive\r\nConnection: close\r\n\r\n`);
    expect(response).toContain('target-ok');
    expect(lastRequestLine).toBe('GET /halo?x=1');
    expect(lastHeaders['proxy-authorization']).toBeUndefined();
    expect(lastHeaders['proxy-connection']).toBeUndefined();
    await relay.close();
  });

  it('auth SOCKS salah: 502 dan target tidak menerima koneksi langsung', async () => {
    const relay = await openBrowserProxy(socksProxy(socks.port, 'salah-password'));
    const port = relayPortOf(relay.proxyOption);
    const echoBefore = echoConnections;
    const httpBefore = httpConnections;
    const response = await rawRequest(port, `CONNECT echo.test:${echoPort} HTTP/1.1\r\nHost: echo.test:${echoPort}\r\n\r\n`);
    expect(response).toContain('502');
    expect(echoConnections).toBe(echoBefore);
    expect(httpConnections).toBe(httpBefore);
    await relay.close();
  });

  it('close() memutus tunnel aktif dan menolak koneksi baru', async () => {
    const relay = await openBrowserProxy(socksProxy(socks.port));
    const port = relayPortOf(relay.proxyOption);
    const socket = netConnect(port, '127.0.0.1');
    socket.on('error', () => {});
    await once(socket, 'connect');
    socket.write(`CONNECT echo.test:${echoPort} HTTP/1.1\r\nHost: echo.test:${echoPort}\r\n\r\n`);
    // Konsumsi respons 200 agar FIN dari relay teramati sebagai close.
    let received = '';
    socket.on('data', (c: Buffer) => { received += c.toString(); });
    await new Promise((r) => setTimeout(r, 300));
    expect(received).toContain('200');
    const closed = once(socket, 'close').then(() => true).catch(() => true);
    await relay.close();
    const observed = await Promise.race([closed, new Promise<boolean>((r) => setTimeout(() => r(false), 2000))]);
    expect(observed).toBe(true);
    expect(socket.destroyed).toBe(true);
    const refused = await new Promise<boolean>((resolve) => {
      const s2 = netConnect(port, '127.0.0.1');
      s2.once('error', () => resolve(true));
      s2.once('connect', () => { s2.destroy(); resolve(false); });
    });
    expect(refused).toBe(true);
    await relay.close(); // idempoten
  });

  it('klien relay pergi saat upstream masih menyambung: upstream tidak bocor', async () => {
    const slowSocks = await startSocks5('rahasia-socks-1', 400);
    try {
      const relay = await openBrowserProxy(socksProxy(slowSocks.port));
      const port = relayPortOf(relay.proxyOption);
      const socket = netConnect(port, '127.0.0.1');
      socket.on('error', () => {});
      await once(socket, 'connect');
      socket.write(`CONNECT echo.test:${echoPort} HTTP/1.1\r\nHost: echo.test:${echoPort}\r\n\r\n`);
      await new Promise((r) => setTimeout(r, 100));
      socket.destroy();
      // Upstream SOCKS selesai menyambung setelah klien pergi; relay
      // harus menutupnya, bukan membiarkannya menggantung.
      await new Promise((r) => setTimeout(r, 900));
      expect(slowSocks.active).toBe(0);
      await relay.close();
    } finally {
      (await slowSocks.close());
    }
  });
});

describe('soket tunnel setelah CONNECT berhasil', async () => {
  it('RST dari proxy setelah tunnel terbentuk tidak melempar error tak tertangani', async () => {
    const fx = await scriptedServer((s) => {
      let responded = false;
      s.on('data', () => {
        if (!responded) {
          responded = true;
          s.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          s.pause();
          setTimeout(() => s.destroy(), 150);
        }
      });
    });
    const socket = await connectThroughProxy(httpProxy(fx.port), 'echo.test', 443);
    // Konsumen tanpa listener error sendiri: error soket pasca-tunnel
    // tidak boleh menjadi unhandled 'error' yang menjatuhkan proses.
    socket.on('data', () => {});
    socket.resume();
    socket.write('ping-tanpa-dibaca');
    await new Promise((r) => setTimeout(r, 600));
    expect(socket.destroyed).toBe(true);
    (await fx.close());
  });
});
