import { afterAll, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isMuseLocalOrigin, isMuseLoopback, MuseManualBrowser, proxiedBrowserArgs } from '../src/muse-manual-browser.js';

describe('proxiedBrowserArgs', async () => {
  it('mengecualikan host proxy dari aturan resolver (regresi ERR_PROXY_CONNECTION_FAILED)', async () => {
    const args = (await proxiedBrowserArgs('http://proxies.example.test:8443'));
    const rules = args.find((a) => a.startsWith('--host-resolver-rules='));
    expect(rules).toContain('MAP * ~NOTFOUND');
    expect(rules).toContain('EXCLUDE proxies.example.test');
    expect(rules).toContain('EXCLUDE localhost');
  });

  it('proxy loopback dan tanpa proxy memakai aturan bawaan', async () => {
    expect((await (await proxiedBrowserArgs('socks5://127.0.0.1:1080')).join(' '))).not.toContain('EXCLUDE 127.0.0.1, EXCLUDE 127.0.0.1');
    expect((await (await proxiedBrowserArgs(undefined)).join(' '))).toContain('MAP * ~NOTFOUND');
    expect((await (await proxiedBrowserArgs('bukan-url')).join(' '))).toContain('MAP * ~NOTFOUND');
  });
});

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

const root = mkdtempSync((await join(tmpdir(), 'astamesh-test-manual-profile-')));
const env = { ASTAMESH_MUSE_MANUAL_LOCAL: '1', ASTAMESH_MUSE_BROWSER_PATH: (await join(root, 'fixture-browser')) };
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('login Muse lokal terisolasi', async () => {
  it('menolak alamat dan origin nonlokal', () => {
    expect(isMuseLoopback('::ffff:127.0.0.1')).toBe(true);
    expect(isMuseLoopback('0.0.0.0')).toBe(false);
    expect(isMuseLocalOrigin('http://127.0.0.1:8787')).toBe(true);
    expect(isMuseLocalOrigin('tauri://localhost')).toBe(true);
    expect(isMuseLocalOrigin('https://127.0.0.1.example.test')).toBe(false);
    expect(isMuseLocalOrigin('http://127.0.0.1@remote.example.test')).toBe(false);
    expect(isMuseLocalOrigin(undefined)).toBe(false);
  });

  it('menggunakan argumen tetap dan profil terpisah tanpa browser debugging', async () => {
    const children = [new EventEmitter(), new EventEmitter()];
    const mock = vi.mocked(spawn);
    children.forEach((child) => mock.mockImplementationOnce(() => {
      queueMicrotask(() => child.emit('spawn'));
      return child as ReturnType<typeof spawn>;
    }));
    const browser = new MuseManualBrowser(env);
    await Promise.all([
      browser.open('slot-a', (await join(root, 'slot-a'))),
      browser.open('slot-a', (await join(root, 'slot-a'))),
      browser.open('slot-b', (await join(root, 'slot-b'))),
    ]);
    expect(mock).toHaveBeenCalledTimes(2);
    const [a, b] = mock.mock.calls.map(([, args, options]) => ({ args, options }));
    expect(a.args).toContain('--user-data-dir=' + (await join(root, 'slot-a', 'manual-browser')));
    expect(b.args).toContain('--user-data-dir=' + (await join(root, 'slot-b', 'manual-browser')));
    expect(a.args).toContain('https://muse.ai/');
    expect((await a.args?.join(' '))).not.toMatch(/debug|no-sandbox|cookie/);
    expect(a.options).toMatchObject({ shell: false, stdio: 'ignore' });
    expect(browser.isOpen('slot-a')).toBe(true);
    (await children[0]!.emit('exit'));
    expect(browser.isOpen('slot-a')).toBe(false);
  });

  it('tidak membuka browser tanpa opt-in dan executable absolut', async () => {
    await expect(new MuseManualBrowser({}).open('x', root)).rejects.toThrow('tidak diaktifkan');
    await expect(new MuseManualBrowser({ ...env, ASTAMESH_MUSE_BROWSER_PATH: './chrome' }).open('x', root)).rejects.toThrow('absolut');
  });
});

