// Proxy bawaan Muse: fixture proxy HTTP CONNECT + SOCKS5 lokal membuktikan
// trafik browser keluar lewat proxy, auth gagal fail-closed tanpa trafik
// langsung, suffix negara diterapkan, dan password tidak pernah bocor.
// Kredensial di sini fixture tes, bukan kredensial asli.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { connect as netConnect, createServer as createNetServer, type Server as NetServer, type Socket } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp, type BuiltApp } from '../src/app.js';
import { findChromiumPath } from '../src/muse-accounts.js';
import {
  applyCountry,
  maskHost,
  parseDefaultProxyEnv,
  parseServerProxyEnv,
  playwrightProxy,
} from '../src/muse-proxy.js';

// ---------- fixture: server tujuan ----------

const HOST_MAP: Record<string, { host: string; port?: number }> = {};

function mapTarget(host: string, port: number): { host: string; port: number } {
  const mapped = HOST_MAP[host];
  return mapped ? { host: mapped.host, port: mapped.port ?? port } : { host, port };
}

interface HttpProxyFixture {
  server: NetServer;
  port: number;
  connects: { target: string; username: string }[];
  expectedUser: string;
  expectedPass: string;
}

function startHttpProxy(expectedUser: string, expectedPass: string): Promise<HttpProxyFixture> {
  const fixture: HttpProxyFixture = {
    server: null as unknown as NetServer, port: 0, connects: [], expectedUser, expectedPass,
  };
  const server = createNetServer((client: Socket) => {
    client.on('error', () => {});
    let buffer = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf('\r\n\r\n');
      if (end === -1) return;
      client.removeListener('data', onData);
      const head = buffer.subarray(0, end).toString('latin1');
      const rest = buffer.subarray(end + 4);
      const auth = /proxy-authorization: Basic ([A-Za-z0-9+/=]+)/i.exec(head)?.[1] ?? '';
      const decoded = Buffer.from(auth, 'base64').toString('utf8');
      const sep = decoded.indexOf(':');
      const username = sep === -1 ? decoded : decoded.slice(0, sep);
      const password = sep === -1 ? '' : decoded.slice(sep + 1);
      const authOk = username === fixture.expectedUser && password === fixture.expectedPass;
      const connect = /^CONNECT ([^:\s]+):(\d+) HTTP/.exec(head);
      if (connect) {
        fixture.connects.push({ target: `${connect[1]}:${connect[2]}`, username });
        if (!authOk) {
          client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="fixture"\r\n\r\n');
          return;
        }
        const dest = mapTarget(connect[1], Number(connect[2]));
        const upstream = netConnect(dest.port, dest.host, () => {
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (rest.length > 0) upstream.write(rest);
          upstream.pipe(client);
          client.pipe(upstream);
        });
        upstream.on('error', () => client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
        return;
      }
      // Permintaan http:// biasa lewat proxy berbentuk absolut.
      const absolute = /^[A-Z]+ (https?:\/\/[^/\s]+)(\/\S*)? HTTP/.exec(head);
      if (!absolute) { client.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
      const target = new URL(absolute[1] + (absolute[2] ?? '/'));
      fixture.connects.push({ target: `${target.hostname}:${target.port || 80}`, username });
      if (!authOk) {
        client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="fixture"\r\n\r\n');
        return;
      }
      const dest = mapTarget(target.hostname, Number(target.port || 80));
      const upstream = netConnect(dest.port, dest.host, () => {
        const rewritten = head.replace(absolute[1], '') + '\r\n\r\n';
        upstream.write(rewritten);
        if (rest.length > 0) upstream.write(rest);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on('error', () => client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
    };
    client.on('data', onData);
  });
  fixture.server = server;
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      fixture.port = (server.address() as { port: number }).port;
      resolve(fixture);
    });
  });
}

interface Socks5Fixture {
  server: NetServer;
  port: number;
  auths: { username: string }[];
  connects: string[];
  expectedUser: string;
  expectedPass: string;
}

