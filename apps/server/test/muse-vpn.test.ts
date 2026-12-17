import { chromium } from 'playwright-core';
import { findChromiumPath } from '../src/muse-accounts.js';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import { describe, expect, it } from 'vitest';
import wireShade from 'wireshade';
import { checkMuseRoute, fetchEgressIp, MuseVpn, parseVpnProfile } from '../src/muse-vpn.js';
import { museManualBrowserArgs, vpnBrowserArgs } from '../src/muse-manual-browser.js';

const { generateKeyPair, WireShade, WireShadeWsServer } = wireShade;
const a = generateKeyPair();
const b = generateKeyPair();
const config = (await [
  '[Interface]', 'Address = 10.8.0.1/32, fd00::1/128', 'DNS = 10.8.0.2',
  'PrivateKey = ' + a.privateKey, '[Peer]', 'PublicKey = ' + b.publicKey,
  'AllowedIPs = 0.0.0.0/0, ::/0', 'Endpoint = 127.0.0.1:51820',
].join('\r\n'));

describe('WireGuard per slot', async () => {
  it('menolak profil parsial, DNS tidak valid, peer ganda, dan kunci salah', async () => {
    for (const input of [
      config.replace('0.0.0.0/0', '10.0.0.0/8'),
      config.replace('DNS = 10.8.0.2', 'DNS = resolver.invalid'),
      config + '\n[Peer]', config.replace(a.privateKey, 'secret'),
    ]) expect(() => parseVpnProfile(input)).toThrow('WireGuard');
  });

  it('handshake WireGuard, DNS dan HTTP melalui VPN lokal, dua listener terisolasi', async () => {
    // Two userspace UDP clients cannot peer with each other (neither acts as
    // a WireGuard responder), and some sandboxes block UDP loopback. The
    // fixture therefore uses WireShade's WebSocket server peer with a
    // WS-transport client injected into MuseVpn; the tunnel, SOCKS bridge,
    // DNS and isolation paths under test are the production ones. The UDP
    // client path is verified against a kernel WireGuard server manually.
    // WireShadeWsServer exposes no bound-address accessor; reserve a port.
    const reserve = createServer();
    reserve.listen(0, '127.0.0.1');
    await once(reserve, 'listening');
    const wsPort = (reserve.address() as { port: number }).port;
    (await reserve.close());
    await once(reserve, 'close');
    const peer = new WireShadeWsServer({
      listen: '127.0.0.1:' + wsPort, logging: false,
      wireguard: { privateKey: b.privateKey, peerPublicKey: a.publicKey, sourceIp: '10.8.0.2' },
    });
    await peer.start();
    const profile = (await parseVpnProfile(config.replace('51820', String(wsPort))));
    const vpn = new MuseVpn(async p => {
      const client = new WireShade({
        logging: false, handshakeTimeout: 10_000,
        transport: { type: 'websocket', url: 'ws://127.0.0.1:' + wsPort },
        wireguard: p.wireguard,
      });
      await client.start();
      return client;
    });
    const routes = [vpn.open('owner', profile), vpn.open('owner', profile)] as const;
    try {
      const [one, two] = await Promise.all(routes);
      expect(one.port).not.toBe(two.port);
      const args = (await (await museManualBrowserArgs('slot', one.port)).join(' '));
      expect(args).toContain('--proxy-server=socks5://127.0.0.1:' + one.port);
      expect(args).toContain('--disable-quic');
      expect(args).not.toContain(a.privateKey);
      await expect(vpn.open('other', profile)).rejects.toThrow('Kunci VPN');
      let queries = 0;
      await peer.listen(53, (s: Socket) => {
        s.on('error', () => {});
        s.once('data', (query: Buffer) => {
          queries++;
          const answer = Buffer.concat([query, Buffer.from([192,12,0,1,0,1,0,0,0,30,0,4,10,8,0,2])]);
          answer.writeUInt16BE(answer.length - 2, 0);
          answer.writeUInt16BE(0x8180, 4);
          answer.writeUInt16BE(1, 8);
          s.end(answer);
        });
      });
      await peer.listen(8080, (s: Socket) => {
        s.on('error', () => {});
        s.once('data', () => s.end('HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{"ip":"203.0.113.77"}'));
      });
      const url = 'http://echo.invalid:8080/';
      await checkMuseRoute(one, url);
      await expect(fetchEgressIp(one, url)).resolves.toBe('203.0.113.77');
      await one.close();
      await expect(checkMuseRoute(one, url)).rejects.toThrow('VPN');
      await expect(fetchEgressIp(two, url)).resolves.toBe('203.0.113.77');
      expect(queries).toBe(3);

      // The .invalid hostname and the HTTP server exist only inside this tunnel.
      const browser = await chromium.launch({
        executablePath: findChromiumPath(), headless: true, args: vpnBrowserArgs,
        proxy: { server: 'socks5://127.0.0.1:' + two.port, bypass: 'localhost,127.0.0.1' },
      });
      try {
        const page = await browser.newPage();
        const response = await page.goto(url, { timeout: 8000 });
        expect(await response?.json()).toEqual({ ip: '203.0.113.77' });
        await two.close();
        await expect(page.goto(url + 'again', { timeout: 4000 })).rejects.toThrow();
      } finally {
        await browser.close();
      }
    } finally {
      await Promise.allSettled(routes.map(async r => (await (await r).close())));
      await peer.close();
    }
  });

  it('tes langsung hanya menerima IP valid dan HTTP 200', async () => {
    const server = createServer((req, res) => {
      res.writeHead(req.url === '/ok' ? 200 : 503);
      res.end('203.0.113.33');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
      await expect(fetchEgressIp(undefined, url + '/ok')).resolves.toBe('203.0.113.33');
      await expect(fetchEgressIp(undefined, url)).rejects.toThrow('tidak valid');
    } finally { (await server.close()); }
  });
});
