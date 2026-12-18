// Friends + DM (v0.22.0): siklus permintaan→terima→DM→pesan dua arah,
// decline + request ulang, block, unfriend, dan batas akses lintas pihak.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';

let built: BuiltApp;
let base: string;

interface AuthPayload {
  token?: string;
  user: { id: string; email: string; displayName: string };
  activeWorkspaceId: string;
  agentId: string;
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
  const json = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, json };
}

let ani: AuthPayload;
let budi: AuthPayload;
let citra: AuthPayload;
let friendshipId: string;
let dmRoomId: string;

async function register(name: string, email: string): Promise<AuthPayload> {
  const r = await api<AuthPayload>('POST', '/api/auth/register', undefined, {
    name,
    email,
    password: 'uji-password-1',
  });
  expect(r.status).toBe(201);
  return r.json;
}

beforeAll(async () => {
  built = await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass' });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
  ani = await register('Ani', 'ani@friends.test');
  budi = await register('Budi', 'budi@friends.test');
  citra = await register('Citra', 'citra@friends.test');
});

afterAll(async () => {
  await built.close();
});

describe('permintaan pertemanan', () => {
  it('user tidak ditemukan → 404 user_not_found', async () => {
    const r = await api('POST', '/api/friends/request', ani.token, { email: 'tidakada@friends.test' });
    expect(r.status).toBe(404);
    expect(r.json.error).toBe('user_not_found');
  });

  it('diri sendiri → 400', async () => {
    const r = await api('POST', '/api/friends/request', ani.token, { email: ' ANI@friends.test ' });
    expect(r.status).toBe(400);
    expect(r.json.error).toBe('self_request');
  });

  it('tanpa sesi → 401', async () => {
    const r = await api('GET', '/api/friends');
    expect(r.status).toBe(401);
  });

  it('request berhasil: muncul outgoing di peminta, incoming di penerima, tanpa email lawan', async () => {
    const r = await api<{ friend: { friendshipId: string; userId: string; name: string } }>(
      'POST', '/api/friends/request', ani.token, { email: 'Budi@Friends.Test' },
    );
    expect(r.status).toBe(201);
    friendshipId = r.json.friend.friendshipId;
    expect(r.json.friend.userId).toBe(budi.user.id);
    expect(r.json.friend.name).toBe('Budi');
    expect(JSON.stringify(r.json)).not.toContain('budi@friends.test');

    const listA = await api<{ outgoing: unknown[]; incoming: unknown[]; friends: unknown[] }>('GET', '/api/friends', ani.token);
    expect(listA.json.outgoing).toHaveLength(1);
    expect(listA.json.friends).toHaveLength(0);
    const listB = await api<{ incoming: Array<{ friendshipId: string; name: string; presence: string; lastActiveAt: string | null }> }>('GET', '/api/friends', budi.token);
    expect(listB.json.incoming).toHaveLength(1);
    expect(listB.json.incoming[0].name).toBe('Ani');
    // Presence jujur: tidak ada koneksi WS di test ini → offline,
    // lastActiveAt dari sesi register.
    expect(listB.json.incoming[0].presence).toBe('offline');
    expect(listB.json.incoming[0].lastActiveAt).toBeTruthy();
    expect(JSON.stringify(listB.json)).not.toContain('ani@friends.test');
  });

  it('duplikat dua arah → 409', async () => {
    const dup = await api('POST', '/api/friends/request', ani.token, { email: 'budi@friends.test' });
    expect(dup.status).toBe(409);
    const reverse = await api('POST', '/api/friends/request', budi.token, { email: 'ani@friends.test' });
    expect(reverse.status).toBe(409);
  });

  it('lintas pihak → 404 untuk accept/block/delete/dm', async () => {
    for (const [method, path] of [
      ['POST', `/api/friends/${friendshipId}/accept`],
      ['POST', `/api/friends/${friendshipId}/block`],
      ['DELETE', `/api/friends/${friendshipId}`],
      ['POST', `/api/friends/${friendshipId}/dm`],
    ] as const) {
      const r = await api(method, path, citra.token, method === 'POST' ? {} : undefined);
      expect(r.status, `${method} ${path}`).toBe(404);
    }
  });

  it('peminta tidak bisa menerima permintaannya sendiri → 409', async () => {
    const r = await api('POST', `/api/friends/${friendshipId}/accept`, ani.token, {});
    expect(r.status).toBe(409);
  });

  it('decline lalu request ulang diizinkan (arah berbalik)', async () => {
    const dec = await api('POST', `/api/friends/${friendshipId}/decline`, budi.token, {});
    expect(dec.status).toBe(200);
    const listA = await api<{ outgoing: unknown[] }>('GET', '/api/friends', ani.token);
    expect(listA.json.outgoing).toHaveLength(0);

    const again = await api<{ friend: { friendshipId: string } }>('POST', '/api/friends/request', budi.token, { email: 'ani@friends.test' });
    expect(again.status).toBe(201);
    expect(again.json.friend.friendshipId).toBe(friendshipId);
    const listA2 = await api<{ incoming: unknown[] }>('GET', '/api/friends', ani.token);
    expect(listA2.json.incoming).toHaveLength(1);
  });

  it('accept → berteman; request lagi → 409 already_friends', async () => {
    const acc = await api('POST', `/api/friends/${friendshipId}/accept`, ani.token, {});
    expect(acc.status).toBe(200);
    const listB = await api<{ friends: unknown[] }>('GET', '/api/friends', budi.token);
    expect(listB.json.friends).toHaveLength(1);
    const dup = await api('POST', '/api/friends/request', ani.token, { email: 'budi@friends.test' });
    expect(dup.status).toBe(409);
    expect(dup.json.error).toBe('already_friends');
  });
});

