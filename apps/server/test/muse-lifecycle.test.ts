// Siklus hidup Muse: penemuan browser native (cache Playwright +
// Chrome/Edge terpasang, tanpa unduhan diam-diam) dan shutdown yang
// menunggu sesi login jarak jauh selesai — termasuk peluncuran yang
// sedang berjalan dan sesi yang sedang menyelesaikan verifikasi —
// sebelum Muse/DB ditutup. Bukti integrasi: penutupan aplikasi
// menunggu handle browser tertutup dan folder profil bisa dihapus
// tanpa EPERM.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import WsClient, { type WebSocket } from 'ws';
import { buildApp, type BuiltApp } from '../src/app.js';
import { findChromiumPath, type MuseSessionManager } from '../src/muse-accounts.js';
import { RemoteLoginManager } from '../src/muse-remote-login.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------ penemuan

interface FakeFs {
  pathExists: (p: string) => boolean;
  readDir: (p: string) => string[];
}

function fakeFs(files: string[], dirs: Record<string, string[]> = {}): FakeFs {
  const fileSet = new Set(files);
  return {
    pathExists: (p) => fileSet.has(p) || p in dirs,
    readDir: (p) => dirs[p] ?? [],
  };
}

describe('findChromiumPath', async () => {
  it('override env menang atas cache dan browser terpasang', () => {
    const fs = fakeFs(['/custom/chrome', '/usr/bin/google-chrome']);
    expect(findChromiumPath({ ASTAMESH_CHROMIUM_PATH: '/custom/chrome' }, { platform: 'linux', home: '/home/u', ...fs }))
      .toBe('/custom/chrome');
  });

  it('override env yang tidak ada jatuh ke penemuan berikutnya', () => {
    const fs = fakeFs(['/usr/bin/chromium']);
    expect(findChromiumPath({ ASTAMESH_CHROMIUM_PATH: '/tidak/ada' }, { platform: 'linux', home: '/home/u', ...fs }))
      .toBe('/usr/bin/chromium');
  });

  it('win32: cache Playwright di LOCALAPPDATA ditemukan', async () => {
    const cacheRoot = (await win32.join('C:\\Users\\u\\AppData\\Local', 'ms-playwright'));
    const exe = (await win32.join(cacheRoot, 'chromium-1140', 'chrome-win', 'chrome.exe'));
    const fs = fakeFs([exe], { [cacheRoot]: ['chromium-1140'] });
    expect(findChromiumPath({}, {
      platform: 'win32', home: 'C:\\Users\\u', localAppData: 'C:\\Users\\u\\AppData\\Local', ...fs,
    })).toBe(exe);
  });

  it('win32: tanpa cache, Chrome Program Files dipakai', async () => {
    const exe = (await win32.join('C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'));
    const fs = fakeFs([exe]);
    expect(findChromiumPath({}, {
      platform: 'win32', home: 'C:\\Users\\u', localAppData: 'C:\\Users\\u\\AppData\\Local',
      programFiles: 'C:\\Program Files', programFilesX86: 'C:\\Program Files (x86)', ...fs,
    })).toBe(exe);
  });

  it('win32: tanpa Chrome, Edge Program Files (x86) dipakai', async () => {
    const exe = (await win32.join('C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    const fs = fakeFs([exe]);
    expect(findChromiumPath({}, {
      platform: 'win32', home: 'C:\\Users\\u', localAppData: 'C:\\Users\\u\\AppData\\Local',
      programFiles: 'C:\\Program Files', programFilesX86: 'C:\\Program Files (x86)', ...fs,
    })).toBe(exe);
  });

  it('win32: Chrome per-user di LOCALAPPDATA ditemukan', async () => {
    const exe = (await win32.join('C:\\Users\\u\\AppData\\Local', 'Google', 'Chrome', 'Application', 'chrome.exe'));
    const fs = fakeFs([exe]);
    expect(findChromiumPath({}, {
      platform: 'win32', home: 'C:\\Users\\u', localAppData: 'C:\\Users\\u\\AppData\\Local', ...fs,
    })).toBe(exe);
  });

  it('linux: cache ~/.cache/ms-playwright chrome-linux64', async () => {
    const cacheRoot = (await posix.join('/home/u', '.cache', 'ms-playwright'));
    const exe = (await posix.join(cacheRoot, 'chromium-1148', 'chrome-linux64', 'chrome'));
    const fs = fakeFs([exe], { [cacheRoot]: ['chromium-1148'] });
    expect(findChromiumPath({}, { platform: 'linux', home: '/home/u', ...fs })).toBe(exe);
  });

  it('darwin: cache ~/Library/Caches/ms-playwright', async () => {
    const cacheRoot = (await posix.join('/Users/u', 'Library', 'Caches', 'ms-playwright'));
    const exe = (await posix.join(cacheRoot, 'chromium-1140', 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'));
    const fs = fakeFs([exe], { [cacheRoot]: ['chromium-1140'] });
    expect(findChromiumPath({}, { platform: 'darwin', home: '/Users/u', ...fs })).toBe(exe);
  });

  it('tidak ada browser: undefined (tanpa unduhan diam-diam)', () => {
    const fs = fakeFs([]);
    expect(findChromiumPath({}, { platform: 'linux', home: '/home/u', ...fs })).toBeUndefined();
    expect(findChromiumPath({}, { platform: 'win32', home: 'C:\\Users\\u', localAppData: 'C:\\Users\\u\\AppData\\Local', ...fs })).toBeUndefined();
  });
});

// ------------------------------------------------------- shutdown unit

class FakeWs extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  sent: string[] = [];
  closeCount = 0;
  send(data: string): void { this.sent.push(data); }
  async close(): Promise<void> { this.closeCount++; this.readyState = 3; (await this.emit('close')); }
}

function stubMuse(overrides: Record<string, unknown>): MuseSessionManager {
  return {
    getAccount: () => ({ manualOnly: false }),
    markRemoteLoginError: () => {},
    markRemoteLoginTimeout: () => {},
    markRemoteLoginCancelled: () => {},
    backupSessionCookies: () => {},
    completeRemoteLogin: async () => ({ status: 'connected' }),
    ...overrides,
  } as unknown as MuseSessionManager;
}

const fakeCdp = { on: () => {}, send: async () => ({}) };

describe('RemoteLoginManager shutdown', async () => {
  it('closeAll menunggu handle.close yang lambat', async () => {
    let handleClosed = false;
    const muse = stubMuse({
      openRemoteLoginContext: async () => ({
        context: { newCDPSession: async () => fakeCdp, cookies: async () => [] },
        page: {},
        close: async () => { await sleep(300); handleClosed = true; },
      }),
    });
    const manager = new RemoteLoginManager(muse, { pollMs: 50 });
    (await manager.start('acc-1', 'user-1'));
    const ws = new FakeWs();
    await manager.attach(ws as unknown as WebSocket, 'acc-1', 'user-1');
    const closing = manager.closeAll();
    await sleep(100);
    expect(handleClosed).toBe(false);
    await closing;
    expect(handleClosed).toBe(true);
  });

  it('closeAll menunggu peluncuran yang sedang berjalan lalu menutup handle-nya', async () => {
    let handleClosed = false;
    let launchResolved = false;
    const muse = stubMuse({
      openRemoteLoginContext: async () => {
        await sleep(250);
        launchResolved = true;
        return {
          context: { newCDPSession: async () => fakeCdp, cookies: async () => [] },
          page: {},
          close: async () => { await sleep(50); handleClosed = true; },
        };
      },
    });
    const manager = new RemoteLoginManager(muse, { pollMs: 50 });
    (await manager.start('acc-1', 'user-1'));
    const ws = new FakeWs();
    const attaching = manager.attach(ws as unknown as WebSocket, 'acc-1', 'user-1');
    await sleep(20);
    const closing = manager.closeAll();
    await sleep(120);
    expect(launchResolved).toBe(false);
    await closing;
    expect(launchResolved).toBe(true);
    expect(handleClosed).toBe(true);
    await attaching;
  });

  it('closeAll menunggu sesi yang sedang menyelesaikan verifikasi', async () => {
    let completeStarted = false;
    let completeFinished = false;
    const muse = stubMuse({
      openRemoteLoginContext: async () => ({
        context: {
          newCDPSession: async () => fakeCdp,
          cookies: async () => [{ name: 'hatch_sess', value: 'fixture' }],
        },
        page: {},
        close: async () => {},
      }),
      completeRemoteLogin: async () => {
        completeStarted = true;
        await sleep(300);
        completeFinished = true;
        return { status: 'connected' };
      },
    });
    const manager = new RemoteLoginManager(muse, { pollMs: 20 });
    (await manager.start('acc-1', 'user-1'));
    const ws = new FakeWs();
    await manager.attach(ws as unknown as WebSocket, 'acc-1', 'user-1');
    for (let i = 0; i < 50 && !completeStarted; i++) await sleep(20);
    expect(completeStarted).toBe(true);
    const closing = manager.closeAll();
    await sleep(100);
    expect(completeFinished).toBe(false);
    await closing;
    expect(completeFinished).toBe(true);
  });

  it('closeAll menutup WS sesi (hub tidak menggantung menunggu klien)', async () => {
    const muse = stubMuse({
      openRemoteLoginContext: async () => ({
        context: { newCDPSession: async () => fakeCdp, cookies: async () => [] },
        page: {},
        close: async () => {},
      }),
    });
    const manager = new RemoteLoginManager(muse, { pollMs: 50 });
    (await manager.start('acc-1', 'user-1'));
    const ws = new FakeWs();
    await manager.attach(ws as unknown as WebSocket, 'acc-1', 'user-1');
    await manager.closeAll();
    expect(ws.closeCount).toBeGreaterThan(0);
    expect(ws.readyState).toBe(3);
  });
});

// ---------------------------------------------------- shutdown integrasi

describe('shutdown aplikasi dengan login jarak jauh aktif', async () => {
  let fixture: Server;
  let built: BuiltApp;
  let base: string;
  let tmp: string;
  let closeFinishedAt = 0;

  beforeAll(async () => {
    fixture = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html><body><h1>fake muse</h1></body></html>');
    });
    await new Promise<void>((resolve) => fixture.listen(0, '127.0.0.1', resolve));
    const fixturePort = (fixture.address() as { port: number }).port;

    tmp = mkdtempSync((await join(tmpdir(), 'astamesh-lifecycle-')));
    built = (await buildApp({
          dbPath: ':memory:',
          passphrase: 'uji-pass',
          muse: { profileRoot: (await join(tmp, 'profiles')), headless: true, baseUrl: `http://127.0.0.1:${fixturePort}` },
        }));
    await built.app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  });

  afterAll(async () => {
    (await fixture.close());
  });

  it('built.close menunggu handle browser tertutup; profil terhapus tanpa EPERM', async () => {
    const reg = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Life', email: 'life@example.com', password: 'rahasia-life-123' }),
    });
    expect(reg.status).toBe(201);
    const { token, user } = (await reg.json()) as { token: string; user: { id: string } };
    const created = await fetch(`${base}/api/muse-accounts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ label: 'Life Muse' }),
    });
    expect(created.status).toBe(201);
    const { account } = (await created.json()) as { account: { id: string } };

    // Perlambat penutupan handle agar urutan shutdown teramati pasti.
    const muse = built.muse as unknown as {
      openRemoteLoginContext: (id: string, userId: string) => Promise<{ close: () => Promise<void> }>;
    };
    const originalOpen = (await muse.openRemoteLoginContext.bind(built.muse));
    muse.openRemoteLoginContext = async (id: string, userId: string) => {
      const handle = await originalOpen(id, userId);
      const originalClose = (await handle.close.bind(handle));
      handle.close = async () => {
        await sleep(400);
        await originalClose();
        closeFinishedAt = Date.now();
      };
      return handle;
    };

    (await built.remoteLogin.start(account.id, user.id));
    const ws = new FakeWs();
    await built.remoteLogin.attach(ws as unknown as WebSocket, account.id, user.id);
    expect(ws.sent.some((m) => m.includes('"waiting"'))).toBe(true);

    const closeStartedAt = Date.now();
    await built.close();
    const closeResolvedAt = Date.now();
    expect(closeFinishedAt).toBeGreaterThan(0);
    expect(closeResolvedAt).toBeGreaterThanOrEqual(closeFinishedAt);
    expect(closeResolvedAt - closeStartedAt).toBeGreaterThanOrEqual(350);

    // Profil browser harus bebas dikunci: hapus tanpa retry/EPERM.
    rmSync(tmp, { recursive: true, force: false });
  }, 60_000);
});

describe('shutdown menutup WS login jarak jauh nyata', async () => {
  it('built.close selesai tanpa menggantung dan klien WS login tertutup', async () => {
    const fixture = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html><body><h1>fake muse</h1></body></html>');
    });
    await new Promise<void>((resolve) => fixture.listen(0, '127.0.0.1', resolve));
    const fixturePort = (fixture.address() as { port: number }).port;
    const tmp2 = mkdtempSync((await join(tmpdir(), 'astamesh-lifecycle-ws-')));
    const app2 = (await buildApp({
          dbPath: ':memory:',
          passphrase: 'uji-pass',
          muse: { profileRoot: (await join(tmp2, 'profiles')), headless: true, baseUrl: `http://127.0.0.1:${fixturePort}` },
        }));
    await app2.app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app2.app.server.address() as { port: number }).port;
    const base2 = `http://127.0.0.1:${port}`;
    try {
      const reg = await fetch(`${base2}/api/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Ws', email: 'ws@example.com', password: 'rahasia-ws-123' }),
      });
      const { token } = (await reg.json()) as { token: string };
      const created = await fetch(`${base2}/api/muse-accounts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ label: 'Ws Muse' }),
      });
      const { account } = (await created.json()) as { account: { id: string } };
      const started = await fetch(`${base2}/api/muse-accounts/${account.id}/remote-login/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: '{}',
      });
      expect(started.status).toBe(200);

      const client = new WsClient(`ws://127.0.0.1:${port}/ws/muse-login/${account.id}?token=${token}`);
      const waiting = new Promise<void>((resolve) => {
        client.on('message', (data) => {
          if (String(data).includes('"waiting"')) resolve();
        });
      });
      await waiting;
      const clientClosed = new Promise<boolean>((resolve) => {
        client.once('close', () => resolve(true));
        setTimeout(() => resolve(false), 10_000);
      });
      await app2.close();
      // Event close di sisi klien tiba asinkron setelah terminate server;
      // tunggu event-nya dulu, baru periksa readyState (balapan timing di Linux).
      await expect(clientClosed).resolves.toBe(true);
      expect(client.readyState).toBe(WsClient.CLOSED);
      rmSync(tmp2, { recursive: true, force: false });
    } finally {
      (await fixture.close());
    }
  }, 60_000);
});
