// Per-slot proxy: forwarder + upstream clients against local fake
// upstreams (SOCKS5 with auth, HTTP CONNECT with auth). No real proxy,
// no real network beyond loopback.
import { afterAll, describe, expect, it } from 'vitest';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { connect, createServer, type Server, type Socket } from 'node:net';
import {
  checkProxyReachable, connectViaProxy, fetchEgressIp, startProxyForwarder,
  type MuseProxyConfig,
} from '../src/muse-proxy.js';
import { museManualBrowserArgs } from '../src/muse-manual-browser.js';

const servers: (Server | HttpServer)[] = [];
afterAll(async () => {
  for (const s of servers) await new Promise<void>((r) => s.close(() => r()));
});

function listen(server: Server | HttpServer): Promise<number> {
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
  });
}

/** HTTP echo target: answers {"ip": <fixed>} to any GET. */
async function echoTarget(ip: string): Promise<number> {
  const server = createHttpServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ip }));
  });
  return listen(server);
}

/** Minimal SOCKS5 upstream; requires RFC1929 auth when user is set. */
async function fakeSocks5(user?: string, pass?: string): Promise<number> {
  const server = createServer((client) => {
    const buf: Buffer[] = [];
    let stage = 0;
    client.on('data', (chunk: Buffer) => {
      buf.push(chunk);
      const data = Buffer.concat(buf);
      if (stage === 0) {
        if (data.length < 2) return;
        const nMethods = data[1];
        if (data.length < 2 + nMethods) return;
        buf.length = 0;
        if (user) {
          client.write(Buffer.from([0x05, 0x02]));
          stage = 1;
        } else {
          client.write(Buffer.from([0x05, 0x00]));
          stage = 2;
        }
        return;
      }
      if (stage === 1) {
        if (data.length < 2) return;
        const ulen = data[1];
        if (data.length < 2 + ulen + 1) return;
        const plen = data[2 + ulen];
        if (data.length < 2 + ulen + 1 + plen) return;
        const u = data.subarray(2, 2 + ulen).toString();
        const p = data.subarray(3 + ulen, 3 + ulen + plen).toString();
        buf.length = 0;
        if (u === user && p === pass) {
          client.write(Buffer.from([0x01, 0x00]));
          stage = 2;
        } else {
          client.write(Buffer.from([0x01, 0x01]));
          client.destroy();
        }
        return;
      }
      if (stage === 2) {
        if (data.length < 4) return;
        const atyp = data[3];
        let host: string;
        let off: number;
        if (atyp === 0x01) { host = [...data.subarray(4, 8)].join('.'); off = 8; }
        else if (atyp === 0x03) { const len = data[4]; host = data.subarray(5, 5 + len).toString(); off = 5 + len; }
        else { client.destroy(); return; }
        if (data.length < off + 2) return;
        const port = data.readUInt16BE(off);
        stage = 3;
        const upstream = connect(port, host, () => {
          client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
          const rest = data.subarray(off + 2);
          if (rest.length > 0) upstream.write(rest);
          client.pipe(upstream);
          upstream.pipe(client);
        });
        upstream.on('error', () => client.destroy());
      }
    });
    client.on('error', () => client.destroy());
  });
  return listen(server);
}

/** Minimal HTTP CONNECT upstream; requires Basic auth when user is set. */
async function fakeHttpProxy(user?: string, pass?: string): Promise<number> {
  const server = createServer((client) => {
    let data = Buffer.alloc(0);
    client.on('data', (chunk: Buffer) => {
      data = Buffer.concat([data, chunk]);
      const end = data.indexOf('\r\n\r\n');
      if (end < 0) return;
      const head = data.subarray(0, end).toString('latin1');
      const m = head.match(/^CONNECT ([^:\s]+):(\d+) HTTP/);
      if (!m) { client.destroy(); return; }
      if (user) {
        const expected = 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
        if (!head.includes(`Proxy-Authorization: ${expected}`)) {
          client.write('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
          client.destroy();
          return;
        }
      }
      const upstream = connect(Number(m[2]), m[1], () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        const rest = data.subarray(end + 4);
        if (rest.length > 0) upstream.write(rest);
        client.pipe(upstream);
        upstream.pipe(client);
      });
      upstream.on('error', () => client.destroy());
      client.removeAllListeners('data');
    });
    client.on('error', () => client.destroy());
  });
  return listen(server);
}