async function startSocks5(expectedUser: string, expectedPass: string): Promise<Socks5Fixture> {
  const fixture: Socks5Fixture = {
    server: null as unknown as NetServer, port: 0, auths: [], connects: [], expectedUser, expectedPass,
  };
  const server = createNetServer(async (client: Socket) => {
    client.on('error', () => {});
    let stage: 'greeting' | 'auth' | 'request' | 'pipe' = 'greeting';
    let buffer = Buffer.alloc(0);
    client.on('data', async (chunk: Buffer) => {
      if (stage === 'pipe') return;
      buffer = Buffer.concat([buffer, chunk]);
      if (stage === 'greeting') {
        if (buffer.length < 2) return;
        const nmethods = buffer[1];
        if (buffer.length < 2 + nmethods) return;
        const methods = buffer.subarray(2, 2 + nmethods);
        buffer = buffer.subarray(2 + nmethods);
        if (methods.includes(0x02)) { client.write(Buffer.from([5, 2])); stage = 'auth'; }
        else { client.write(Buffer.from([5, 0])); stage = 'request'; }
      }
      if (stage === 'auth') {
        if (buffer.length < 2) return;
        const ulen = buffer[1];
        if (buffer.length < 2 + ulen + 1) return;
        const username = buffer.subarray(2, 2 + ulen).toString('utf8');
        const plen = buffer[2 + ulen];
        if (buffer.length < 2 + ulen + 1 + plen) return;
        const password = buffer.subarray(3 + ulen, 3 + ulen + plen).toString('utf8');
        buffer = buffer.subarray(3 + ulen + plen);
        fixture.auths.push({ username });
        if (username !== fixture.expectedUser || password !== fixture.expectedPass) {
          client.end(Buffer.from([1, 1]));
          return;
        }
        client.write(Buffer.from([1, 0]));
        stage = 'request';
      }
      if (stage === 'request') {
        if (buffer.length < 4) return;
        const atyp = buffer[3];
        let host = '';
        let offset = 4;
        if (atyp === 1) {
          if (buffer.length < 10) return;
          host = (await [...buffer.subarray(4, 8)].join('.'));
          offset = 8;
        } else if (atyp === 3) {
          const len = buffer[4];
          if (buffer.length < 5 + len + 2) return;
          host = buffer.subarray(5, 5 + len).toString('utf8');
          offset = 5 + len;
        } else { client.destroy(); return; }
        const port = buffer.readUInt16BE(offset);
        const rest = buffer.subarray(offset + 2);
        fixture.connects.push(`${host}:${port}`);
        const dest = mapTarget(host, port);
        const upstream = netConnect(dest.port, dest.host, () => {
          client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          stage = 'pipe';
          if (rest.length > 0) upstream.write(rest);
          upstream.pipe(client);
          client.pipe(upstream);
        });
        upstream.on('error', () => client.destroy());
      }
    });
  });
  fixture.server = server;
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      fixture.port = (server.address() as { port: number }).port;
      resolve(fixture);
    });
  });
}

// ---------- app fixture ----------

let built: BuiltApp;
let base: string;
let tmp: string;
let httpProxy: HttpProxyFixture;
let socksProxy: Socks5Fixture;
let echoServer: HttpServer;
let museServer: HttpServer;
let museRequests = 0;
let ani: { token: string; user: { id: string } };
let budi: { token: string; user: { id: string } };
let aniAccountId: string;
let defaultProfileId: string;

async function api<T = Record<string, unknown>>(
  method: string, path: string, token?: string, body?: unknown,
): Promise<{ status: number; json: T; raw: string }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await res.text();
  let json = {} as T;
  try { json = JSON.parse(raw) as T; } catch { /* kosong */ }
  return { status: res.status, json, raw };
}

beforeAll(async () => {
  echoServer = createHttpServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ip":"203.0.113.99"}');
  });
  echoServer.listen(0, '127.0.0.1');
  await once(echoServer, 'listening');
  const echoPort = (echoServer.address() as { port: number }).port;

  museServer = createHttpServer((req, res) => {
    museRequests++;
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><body><h1>fake muse</h1></body></html>');
  });
  museServer.listen(0, '127.0.0.1');
  await once(museServer, 'listening');
  const musePort = (museServer.address() as { port: number }).port;

  HOST_MAP['echo.test'] = { host: '127.0.0.1' };
  HOST_MAP['muse.test'] = { host: '127.0.0.1' };
  HOST_MAP['muse.ai'] = { host: '127.0.0.1', port: musePort };

  httpProxy = await startHttpProxy('rotator-country-us', 'rahasia-proxy-1');
  socksProxy = await startSocks5('socksuser', 'rahasia-socks-1');

  process.env.ASTAMESH_ENGINE_OWNER_EMAILS = 'ani-proxy@example.com';
  process.env.ASTAMESH_MUSE_EGRESS_URL = `http://echo.test:${echoPort}/ip`;
  process.env.ASTAMESH_DEFAULT_PROXY = `http://envuser:rahasia-env-1@127.0.0.1:${httpProxy.port}`;
  process.env.ASTAMESH_MUSE_MANUAL_LOCAL = '1';
  process.env.ASTAMESH_MUSE_HEADLESS = '1';
  const chrome = findChromiumPath();
  if (chrome) process.env.ASTAMESH_MUSE_BROWSER_PATH = chrome;

  tmp = mkdtempSync((await join(tmpdir(), 'astamesh-muse-proxy-')));
  built = (await buildApp({
      dbPath: ':memory:',
      passphrase: 'uji-pass',
      muse: { profileRoot: (await join(tmp, 'profiles')), headless: true, baseUrl: `http://muse.test:${musePort}` },
    }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;

  const regA = await api<{ token: string; user: { id: string } }>('POST', '/api/auth/register', undefined, {
    name: 'Ani', email: 'ani-proxy@example.com', password: 'rahasia-ani-123',
  });
  expect(regA.status).toBe(201);
  ani = regA.json;
  const regB = await api<{ token: string; user: { id: string } }>('POST', '/api/auth/register', undefined, {
    name: 'Budi', email: 'budi-proxy@example.com', password: 'rahasia-budi-123',
  });
  expect(regB.status).toBe(201);
  budi = regB.json;
});