describe('isolasi profil antar slot (ala referensi multi-agent-account-manager)', async () => {
  // Fake browser: writes a synthetic marker into its own --user-data-dir,
  // mimicking a browser persisting session state inside its profile.
  function fakeBrowserWriting(marker: string) {
    return (_exe: string, args: string[]) => {
      const child = new EventEmitter();
      const dir = args.find((a) => a.startsWith('--user-data-dir='))!.slice('--user-data-dir='.length);
      writeFileSync(join(dir, 'synthetic-session.txt'), marker);
      queueMicrotask(() => child.emit('spawn'));
      return child as ReturnType<typeof spawn>;
    };
  }

  it('dua slot menulis ke profil berbeda dan tetap terpisah setelah dibuka ulang', async () => {
    const mock = vi.mocked(spawn);
    const callsBefore = mock.mock.calls.length;
    mock.mockImplementation(fakeBrowserWriting('sesi-A') as never);
    const first = new MuseManualBrowser(env);
    await first.open('slot-a', (await join(root, 'iso-a')));
    mock.mockImplementation(fakeBrowserWriting('sesi-B') as never);
    await first.open('slot-b', (await join(root, 'iso-b')));

    const fileA = (await join(root, 'iso-a', 'manual-browser', 'synthetic-session.txt'));
    const fileB = (await join(root, 'iso-b', 'manual-browser', 'synthetic-session.txt'));
    expect(readFileSync(fileA, 'utf8')).toBe('sesi-A');
    expect(readFileSync(fileB, 'utf8')).toBe('sesi-B');

    // "Reopen": a fresh manager (engine restart) must bind each slot back to
    // its own profile dir, with the other slot's data untouched.
    mock.mockImplementation(fakeBrowserWriting('sesi-A') as never);
    const second = new MuseManualBrowser(env);
    await second.open('slot-a', (await join(root, 'iso-a')));
    expect(readFileSync(fileA, 'utf8')).toBe('sesi-A');
    expect(readFileSync(fileB, 'utf8')).toBe('sesi-B');
    const dirs = mock.mock.calls.slice(callsBefore).map(([, args]) => args?.find((a) => a.startsWith('--user-data-dir=')));
    expect(new Set(dirs).size).toBe(2);
  });

  it('fail-closed: profil tidak bisa dibuat → error, browser tidak dijalankan, tidak pindah profil', async () => {
    const blocker = (await join(root, 'bukan-folder'));
    writeFileSync(blocker, 'file biasa');
    const mock = vi.mocked(spawn);
    const callsBefore = mock.mock.calls.length;
    const browser = new MuseManualBrowser(env);
    await expect(browser.open('slot-x', join(blocker, 'slot-x'))).rejects.toThrow('tidak bisa dibuka');
    expect(mock.mock.calls.length).toBe(callsBefore);
    expect(browser.isOpen('slot-x')).toBe(false);
    expect(existsSync((await join(root, 'iso-a', 'manual-browser', 'synthetic-session.txt')))).toBe(true);
  });

  it('fail-closed VPN: profil tidak terjangkau → browser tidak dibuka, tanpa fallback direct', async () => {
    const mock = vi.mocked(spawn);
    const callsBefore = mock.mock.calls.length;
    const browser = new MuseManualBrowser(env);
    await expect(browser.open('slot-p', join(root, 'iso-p'), async () => {
              throw new Error('Handshake VPN gagal.');
            })).rejects.toThrow('Handshake VPN gagal');
    expect(mock.mock.calls.length).toBe(callsBefore);
    expect(browser.isOpen('slot-p')).toBe(false);
  });

  it('memakai listener slot sampai browser ditutup dan melepasnya saat keluar', async () => {
    const child = new EventEmitter();
    vi.mocked(spawn).mockImplementationOnce(() => {
      queueMicrotask(() => child.emit('spawn'));
      return child as ReturnType<typeof spawn>;
    });
    const close = vi.fn(async () => {});
    const prepare = vi.fn(async () => ({ vpnPort: 42123, proxied: true, close }));
    const browser = new MuseManualBrowser(env);
    await Promise.all([browser.open('x', root, prepare), browser.open('x', root, prepare)]);
    expect(prepare).toHaveBeenCalledOnce();
    expect(vi.mocked(spawn).mock.calls.at(-1)?.[1]).toContain('--proxy-server=socks5://127.0.0.1:42123');
    expect(close).not.toHaveBeenCalled();
    (await child.emit('exit'));
    expect(close).toHaveBeenCalledOnce();
  });

  it('fail-closed: spawn gagal → error dan slot tidak tercatat terbuka', async () => {
    const mock = vi.mocked(spawn);
    mock.mockImplementationOnce((() => {
      const child = new EventEmitter();
      queueMicrotask(() => child.emit('error', new Error('ENOENT')));
      return child as ReturnType<typeof spawn>;
    }) as never);
    const browser = new MuseManualBrowser(env);
    const close = vi.fn(async () => {});
    await expect(browser.open('slot-y', join(root, 'iso-y'), async () => ({ vpnPort: 42123, proxied: true, close }))).rejects.toThrow('tidak bisa dibuka');
    expect(close).toHaveBeenCalledOnce();
    expect(browser.isOpen('slot-y')).toBe(false);
  });
});
