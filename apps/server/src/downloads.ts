// Unduhan aplikasi (installer desktop/Android) yang disajikan engine.
// Artefak + manifest.json tinggal di <dbDir>/downloads; engine hanya
// menyajikan file yang terdaftar di manifest (whitelist). Manifest
// dibaca ulang per permintaan agar rilis baru langsung tampil tanpa
// restart. Lihat docs/DESIGN.md §15 untuk cara mengunggah artefak.
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

export const DOWNLOAD_PLATFORMS = ['windows', 'linux-appimage', 'linux-deb', 'android'] as const;
export type DownloadPlatform = (typeof DOWNLOAD_PLATFORMS)[number];

export interface DownloadFile {
  platform: DownloadPlatform;
  label: string;
  file: string;
  size: number;
  url: string;
  /** Artefak updater Tauri (mis. .AppImage.tar.gz / .nsis.zip) bila ada. */
  updaterFile?: string;
  /** Tanda tangan updater (publik, dari file .sig hasil build). */
  signature?: string;
}

export interface DownloadsInfo {
  version: string | null;
  files: DownloadFile[];
  /** Catatan rilis untuk respons updater (opsional di manifest). */
  notes?: string;
  /** Tanggal rilis ISO (opsional; fallback mtime artefak). */
  pubDate?: string;
}

/** Nama file aman: basename saja, tanpa pemisah path atau "..". */
const fileNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const manifestSchema = z.object({
  version: z.string().min(1).max(64),
  notes: z.string().max(4000).optional(),
  pubDate: z.string().max(64).optional(),
  files: z.array(
    z.object({
      platform: z.enum(DOWNLOAD_PLATFORMS),
      label: z.string().min(1).max(120),
      file: z.string().regex(fileNamePattern).refine((f) => !f.includes('..')),
      size: z.number().int().nonnegative().optional(),
      updaterFile: z.string().regex(fileNamePattern).refine((f) => !f.includes('..')).optional(),
      signature: z.string().min(1).max(8192).optional(),
    }),
  ),
});