afterAll(async () => {
  await built.close();
  (await httpProxy.server.close());
  (await socksProxy.server.close());
  (await echoServer.close());
  (await museServer.close());
  delete process.env.ASTAMESH_ENGINE_OWNER_EMAILS;
  delete process.env.ASTAMESH_MUSE_EGRESS_URL;
  delete process.env.ASTAMESH_DEFAULT_PROXY;
  delete process.env.ASTAMESH_MUSE_MANUAL_LOCAL;
  delete process.env.ASTAMESH_MUSE_HEADLESS;
  rmSync(tmp, { recursive: true, force: true });
});

describe('unit proxy', () => {
  it('suffix negara, parse env, mask host, opsi Playwright tanpa kredensial di server', () => {
    expect(applyCountry('rotator', 'US')).toBe('rotator-country-us');
    expect(applyCountry('rotator', null)).toBe('rotator');
    expect(applyCountry('', 'us')).toBe('');
    expect(maskHost('proxies.example.com')).toBe('pr***com');
    expect(parseDefaultProxyEnv({}).status).toBe('none');
    expect(parseDefaultProxyEnv({ ASTAMESH_DEFAULT_PROXY: 'bukan-url' }).status).toBe('invalid');
    expect(parseDefaultProxyEnv({ ASTAMESH_DEFAULT_PROXY: 'ftp://x:21' }).status).toBe('invalid');
    const ok = parseDefaultProxyEnv({ ASTAMESH_DEFAULT_PROXY: 'socks5://u%40:p%3A@host.example:1080' });
    expect(ok.status).toBe('ok');
    if (ok.status === 'ok') {
      expect(ok.proxy.username).toBe('u@');
      expect(ok.proxy.password).toBe('p:');
      const pw = playwrightProxy(ok.proxy);
      expect(pw.server).toBe('socks5://host.example:1080');
      expect(pw.server).not.toContain('p:');
      expect(pw.username).toBe('u@');
    }
  });
});

