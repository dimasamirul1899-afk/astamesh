// Hapus ruang (v0.22.10): otorisasi owner/pembuat, kaskade pesan +
// lampiran + berkas fisik, run aktif dibatalkan, DM disembunyikan
// per pengguna (bukan dihapus sepihak).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp, type BuiltApp } from '../src/app.js';

let built: BuiltApp;
let base: string;
let attDir: string;

interface AuthPayload {
  token?: string;
  user: { id: string; email: string; displayName: string };
  activeWorkspaceId: string;
  agentId: string;
  role?: string;
}

async function api<T = Record<string, unknown>>(
  method: string,
  path: string,
  token?: string,
  body?: unknown,
): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as T };
}

async function register(name: string, email: string): Promise<AuthPayload> {
  const r = await api<AuthPayload>('POST', '/api/auth/register', undefined, {
    name,
    email,
    password: 'kata-sandi-uji-123',
  });
  expect(r.status).toBe(201);
  return r.json;
}

async function count(sql: string, ...params: unknown[]): Promise<number> {
  const row = (await built.db.get(sql, [...params])) as { n: number | string };
  return Number(row.n);
}

let ani: AuthPayload; // owner workspace
let budi: AuthPayload; // member workspace Ani (pembuat ruang sendiri)
let citra: AuthPayload; // member biasa workspace Ani
let aniRoomId: string;
let budiRoomId: string;
let slowRoomId: string;
let slowAgentId: string;
let dmRoomId: string;
let friendshipId: string;

beforeAll(async () => {
  attDir = mkdtempSync(join(tmpdir(), 'astamesh-roomdel-'));
  built = await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass', attachmentsDir: attDir });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;

  ani = await register('Ani', 'ani@roomdel.test');
  budi = await register('Budi', 'budi@roomdel.test');
  citra = await register('Citra', 'citra@roomdel.test');

  for (const email of ['budi@roomdel.test', 'citra@roomdel.test']) {
    const inv = await api('POST', `/api/workspaces/${ani.activeWorkspaceId}/members`, ani.token, { email });
    expect(inv.status).toBe(201);
  }
  const swB = await api<AuthPayload>('POST', '/api/auth/switch-workspace', budi.token, { workspaceId: ani.activeWorkspaceId });
  expect(swB.status).toBe(200);
  budi = { ...budi, agentId: swB.json.agentId, activeWorkspaceId: ani.activeWorkspaceId };
  const swC = await api<AuthPayload>('POST', '/api/auth/switch-workspace', citra.token, { workspaceId: ani.activeWorkspaceId });
  expect(swC.status).toBe(200);
  citra = { ...citra, agentId: swC.json.agentId, activeWorkspaceId: ani.activeWorkspaceId };

  const roomA = await api<{ room: { id: string } }>('POST', '/api/rooms', ani.token, { name: 'Ruang Ani', memberIds: [] });
  expect(roomA.status).toBe(201);
  aniRoomId = roomA.json.room.id;

  const roomB = await api<{ room: { id: string } }>('POST', '/api/rooms', budi.token, { name: 'Ruang Budi', memberIds: [] });
  expect(roomB.status).toBe(201);
  budiRoomId = roomB.json.room.id;

  // Agent mock lambat untuk uji pembatalan run aktif.
  const slow = await api<{ agent: { id: string } }>('POST', '/api/agents', ani.token, {
    handle: 'lambat',
    displayName: 'Lambat',
    brainType: 'mock',
    brainConfig: { delayMs: 1500 },
  });
  expect(slow.status).toBe(201);
  slowAgentId = slow.json.agent.id;
  const roomS = await api<{ room: { id: string } }>('POST', '/api/rooms', ani.token, { name: 'Ruang Lambat', memberIds: [slowAgentId] });
  expect(roomS.status).toBe(201);
  slowRoomId = roomS.json.room.id;

  // Pertemanan Ani–Budi untuk DM.
  const req = await api<{ friend: { friendshipId: string } }>('POST', '/api/friends/request', ani.token, { email: 'budi@roomdel.test' });
  expect(req.status).toBe(201);
  friendshipId = req.json.friend.friendshipId;
  const acc = await api('POST', `/api/friends/${friendshipId}/accept`, budi.token, {});
  expect(acc.status).toBe(200);
  const dm = await api<{ room: { id: string } }>('POST', `/api/friends/${friendshipId}/dm`, ani.token, {});
  expect(dm.status).toBe(201);
  dmRoomId = dm.json.room.id;
});

afterAll(async () => {
  await built.app.close();
  rmSync(attDir, { recursive: true, force: true });
});

