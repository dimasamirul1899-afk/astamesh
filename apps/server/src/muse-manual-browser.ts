import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { MuseNetworkHandle } from './muse-accounts.js';

export const vpnBrowserArgs = [
  '--disable-quic',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
];

/**
 * Argumen anti-bocor untuk browser berproxy. Aturan resolver memblokir
 * semua DNS agar proxy yang menyelesaikan nama — tetapi host proxy itu
 * sendiri wajib dikecualikan, kalau tidak Chromium gagal mencapai
 * proxy (ERR_PROXY_CONNECTION_FAILED) untuk proxy berhostname.
 */
export async function proxiedBrowserArgs(proxyServer?: string): Promise<string[]> {
  const excludes = ['localhost', '127.0.0.1'];
  if (proxyServer) {
    try {
      const host = new URL(proxyServer).hostname;
      if (host && !excludes.includes(host)) excludes.push(host);
    } catch {
      // server proxy tidak terparse: pakai aturan bawaan
    }
  }
  return [
    '--disable-quic',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    `--host-resolver-rules=MAP * ~NOTFOUND, ${(await excludes.map((h) => `EXCLUDE ${h}`).join(', '))}`,
  ];
}

const MUSE_URL = 'https://muse.ai/';

export function isMuseLoopback(value?: string | null): boolean {
  return value === 'localhost' || value === '127.0.0.1' || value === '::1' || value === '[::1]' || value === '::ffff:127.0.0.1';
}

export function isMuseLocalOrigin(origin?: string): boolean {
  if (!origin) return false;
  if (origin === 'tauri://localhost' || origin === 'http://tauri.localhost') return true;
  try {
    const url = new URL(origin);
    return (url.protocol === 'http:' || url.protocol === 'https:') &&
      !url.username && !url.password && url.origin === origin && isMuseLoopback(url.hostname);
  } catch { return false; }
}

export async function museManualBrowserArgs(profileRoot: string, proxyPort?: number): Promise<string[]> {
  return [
    '--user-data-dir=' + (await join(profileRoot, 'manual-browser')),
    '--disable-background-mode',
    '--no-first-run',
    ...(proxyPort
      ? [
          '--proxy-server=socks5://127.0.0.1:' + proxyPort,
          '--proxy-bypass-list=localhost,127.0.0.1,::1',
          ...vpnBrowserArgs,
        ]
      : []),
    '--new-window',
    MUSE_URL,
  ];
}

interface ManualSession {
  close(): Promise<void>;
}

export class MuseManualBrowser {
  private sessions = new Map<string, ManualSession>();
  private closed = false;
  private starting = new Map<string, Promise<void>>();

  constructor(private readonly env: NodeJS.ProcessEnv) {}

  enabled(): boolean { return this.env.ASTAMESH_MUSE_MANUAL_LOCAL === '1'; }

  isOpen(id: string): boolean { return this.sessions.has(id) || this.starting.has(id); }

  async open(id: string, profileRoot: string, prepare?: () => Promise<MuseNetworkHandle | undefined>): Promise<void> {
    const pending = this.starting.get(id);
    if (pending) return pending;
    if (this.sessions.has(id)) return Promise.resolve();
    if (this.closed || !this.enabled()) return Promise.reject(new Error('Login Muse lokal tidak diaktifkan.'));
    const executable = this.env.ASTAMESH_MUSE_BROWSER_PATH?.trim();
    if (!executable || !isAbsolute(executable)) {
      return Promise.reject(new Error('Atur ASTAMESH_MUSE_BROWSER_PATH ke path absolut browser Chromium di engine lokal.'));
    }
    const opened = this.launch(id, profileRoot, executable, prepare)
      .finally(async () => { this.starting.delete(id); });
    this.starting.set(id, opened);
    return opened;
  }

  private async launch(id: string, profileRoot: string, executable: string, prepare?: () => Promise<MuseNetworkHandle | undefined>): Promise<void> {
    try {
      mkdirSync((await join(profileRoot, 'manual-browser')), { recursive: true, mode: 0o700 });
    } catch {
      // Fail closed: never fall back to another slot's profile or a default one.
      throw new Error('Profil browser slot Muse tidak bisa dibuka. Periksa folder profil engine lokal.');
    }
    const network = await prepare?.();
    try {
      if (this.closed) throw new Error('Engine dihentikan.');
      // Proxy pengguna: kredensial tidak boleh masuk argv, jadi browser
      // diluncurkan lewat Playwright dengan opsi proxy (auth di CDP),
      // bukan spawn mentah. Mode direct/VPN tetap jalur spawn lama.
      if (network?.proxy) await this.launchViaPlaywright(id, profileRoot, executable, network);
      else await this.launchViaSpawn(id, profileRoot, executable, network);
    } catch (err) {
      await network?.close();
      throw err;
    }
  }

  private async launchViaSpawn(id: string, profileRoot: string, executable: string, network?: MuseNetworkHandle): Promise<void> {
    const child: ChildProcess = spawn(executable, (await museManualBrowserArgs(profileRoot, network?.vpnPort)), { stdio: 'ignore', shell: false });
    await new Promise<void>(async (resolve, reject) => {
      child.once('spawn', async () => {
        this.sessions.set(id, {
          close: async () => {
            const exited = new Promise<void>((done) => {
              if (child.exitCode !== null) return done();
              child.once('exit', () => done());
              setTimeout(done, 5000);
            });
            child.kill();
            await exited;
            await network?.close();
          },
        });
        resolve();
      });
      child.on('error', () => reject(new Error('Browser Muse lokal tidak bisa dibuka. Periksa path dan desktop engine.')));
      child.once('exit', async () => {
        if (this.sessions.has(id)) {
          this.sessions.delete(id);
          void network?.close();
        }
      });
    });
  }

  private async launchViaPlaywright(id: string, profileRoot: string, executable: string, network: MuseNetworkHandle): Promise<void> {
    let chromium: typeof import('playwright-core').chromium;
    try {
      chromium = (await import('playwright-core')).chromium;
    } catch {
      throw new Error('playwright-core tidak tersedia di engine lokal.');
    }
    const context = await chromium.launchPersistentContext((await join(profileRoot, 'manual-browser')), {
      headless: this.env.ASTAMESH_MUSE_HEADLESS === '1',
      executablePath: executable,
      ...(network.proxyOption ? { proxy: network.proxyOption } : {}),
      viewport: { width: 1280, height: 900 },
      args: vpnBrowserArgs,
    }).catch(() => {
      throw new Error('Browser Muse lokal tidak bisa dibuka. Periksa path dan desktop engine.');
    });
    let closed = false;
    const close = async (): Promise<void> => {
      if (closed) return;
      closed = true;
      if (this.sessions.get(id)?.close === close) this.sessions.delete(id);
      await context.close().catch(() => {});
      await network.close();
    };
    this.sessions.set(id, { close });
    context.once('close', async () => { void close(); });
    const page = context.pages()[0] ?? await context.newPage().catch(async (err) => {
      await close();
      throw err;
    });
    await page.goto(MUSE_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {});
  }

  /** Close one slot's browser (e.g. before adopting its session). */
  async close(id: string): Promise<void> {
    const pending = this.starting.get(id);
    if (pending) await pending.catch(() => {});
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    await session.close();
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    await Promise.allSettled(this.starting.values());
    const sessions = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.allSettled(sessions.map(async (s) => (await s.close())));
  }
}