describe('profil proxy per pengguna', () => {
  it('CRUD write-only: password tidak pernah muncul di respons', async () => {
    const created = await api<{ profile: { id: string; hasProxyPassword: boolean } }>(
      'POST', '/api/proxy-profiles', ani.token, {
        name: 'Rotator US', protocol: 'http', host: '127.0.0.1', port: httpProxy.port,
        username: 'rotator', password: 'rahasia-proxy-1', country: 'us', isDefault: true,
      },
    );
    expect(created.status).toBe(201);
    expect(created.json.profile.hasProxyPassword).toBe(true);
    expect(created.raw).not.toContain('rahasia-proxy-1');
    defaultProfileId = created.json.profile.id;

    const list = await api<{ profiles: { id: string }[] }>('GET', '/api/proxy-profiles', ani.token);
    expect(list.json.profiles.map((p) => p.id)).toContain(defaultProfileId);
    expect(list.raw).not.toContain('rahasia-proxy-1');

    const foreign = await api<{ profiles: unknown[] }>('GET', '/api/proxy-profiles', budi.token);
    expect(foreign.json.profiles).toHaveLength(0);
    expect((await api('PATCH', `/api/proxy-profiles/${defaultProfileId}`, budi.token, { name: 'Bajak' })).status).toBe(404);
    expect((await api('DELETE', `/api/proxy-profiles/${defaultProfileId}`, budi.token)).status).toBe(404);
    expect((await api('POST', `/api/proxy-profiles/${defaultProfileId}/test`, budi.token, {})).status).toBe(404);

    // Edit tanpa password = pertahankan; tes profil tetap lolos auth lama.
    const renamed = await api<{ profile: { name: string; hasProxyPassword: boolean } }>(
      'PATCH', `/api/proxy-profiles/${defaultProfileId}`, ani.token, { name: 'Rotator US Baru', password: '' },
    );
    expect(renamed.json.profile.name).toBe('Rotator US Baru');
    expect(renamed.json.profile.hasProxyPassword).toBe(true);
    const test = await api<{ egressIp: string }>('POST', `/api/proxy-profiles/${defaultProfileId}/test`, ani.token, {});
    expect(test.status).toBe(200);
    expect(test.json.egressIp).toBe('203.0.113.99');
    // Suffix negara terbukti di auth CONNECT fixture.
    expect(httpProxy.connects.at(-1)?.username).toBe('rotator-country-us');
  });

  it('akun baru mewarisi profil default; jaringan bisa diganti eksplisit', async () => {
    const created = await api<{ account: { id: string; network: { mode: string; proxy: { source: string; label: string } } } }>(
      'POST', '/api/muse-accounts', ani.token, { label: 'Muse Proxy Ani' },
    );
    expect(created.status).toBe(201);
    aniAccountId = created.json.account.id;
    expect(created.json.account.network.mode).toBe('proxy');
    expect(created.json.account.network.proxy.source).toBe('default');
    expect(created.json.account.network.proxy.label).toBe('Rotator US Baru');

    const direct = await api<{ account: { network: { mode: string } } }>(
      'PATCH', `/api/muse-accounts/${aniAccountId}/network`, ani.token, { mode: 'direct' },
    );
    expect(direct.json.account.network.mode).toBe('direct');

    const explicit = await api<{ account: { network: { mode: string; proxy: { source: string; profileId: string } } } }>(
      'PATCH', `/api/muse-accounts/${aniAccountId}/network`, ani.token,
      { mode: 'proxy', proxyProfileId: defaultProfileId },
    );
    expect(explicit.json.account.network.proxy.source).toBe('profile');
    expect(explicit.json.account.network.proxy.profileId).toBe(defaultProfileId);

    const foreign = await api('PATCH', `/api/muse-accounts/${aniAccountId}/network`, ani.token,
      { mode: 'proxy', proxyProfileId: 'profil-asing' });
    expect(foreign.status).toBe(404);
  });

  it('tes koneksi akun keluar lewat proxy HTTP (egress nyata)', async () => {
    const before = httpProxy.connects.length;
    const test = await api<{ mode: string; egressIp: string }>(
      'POST', `/api/muse-accounts/${aniAccountId}/network/test`, ani.token, {},
    );
    expect(test.status).toBe(200);
    expect(test.json.mode).toBe('proxy');
    expect(test.json.egressIp).toBe('203.0.113.99');
    expect(httpProxy.connects.length).toBeGreaterThan(before);
    expect(httpProxy.connects.at(-1)?.target).toContain('echo.test');
  });

  it('proxy SOCKS5: egress + auth tercatat di fixture', async () => {
    const profile = await api<{ profile: { id: string } }>('POST', '/api/proxy-profiles', ani.token, {
      name: 'Socks Fixture', protocol: 'socks5', host: '127.0.0.1', port: socksProxy.port,
      username: 'socksuser', password: 'rahasia-socks-1',
    });
    expect(profile.status).toBe(201);
    await api('PATCH', `/api/muse-accounts/${aniAccountId}/network`, ani.token,
      { mode: 'proxy', proxyProfileId: profile.json.profile.id });
    const test = await api<{ mode: string; egressIp: string }>(
      'POST', `/api/muse-accounts/${aniAccountId}/network/test`, ani.token, {},
    );
    expect(test.status).toBe(200);
    expect(test.json.egressIp).toBe('203.0.113.99');
    expect(socksProxy.auths.at(-1)?.username).toBe('socksuser');
    expect(socksProxy.connects.at(-1)).toContain('echo.test');
    // Kembalikan ke profil HTTP untuk tes berikutnya.
    await api('PATCH', `/api/muse-accounts/${aniAccountId}/network`, ani.token,
      { mode: 'proxy', proxyProfileId: defaultProfileId });
  });
});

