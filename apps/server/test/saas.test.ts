import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import type { ClientEvent } from '@astamesh/core';
import { buildApp, type BuiltApp } from '../src/app.js';
import { requestApproval } from '../src/approvals.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

let built: BuiltApp;
let base: string;

interface AuthPayload {
  token?: string;
  user: { id: string; email: string; displayName: string };
  workspaces: { id: string; name: string; role: string }[];
  activeWorkspaceId: string;
  agentId: string;
  role: string;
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
let aniRoomId: string;
let aniAgentId: string;
let aniTaskId: string;
let aniMemoryId: string;
let aniKnowledgeId: string;
let aniApprovalId: string;

beforeAll(async () => {
  built = (await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass' }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;

  const regA = await api<AuthPayload>('POST', '/api/auth/register', undefined, {
    name: 'Ani',
    email: 'ani@example.com',
    password: 'rahasia-ani-1',
  });
  expect(regA.status).toBe(201);
  ani = regA.json;

  const regB = await api<AuthPayload>('POST', '/api/auth/register', undefined, {
    name: 'Budi',
    email: 'budi@example.com',
    password: 'rahasia-budi-1',
  });
  expect(regB.status).toBe(201);
  budi = regB.json;

  // Ani creates private content in her workspace.
  const room = await api<{ room: { id: string } }>('POST', '/api/rooms', ani.token, {
    name: 'Ruang Rahasia Ani',
  });
  aniRoomId = room.json.room.id;

  const agent = await api<{ agent: { id: string } }>('POST', '/api/agents', ani.token, {
    handle: 'agen-ani',
    displayName: 'Agen Ani',
    brainType: 'mock',
  });
  aniAgentId = agent.json.agent.id;

  const task = await api<{ task: { id: string } }>('POST', '/api/tasks', ani.token, {
    roomId: aniRoomId,
    title: 'Tugas rahasia Ani',
  });
  aniTaskId = task.json.task.id;

  const mem = await api<{ item: { id: string } }>('POST', '/api/memory', ani.token, {
    scope: '/global',
    text: 'Rahasia Ani: kode brankas 42',
    keywords: ['rahasia-ani'],
  });
  aniMemoryId = mem.json.item.id;

  const kn = await api<{ knowledge: { id: string } }>('POST', '/api/knowledge', ani.token, {
    title: 'Pengetahuan Ani',
    body: 'Isi rahasia Ani',
  });
  aniKnowledgeId = kn.json.knowledge.id;

  const approval = (await requestApproval(built.db, {
      workspaceId: ani.activeWorkspaceId,
      roomId: aniRoomId,
      requestedBy: aniAgentId,
      action: { type: 'memory.write', summary: 'uji isolasi approval', params: { text: 'x' } },
    }));
  aniApprovalId = approval.id;
});

afterAll(async () => {
  await built.close();
});

describe('auth email', () => {
  it('register membuat workspace pribadi bersih + Ruang Kerja + sambutan', async () => {
    expect(ani.user.email).toBe('ani@example.com');
    expect(ani.workspaces).toHaveLength(1);
    expect(ani.workspaces[0].name).toBe('Workspace Ani');
    expect(ani.workspaces[0].role).toBe('owner');
    expect(ani.agentId).toBeTruthy();

    const rooms = await api<{ rooms: { id: string; name: string }[] }>('GET', '/api/rooms', ani.token);
    // Ruang Kerja hasil seed + "Ruang Rahasia Ani" dari beforeAll.
    expect(rooms.json.rooms.map((r) => r.name)).toEqual(expect.arrayContaining(['Ruang Kerja', 'Ruang Rahasia Ani']));

    const agents = await api<{ agents: { handle: string; kind: string }[] }>('GET', '/api/agents', ani.token);
    // Hanya human Ani + agen-ani dari beforeAll — tanpa trio demo.
    expect(agents.json.agents.map((a) => a.handle).sort()).toEqual(['agen-ani', 'ani']);
    expect(agents.json.agents.find((a) => a.handle === 'ani')?.kind).toBe('human');

    const kerja = rooms.json.rooms.find((r) => r.name === 'Ruang Kerja')!;
    const msgs = await api<{ messages: { kind: string; parts: { type: string; text?: string }[] }[] }>(
      'GET',
      `/api/rooms/${kerja.id}/messages`,
      ani.token,
    );
    expect(msgs.json.messages).toHaveLength(1);
    expect(msgs.json.messages[0].kind).toBe('system');
    expect(msgs.json.messages[0].parts[0].text).toContain('tambahkan agent pertamamu');
  });

  it('me, login, logout, dan validasi', async () => {
    const me = await api<AuthPayload>('GET', '/api/auth/me', ani.token);
    expect(me.status).toBe(200);
    expect(me.json.user.email).toBe('ani@example.com');
    expect(me.json.activeWorkspaceId).toBe(ani.activeWorkspaceId);

    const dup = await api<{ error: string }>('POST', '/api/auth/register', undefined, {
      name: 'Ani Lagi',
      email: 'ANI@example.com',
      password: 'rahasia-lain-1',
    });
    expect(dup.status).toBe(409);
    expect(dup.json.error).toContain('sudah terdaftar');

    const short = await api('POST', '/api/auth/register', undefined, {
      name: 'Citra',
      email: 'citra@example.com',
      password: 'pendek',
    });
    expect(short.status).toBe(400);

    const wrong = await api<{ error: string }>('POST', '/api/auth/login', undefined, {
      email: 'ani@example.com',
      password: 'salah-password',
    });
    expect(wrong.status).toBe(401);
    expect(wrong.json.error).toBe('Email atau kata sandi salah.');

    const login = await api<AuthPayload>('POST', '/api/auth/login', undefined, {
      email: 'ani@example.com',
      password: 'rahasia-ani-1',
    });
    expect(login.status).toBe(200);
    expect(login.json.token).toBeTruthy();

    expect((await api('POST', '/api/auth/logout', login.json.token)).status).toBe(200);
    expect((await api('GET', '/api/auth/me', login.json.token)).status).toBe(401);
  });

  it('passphrase lama tetap login sebagai owner ASTA', async () => {
    const legacy = await api<AuthPayload>('POST', '/api/auth/login', undefined, { passphrase: 'uji-pass' });
    expect(legacy.status).toBe(200);
    expect(legacy.json.user.email).toBe('dimasamirul1899@gmail.com');
    expect(legacy.json.workspaces.map((w) => w.name)).toContain('ASTA');
    expect(legacy.json.agentId).toBe('user');

    const emailLogin = await api<AuthPayload>('POST', '/api/auth/login', undefined, {
      email: 'dimasamirul1899@gmail.com',
      password: 'uji-pass',
    });
    expect(emailLogin.status).toBe(200);
    expect(emailLogin.json.agentId).toBe('user');
  });

  it('rate limit: 10 kegagalan login → 429', async () => {
    for (let i = 0; i < 10; i++) {
      const res = await api('POST', '/api/auth/login', undefined, {
        email: 'budi@example.com',
        password: 'salah-terus',
      });
      expect(res.status).toBe(401);
    }
    const blocked = await api('POST', '/api/auth/login', undefined, {
      email: 'budi@example.com',
      password: 'rahasia-budi-1',
    });
    expect(blocked.status).toBe(429);
  });
});

describe('isolasi antar-workspace', async () => {
  it('user B tidak melihat dan tidak bisa mengakses data user A (404)', async () => {
    const rooms = await api<{ rooms: { id: string }[] }>('GET', '/api/rooms', budi.token);
    expect(rooms.json.rooms.map((r) => r.id)).not.toContain(aniRoomId);
    expect((await api('GET', `/api/rooms/${aniRoomId}`, budi.token)).status).toBe(404);
    expect((await api('GET', `/api/rooms/${aniRoomId}/messages`, budi.token)).status).toBe(404);
    expect(
      (await api('POST', `/api/rooms/${aniRoomId}/messages`, budi.token, { text: 'halo' })).status,
    ).toBe(404);
    expect((await api('POST', `/api/rooms/${aniRoomId}/stop`, budi.token)).status).toBe(404);
    expect(
      (await api('POST', `/api/rooms/${aniRoomId}/members`, budi.token, { agentId: budi.agentId })).status,
    ).toBe(404);

    const agents = await api<{ agents: { id: string }[] }>('GET', '/api/agents', budi.token);
    expect(agents.json.agents.map((a) => a.id)).not.toContain(aniAgentId);
    expect((await api('GET', `/api/agents/${aniAgentId}`, budi.token)).status).toBe(404);
    expect((await api('GET', `/api/agents/${aniAgentId}/card`, budi.token)).status).toBe(404);
    expect(
      (await api('PATCH', `/api/agents/${aniAgentId}`, budi.token, { displayName: 'Dibajak' })).status,
    ).toBe(404);
    expect((await api('DELETE', `/api/agents/${aniAgentId}`, budi.token)).status).toBe(404);
    expect((await api('POST', `/api/agents/${aniAgentId}/token`, budi.token)).status).toBe(404);
    expect((await api('POST', `/api/agents/${aniAgentId}/test`, budi.token)).status).toBe(404);

    const tasks = await api<{ tasks: { id: string }[] }>('GET', '/api/tasks', budi.token);
    expect(tasks.json.tasks.map((t) => t.id)).not.toContain(aniTaskId);
    expect((await api('GET', `/api/tasks/${aniTaskId}`, budi.token)).status).toBe(404);
    expect((await api('POST', `/api/tasks/${aniTaskId}/start`, budi.token)).status).toBe(404);
    expect(
      (await api('POST', '/api/tasks', budi.token, { roomId: aniRoomId, title: 'Suntik' })).status,
    ).toBe(404);

    const search = await api<{ results: { id: string }[] }>(
      'GET',
      '/api/memory/search?q=rahasia-ani',
      budi.token,
    );
    expect(search.json.results.map((r) => r.id)).not.toContain(aniMemoryId);
    const memList = await api<{ items: { id: string }[] }>('GET', '/api/memory', budi.token);
    expect(memList.json.items.map((i) => i.id)).not.toContain(aniMemoryId);
    expect(
      (await api('POST', '/api/memory', budi.token, { scope: `/room/${aniRoomId}`, text: 'suntik' })).status,
    ).toBe(404);

    const knowledge = await api<{ knowledge: { id: string }[] }>('GET', '/api/knowledge', budi.token);
    expect(knowledge.json.knowledge.map((k) => k.id)).not.toContain(aniKnowledgeId);
    expect(
      (await api('POST', `/api/knowledge/${aniKnowledgeId}/review`, budi.token, { decision: 'approve' }))
        .status,
    ).toBe(404);

    const approvals = await api<{ approvals: { id: string }[] }>('GET', '/api/approvals', budi.token);
    expect(approvals.json.approvals.map((a) => a.id)).not.toContain(aniApprovalId);
    expect(
      (await api('POST', `/api/approvals/${aniApprovalId}/decide`, budi.token, { decision: 'approve' }))
        .status,
    ).toBe(404);

    expect(
      (
        await api('POST', '/api/handoffs', budi.token, {
          roomId: aniRoomId,
          fromAgent: budi.agentId,
          toAgent: aniAgentId,
          intent: 'ask',
          text: 'halo',
        })
      ).status,
    ).toBe(404);

    const usage = await api<{ usage: { agentId: string }[] }>('GET', '/api/usage/summary', budi.token);
    expect(usage.json.usage.map((u) => u.agentId)).not.toContain(aniAgentId);
  });

  it('handle yang sama boleh dipakai di workspace lain', async () => {
    const res = await api<{ agent: { handle: string; workspaceId: string } }>(
      'POST',
      '/api/agents',
      budi.token,
      { handle: 'agen-ani', displayName: 'Agen Ani versi Budi', brainType: 'mock' },
    );
    expect(res.status).toBe(201);
    expect(res.json.agent.workspaceId).toBe(budi.activeWorkspaceId);
  });

  it('WS: subscribe room workspace lain ditolak dan event tidak bocor', async () => {
    const events: ClientEvent[] = [];
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?token=${budi.token}`);
    ws.on('message', (data) => events.push(JSON.parse(String(data)) as ClientEvent));
    await new Promise<void>((resolve, reject) => {
      ws.on('open', resolve);
      ws.on('error', reject);
    });
    (await ws.send(JSON.stringify({ type: 'room.subscribe', roomId: aniRoomId })));
    // Poll (bukan tidur tetap): penanganan subscribe menyentuh DB dan
    // bisa lambat di PG lewat tunnel.
    await expect
      .poll(() => events.some((e) => e.type === 'error' && e.roomId === aniRoomId), { timeout: 15000 })
      .toBe(true);
    await expect.poll(() => events.some((e) => e.type === 'presence'), { timeout: 15000 }).toBe(true);

    const presence = events.find((e) => e.type === 'presence') as
      | Extract<ClientEvent, { type: 'presence' }>
      | undefined;
    expect(presence?.agents.map((a) => a.agentId)).not.toContain(aniAgentId);

    await api('POST', `/api/rooms/${aniRoomId}/messages`, ani.token, { text: 'pesan rahasia ani' });
    await built.hub.whenIdle(aniRoomId);
    await new Promise((r) => setTimeout(r, 1000));
    (await ws.close());
    expect(events.some((e) => e.type === 'message.created')).toBe(false);
  });
});

describe('invite & switch workspace', () => {
  it('owner mengundang member; member bisa akses setelah switch', async () => {
    const unknown = await api<{ error: string }>(
      'POST',
      `/api/workspaces/${ani.activeWorkspaceId}/members`,
      ani.token,
      { email: 'belum@example.com' },
    );
    expect(unknown.status).toBe(404);
    expect(unknown.json.error).toContain('belum terdaftar');

    const invited = await api<{ member: { userId: string; handle: string; role: string } }>(
      'POST',
      `/api/workspaces/${ani.activeWorkspaceId}/members`,
      ani.token,
      { email: 'budi@example.com' },
    );
    expect(invited.status).toBe(201);
    expect(invited.json.member.role).toBe('member');
    expect(invited.json.member.handle).toBe('budi');

    const again = await api(
      'POST',
      `/api/workspaces/${ani.activeWorkspaceId}/members`,
      ani.token,
      { email: 'budi@example.com' },
    );
    expect(again.status).toBe(409);

    // Budi masih di workspace sendiri: room Ani tetap 404.
    expect((await api('GET', `/api/rooms/${aniRoomId}`, budi.token)).status).toBe(404);

    const me = await api<AuthPayload>('GET', '/api/auth/me', budi.token);
    expect(me.json.workspaces.map((w) => w.id)).toContain(ani.activeWorkspaceId);

    const switched = await api<AuthPayload>('POST', '/api/auth/switch-workspace', budi.token, {
      workspaceId: ani.activeWorkspaceId,
    });
    expect(switched.status).toBe(200);
    expect(switched.json.role).toBe('member');
    expect(switched.json.agentId).not.toBe(budi.agentId);

    const rooms = await api<{ rooms: { id: string }[] }>('GET', '/api/rooms', budi.token);
    expect(rooms.json.rooms.map((r) => r.id)).toContain(aniRoomId);

    // Member workspace langsung peserta ruang bersama: bisa chat tanpa
    // ditambah manual (undang member menggabungkannya ke ruang bersama).
    expect(
      (await api('POST', `/api/rooms/${aniRoomId}/messages`, budi.token, { text: 'halo ani' })).status,
    ).toBe(201);
    const roomDetail = await api<{ members: Array<{ agentId: string }> }>('GET', `/api/rooms/${aniRoomId}`, ani.token);
    expect(roomDetail.json.members.map((m) => m.agentId)).toContain(switched.json.agentId);
    const add = await api('POST', `/api/rooms/${aniRoomId}/members`, ani.token, {
      agentId: switched.json.agentId,
    });
    expect(add.status).toBe(201);

    // Member tidak bisa aksi owner.
    expect(
      (await api('POST', '/api/agents', budi.token, { handle: 'agen-budi', displayName: 'X' })).status,
    ).toBe(403);
    expect(
      (await api('POST', `/api/approvals/${aniApprovalId}/decide`, budi.token, { decision: 'reject' }))
        .status,
    ).toBe(403);
    expect(
      (
        await api('POST', `/api/workspaces/${ani.activeWorkspaceId}/members`, budi.token, {
          email: 'ani@example.com',
        })
      ).status,
    ).toBe(403);

    // Switch ke workspace yang bukan miliknya → 404.
    expect(
      (await api('POST', '/api/auth/switch-workspace', budi.token, { workspaceId: 'tidak-ada' })).status,
    ).toBe(404);

    // Kembali ke workspace sendiri → isolasi berlaku lagi.
    const back = await api<AuthPayload>('POST', '/api/auth/switch-workspace', budi.token, {
      workspaceId: budi.activeWorkspaceId,
    });
    expect(back.status).toBe(200);
    expect((await api('GET', `/api/rooms/${aniRoomId}`, budi.token)).status).toBe(404);
  });

  it('buat workspace baru + seed + rename; non-member 404', async () => {
    const created = await api<AuthPayload & { workspace: { id: string; name: string } }>(
      'POST',
      '/api/workspaces',
      ani.token,
      { name: 'Proyek Dua' },
    );
    expect(created.status).toBe(201);
    expect(created.json.workspace.name).toBe('Proyek Dua');
    expect(created.json.activeWorkspaceId).toBe(created.json.workspace.id);

    const rooms = await api<{ rooms: { name: string }[] }>('GET', '/api/rooms', ani.token);
    expect(rooms.json.rooms.map((r) => r.name)).toEqual(['Ruang Kerja']);

    const renamed = await api<{ workspace: { name: string } }>(
      'PATCH',
      `/api/workspaces/${created.json.workspace.id}`,
      ani.token,
      { name: 'Proyek Dua Baru' },
    );
    expect(renamed.json.workspace.name).toBe('Proyek Dua Baru');

    const members = await api<{ members: { email: string; role: string }[] }>(
      'GET',
      `/api/workspaces/${created.json.workspace.id}/members`,
      ani.token,
    );
    expect(members.json.members).toHaveLength(1);
    expect(members.json.members[0].role).toBe('owner');

    expect(
      (await api('GET', `/api/workspaces/${created.json.workspace.id}/members`, budi.token)).status,
    ).toBe(404);

    // Kembali ke workspace pertama Ani.
    const back = await api('POST', '/api/auth/switch-workspace', ani.token, {
      workspaceId: ani.activeWorkspaceId,
    });
    expect(back.status).toBe(200);
  });

  it('ganti password mencabut sesi lain; profil ter-update', async () => {
    const t1 = (
      await api<AuthPayload>('POST', '/api/auth/login', undefined, {
        email: 'ani@example.com',
        password: 'rahasia-ani-1',
      })
    ).json.token!;
    const t2 = (
      await api<AuthPayload>('POST', '/api/auth/login', undefined, {
        email: 'ani@example.com',
        password: 'rahasia-ani-1',
      })
    ).json.token!;

    expect(
      (
        await api('POST', '/api/auth/change-password', t2, {
          currentPassword: 'salah',
          newPassword: 'rahasia-ani-2',
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await api('POST', '/api/auth/change-password', t2, {
          currentPassword: 'rahasia-ani-1',
          newPassword: 'rahasia-ani-2',
        })
      ).status,
    ).toBe(200);
    expect((await api('GET', '/api/auth/me', t1)).status).toBe(401);
    expect((await api('GET', '/api/auth/me', t2)).status).toBe(200);

    const profile = await api<AuthPayload>('PATCH', '/api/auth/me', t2, { displayName: 'Ani Baru' });
    expect(profile.json.user.displayName).toBe('Ani Baru');
    const agents = await api<{ agents: { handle: string; displayName: string }[] }>(
      'GET',
      '/api/agents',
      t2,
    );
    expect(agents.json.agents.find((a) => a.handle === 'ani')?.displayName).toBe('Ani Baru');
  });
});

describe('migrasi DB lama single-user', async () => {
  it.skipIf(process.env.ASTAMESH_PG_TEST === '1')('boot dengan DB lama menghasilkan workspace ASTA berisi data lama', async () => {
    const dir = mkdtempSync((await join(tmpdir(), 'astamesh-legacy-')));
    const dbPath = (await join(dir, 'legacy.db'));
    try {
      const legacy = new DatabaseSync(dbPath);
      legacy.exec(`
        CREATE TABLE agents (
          id TEXT PRIMARY KEY, handle TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL,
          avatar_hue INTEGER NOT NULL DEFAULT 200, kind TEXT NOT NULL, brain_type TEXT NOT NULL,
          brain_config TEXT NOT NULL DEFAULT '{}', card TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL DEFAULT 'online', permission_level INTEGER NOT NULL DEFAULT 3,
          created_at TEXT NOT NULL
        );
        CREATE TABLE rooms (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, topic TEXT NOT NULL DEFAULT '',
          mode TEXT NOT NULL DEFAULT 'open', group_mode TEXT NOT NULL DEFAULT 'relay',
          created_by TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE TABLE room_members (
          room_id TEXT NOT NULL, agent_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member',
          auto_reply INTEGER NOT NULL DEFAULT 1, joined_at TEXT NOT NULL,
          seen_seq INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (room_id, agent_id)
        );
        CREATE TABLE messages (
          id TEXT PRIMARY KEY, room_id TEXT NOT NULL, seq INTEGER NOT NULL, sender_id TEXT NOT NULL,
          kind TEXT NOT NULL, parts TEXT NOT NULL, reply_to TEXT, task_id TEXT,
          hop INTEGER NOT NULL DEFAULT 0, stretch_id TEXT, audience TEXT, causation_id TEXT,
          meta TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
        );
        CREATE TABLE context_items (
          id TEXT PRIMARY KEY, scope TEXT NOT NULL, kind TEXT NOT NULL, subject TEXT, predicate TEXT,
          object TEXT, text TEXT NOT NULL, evidence_rank TEXT NOT NULL DEFAULT 'agent',
          importance INTEGER NOT NULL DEFAULT 5, keywords TEXT NOT NULL DEFAULT '[]',
          source_message_id TEXT, supersedes_id TEXT, superseded_by_id TEXT, feedback TEXT,
          created_at TEXT NOT NULL, last_accessed_at TEXT
        );
        CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      `);
      const now = new Date().toISOString();
      const card = JSON.stringify({
        name: 'Owner', handle: 'owner', version: '1.0.0', brainType: 'mock',
        skills: [], tags: [], capabilities: { streaming: true, tools: true, handoff: true, memory: true },
        security: { schemes: ['bearer'] },
      });
      (await legacy
                .prepare(
                  `INSERT INTO agents (id, handle, display_name, avatar_hue, kind, brain_type, brain_config, card, status, permission_level, created_at)
           VALUES ('user', 'owner', 'Owner', 210, 'human', 'mock', '{}', ?, 'online', 5, ?)`,
                )
                .run(card, now));
      (await legacy
                .prepare(
                  `INSERT INTO agents (id, handle, display_name, avatar_hue, kind, brain_type, brain_config, card, status, permission_level, created_at)
           VALUES ('planner-lama', 'planner', 'Planner Lama', 210, 'api', 'mock', '{}', ?, 'online', 3, ?)`,
                )
                .run(card, now));
      (await legacy
                .prepare(
                  `INSERT INTO rooms (id, name, topic, mode, group_mode, created_by, created_at)
           VALUES ('room-lama', 'Ruang Lama', '', 'open', 'relay', 'user', ?)`,
                )
                .run(now));
      (await legacy
                .prepare(
                  `INSERT INTO room_members (room_id, agent_id, role, auto_reply, joined_at, seen_seq)
           VALUES ('room-lama', 'user', 'lead', 0, ?, 0), ('room-lama', 'planner-lama', 'member', 1, ?, 0)`,
                )
                .run(now, now));
      (await legacy
                .prepare(
                  `INSERT INTO messages (id, room_id, seq, sender_id, kind, parts, meta, created_at)
           VALUES ('msg-lama', 'room-lama', 1, 'user', 'chat', ?, '{}', ?)`,
                )
                .run(JSON.stringify([{ type: 'text', text: 'pesan lama' }]), now));
      (await legacy
                .prepare(
                  `INSERT INTO context_items (id, scope, kind, text, evidence_rank, importance, keywords, created_at)
           VALUES ('mem-lama', '/global', 'observation', 'memori lama dari era single-user', 'human', 5, '["lama"]', ?)`,
                )
                .run(now));
      (await legacy.close());

      const migrated = (await buildApp({ dbPath, passphrase: 'uji-pass' }));
      await migrated.app.listen({ port: 0, host: '127.0.0.1' });
      const addr = migrated.app.server.address() as { port: number };
      const mbase = `http://127.0.0.1:${addr.port}`;
      const mapi = async <T = Record<string, unknown>>(method: string, path: string, token?: string, body?: unknown) => {
        const res = await fetch(`${mbase}${path}`, {
          method,
          headers: {
            'content-type': 'application/json',
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: res.status, json: (await res.json().catch(() => ({}))) as T };
      };

      const login = await mapi<AuthPayload>('POST', '/api/auth/login', undefined, { passphrase: 'uji-pass' });
      expect(login.status).toBe(200);
      expect(login.json.workspaces.map((w) => w.name)).toContain('ASTA');
      expect(login.json.agentId).toBe('user');

      const rooms = await mapi<{ rooms: { id: string; name: string }[] }>('GET', '/api/rooms', login.json.token);
      expect(rooms.json.rooms.map((r) => r.name)).toContain('Ruang Lama');

      const agents = await mapi<{ agents: { handle: string; userId: string | null; workspaceId: string }[] }>(
        'GET',
        '/api/agents',
        login.json.token,
      );
      const human = agents.json.agents.find((a) => a.handle === 'owner');
      expect(human?.userId).toBe(login.json.user.id);
      expect(agents.json.agents.map((a) => a.handle)).toContain('planner');
      const astaId = login.json.activeWorkspaceId;
      expect(agents.json.agents.every((a) => a.workspaceId === astaId)).toBe(true);

      const messages = await mapi<{ messages: { senderId: string }[] }>(
        'GET',
        '/api/rooms/room-lama/messages',
        login.json.token,
      );
      expect(messages.json.messages).toHaveLength(1);
      expect(messages.json.messages[0].senderId).toBe('user');

      const mem = await mapi<{ items: { id: string }[] }>('GET', '/api/memory', login.json.token);
      expect(mem.json.items.map((i) => i.id)).toContain('mem-lama');

      // User baru di engine hasil migrasi tetap bisa register; workspace-nya bersih (tanpa agent demo).
      const reg = await mapi<AuthPayload>('POST', '/api/auth/register', undefined, {
        name: 'Dewi',
        email: 'dewi@example.com',
        password: 'rahasia-dewi-1',
      });
      expect(reg.status).toBe(201);
      const dewiAgents = await mapi<{ agents: { handle: string }[] }>('GET', '/api/agents', reg.json.token);
      expect(dewiAgents.json.agents.map((a) => a.handle)).toEqual(['dewi']);

      await migrated.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
