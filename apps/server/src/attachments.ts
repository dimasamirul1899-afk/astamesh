// Lampiran berkas (v0.18.0): unggah multipart, unduh terauth dengan Range,
// daftar galeri per-workspace, resolusi lampiran untuk brain (vision/teks).
// Berkas tinggal di <attachmentsRoot>/<workspaceId>/<uuid>.<ext>; metadata
// di tabel attachments. Nama tampil pengguna tidak pernah jadi path disk.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { nowIso, uuidv7, type Message, type Part, type ResolvedAttachment } from '@astamesh/core';
import type { Db } from './db.js';
import { ensureRoomAccess } from './store.js';
import { dmAccessByRoomId } from './friends.js';

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const BRAIN_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const BRAIN_TEXT_EXCERPT_CHARS = 4000;
const BRAIN_MAX_ATTACHMENTS = 4;

export interface Attachment {
  id: string;
  workspaceId: string;
  roomId: string | null;
  uploaderId: string;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
  storageName: string;
  thumbName: string | null;
  source: 'upload' | 'generated';
  createdAt: string;
}

type Row = Record<string, unknown>;
const s = (v: unknown): string => String(v);
const sn = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

function rowToAttachment(r: Row): Attachment {
  return {
    id: s(r.id),
    workspaceId: s(r.workspace_id),
    roomId: sn(r.room_id),
    uploaderId: s(r.uploader_id),
    name: s(r.name),
    mimeType: s(r.mime_type),
    size: Number(r.size),
    sha256: s(r.sha256),
    storageName: s(r.storage_name),
    thumbName: sn(r.thumb_name),
    source: r.source === 'generated' ? 'generated' : 'upload',
    createdAt: s(r.created_at),
  };
}

export type AttachmentKind = 'image' | 'audio' | 'video' | 'text' | 'html' | 'other';