describe('fail-closed + browser lewat proxy', async () => {
  it('auth gagal → proxy_auth_failed dan browser tidak pernah menyentuh target langsung', async () => {
    const bad = await api<{ profile: { id: string } }>('POST', '/api/proxy-profiles', ani.token, {
      name: 'Password Salah', protocol: 'http', host: '127.0.0.1', port: httpProxy.port,
      username: 'rotator', password: 'salah-total', country: 'us',
    });
    await api('PATCH', `/api/muse-accounts/${aniAccountId}/network`, ani.token,
      { mode: 'proxy', proxyProfileId: bad.json.profile.id });

    const test = await api('POST', `/api/muse-accounts/${aniAccountId}/network/test`, ani.token, {});
    expect(test.status).toBe(400);
    expect(test.raw).toContain('proxy_auth_failed');

    museRequests = 0;
    await expect(built.muse.openRemoteLoginContext(aniAccountId, ani.user.id)).rejects.toThrow('proxy_auth_failed');
    expect(museRequests).toBe(0);

    // Verifikasi akun menandai status error terbaca dengan kode proxy.
    const verified = await built.muse.verify(aniAccountId, ani.user.id).catch((e: Error) => e);
    const account = (await built.muse.getAccount(aniAccountId, ani.user.id));
    expect(account?.status).toBe('error');
    expect(account?.lastError).toContain('proxy_auth_failed');
    void verified;
  });

  it('proxy tak terjangkau → proxy_unreachable', async () => {
    const dead = await api<{ profile: { id: string } }>('POST', '/api/proxy-profiles', ani.token, {
      name: 'Port Mati', protocol: 'http', host: '127.0.0.1', port: 1, username: 'x', password: 'y',
    });
    await api('PATCH', `/api/muse-accounts/${aniAccountId}/network`, ani.token,
      { mode: 'proxy', proxyProfileId: dead.json.profile.id });
    const test = await api('POST', `/api/muse-accounts/${aniAccountId}/network/test`, ani.token, {});
    expect(test.status).toBe(400);
    expect(test.raw).toContain('proxy_unreachable');
  });

  it('browser login jarak jauh memuat Muse lewat proxy (CONNECT tercatat)', async () => {
    await api('PATCH', `/api/muse-accounts/${aniAccountId}/network`, ani.token,
      { mode: 'proxy', proxyProfileId: defaultProfileId });
    const beforeConnects = httpProxy.connects.length;
    museRequests = 0;
    const handle = await built.muse.openRemoteLoginContext(aniAccountId, ani.user.id);
    try {
      const text = await handle.page.textContent('body');
      expect(text).toContain('fake muse');
    } finally {
      await handle.close();
    }
    expect(museRequests).toBeGreaterThan(0);
    const newConnects = httpProxy.connects.slice(beforeConnects);
    // Chromium mencoba tanpa auth dulu (407), lalu retry dengan auth;
    // tunnel hanya terbentuk untuk username ber-suffix negara.
    expect(newConnects.some((c) => c.target.startsWith('muse.test:') && c.username === 'rotator-country-us')).toBe(true);
    expect(newConnects.every((c) => c.username === '' || c.username === 'rotator-country-us')).toBe(true);
  });

  it('browser login jarak jauh memuat Muse lewat SOCKS5 berpassword (relay loopback)', async () => {
    const profile = await api<{ profile: { id: string } }>('POST', '/api/proxy-profiles', ani.token, {
      name: 'Socks Browser', protocol: 'socks5', host: '127.0.0.1', port: socksProxy.port,
      username: 'socksuser', password: 'rahasia-socks-1',
    });
    expect(profile.status).toBe(201);
    await api('PATCH', `/api/muse-accounts/${aniAccountId}/network`, ani.token,
      { mode: 'proxy', proxyProfileId: profile.json.profile.id });
    const authsBefore = socksProxy.auths.length;
    const connectsBefore = socksProxy.connects.length;
    museRequests = 0;
    const handle = await built.muse.openRemoteLoginContext(aniAccountId, ani.user.id);
    try {
      expect(await handle.page.textContent('body')).toContain('fake muse');
    } finally {
      await handle.close();
    }
    expect(museRequests).toBeGreaterThan(0);
    expect(socksProxy.auths.slice(authsBefore).some((a) => a.username === 'socksuser')).toBe(true);
    expect(socksProxy.connects.slice(connectsBefore).some((c) => c.includes('muse.test'))).toBe(true);
    await api('PATCH', `/api/muse-accounts/${aniAccountId}/network`, ani.token,
      { mode: 'proxy', proxyProfileId: defaultProfileId });
  });

  it('browser slot manual mode proxy membuka muse.ai lewat proxy', async () => {
    const slot = await api<{ account: { id: string } }>('POST', '/api/muse-accounts', ani.token,
      { label: 'Slot Proxy', mode: 'manual' });
    expect(slot.status).toBe(201);
    const slotId = slot.json.account.id;
    const patched = await api('PATCH', `/api/muse-accounts/${slotId}/network`, ani.token,
      { mode: 'proxy', proxyProfileId: defaultProfileId });
    expect(patched.status).toBe(200);
    const before = httpProxy.connects.length;
    await built.muse.openManualProfile(slotId, ani.user.id);
    const fresh = httpProxy.connects.slice(before);
    expect(fresh.some((c) => c.target === 'muse.ai:443' && c.username === 'rotator-country-us')).toBe(true);
    await (built.muse as unknown as { manualBrowser: { close(id: string): Promise<void> } }).manualBrowser.close(slotId);
  });
});