describe('DM', () => {
  it('POST dm dua kali = ruang yang sama (unik per pasangan), kind dm + dmPeer', async () => {
    const first = await api<{ room: { id: string; kind: string; dmPeer: { userId: string; name: string }; dmCanSend: boolean; workspaceId: string } }>(
      'POST', `/api/friends/${friendshipId}/dm`, ani.token, {},
    );
    expect(first.status).toBe(201);
    dmRoomId = first.json.room.id;
    expect(first.json.room.kind).toBe('dm');
    expect(first.json.room.dmPeer).toEqual({ userId: budi.user.id, name: 'Budi' });
    expect(first.json.room.dmCanSend).toBe(true);
    expect(first.json.room.workspaceId).toBe('');

    const second = await api<{ room: { id: string; dmPeer: { name: string } } }>(
      'POST', `/api/friends/${friendshipId}/dm`, budi.token, {},
    );
    expect(second.json.room.id).toBe(dmRoomId);
    expect(second.json.room.dmPeer.name).toBe('Ani');
  });

  it('DM tampil di daftar ruang kedua user lintas workspace; pihak ketiga tidak melihatnya', async () => {
    const roomsA = await api<{ rooms: Array<{ id: string; kind: string }> }>('GET', '/api/rooms', ani.token);
    expect(roomsA.json.rooms.some((r) => r.id === dmRoomId && r.kind === 'dm')).toBe(true);
    const roomsB = await api<{ rooms: Array<{ id: string }> }>('GET', '/api/rooms', budi.token);
    expect(roomsB.json.rooms.some((r) => r.id === dmRoomId)).toBe(true);
    const roomsC = await api<{ rooms: Array<{ id: string }> }>('GET', '/api/rooms', citra.token);
    expect(roomsC.json.rooms.some((r) => r.id === dmRoomId)).toBe(false);
    const getC = await api('GET', `/api/rooms/${dmRoomId}`, citra.token);
    expect(getC.status).toBe(404);
    const msgsC = await api('GET', `/api/rooms/${dmRoomId}/messages`, citra.token);
    expect(msgsC.status).toBe(404);
  });

  it('pesan dua arah mengalir; tidak ada balasan agent di DM', async () => {
    // Agen mock di workspace Ani: bila routing DM bocor, agen ini akan
    // membalas pesan Ani. Ia bukan peserta DM.
    const agent = await api<{ agent: { id: string } }>('POST', '/api/agents', ani.token, {
      handle: 'agen-uji-dm', displayName: 'Agen Uji DM', brainType: 'mock',
    });
    expect(agent.status).toBe(201);

    const sendA = await api('POST', `/api/rooms/${dmRoomId}/messages`, ani.token, { text: 'Halo Budi, ini Ani' });
    expect(sendA.status).toBe(201);
    const listB = await api<{ messages: Array<{ senderId: string; parts: Array<{ type: string; text?: string }> }> }>(
      'GET', `/api/rooms/${dmRoomId}/messages`, budi.token,
    );
    expect(listB.json.messages).toHaveLength(1);
    expect(listB.json.messages[0].parts[0].text).toBe('Halo Budi, ini Ani');

    const sendB = await api('POST', `/api/rooms/${dmRoomId}/messages`, budi.token, { text: 'Halo Ani, diterima' });
    expect(sendB.status).toBe(201);

    // Beri waktu routing (bila bocor) untuk membalas, lalu pastikan
    // hanya dua pesan manusia yang ada.
    await new Promise((r) => setTimeout(r, 600));
    const listA = await api<{ messages: Array<{ senderId: string }> }>('GET', `/api/rooms/${dmRoomId}/messages`, ani.token);
    expect(listA.json.messages).toHaveLength(2);
    expect(listA.json.messages.every((m) => m.senderId === ani.agentId || m.senderId === budi.agentId)).toBe(true);
  });

  it('agen tidak bisa ditambahkan ke DM (jalur member workspace → 404)', async () => {
    const agents = await api<{ agents: Array<{ id: string; kind: string }> }>('GET', '/api/agents', ani.token);
    const mock = agents.json.agents.find((a) => a.kind !== 'human')!;
    const add = await api('POST', `/api/rooms/${dmRoomId}/members`, ani.token, { agentId: mock.id, role: 'member', autoReply: true });
    expect(add.status).toBe(404);
  });
});