function httpGet(socket: Socket, host: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = '';
    socket.on('data', (c: Buffer) => { out += c.toString(); });
    socket.once('end', () => resolve(out));
    socket.once('error', reject);
    socket.write(`GET / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
  });
}

describe('proxy per slot Muse', () => {
  it('SOCKS5 upstream dengan auth meneruskan tunnel ke target', async () => {
    const target = await echoTarget('203.0.113.9');
    const upstream = await fakeSocks5('pengguna', 'rahasia-uji');
    const cfg: MuseProxyConfig = { scheme: 'socks5', host: '127.0.0.1', port: upstream, username: 'pengguna', password: 'rahasia-uji' };
    const socket = await connectViaProxy(cfg, '127.0.0.1', target);
    const body = await httpGet(socket, '127.0.0.1');
    expect(body).toContain('203.0.113.9');
    await expect(fetchEgressIp(cfg, `http://127.0.0.1:${target}/`)).resolves.toBe('203.0.113.9');
  });

  it('SOCKS5 password salah ditolak', async () => {
    const target = await echoTarget('203.0.113.9');
    const upstream = await fakeSocks5('pengguna', 'benar');
    const cfg: MuseProxyConfig = { scheme: 'socks5', host: '127.0.0.1', port: upstream, username: 'pengguna', password: 'salah' };
    await expect(connectViaProxy(cfg, '127.0.0.1', target)).rejects.toThrow('autentikasi proxy ditolak');
  });

  it('HTTP CONNECT upstream dengan auth; tanpa auth ditolak 407', async () => {
    const target = await echoTarget('203.0.113.10');
    const upstream = await fakeHttpProxy('pengguna', 'rahasia-uji');
    const cfg: MuseProxyConfig = { scheme: 'http', host: '127.0.0.1', port: upstream, username: 'pengguna', password: 'rahasia-uji' };
    await expect(fetchEgressIp(cfg, `http://127.0.0.1:${target}/`)).resolves.toBe('203.0.113.10');
    const noAuth: MuseProxyConfig = { scheme: 'http', host: '127.0.0.1', port: upstream };
    await expect(connectViaProxy(noAuth, '127.0.0.1', target)).rejects.toThrow('407');
  });

  it('fail-closed: proxy tidak terjangkau → checkProxyReachable menolak', async () => {
    const dead = createServer();
    const port = await listen(dead);
    await new Promise<void>((r) => dead.close(() => r()));
    const cfg: MuseProxyConfig = { scheme: 'socks5', host: '127.0.0.1', port };
    await expect(checkProxyReachable(cfg, '127.0.0.1', 443)).rejects.toThrow();
  });

  it('forwarder lokal: browser SOCKS5 → upstream auth → target; kredensial tidak di argumen', async () => {
    const target = await echoTarget('203.0.113.11');
    const upstream = await fakeSocks5('pengguna', 'rahasia-uji');
    const cfg: MuseProxyConfig = { scheme: 'socks5', host: '127.0.0.1', port: upstream, username: 'pengguna', password: 'rahasia-uji' };
    const forwarder = await startProxyForwarder(cfg);
    try {
      const viaForwarder: MuseProxyConfig = { scheme: 'socks5', host: '127.0.0.1', port: forwarder.port };
      await expect(fetchEgressIp(viaForwarder, `http://127.0.0.1:${target}/`)).resolves.toBe('203.0.113.11');
      const args = museManualBrowserArgs('/profil/slot', forwarder.port);
      expect(args).toContain(`--proxy-server=socks5://127.0.0.1:${forwarder.port}`);
      expect(args.join(' ')).toContain('--proxy-bypass-list=localhost,127.0.0.1,::1');
      expect(args.join(' ')).not.toContain('rahasia-uji');
      expect(args.join(' ')).not.toContain('pengguna');
    } finally {
      await forwarder.close();
    }
  });

  it('isolasi: dua slot dengan proxy berbeda keluar lewat upstream masing-masing', async () => {
    const targetA = await echoTarget('203.0.113.20');
    const targetB = await echoTarget('203.0.113.21');
    const upA = await fakeSocks5();
    const upB = await fakeHttpProxy();
    const fwdA = await startProxyForwarder({ scheme: 'socks5', host: '127.0.0.1', port: upA });
    const fwdB = await startProxyForwarder({ scheme: 'http', host: '127.0.0.1', port: upB });
    try {
      expect(fwdA.port).not.toBe(fwdB.port);
      await expect(fetchEgressIp({ scheme: 'socks5', host: '127.0.0.1', port: fwdA.port }, `http://127.0.0.1:${targetA}/`)).resolves.toBe('203.0.113.20');
      await expect(fetchEgressIp({ scheme: 'socks5', host: '127.0.0.1', port: fwdB.port }, `http://127.0.0.1:${targetB}/`)).resolves.toBe('203.0.113.21');
    } finally {
      await fwdA.close();
      await fwdB.close();
    }
  });

  it('egress langsung (tanpa proxy) membaca IP dari layanan echo', async () => {
    const target = await echoTarget('203.0.113.30');
    await expect(fetchEgressIp(null, `http://127.0.0.1:${target}/`)).resolves.toBe('203.0.113.30');
  });
});