describe('hapus ruang biasa', () => {
  it('member biasa bukan pembuat ditolak 403; lintas workspace 404', async () => {
    const denied = await api('DELETE', `/api/rooms/${aniRoomId}`, citra.token);
    expect(denied.status).toBe(403);
    expect(await count('SELECT COUNT(*) AS n FROM rooms WHERE id = ?', aniRoomId)).toBe(1);

    // Citra kembali ke workspace sendiri → ruang Ani tidak terlihat.
    const me = await api<{ workspaces: { id: string }[] }>('GET', '/api/auth/me', citra.token);
    const ownWs = me.json.workspaces.find((w) => w.id !== ani.activeWorkspaceId)!;
    await api('POST', '/api/auth/switch-workspace', citra.token, { workspaceId: ownWs.id });
    expect((await api('DELETE', `/api/rooms/${aniRoomId}`, citra.token)).status).toBe(404);
    await api('POST', '/api/auth/switch-workspace', citra.token, { workspaceId: ani.activeWorkspaceId });
  });

  it('delete-info melaporkan jumlah + izin dengan jujur', async () => {
    await api('POST', `/api/rooms/${aniRoomId}/messages`, ani.token, { text: 'pesan satu' });
    await api('POST', `/api/rooms/${aniRoomId}/messages`, ani.token, { text: 'pesan dua' });
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(Buffer.from('isi lampiran uji'))], { type: 'text/plain' }), 'catatan.txt');
    const up = await fetch(`${base}/api/rooms/${aniRoomId}/attachments`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ani.token}` },
      body: form,
    });
    expect(up.status).toBe(201);

    const info = await api<{ canDelete: boolean; messageCount: number; attachmentCount: number }>('GET', `/api/rooms/${aniRoomId}/delete-info`, ani.token);
    expect(info.status).toBe(200);
    expect(info.json.canDelete).toBe(true);
    expect(info.json.messageCount).toBeGreaterThanOrEqual(2);
    expect(info.json.attachmentCount).toBe(1);

    const infoCitra = await api<{ canDelete: boolean }>('GET', `/api/rooms/${aniRoomId}/delete-info`, citra.token);
    expect(infoCitra.json.canDelete).toBe(false);
  });

  it('owner menghapus ruang: pesan, lampiran, dan berkas fisik ikut hilang', async () => {
    const att = (await built.db.get('SELECT storage_name AS "storageName", workspace_id AS "workspaceId" FROM attachments WHERE room_id = ?', [aniRoomId])) as { storageName: string; workspaceId: string };
    const filePath = join(attDir, att.workspaceId, att.storageName);
    expect(existsSync(filePath)).toBe(true);

    const del = await api<{ ok: boolean; deleted: { messages: number; attachments: number } }>('DELETE', `/api/rooms/${aniRoomId}`, ani.token);
    expect(del.status).toBe(200);
    expect(del.json.ok).toBe(true);
    expect(del.json.deleted.attachments).toBe(1);

    expect(await count('SELECT COUNT(*) AS n FROM rooms WHERE id = ?', aniRoomId)).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM messages WHERE room_id = ?', aniRoomId)).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM attachments WHERE room_id = ?', aniRoomId)).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM room_members WHERE room_id = ?', aniRoomId)).toBe(0);
    expect(existsSync(filePath)).toBe(false);
    expect((await api('GET', `/api/rooms/${aniRoomId}`, ani.token)).status).toBe(404);
  });

  it('pembuat ruang (member non-owner) bisa menghapus ruangnya sendiri', async () => {
    const del = await api('DELETE', `/api/rooms/${budiRoomId}`, budi.token);
    expect(del.status).toBe(200);
    expect(await count('SELECT COUNT(*) AS n FROM rooms WHERE id = ?', budiRoomId)).toBe(0);
  });

  it('run agent aktif dibatalkan bersih saat ruang dihapus', async () => {
    const sent = await api('POST', `/api/rooms/${slowRoomId}/messages`, ani.token, { text: '@lambat halo, kerjakan sesuatu' });
    expect(sent.status).toBe(201);
    // Beri waktu run mulai (mock tidur 1,5 dtk).
    await new Promise((r) => setTimeout(r, 300));
    const started = Date.now();
    const del = await api('DELETE', `/api/rooms/${slowRoomId}`, ani.token);
    expect(del.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(9000);
    expect(await count('SELECT COUNT(*) AS n FROM rooms WHERE id = ?', slowRoomId)).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM messages WHERE room_id = ?', slowRoomId)).toBe(0);
    // Engine tetap sehat sesudahnya.
    const rooms = await api<{ rooms: unknown[] }>('GET', '/api/rooms', ani.token);
    expect(rooms.status).toBe(200);
  });
});

describe('DM: hapus percakapan = sembunyikan untuk diri sendiri', () => {
  it('menyembunyikan dari daftar penyembunyi saja; pesan baru memunculkan lagi', async () => {
    await api('POST', `/api/rooms/${dmRoomId}/messages`, ani.token, { text: 'halo budi' });

    const hide = await api<{ ok: boolean; hidden: boolean }>('DELETE', `/api/rooms/${dmRoomId}`, ani.token);
    expect(hide.status).toBe(200);
    expect(hide.json.hidden).toBe(true);
    // Ruang DM tidak terhapus dari database.
    expect(await count('SELECT COUNT(*) AS n FROM rooms WHERE id = ?', dmRoomId)).toBe(1);

    const aniRooms = await api<{ rooms: { id: string }[] }>('GET', '/api/rooms', ani.token);
    expect(aniRooms.json.rooms.map((r) => r.id)).not.toContain(dmRoomId);
    const budiRooms = await api<{ rooms: { id: string }[] }>('GET', '/api/rooms', budi.token);
    expect(budiRooms.json.rooms.map((r) => r.id)).toContain(dmRoomId);

    // Pesan baru dari Budi memunculkan lagi bagi Ani.
    await api('POST', `/api/rooms/${dmRoomId}/messages`, budi.token, { text: 'halo juga' });
    const aniRooms2 = await api<{ rooms: { id: string }[] }>('GET', '/api/rooms', ani.token);
    expect(aniRooms2.json.rooms.map((r) => r.id)).toContain(dmRoomId);
  });

  it('pihak ketiga tidak bisa menyembunyikan DM orang lain', async () => {
    expect((await api('DELETE', `/api/rooms/${dmRoomId}`, citra.token)).status).toBe(404);
  });
});