/** Bandingkan versi semver sederhana (x.y.z). >0 bila a lebih baru dari b. */
export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/, '').split(/[.-]/).map((p) => Number.parseInt(p, 10) || 0);
  const pb = b.replace(/^v/, '').split(/[.-]/).map((p) => Number.parseInt(p, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

const EMPTY: DownloadsInfo = { version: null, files: [] };

/**
 * Baca manifest + verifikasi file di disk. Manifest hilang/rusak →
 * kosong. Entri yang file-nya tidak ada di disk dilewati; ukuran
 * selalu dari filesystem (manifest hanya cadangan bila stat gagal).
 */
export async function readDownloads(dir: string): Promise<DownloadsInfo> {
  let parsed: z.infer<typeof manifestSchema>;
  try {
    parsed = manifestSchema.parse(JSON.parse(readFileSync((await join(dir, 'manifest.json')), 'utf8')));
  } catch {
    return EMPTY;
  }
  const files: DownloadFile[] = [];
  for (const entry of parsed.files) {
    let size = entry.size ?? 0;
    try {
      const st = statSync((await join(dir, entry.file)));
      if (!st.isFile()) continue;
      size = st.size;
    } catch {
      continue;
    }
    const file: DownloadFile = {
      platform: entry.platform,
      label: entry.label,
      file: entry.file,
      size,
      url: `/downloads/${entry.file}`,
    };
    if (entry.updaterFile && entry.signature) {
      try {
        const ust = statSync(join(dir, entry.updaterFile));
        if (ust.isFile()) {
          file.updaterFile = entry.updaterFile;
          file.signature = entry.signature;
        }
      } catch {
        // Artefak updater tidak ada di disk → updater tidak ditawarkan.
      }
    }
    files.push(file);
  }
  return {
    version: files.length > 0 ? parsed.version : null,
    files,
    ...(parsed.notes ? { notes: parsed.notes } : {}),
    ...(parsed.pubDate ? { pubDate: parsed.pubDate } : {}),
  };
}

const CONTENT_TYPES: Record<string, string> = {
  '.exe': 'application/octet-stream',
  '.apk': 'application/octet-stream',
  '.appimage': 'application/octet-stream',
  '.deb': 'application/octet-stream',
};

/** Parse header Range "bytes=start-end" (satu rentang). Null = tidak valid. */
function parseRange(header: string, size: number): { start: number; end: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start: number;
  let end: number;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return null;
  return { start, end };
}

const UPDATER_TARGETS: Record<string, { platform: DownloadPlatform; bundle: string }> = {
  windows: { platform: 'windows', bundle: 'nsis' },
  linux: { platform: 'linux-appimage', bundle: 'appimage' },
};

export async function registerDownloadRoutes(app: FastifyInstance, downloadsDir: string): Promise<void> {
  // Publik: halaman login juga menampilkan tombol unduh.
  app.get('/api/downloads', async (_req, reply) => {
        reply.header('Cache-Control', 'no-store');
        const info = await readDownloads(downloadsDir);
        // Respons publik tidak perlu membawa tanda tangan updater.
        return {
          version: info.version,
          files: info.files.map(({ updaterFile: _u, signature: _s, ...rest }) => rest),
        };
      });

  // Endpoint updater Tauri (dinamis): 204 bila tidak ada versi lebih baru
  // atau artefak bertanda tangan tidak tersedia untuk target ini.
  app.get('/api/updates/:target/:arch/:version', async (req, reply) => {
    const { target, arch, version } = req.params as { target: string; arch: string; version: string };
    reply.header('Cache-Control', 'no-store');
    const mapping = UPDATER_TARGETS[target];
    if (!mapping || !/^[a-z0-9_]+$/i.test(arch)) return reply.code(204).send();
    const info = await readDownloads(downloadsDir);
    if (!info.version || compareVersions(info.version, version) <= 0) return reply.code(204).send();
    const entry = info.files.find((f) => f.platform === mapping.platform && f.updaterFile && f.signature);
    if (!entry?.updaterFile || !entry.signature) return reply.code(204).send();
    const proto = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim() || req.protocol;
    const host =
      (req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0]?.trim() ||
      (req.headers.host as string | undefined) ||
      req.hostname;
    const url = `${proto}://${host}/downloads/${entry.updaterFile}`;
    const platformEntry = { signature: entry.signature, url };
    let pubDate = info.pubDate;
    if (!pubDate) {
      try {
        pubDate = statSync(join(downloadsDir, entry.updaterFile)).mtime.toISOString();
      } catch {
        pubDate = new Date().toISOString();
      }
    }
    return {
      version: info.version,
      notes: info.notes ?? `AstaMesh ${info.version}`,
      pub_date: pubDate,
      platforms: {
        [`${target}-${arch}`]: platformEntry,
        [`${target}-${arch}-${mapping.bundle}`]: platformEntry,
      },
    };
  });

  // Cek pembaruan Android: tombol unduh APK (instal menimpa, data tetap).
  app.get('/api/updates/android', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const current = (req.query as { current?: string }).current;
    const info = await readDownloads(downloadsDir);
    const apk = info.files.find((f) => f.platform === 'android');
    if (!info.version || !apk) return { available: false, version: info.version, url: null };
    const available = !current || compareVersions(info.version, current) > 0;
    return { available, version: info.version, url: apk.url, size: apk.size };
  });

  // Manifest publik tersanitasi. Sebelumnya /downloads/manifest.json
  // membalas 404 karena rute berkas di bawah hanya melayani nama yang
  // terdaftar sebagai artefak di manifest (whitelist) — manifest itu
  // sendiri bukan artefak. Rute eksplisit ini menyajikan manifest
  // dari readDownloads (hanya berkas yang benar-benar ada di disk,
  // tanpa tanda tangan updater) agar alat rilis/updater dapat
  // membacanya; manifest hilang/rusak/kosong → 404 jujur.
  app.get('/downloads/manifest.json', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const info = await readDownloads(downloadsDir);
    if (!info.version) return reply.code(404).send({ error: 'not_found' });
    return {
      version: info.version,
      ...(info.notes ? { notes: info.notes } : {}),
      ...(info.pubDate ? { pubDate: info.pubDate } : {}),
      files: info.files.map((f) => ({
        platform: f.platform,
        label: f.label,
        file: f.file,
        size: f.size,
        url: f.url,
      })),
    };
  });

  // compress:false — artefak biner tidak boleh terkompresi: irisan Range
  // ber-Content-Encoding membuat CDN menyajikan berkas utuh (resume gagal).
  app.get('/downloads/:file', { config: { compress: false } }, async (req, reply) => {
        const { file } = req.params as { file: string };
        // Whitelist ketat: hanya nama persis dari manifest. Nama hasil
        // decode Fastify yang mengandung "/" atau ".." tidak akan cocok.
        const found = (await fileNamePattern.test(file)) && !file.includes('..')
          ? (await readDownloads(downloadsDir)).files.find((f) => f.file === file || f.updaterFile === file)
          : undefined;
        if (!found) return (await reply.code(404).send({ error: 'not_found' }));
        const servedName = found.file === file ? found.file : found.updaterFile!;

        const path = (await join(downloadsDir, servedName));
        if (!existsSync(path)) return (await reply.code(404).send({ error: 'not_found' }));
        const size = statSync(path).size;

        reply
          .header('Content-Type', CONTENT_TYPES[extname(servedName).toLowerCase()] ?? 'application/octet-stream')
          .header('Content-Disposition', `attachment; filename="${servedName}"`)
          .header('Accept-Ranges', 'bytes')
          .header('Cache-Control', 'public, max-age=3600');

        const rangeHeader = req.headers.range;
        if (rangeHeader) {
          const range = parseRange(rangeHeader, size);
          if (!range) {
            return (await reply.code(416).header('Content-Range', `bytes */${size}`).send());
          }
          return (await reply
                  .code(206)
                  .header('Content-Range', `bytes ${range.start}-${range.end}/${size}`)
                  .header('Content-Length', String(range.end - range.start + 1))
                  .send(createReadStream(path, { start: range.start, end: range.end })));
        }
        return (await reply.header('Content-Length', String(size)).send(createReadStream(path)));
      });
}
