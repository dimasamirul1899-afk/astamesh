import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { MuseRoute } from './muse-vpn.js';

export const vpnBrowserArgs = [
  '--disable-quic',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
];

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

export function museManualBrowserArgs(profileRoot: string, proxyPort?: number): string[] {
  return [
    '--user-data-dir=' + join(profileRoot, 'manual-browser'),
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

export class MuseManualBrowser {
  private sessions = new Map<string, { child: ChildProcess; route?: MuseRoute }>();
  private closed = false;
  private starting = new Map<string, Promise<void>>();

  constructor(private readonly env: NodeJS.ProcessEnv) {}

  enabled(): boolean { return this.env.ASTAMESH_MUSE_MANUAL_LOCAL === '1'; }

  isOpen(id: string): boolean { return this.sessions.has(id) || this.starting.has(id); }

  open(id: string, profileRoot: string, prepare?: () => Promise<MuseRoute | undefined>): Promise<void> {
    const pending = this.starting.get(id);
    if (pending) return pending;
    if (this.sessions.has(id)) return Promise.resolve();
    if (this.closed || !this.enabled()) return Promise.reject(new Error('Login Muse lokal tidak diaktifkan.'));
    const executable = this.env.ASTAMESH_MUSE_BROWSER_PATH?.trim();
    if (!executable || !isAbsolute(executable)) {
      return Promise.reject(new Error('Atur ASTAMESH_MUSE_BROWSER_PATH ke path absolut browser Chromium di engine lokal.'));
    }
    const opened = this.launch(id, profileRoot, executable, prepare)
      .finally(() => { this.starting.delete(id); });
    this.starting.set(id, opened);
    return opened;
  }

  private async launch(id: string, profileRoot: string, executable: string, prepare?: () => Promise<MuseRoute | undefined>): Promise<void> {
    try {
      mkdirSync(join(profileRoot, 'manual-browser'), { recursive: true, mode: 0o700 });
    } catch {
      // Fail closed: never fall back to another slot's profile or a default one.
      throw new Error('Profil browser slot Muse tidak bisa dibuka. Periksa folder profil engine lokal.');
    }
    const route = await prepare?.();
    try {
      if (this.closed) throw new Error('Engine dihentikan.');
      const child = spawn(executable, museManualBrowserArgs(profileRoot, route?.port), { stdio: 'ignore', shell: false });
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', () => { this.sessions.set(id, { child, route }); resolve(); });
        child.on('error', () => reject(new Error('Browser Muse lokal tidak bisa dibuka. Periksa path dan desktop engine.')));
        child.once('exit', () => {
          if (this.sessions.get(id)?.child === child) this.sessions.delete(id);
          void route?.close();
        });
      });
    } catch (err) {
      await route?.close();
      throw err;
    }
  }

  /** Close one slot's browser (e.g. before adopting its session). */
  async close(id: string): Promise<void> {
    const pending = this.starting.get(id);
    if (pending) await pending.catch(() => {});
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    const exited = new Promise<void>((resolve) => {
      if (session.child.exitCode !== null) return resolve();
      session.child.once('exit', () => resolve());
      setTimeout(resolve, 5000);
    });
    session.child.kill();
    await exited;
    await session.route?.close();
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    await Promise.allSettled(this.starting.values());
    for (const { child, route } of this.sessions.values()) {
      child.kill();
      await route?.close();
    }
    this.sessions.clear();
  }
}
