// Ekstraksi arsip profil Chromium (tar.gz) dari aplikasi pemilik akun.
//
// Arsip datang dari perangkat user sendiri, tetapi tetap diperlakukan
// sebagai masukan tidak tepercaya: path absolut, traversal (`..`),
// symlink/hardlink, dan tipe entri selain berkas/direktori ditolak;
// ukuran total dan jumlah entri dibatasi. Ekstraksi menulis ke
// direktori staging yang diberikan pemanggil — penukaran ke direktori
// profil aktif adalah tanggung jawab pemanggil.
import { gunzipSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

export const PROFILE_ARCHIVE_MAX_BYTES = 80 * 1024 * 1024;
const MAX_EXTRACTED_BYTES = 512 * 1024 * 1024;
const MAX_ENTRIES = 20_000;

interface TarEntry {
  path: string;
  type: string;
  size: number;
  data: Buffer;
}

function readString(buf: Buffer, offset: number, length: number): string {
  const slice = buf.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return (end === -1 ? slice : slice.subarray(0, end)).toString('utf8');
}

function readOctal(buf: Buffer, offset: number, length: number): number {
  const raw = readString(buf, offset, length).trim();
  if (!raw) return 0;
  const value = parseInt(raw, 8);
  if (!Number.isFinite(value) || value < 0) throw new Error('arsip profil tidak valid');
  return value;
}

/** Parse tar (ustar + GNU longname + pax path) menjadi daftar entri. */
function parseTar(buf: Buffer): TarEntry[] {
  const entries: TarEntry[] = [];
  let offset = 0;
  let longName: string | null = null;
  let paxPath: string | null = null;
  let total = 0;
  while (offset + 512 <= buf.length) {
    const header = buf.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const name = readString(header, 0, 100);
    const size = readOctal(header, 124, 12);
    const type = String.fromCharCode(header[156] || 48);
    const prefix = readString(header, 345, 155);
    const dataStart = offset + 512;
    const data = buf.subarray(dataStart, dataStart + size);
    if (data.length < size) throw new Error('arsip profil terpotong');
    offset = dataStart + Math.ceil(size / 512) * 512;

    if (type === 'L') {
      longName = data.toString('utf8').replace(/\0.*$/s, '');
      continue;
    }
    if (type === 'x' || type === 'g') {
      // Header pax: cari "path=" untuk entri berikutnya.
      const text = data.toString('utf8');
      const match = /(?:^|\n)\d+ path=([^\n]+)/.exec(text);
      if (type === 'x' && match) paxPath = match[1];
      continue;
    }
    const fullName = paxPath ?? longName ?? (prefix ? `${prefix}/${name}` : name);
    longName = null;
    paxPath = null;
    if (entries.length >= MAX_ENTRIES) throw new Error('arsip profil terlalu banyak berkas');
    total += size;
    if (total > MAX_EXTRACTED_BYTES) throw new Error('arsip profil terlalu besar setelah dibuka');
    entries.push({ path: fullName, type, size, data: Buffer.from(data) });
  }
  return entries;
}

/** Normalisasi path entri; tolak absolut/traversal/backslash. */
function safeRelativePath(raw: string): string {
  const normalized = raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    throw new Error('arsip profil berisi path tidak aman');
  }
  const parts = normalized.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.some((p) => p === '..')) throw new Error('arsip profil berisi path tidak aman');
  return parts.join('/');
}

/**
 * Tentukan akar profil di dalam arsip: direktori terdangkal yang
 * memuat `Local State` atau `Default/`. Mengembalikan prefiks ('' bila
 * akar arsip sendiri adalah profil).
 */
function findProfileRoot(paths: string[]): string {
  const candidates = new Set<string>();
  for (const p of paths) {
    const parts = p.split('/');
    for (let i = 0; i < parts.length; i++) {
      if (parts[i] === 'Local State' || parts[i] === 'Default') {
        candidates.add(parts.slice(0, i).join('/'));
      }
    }
  }
  if (candidates.size === 0) throw new Error('arsip tidak terlihat seperti profil Chromium');
  return [...candidates].sort((a, b) => a.length - b.length)[0];
}

const SKIP_NAMES = new Set(['SingletonLock', 'SingletonCookie', 'SingletonSocket', 'lockfile']);

/**
 * Buka tar.gz profil ke destDir (harus direktori kosong/staging).
 * Mengembalikan jumlah berkas yang ditulis.
 */
export async function extractProfileArchive(archive: Buffer, destDir: string): Promise<number> {
  if (archive.length === 0) throw new Error('arsip profil kosong');
  if (archive.length > PROFILE_ARCHIVE_MAX_BYTES) throw new Error('arsip profil melebihi 80 MB');
  let tar: Buffer;
  try {
    tar = gunzipSync(archive, { maxOutputLength: MAX_EXTRACTED_BYTES + 1024 * 1024 });
  } catch {
    throw new Error('arsip profil bukan tar.gz yang valid');
  }
  const entries = parseTar(tar);
  if (entries.length === 0) throw new Error('arsip profil kosong');

  const prepared = entries.map((e) => {
    if (e.type === '1' || e.type === '2') throw new Error('arsip profil berisi tautan simbolik');
    if (e.type !== '0' && e.type !== '\0' && e.type !== '5') {
      throw new Error('arsip profil berisi tipe entri tidak didukung');
    }
    return { ...e, rel: safeRelativePath(e.path) };
  }).filter((e) => e.rel !== '');
  if (prepared.length === 0) throw new Error('arsip profil kosong');

  const root = (await findProfileRoot(prepared.map((e) => e.rel)));
  const destResolved = resolve(destDir);
  let written = 0;
  for (const entry of prepared) {
    let rel = entry.rel;
    if (root) {
      if (rel === root) continue;
      if (!rel.startsWith(`${root}/`)) continue; // di luar akar profil: abaikan
      rel = rel.slice(root.length + 1);
    }
    if (!rel) continue;
    if (SKIP_NAMES.has(rel.split('/').pop() ?? '')) continue;
    const target = resolve((await join(destResolved, rel)));
    if (target !== destResolved && !target.startsWith(destResolved + sep)) {
      throw new Error('arsip profil berisi path tidak aman');
    }
    if (entry.type === '5') {
      mkdirSync(target, { recursive: true });
      continue;
    }
    mkdirSync((await join(target, '..')), { recursive: true });
    writeFileSync(target, entry.data, { mode: 0o600 });
    written++;
  }
  if (written === 0) throw new Error('arsip profil tidak memuat berkas profil');
  return written;
}