describe('proxy bawaan env + native', async () => {
  it('config mengekspos proxy bawaan ter-mask hanya untuk pemilik engine', async () => {
    const aniConfig = await api<Record<string, unknown>>('GET', '/api/muse-accounts/config', ani.token);
    expect(aniConfig.json.hasDefaultProxy).toBe(true);
    expect(JSON.stringify(aniConfig.json)).not.toContain('rahasia-env-1');
    expect(JSON.stringify(aniConfig.json)).not.toContain('envuser');
    const budiConfig = await api<Record<string, unknown>>('GET', '/api/muse-accounts/config', budi.token);
    expect(budiConfig.json.hasDefaultProxy).toBe(false);
  });

  it('tanpa profil default, pemilik engine jatuh ke proxy bawaan; non-owner fail-closed', async () => {
    // Hapus profil default Ani → resolusi berikutnya proxy bawaan env.
    httpProxy.expectedUser = 'envuser';
    httpProxy.expectedPass = 'rahasia-env-1';
    expect((await api('DELETE', `/api/proxy-profiles/${defaultProfileId}`, ani.token)).status).toBe(200);
    const account = (await built.muse.getAccount(aniAccountId, ani.user.id));
    // Akun menunjuk profil terhapus → profileId dibersihkan, sumber env.
    expect(account?.network.proxy.source).toBe('env');
    const test = await api<{ mode: string; egressIp: string }>(
      'POST', `/api/muse-accounts/${aniAccountId}/network/test`, ani.token, {},
    );
    expect(test.status).toBe(200);
    expect(test.json.egressIp).toBe('203.0.113.99');
    expect(httpProxy.connects.at(-1)?.username).toBe('envuser');

    // Budi (non-owner) tanpa profil: mode proxy fail-closed terbaca.
    const budiAccount = await api<{ account: { id: string; network: { mode: string } } }>(
      'POST', '/api/muse-accounts', budi.token, { label: 'Muse Budi' },
    );
    expect(budiAccount.json.account.network.mode).toBe('direct');
    await api('PATCH', `/api/muse-accounts/${budiAccount.json.account.id}/network`, budi.token, { mode: 'proxy' });
    const budiTest = await api('POST', `/api/muse-accounts/${budiAccount.json.account.id}/network/test`, budi.token, {});
    expect(budiTest.status).toBe(400);
    expect(budiTest.raw).toContain('proxy_unreachable');
  });

  it('proxy-for-native: pemilik menerima proxy teresolusi, asing 404, direct null', async () => {
    const native = await api<{ mode: string; proxy: { host: string; username: string } | null }>(
      'GET', `/api/muse-accounts/${aniAccountId}/proxy-for-native`, ani.token,
    );
    expect(native.status).toBe(200);
    expect(native.json.mode).toBe('proxy');
    expect(native.json.proxy?.username).toBe('envuser');

    expect((await api('GET', `/api/muse-accounts/${aniAccountId}/proxy-for-native`, budi.token)).status).toBe(404);

    await api('PATCH', `/api/muse-accounts/${aniAccountId}/network`, ani.token, { mode: 'direct' });
    const direct = await api<{ mode: string; proxy: unknown }>(
      'GET', `/api/muse-accounts/${aniAccountId}/proxy-for-native`, ani.token,
    );
    expect(direct.json.mode).toBe('direct');
    expect(direct.json.proxy).toBeNull();
  });
});