describe('unfriend & block', () => {
  it('unfriend: kirim 403, baca riwayat tetap boleh, DM tidak bisa dibuka lagi', async () => {
    const del = await api('DELETE', `/api/friends/${friendshipId}`, budi.token);
    expect(del.status).toBe(200);

    const send = await api('POST', `/api/rooms/${dmRoomId}/messages`, ani.token, { text: 'masih bisa?' });
    expect(send.status).toBe(403);
    const read = await api<{ messages: unknown[] }>('GET', `/api/rooms/${dmRoomId}/messages`, ani.token);
    expect(read.status).toBe(200);
    expect(read.json.messages).toHaveLength(2);

    const rooms = await api<{ rooms: Array<{ id: string; dmCanSend?: boolean }> }>('GET', '/api/rooms', ani.token);
    expect(rooms.json.rooms.find((r) => r.id === dmRoomId)?.dmCanSend).toBe(false);

    const dm = await api('POST', `/api/friends/${friendshipId}/dm`, ani.token, {});
    expect(dm.status).toBe(404); // baris friendship sudah terhapus
  });

  it('block: request dari terblokir → 403 generik; pemblokir melihat 409 jelas; kirim DM 403 baca tetap', async () => {
    // Berteman lagi dulu agar ada baris untuk diblokir.
    const req = await api<{ friend: { friendshipId: string } }>('POST', '/api/friends/request', ani.token, { email: 'budi@friends.test' });
    friendshipId = req.json.friend.friendshipId;
    await api('POST', `/api/friends/${friendshipId}/accept`, budi.token, {});
    const dm = await api<{ room: { id: string } }>('POST', `/api/friends/${friendshipId}/dm`, ani.token, {});
    expect(dm.json.room.id).toBe(dmRoomId); // ruang lama dipakai lagi

    const block = await api('POST', `/api/friends/${friendshipId}/block`, budi.token, {});
    expect(block.status).toBe(200);

    const send = await api('POST', `/api/rooms/${dmRoomId}/messages`, ani.token, { text: 'halo?' });
    expect(send.status).toBe(403);
    const read = await api('GET', `/api/rooms/${dmRoomId}/messages`, ani.token);
    expect(read.status).toBe(200);

    // Ani tidak melihat Budi di daftarnya dan tidak bisa menghapus blokir.
    const listA = await api<{ friends: unknown[]; incoming: unknown[]; outgoing: unknown[] }>('GET', '/api/friends', ani.token);
    expect(listA.json.friends).toHaveLength(0);
    const delByBlocked = await api('DELETE', `/api/friends/${friendshipId}`, ani.token);
    expect(delByBlocked.status).toBe(404);

    // Request baru dari Ani (terblokir): 403 generik tanpa menyebut blokir.
    const reqBlocked = await api('POST', '/api/friends/request', ani.token, { email: 'budi@friends.test' });
    expect(reqBlocked.status).toBe(403);
    expect(reqBlocked.json.error).toBe('not_allowed');
    expect(JSON.stringify(reqBlocked.json).toLowerCase()).not.toContain('blokir');

    // Budi (pemblokir) request ke Ani: 409 jelas bahwa ia memblokir.
    const reqBlocker = await api('POST', '/api/friends/request', budi.token, { email: 'ani@friends.test' });
    expect(reqBlocker.status).toBe(409);
    expect(reqBlocker.json.error).toBe('blocked_by_you');

    // Hanya blocker yang bisa menghapus blokirnya.
    const unblock = await api('DELETE', `/api/friends/${friendshipId}`, budi.token);
    expect(unblock.status).toBe(200);
    const reqAfter = await api('POST', '/api/friends/request', ani.token, { email: 'budi@friends.test' });
    expect(reqAfter.status).toBe(201);
  });

  it('batalkan permintaan keluar via DELETE', async () => {
    const listA = await api<{ outgoing: Array<{ friendshipId: string }> }>('GET', '/api/friends', ani.token);
    expect(listA.json.outgoing).toHaveLength(1);
    const id = listA.json.outgoing[0].friendshipId;
    const cancel = await api('DELETE', `/api/friends/${id}`, ani.token);
    expect(cancel.status).toBe(200);
    const listB = await api<{ incoming: unknown[] }>('GET', '/api/friends', budi.token);
    expect(listB.json.incoming).toHaveLength(0);
  });
});