export function attachmentKind(mimeType: string, name = ''): AttachmentKind {
  const mime = mimeType.toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  if (mime === 'text/html' || /\.html?$/i.test(name)) return 'html';
  if (mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml') return 'text';
  return 'other';
}

function safeExt(name: string, mimeType: string): string {
  const ext = extname(name).toLowerCase().replace(/[^a-z0-9.]/g, '');
  if (ext && ext.length <= 12) return ext;
  const byMime: Record<string, string> = {
    'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif',
    'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'audio/ogg': '.ogg',
    'video/mp4': '.mp4', 'video/webm': '.webm', 'text/plain': '.txt', 'text/html': '.html',
  };
  return byMime[mimeType.toLowerCase()] ?? '.bin';
}

export function attachmentPath(root: string, att: Pick<Attachment, 'workspaceId' | 'storageName'>): string {
  return join(root, att.workspaceId, att.storageName);
}

async function makeThumbnail(root: string, att: Attachment, data: Buffer): Promise<string | null> {
  if (attachmentKind(att.mimeType, att.name) !== 'image') return null;
  try {
    const sharp = (await import('sharp')).default;
    const thumbName = `${att.id}.thumb.jpg`;
    const out = await sharp(data).rotate().resize({ width: 480, withoutEnlargement: true }).jpeg({ quality: 72 }).toBuffer();
    writeFileSync(join(root, att.workspaceId, thumbName), out);
    return thumbName;
  } catch {
    return null; // thumbnail gagal bukan alasan menolak unggahan
  }
}

export async function saveAttachment(
  db: Db,
  root: string,
  input: { workspaceId: string; roomId: string | null; uploaderId: string; name: string; mimeType: string; data: Buffer; source?: 'upload' | 'generated' },
): Promise<Attachment> {
  if (input.data.length > MAX_ATTACHMENT_BYTES) {
    throw new Error(`berkas melebihi batas ${MAX_ATTACHMENT_BYTES / (1024 * 1024)}MB`);
  }
  const id = uuidv7();
  const storageName = `${id}${safeExt(input.name, input.mimeType)}`;
  const dir = join(root, input.workspaceId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, storageName), input.data);
  const att: Attachment = {
    id,
    workspaceId: input.workspaceId,
    roomId: input.roomId,
    uploaderId: input.uploaderId,
    name: input.name.slice(0, 255) || 'berkas',
    mimeType: input.mimeType || 'application/octet-stream',
    size: input.data.length,
    sha256: createHash('sha256').update(input.data).digest('hex'),
    storageName,
    thumbName: null,
    source: input.source ?? 'upload',
    createdAt: nowIso(),
  };
  att.thumbName = await makeThumbnail(root, att, input.data);
  await db.run(
    `INSERT INTO attachments (id, workspace_id, room_id, uploader_id, name, mime_type, size, sha256, storage_name, thumb_name, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [att.id, att.workspaceId, att.roomId, att.uploaderId, att.name, att.mimeType, att.size, att.sha256, att.storageName, att.thumbName, att.source, att.createdAt],
  );
  return att;
}

export async function getAttachment(db: Db, id: string): Promise<Attachment | null> {
  const row = (await db.get('SELECT * FROM attachments WHERE id = ?', [id])) as Row | undefined;
  return row ? rowToAttachment(row) : null;
}

export async function listAttachments(
  db: Db,
  workspaceId: string,
  opts: { kind?: AttachmentKind; limit?: number; before?: string } = {},
): Promise<Attachment[]> {
  const limit = Math.min(Math.max(opts.limit ?? 60, 1), 200);
  const rows = (await db.all(
    'SELECT * FROM attachments WHERE workspace_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
    [workspaceId, limit * 3],
  )) as Row[];
  let out = rows.map(rowToAttachment);
  if (opts.before) out = out.filter((a) => a.createdAt < opts.before! || (a.createdAt === opts.before && a.id < opts.before!));
  if (opts.kind) out = out.filter((a) => attachmentKind(a.mimeType, a.name) === opts.kind);
  return out.slice(0, limit);
}

export function attachmentUri(id: string): string {
  return `/api/attachments/${id}`;
}

export function parseAttachmentId(uri: string | undefined): string | null {
  if (!uri) return null;
  const m = uri.match(/^\/api\/attachments\/([A-Za-z0-9-]+)$/);
  return m ? m[1] : null;
}

export function filePart(att: Attachment): Part {
  return { type: 'file', name: att.name, uri: attachmentUri(att.id), mimeType: att.mimeType, size: att.size };
}

/** Part file yang merujuk lampiran harus milik workspace pengirim. */
export async function validateFileParts(db: Db, workspaceId: string, parts: Part[] | undefined): Promise<string | null> {
  if (!parts) return null;
  for (const p of parts) {
    if (p.type !== 'file') continue;
    const id = parseAttachmentId(p.uri);
    if (!id) return `lampiran tidak dikenal: ${p.name}`;
    const att = await getAttachment(db, id);
    if (!att || att.workspaceId !== workspaceId) return `lampiran tidak ditemukan: ${p.name}`;
  }
  return null;
}

/**
 * Resolusi lampiran dari history untuk brain: gambar → base64 vision,
 * berkas teks → kutipan, lainnya → metadata saja. Dibatasi jumlah+ukuran
 * agar konteks tidak meledak.
 */
export async function resolveAttachmentsForBrain(db: Db, root: string, history: Message[]): Promise<ResolvedAttachment[]> {
  const out: ResolvedAttachment[] = [];
  for (const m of [...history].reverse()) {
    if (out.length >= BRAIN_MAX_ATTACHMENTS) break;
    for (const p of m.parts) {
      if (out.length >= BRAIN_MAX_ATTACHMENTS) break;
      if (p.type !== 'file') continue;
      const id = parseAttachmentId(p.uri);
      if (!id) continue;
      const att = await getAttachment(db, id);
      if (!att) continue;
      const kind = attachmentKind(att.mimeType, att.name);
      const resolved: ResolvedAttachment = {
        messageId: m.id,
        attachmentId: att.id,
        name: att.name,
        mimeType: att.mimeType,
        size: att.size,
        kind: kind === 'image' ? 'image' : kind === 'text' || kind === 'html' ? 'text' : 'other',
      };
      const path = attachmentPath(root, att);
      if (resolved.kind === 'image' && att.size <= BRAIN_IMAGE_MAX_BYTES && existsSync(path)) {
        const { readFileSync } = await import('node:fs');
        resolved.base64 = readFileSync(path).toString('base64');
      } else if (resolved.kind === 'text' && existsSync(path)) {
        const { readFileSync } = await import('node:fs');
        resolved.textExcerpt = readFileSync(path, 'utf8').slice(0, BRAIN_TEXT_EXCERPT_CHARS);
      }
      out.push(resolved);
    }
  }
  return out.reverse();
}

export interface AttachmentRouteCtx {
  db: Db;
  root: string;
  authGuard: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  roomInWs: (req: FastifyRequest, id: string) => Promise<{ id: string; workspaceId: string; kind?: 'room' | 'dm' } | null>;
  fail: (reply: FastifyReply, status: number, message: string) => Promise<FastifyReply>;
}

function publicAttachment(att: Attachment) {
  return {
    id: att.id,
    name: att.name,
    mimeType: att.mimeType,
    size: att.size,
    sha256: att.sha256,
    kind: attachmentKind(att.mimeType, att.name),
    source: att.source,
    roomId: att.roomId,
    uploaderId: att.uploaderId,
    hasThumb: att.thumbName !== null,
    createdAt: att.createdAt,
  };
}

function parseRange(header: string, size: number): { start: number; end: number } | null {
  const m = header.match(/^bytes=(\d*)-(\d*)$/);
  if (!m) return null;
  let start: number;
  let end: number;
  if (m[1] === '' && m[2] === '') return null;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return null;
  return { start, end };
}

export async function registerAttachmentRoutes(app: FastifyInstance, ctx: AttachmentRouteCtx): Promise<void> {
  const { db, root, authGuard, roomInWs, fail } = ctx;

  app.post('/api/rooms/:id/attachments', { preHandler: authGuard }, async (req, reply) => {
    const roomId = (req.params as { id: string }).id;
    const room = await roomInWs(req, roomId);
    if (!room) return fail(reply, 404, 'room tidak ditemukan');
    if (room.kind === 'dm') {
      // Unggah DM mengikuti izin kirim DM (accepted saja).
      const access = await dmAccessByRoomId(db, roomId, req.auth!.userId);
      if (!access?.canSend) return fail(reply, 403, 'Kalian tidak lagi berteman — lampiran tidak bisa dikirim.');
    } else if (req.auth!.workspaceRole !== 'owner' && !(await ensureRoomAccess(db, roomId, req.auth!.agentId))) {
      return fail(reply, 403, 'Ruang pribadi agent lain — kamu bukan pesertanya.');
    }
    let data: Buffer;
    let filename = 'berkas';
    let mimeType = 'application/octet-stream';
    try {
      const part = await req.file({ limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 1 } });
      if (!part) return fail(reply, 400, 'berkas tidak ditemukan di unggahan');
      filename = part.filename || filename;
      mimeType = part.mimetype || mimeType;
      data = await part.toBuffer();
      if (part.file.truncated) return fail(reply, 413, `berkas melebihi batas ${MAX_ATTACHMENT_BYTES / (1024 * 1024)}MB`);
    } catch (err) {
      const msg = String((err as Error)?.message ?? err);
      if (/too large|fileSize|limit/i.test(msg)) return fail(reply, 413, `berkas melebihi batas ${MAX_ATTACHMENT_BYTES / (1024 * 1024)}MB`);
      return fail(reply, 400, `unggahan tidak valid: ${msg.slice(0, 160)}`);
    }
    const att = await saveAttachment(db, root, {
      workspaceId: req.auth!.workspaceId,
      roomId,
      uploaderId: req.auth!.agentId,
      name: filename,
      mimeType,
      data,
    });
    return reply.code(201).send({ attachment: publicAttachment(att) });
  });

  // compress:false — Range audio/video tidak boleh terkompresi (pelajaran 0.17.1).
  app.get('/api/attachments/:id', { preHandler: authGuard, config: { compress: false } }, async (req, reply) => {
    const att = await getAttachment(db, (req.params as { id: string }).id);
    // Lintas-workspace = 404 (tanpa bocor keberadaan), kecuali lampiran
    // DM: pasangan DM boleh membaca lampiran ruangnya lintas workspace.
    const dmReadable = att?.roomId ? (await dmAccessByRoomId(db, att.roomId, req.auth!.userId)) !== null : false;
    if (!att || (att.workspaceId !== req.auth!.workspaceId && !dmReadable)) return fail(reply, 404, 'lampiran tidak ditemukan');
    const q = req.query as { thumb?: string; download?: string };
    const useThumb = q.thumb === '1' && att.thumbName;
    const path = useThumb ? join(root, att.workspaceId, att.thumbName!) : attachmentPath(root, att);
    if (!existsSync(path)) return fail(reply, 404, 'berkas lampiran hilang dari penyimpanan');
    const size = statSync(path).size;
    const disposition = q.download === '1' ? 'attachment' : 'inline';
    reply
      .header('Content-Type', useThumb ? 'image/jpeg' : att.mimeType)
      .header('Content-Disposition', `${disposition}; filename="${att.name.replace(/"/g, '')}"`)
      .header('Accept-Ranges', 'bytes')
      .header('Cache-Control', 'private, max-age=3600')
      .header('X-Content-Type-Options', 'nosniff');
    const rangeHeader = req.headers.range;
    if (rangeHeader && !useThumb) {
      const range = parseRange(rangeHeader, size);
      if (!range) return reply.code(416).header('Content-Range', `bytes */${size}`).send();
      return reply
        .code(206)
        .header('Content-Range', `bytes ${range.start}-${range.end}/${size}`)
        .header('Content-Length', String(range.end - range.start + 1))
        .send(createReadStream(path, { start: range.start, end: range.end }));
    }
    return reply.header('Content-Length', String(size)).send(createReadStream(path));
  });

  app.get('/api/attachments', { preHandler: authGuard }, async (req) => {
    const q = req.query as { kind?: string; limit?: string; before?: string };
    const kind = ['image', 'audio', 'video', 'text', 'html', 'other'].includes(q.kind ?? '') ? (q.kind as AttachmentKind) : undefined;
    const list = await listAttachments(db, req.auth!.workspaceId, {
      kind,
      limit: q.limit ? Number(q.limit) : undefined,
      before: q.before,
    });
    return { attachments: list.map(publicAttachment) };
  });
}