describe('proxy server Muse terkelola', async () => {
  const SERVER_USER = 'serveruser';
  const SERVER_PASS = 'rahasia-server-1';
  let managedAccountId: string;

  beforeAll(() => {
    httpProxy.expectedUser = SERVER_USER;
    httpProxy.expectedPass = SERVER_PASS;
    process.env.ASTAMESH_MUSE_SERVER_PROXY = `http://${SERVER_USER}:${SERVER_PASS}@127.0.0.1:${httpProxy.port}`;
  });

  afterAll(() => {
    delete process.env.ASTAMESH_MUSE_SERVER_PROXY;
  });

  it('parseServerProxyEnv: sumber server, label tetap, tanpa membocorkan kredensial', () => {
    expect(parseServerProxyEnv({}).status).toBe('none');
    expect(parseServerProxyEnv({ ASTAMESH_MUSE_SERVER_PROXY: 'bukan-url' }).status).toBe('invalid');
    const ok = parseServerProxyEnv({ ASTAMESH_MUSE_SERVER_PROXY: 'http://u:p@host.example:8443' });
    expect(ok.status).toBe('ok');
    if (ok.status === 'ok') {
      expect(ok.proxy.source).toBe('server');
      expect(ok.proxy.label).toBe('Proxy server Muse');
      expect(ok.proxy.port).toBe(8443);
    }
  });

  it('config: boolean proxy server untuk semua user, tanpa host/kredensial', async () => {
    for (const token of [ani.token, budi.token]) {
      const config = await api<Record<string, unknown>>('GET', '/api/muse-accounts/config', token);
      expect(config.json.hasServerProxy).toBe(true);
      expect(config.json.serverProxyInvalid).toBe(false);
      expect(config.raw).not.toContain(SERVER_PASS);
      expect(config.raw).not.toContain(SERVER_USER);
      expect(config.json).not.toHaveProperty('serverProxy');
    }
  });

  it('akun baru non-owner dan owner otomatis server-proxy; listing menyatakan mode eksekusi', async () => {
    const created = await api<{ account: { id: string; network: { mode: string; proxy: { source: string; label: string; profileId: unknown } } } }>(
      'POST', '/api/muse-accounts', budi.token, { label: 'Muse Terkelola Budi' },
    );
    expect(created.status).toBe(201);
    managedAccountId = created.json.account.id;
    expect(created.json.account.network.mode).toBe('server-proxy');
    expect(created.json.account.network.proxy.source).toBe('server');
    expect(created.json.account.network.proxy.label).toBe('Proxy server Muse');
    expect(created.json.account.network.proxy.profileId).toBeNull();

    const ownerAccount = await api<{ account: { network: { mode: string } } }>(
      'POST', '/api/muse-accounts', ani.token, { label: 'Muse Terkelola Ani' },
    );
    expect(ownerAccount.json.account.network.mode).toBe('server-proxy');

    const list = await api<{ accounts: { id: string; network: { mode: string } }[] }>('GET', '/api/muse-accounts', budi.token);
    expect(list.json.accounts.find((a) => a.id === managedAccountId)?.network.mode).toBe('server-proxy');
  });

  it('profil default pribadi menang atas proxy server untuk akun baru', async () => {
    const profile = await api<{ profile: { id: string } }>('POST', '/api/proxy-profiles', budi.token, {
      name: 'Default Budi', protocol: 'http', host: '127.0.0.1', port: httpProxy.port,
      username: SERVER_USER, password: SERVER_PASS, isDefault: true,
    });
    expect(profile.status).toBe(201);
    const created = await api<{ account: { network: { mode: string; proxy: { source: string } } } }>(
      'POST', '/api/muse-accounts', budi.token, { label: 'Muse Profil Budi' },
    );
    expect(created.json.account.network.mode).toBe('proxy');
    expect(created.json.account.network.proxy.source).toBe('default');
    expect((await api('DELETE', `/api/proxy-profiles/${profile.json.profile.id}`, budi.token)).status).toBe(200);
  });

  it('pilihan eksplisit lama bertahan saat konfigurasi server berubah', async () => {
    // Akun terkelola diganti eksplisit ke direct: tetap direct walau env hilang/kembali.
    const direct = await api<{ account: { network: { mode: string } } }>(
      'PATCH', `/api/muse-accounts/${managedAccountId}/network`, budi.token, { mode: 'direct' },
    );
    expect(direct.json.account.network.mode).toBe('direct');
    delete process.env.ASTAMESH_MUSE_SERVER_PROXY;
    const afterOff = await api<{ accounts: { id: string; network: { mode: string } }[] }>('GET', '/api/muse-accounts', budi.token);
    expect(afterOff.json.accounts.find((a) => a.id === managedAccountId)?.network.mode).toBe('direct');
    // Akun baru tanpa env = direct, dan tidak bermigrasi diam-diam saat env kembali.
    const plain = await api<{ account: { id: string; network: { mode: string } } }>(
      'POST', '/api/muse-accounts', budi.token, { label: 'Muse Polos Budi' },
    );
    expect(plain.json.account.network.mode).toBe('direct');
    process.env.ASTAMESH_MUSE_SERVER_PROXY = `http://${SERVER_USER}:${SERVER_PASS}@127.0.0.1:${httpProxy.port}`;
    const afterOn = await api<{ accounts: { id: string; network: { mode: string } }[] }>('GET', '/api/muse-accounts', budi.token);
    expect(afterOn.json.accounts.find((a) => a.id === plain.json.account.id)?.network.mode).toBe('direct');
    expect(afterOn.json.accounts.find((a) => a.id === managedAccountId)?.network.mode).toBe('direct');
    // Satu klik beralih ke proxy server.
    const switched = await api<{ account: { network: { mode: string; proxy: { source: string } } } }>(
      'PATCH', `/api/muse-accounts/${managedAccountId}/network`, budi.token, { mode: 'server-proxy' },
    );
    expect(switched.json.account.network.mode).toBe('server-proxy');
    expect(switched.json.account.network.proxy.source).toBe('server');
  });

  it('slot manual tetap VPN walau proxy server tersedia', async () => {
    const slot = await api<{ account: { network: { mode: string } } }>('POST', '/api/muse-accounts', ani.token,
      { label: 'Slot Terkelola', mode: 'manual' });
    expect(slot.status).toBe(201);
    expect(slot.json.account.network.mode).toBe('vpn');
  });

  it('proxy-for-native akun terkelola: direct tanpa kredensial server', async () => {
    const native = await api<{ mode: string; proxy: unknown; serverManaged?: boolean }>(
      'GET', `/api/muse-accounts/${managedAccountId}/proxy-for-native`, budi.token,
    );
    expect(native.status).toBe(200);
    expect(native.json.mode).toBe('direct');
    expect(native.json.proxy).toBeNull();
    expect(native.json.serverManaged).toBe(true);
    expect(native.raw).not.toContain(SERVER_PASS);
    expect(native.raw).not.toContain(SERVER_USER);
    expect(native.raw).not.toContain(String(httpProxy.port));
  });

  it('trafik terkelola keluar lewat proxy server (tes koneksi + browser)', async () => {
    const before = httpProxy.connects.length;
    const test = await api<{ mode: string; egressIp: string }>(
      'POST', `/api/muse-accounts/${managedAccountId}/network/test`, budi.token, {},
    );
    expect(test.status).toBe(200);
    expect(test.json.mode).toBe('server-proxy');
    expect(test.json.egressIp).toBe('203.0.113.99');
    expect(httpProxy.connects.at(-1)?.username).toBe(SERVER_USER);

    museRequests = 0;
    const handle = await built.muse.openRemoteLoginContext(managedAccountId, budi.user.id);
    try {
      expect(await handle.page.textContent('body')).toContain('fake muse');
    } finally {
      await handle.close();
    }
    expect(museRequests).toBeGreaterThan(0);
    const fresh = httpProxy.connects.slice(before);
    expect(fresh.some((c) => c.target.startsWith('muse.test:') && c.username === SERVER_USER)).toBe(true);
  });

  it('browser slot lokal akun terkelola tidak memakai proxy server', async () => {
    const before = httpProxy.connects.length;
    await built.muse.openManualProfile(managedAccountId, budi.user.id);
    const fresh = httpProxy.connects.slice(before);
    expect(fresh.some((c) => c.target === 'muse.ai:443')).toBe(false);
    await (built.muse as unknown as { manualBrowser: { close(id: string): Promise<void> } }).manualBrowser.close(managedAccountId);
  });

  it('konfigurasi hilang/invalid: eksekusi fail-closed, login lokal tetap bisa', async () => {
    delete process.env.ASTAMESH_MUSE_SERVER_PROXY;
    const missing = await api('POST', `/api/muse-accounts/${managedAccountId}/network/test`, budi.token, {});
    expect(missing.status).toBe(400);
    expect(missing.raw).toContain('proxy_unreachable');
    await expect(built.muse.openRemoteLoginContext(managedAccountId, budi.user.id)).rejects.toThrow('proxy_unreachable');
    const nativeMissing = await api<{ mode: string; proxy: unknown; serverManaged?: boolean }>(
      'GET', `/api/muse-accounts/${managedAccountId}/proxy-for-native`, budi.token,
    );
    expect(nativeMissing.status).toBe(200);
    expect(nativeMissing.json.mode).toBe('direct');
    expect(nativeMissing.json.serverManaged).toBe(true);

    process.env.ASTAMESH_MUSE_SERVER_PROXY = 'bukan-url';
    const config = await api<Record<string, unknown>>('GET', '/api/muse-accounts/config', budi.token);
    expect(config.json.hasServerProxy).toBe(true);
    expect(config.json.serverProxyInvalid).toBe(true);
    const invalid = await api('POST', `/api/muse-accounts/${managedAccountId}/network/test`, budi.token, {});
    expect(invalid.status).toBe(400);
    expect(invalid.raw).toContain('proxy_unreachable');
    expect(invalid.raw).toContain('ASTAMESH_MUSE_SERVER_PROXY');
    process.env.ASTAMESH_MUSE_SERVER_PROXY = `http://${SERVER_USER}:${SERVER_PASS}@127.0.0.1:${httpProxy.port}`;
  });
});
