// Lampiran berkas v0.18.0: unggah→unduh roundtrip, batas 25MB, Range,
// penolakan lintas-workspace, metadata sha256, part file tervalidasi.
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';

let built: BuiltApp;
let base: string;
let attDir: string;

interface AuthPayload { token?: string; activeWorkspaceId: string; agentId: string }

async function api<T = Record<string, unknown>>(
  method: string, path: string, token?: string, body?: unknown,
): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as T };
}

async function upload(token: string, roomId: string, name: string, mime: string, data: Buffer): Promise<{ status: number; json: Record<string, unknown> }> {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(data)], { type: mime }), name);
  const res = await fetch(`${base}/api/rooms/${roomId}/attachments`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

let owner: AuthPayload;
let outsider: AuthPayload;
let roomId: string;
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);

beforeAll(async () => {
  attDir = mkdtempSync(join(tmpdir(), 'astamesh-att-'));
  built = await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass', attachmentsDir: attDir });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;

  const reg = await api<AuthPayload>('POST', '/api/auth/register', undefined, {
    name: 'Pemilik', email: 'lampiran@example.com', password: 'rahasia-lampiran-1',
  });
  expect(reg.status).toBe(201);
  owner = reg.json;

  const regOut = await api<AuthPayload>('POST', '/api/auth/register', undefined, {
    name: 'Luar', email: 'luar@example.com', password: 'rahasia-luar-1',
  });
  expect(regOut.status).toBe(201);
  outsider = regOut.json;

  const room = await api<{ room: { id: string } }>('POST', '/api/rooms', owner.token, { name: 'Ruang Lampiran' });
  expect(room.status).toBe(201);
  roomId = room.json.room.id;
});

afterAll(async () => {
  await built.close();
  rmSync(attDir, { recursive: true, force: true });
});

describe('lampiran berkas', () => {
  it('unggah → metadata benar (sha256, ukuran, kind) → unduh roundtrip', async () => {
    const up = await upload(owner.token!, roomId, 'titik.png', 'image/png', PNG_1PX);
    expect(up.status).toBe(201);
    const att = (up.json.attachment ?? {}) as Record<string, unknown>;
    expect(att.name).toBe('titik.png');
    expect(att.mimeType).toBe('image/png');
    expect(att.size).toBe(PNG_1PX.length);
    expect(att.sha256).toBe(createHash('sha256').update(PNG_1PX).digest('hex'));
    expect(att.kind).toBe('image');

    const res = await fetch(`${base}/api/attachments/${att.id}`, { headers: { authorization: `Bearer ${owner.token}` } });
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG_1PX);
  });

  it('Range → 206 potongan benar tanpa Content-Encoding', async () => {
    const data = Buffer.from('0123456789abcdef');
    const up = await upload(owner.token!, roomId, 'angka.txt', 'text/plain', data);
    const att = (up.json.attachment ?? {}) as Record<string, unknown>;
    const res = await fetch(`${base}/api/attachments/${att.id}`, {
      headers: { authorization: `Bearer ${owner.token}`, range: 'bytes=4-7', 'accept-encoding': 'br' },
    });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 4-7/16');
    expect(res.headers.get('content-encoding')).toBeNull();
    expect(Buffer.from(await res.arrayBuffer())).toEqual(Buffer.from('4567'));
  });

  it('berkas >25MB ditolak 413', async () => {
    const big = Buffer.alloc(25 * 1024 * 1024 + 1024, 0x61);
    const up = await upload(owner.token!, roomId, 'besar.bin', 'application/octet-stream', big);
    expect(up.status).toBe(413);
  });

  it('lintas-workspace: unduh 404, daftar kosong, part file asing ditolak', async () => {
    const up = await upload(owner.token!, roomId, 'rahasia.txt', 'text/plain', Buffer.from('isi rahasia'));
    const att = (up.json.attachment ?? {}) as Record<string, unknown>;

    const dl = await fetch(`${base}/api/attachments/${att.id}`, { headers: { authorization: `Bearer ${outsider.token}` } });
    expect(dl.status).toBe(404);

    const list = await api<{ attachments: unknown[] }>('GET', '/api/attachments', outsider.token);
    expect(list.status).toBe(200);
    expect(list.json.attachments).toHaveLength(0);

    const outRoom = await api<{ room: { id: string } }>('POST', '/api/rooms', outsider.token, { name: 'Ruang Luar' });
    const msg = await api('POST', `/api/rooms/${outRoom.json.room.id}/messages`, outsider.token, {
      parts: [{ type: 'file', name: 'rahasia.txt', uri: `/api/attachments/${att.id}`, mimeType: 'text/plain', size: 11 }],
    });
    expect(msg.status).toBe(400);
  });

  it('tanpa token → 401; unggah ke ruang asing → 404', async () => {
    const noAuth = await fetch(`${base}/api/attachments/apa-pun`);
    expect(noAuth.status).toBe(401);
    const up = await upload(outsider.token!, roomId, 'x.txt', 'text/plain', Buffer.from('x'));
    expect(up.status).toBe(404);
  });

  it('pesan dengan part file milik sendiri diterima dan tampil di daftar galeri', async () => {
    const up = await upload(owner.token!, roomId, 'catatan.txt', 'text/plain', Buffer.from('catatan penting'));
    const att = (up.json.attachment ?? {}) as Record<string, unknown>;
    const msg = await api<{ message: { parts: unknown[] } }>('POST', `/api/rooms/${roomId}/messages`, owner.token, {
      parts: [
        { type: 'text', text: 'ini catatannya' },
        { type: 'file', name: 'catatan.txt', uri: `/api/attachments/${att.id}`, mimeType: 'text/plain', size: 15 },
      ],
    });
    expect(msg.status).toBe(201);

    const list = await api<{ attachments: { id: string; kind: string }[] }>('GET', '/api/attachments?kind=text', owner.token);
    expect(list.json.attachments.some((a) => a.id === att.id)).toBe(true);
    expect(list.json.attachments.every((a) => a.kind === 'text')).toBe(true);
  });
});
