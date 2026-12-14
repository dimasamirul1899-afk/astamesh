import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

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

export function museManualBrowserArgs(profileRoot: string): string[] {
  return [
    '--user-data-dir=' + join(profileRoot, 'manual-browser'),
    '--disable-background-mode',
    '--no-first-run',
    '--new-window',
    MUSE_URL,
  ];
}

export class MuseManualBrowser {
  private sessions = new Map<string, ChildProcess>();
  private starting = new Map<string, Promise<void>>();

  constructor(private readonly env: NodeJS.ProcessEnv) {}

  enabled(): boolean { return this.env.ASTAMESH_MUSE_MANUAL_LOCAL === '1'; }

  isOpen(id: string): boolean { return this.sessions.has(id) || this.starting.has(id); }

  open(id: string, profileRoot: string): Promise<void> {
    const pending = this.starting.get(id);
    if (pending) return pending;
    if (this.sessions.has(id)) return Promise.resolve();
    if (!this.enabled()) return Promise.reject(new Error('Login Muse lokal tidak diaktifkan.'));
    const executable = this.env.ASTAMESH_MUSE_BROWSER_PATH?.trim();
    if (!executable || !isAbsolute(executable)) {
      return Promise.reject(new Error('Atur ASTAMESH_MUSE_BROWSER_PATH ke path absolut browser Chromium di engine lokal.'));
    }
    try {
      mkdirSync(join(profileRoot, 'manual-browser'), { recursive: true, mode: 0o700 });
    } catch {
      // Fail closed: never fall back to another slot's profile or a default one.
      return Promise.reject(new Error('Profil browser slot Muse tidak bisa dibuka. Periksa folder profil engine lokal.'));
    }
    // No browser debugging, session inspection, cookie import, or UI automation.
    // A local owner signs in directly in their system browser.
    const child = spawn(executable, museManualBrowserArgs(profileRoot), { stdio: 'ignore', shell: false });
    const opened = new Promise<void>((resolve, reject) => {
      child.once('spawn', () => { this.sessions.set(id, child); resolve(); });
      child.on('error', () => reject(new Error('Browser Muse lokal tidak bisa dibuka. Periksa path dan desktop engine.')));
      child.once('exit', () => {
        if (this.sessions.get(id) === child) this.sessions.delete(id);
      });
    }).finally(() => { this.starting.delete(id); });
    this.starting.set(id, opened);
    return opened;
  }
}
