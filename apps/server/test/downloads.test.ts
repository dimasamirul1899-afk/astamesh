import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';
import { readDownloads } from '../src/downloads.js';

const EXE_BODY = Buffer.from('MZ-fake-installer-content-0123456789');
const APK_BODY = Buffer.from('PK-fake-apk-content');

let built: BuiltApp;
let base: string;
let dir: string;

async function writeManifest(manifest: unknown): Promise<void> {
  writeFileSync((await join(dir, 'manifest.json')), JSON.stringify(manifest));
}

beforeAll(async () => {
  dir = mkdtempSync((await join(tmpdir(), 'astamesh-downloads-')));
  built = (await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass', downloadsDir: dir }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await built.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('unduhan aplikasi', async () => {
  it('manifest tidak ada → versi null dan daftar kosong', async () => {
    const res = await fetch(`${base}/api/downloads`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ version: null, files: [] });
  });

  it('manifest rusak → kosong, bukan error', async () => {
    writeFileSync((await join(dir, 'manifest.json')), '{bukan json');
    const res = await fetch(`${base}/api/downloads`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ version: null, files: [] });
  });

  it('manifest valid → url + ukuran nyata dari filesystem', async () => {
    writeFileSync((await join(dir, 'AstaMesh-0.7.0-tauri-setup.exe')), EXE_BODY);
    writeFileSync((await join(dir, 'AstaMesh-0.7.0-debug.apk')), APK_BODY);
    (await writeManifest({
            version: '0.7.0',
            files: [
              // size sengaja salah — harus diganti ukuran nyata di disk.
              { platform: 'windows', label: 'Windows', file: 'AstaMesh-0.7.0-tauri-setup.exe', size: 1 },
              { platform: 'android', label: 'Android', file: 'AstaMesh-0.7.0-debug.apk' },
              // file tidak ada di disk → entri dilewati.
              { platform: 'linux-deb', label: 'Linux .deb', file: 'AstaMesh-0.7.0-amd64.deb' },
            ],
          }));
    const res = await fetch(`${base}/api/downloads`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { version: string; files: { platform: string; size: number; url: string }[] };
    expect(body.version).toBe('0.7.0');
    expect(body.files).toHaveLength(2);
    expect(body.files[0]).toMatchObject({
      platform: 'windows',
      size: EXE_BODY.length,
      url: '/downloads/AstaMesh-0.7.0-tauri-setup.exe',
    });
    expect(body.files[1]).toMatchObject({ platform: 'android', size: APK_BODY.length });
  });

  it('unduh file terdaftar → attachment + content-type + isi utuh', async () => {
    const res = await fetch(`${base}/downloads/AstaMesh-0.7.0-tauri-setup.exe`);
    expect(res.status).toBe(200);
    expect((await res.headers.get('content-disposition'))).toBe('attachment; filename="AstaMesh-0.7.0-tauri-setup.exe"');
    expect((await res.headers.get('content-type'))).toBe('application/octet-stream');
    expect((await res.headers.get('content-length'))).toBe(String(EXE_BODY.length));
    expect(Buffer.from(await res.arrayBuffer())).toEqual(EXE_BODY);
  });

  it('Range → 206 dengan potongan yang benar', async () => {
    const res = await fetch(`${base}/downloads/AstaMesh-0.7.0-tauri-setup.exe`, {
      headers: { range: 'bytes=2-5' },
    });
    expect(res.status).toBe(206);
    expect((await res.headers.get('content-range'))).toBe(`bytes 2-5/${EXE_BODY.length}`);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(EXE_BODY.subarray(2, 6));
  });

  it('Range + Accept-Encoding br → 206 tanpa Content-Encoding (resume CDN utuh)', async () => {
    // Permintaan mentah: fetch undici mendekompresi otomatis dan bisa
    // menyembunyikan header Content-Encoding dari server.
    const { request } = await import('node:http');
    const { status, headers, body } = await new Promise<{ status: number; headers: Record<string, unknown>; body: Buffer }>((resolve, reject) => {
      const req = request(`${base}/downloads/AstaMesh-0.7.0-tauri-setup.exe`, {
        headers: { range: 'bytes=2-5', 'accept-encoding': 'br' },
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(206);
    expect(headers['content-encoding']).toBeUndefined();
    expect(body).toEqual(EXE_BODY.subarray(2, 6));
  });

  it('Range di luar ukuran → 416', async () => {
    const res = await fetch(`${base}/downloads/AstaMesh-0.7.0-tauri-setup.exe`, {
      headers: { range: `bytes=${EXE_BODY.length + 10}-` },
    });
    expect(res.status).toBe(416);
  });

  it('file tak terdaftar di manifest → 404 walau ada di disk', async () => {
    writeFileSync((await join(dir, 'rahasia.txt')), 'jangan bocor');
    const res = await fetch(`${base}/downloads/rahasia.txt`);
    expect(res.status).toBe(404);
  });

  it('path traversal → 404', async () => {
    for (const path of [
      '/downloads/..%2Fmanifest.json',
      '/downloads/%2e%2e%2fmanifest.json',
      '/downloads/..%5Cmanifest.json',
      '/downloads/sub%2Ffile.exe',
    ]) {
      const res = await fetch(`${base}${path}`);
      expect(res.status, path).toBe(404);
    }
  });

  it('entri manifest dengan nama file traversal ditolak skema', async () => {
    (await writeManifest({
            version: '9.9.9',
            files: [{ platform: 'windows', label: 'Jahat', file: '../public.db' }],
          }));
    expect((await readDownloads(dir))).toEqual({ version: null, files: [] });
  });

  it('platform tak dikenal di manifest → manifest dianggap rusak', async () => {
    (await writeManifest({
            version: '9.9.9',
            files: [{ platform: 'ios', label: 'iOS', file: 'AstaMesh.ipa' }],
          }));
    expect((await readDownloads(dir))).toEqual({ version: null, files: [] });
  });

  it('/downloads/manifest.json → 200 manifest tersanitasi (tanpa tanda tangan)', async () => {
    (await writeManifest({
            version: '0.7.0',
            notes: 'Catatan rilis uji',
            files: [
              {
                platform: 'windows',
                label: 'Windows',
                file: 'AstaMesh-0.7.0-tauri-setup.exe',
                updaterFile: 'AstaMesh-0.7.0-tauri-setup.exe',
                signature: 'tanda-tangan-rahasia-uji',
              },
            ],
          }));
    const res = await fetch(`${base}/downloads/manifest.json`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    const body = (await res.json()) as {
      version: string;
      notes?: string;
      files: Array<Record<string, unknown>>;
    };
    expect(body.version).toBe('0.7.0');
    expect(body.notes).toBe('Catatan rilis uji');
    expect(body.files).toHaveLength(1);
    expect(body.files[0]).toMatchObject({
      platform: 'windows',
      file: 'AstaMesh-0.7.0-tauri-setup.exe',
      size: EXE_BODY.length,
      url: '/downloads/AstaMesh-0.7.0-tauri-setup.exe',
    });
    expect(JSON.stringify(body)).not.toContain('tanda-tangan-rahasia-uji');
  });

  it('/downloads/manifest.json tanpa manifest valid → 404', async () => {
    writeFileSync((await join(dir, 'manifest.json')), '{bukan json');
    const res = await fetch(`${base}/downloads/manifest.json`);
    expect(res.status).toBe(404);
  });
});
