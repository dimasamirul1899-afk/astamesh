import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';
import { compareVersions } from '../src/downloads.js';

let built: BuiltApp;
let base: string;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'astamesh-updates-'));
  writeFileSync(join(dir, 'AstaMesh_0.17.0_amd64.AppImage'), 'appimage');
  writeFileSync(join(dir, 'AstaMesh_0.17.0_amd64.AppImage.tar.gz'), 'updater-tar');
  writeFileSync(join(dir, 'AstaMesh_0.17.0_x64-setup.exe'), 'setup');
  writeFileSync(join(dir, 'AstaMesh_0.17.0_x64-setup.nsis.zip'), 'nsis-zip');
  writeFileSync(join(dir, 'AstaMesh-0.17.0.apk'), 'apk');
  writeFileSync(
    join(dir, 'manifest.json'),
    JSON.stringify({
      version: '0.17.0',
      notes: 'Skala',
      pubDate: '2026-12-18T00:00:00Z',
      files: [
        {
          platform: 'linux-appimage',
          label: 'Linux AppImage',
          file: 'AstaMesh_0.17.0_amd64.AppImage',
          updaterFile: 'AstaMesh_0.17.0_amd64.AppImage.tar.gz',
          signature: 'sig-linux',
        },
        {
          platform: 'windows',
          label: 'Windows',
          file: 'AstaMesh_0.17.0_x64-setup.exe',
          updaterFile: 'AstaMesh_0.17.0_x64-setup.nsis.zip',
          signature: 'sig-win',
        },
        { platform: 'android', label: 'Android', file: 'AstaMesh-0.17.0.apk' },
      ],
    }),
  );
  built = await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass', downloadsDir: dir });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await built.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('compareVersions', () => {
  it('membandingkan semver', () => {
    expect(compareVersions('0.17.0', '0.16.2')).toBeGreaterThan(0);
    expect(compareVersions('0.16.2', '0.17.0')).toBeLessThan(0);
    expect(compareVersions('v1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('0.17.1', '0.17.0')).toBeGreaterThan(0);
  });
});

describe('endpoint updater', () => {
  it('linux lebih lama → format Tauri lengkap', async () => {
    const res = await fetch(`${base}/api/updates/linux/x86_64/0.16.2`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      version: string;
      notes: string;
      pub_date: string;
      platforms: Record<string, { signature: string; url: string }>;
    };
    expect(body.version).toBe('0.17.0');
    expect(body.notes).toBe('Skala');
    expect(body.pub_date).toBe('2026-12-18T00:00:00Z');
    expect(body.platforms['linux-x86_64']).toEqual({
      signature: 'sig-linux',
      url: `${base}/downloads/AstaMesh_0.17.0_amd64.AppImage.tar.gz`,
    });
    expect(body.platforms['linux-x86_64-appimage']).toEqual(body.platforms['linux-x86_64']);
  });

  it('windows lebih lama → kunci nsis', async () => {
    const res = await fetch(`${base}/api/updates/windows/x86_64/0.16.0`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { platforms: Record<string, { signature: string; url: string }> };
    expect(body.platforms['windows-x86_64-nsis'].signature).toBe('sig-win');
    expect(body.platforms['windows-x86_64'].url).toContain('setup.nsis.zip');
  });

  it('sudah terbaru → 204', async () => {
    const res = await fetch(`${base}/api/updates/linux/x86_64/0.17.0`);
    expect(res.status).toBe(204);
  });

  it('target tak dikenal → 204', async () => {
    const res = await fetch(`${base}/api/updates/darwin/aarch64/0.1.0`);
    expect(res.status).toBe(204);
  });

  it('artefak updater bisa diunduh lewat whitelist', async () => {
    const res = await fetch(`${base}/downloads/AstaMesh_0.17.0_amd64.AppImage.tar.gz`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('updater-tar');
  });

  it('respons /api/downloads tidak membawa tanda tangan', async () => {
    const res = await fetch(`${base}/api/downloads`);
    const text = await res.text();
    expect(text).not.toContain('sig-linux');
    expect(text).not.toContain('updaterFile');
  });

  it('android: tersedia bila versi kini lebih lama', async () => {
    const res = await fetch(`${base}/api/updates/android?current=0.16.2`);
    const body = (await res.json()) as { available: boolean; version: string; url: string };
    expect(body.available).toBe(true);
    expect(body.version).toBe('0.17.0');
    expect(body.url).toBe('/downloads/AstaMesh-0.17.0.apk');
    const res2 = await fetch(`${base}/api/updates/android?current=0.17.0`);
    expect(((await res2.json()) as { available: boolean }).available).toBe(false);
  });
});
