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
}

export interface DownloadsInfo {
  version: string | null;
  files: DownloadFile[];
}

/** Nama file aman: basename saja, tanpa pemisah path atau "..". */
const fileNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const manifestSchema = z.object({
  version: z.string().min(1).max(64),
  files: z.array(
    z.object({
      platform: z.enum(DOWNLOAD_PLATFORMS),
      label: z.string().min(1).max(120),
      file: z.string().regex(fileNamePattern).refine((f) => !f.includes('..')),
      size: z.number().int().nonnegative().optional(),
    }),
  ),
});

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
    files.push({
      platform: entry.platform,
      label: entry.label,
      file: entry.file,
      size,
      url: `/downloads/${entry.file}`,
    });
  }
  return { version: files.length > 0 ? parsed.version : null, files };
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

export async function registerDownloadRoutes(app: FastifyInstance, downloadsDir: string): Promise<void> {
  // Publik: halaman login juga menampilkan tombol unduh.
  (await app.get('/api/downloads', async (_req, reply) => {
        reply.header('Cache-Control', 'no-store');
        return (await readDownloads(downloadsDir));
      }));

  (await app.get('/downloads/:file', async (req, reply) => {
        const { file } = req.params as { file: string };
        // Whitelist ketat: hanya nama persis dari manifest. Nama hasil
        // decode Fastify yang mengandung "/" atau ".." tidak akan cocok.
        const entry = (await fileNamePattern.test(file)) && !file.includes('..')
          ? (await readDownloads(downloadsDir)).files.find((f) => f.file === file)
          : undefined;
        if (!entry) return (await reply.code(404).send({ error: 'not_found' }));

        const path = (await join(downloadsDir, entry.file));
        if (!existsSync(path)) return (await reply.code(404).send({ error: 'not_found' }));
        const size = statSync(path).size;

        reply
          .header('Content-Type', CONTENT_TYPES[extname(entry.file).toLowerCase()] ?? 'application/octet-stream')
          .header('Content-Disposition', `attachment; filename="${entry.file}"`)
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
      }));
}
