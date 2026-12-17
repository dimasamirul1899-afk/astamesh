import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';
import { getApproval, requestApproval } from '../src/approvals.js';
import { getContextItem, writeContextItem } from '../src/memory.js';
import {
  addMember,
  createRoom,
  getAgent,
  getRoom,
  insertMessage,
  listMembers,
} from '../src/store.js';
import { createHandoffRow, createTask, getHandoff, getTask } from '../src/tasks.js';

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
): Promise<{ status: number; json: T; text: string }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const json = (text ? JSON.parse(text) : {}) as T;
  return { status: res.status, json, text };
}

let owner: AuthPayload;
let foreign: AuthPayload;
let opoId: string;
let betaId: string;
let geminiAgentId: string;
let privateRoomId: string;
let sharedRoomId: string;
let sharedOpoMessageId: string;
let agentMemoryId: string;
let privateMemoryId: string;
let sharedMemoryId: string;
let globalMemoryId: string;
let betaMemoryId: string;
let activeTaskId: string;
let verifierTaskId: string;
let privateTaskId: string;
let completedTaskId: string;
let opoApprovalId: string;
let privateApprovalId: string;
let sharedApprovalId: string;
let handoffId: string;

const MUSE_ACCOUNT_ID = 'muse-account-delete-test';
const GEMINI_ACCOUNT_ID = 'gemini-account-delete-test';
const SECRET_VALUE = 'sk-delete-secret-789';

async function count(sql: string, ...params: unknown[]): Promise<number> {
  const row = (await built.db.get(sql, [...params])) as { n: number };
  return Number(row.n);
}

beforeAll(async () => {
  built = (await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass-delete' }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;

  const regOwner = await api<AuthPayload>('POST', '/api/auth/register', undefined, {
    name: 'Ani',
    email: 'ani-delete@example.com',
    password: 'rahasia-ani-1',
  });
  expect(regOwner.status).toBe(201);
  owner = regOwner.json;

  const regForeign = await api<AuthPayload>('POST', '/api/auth/register', undefined, {
    name: 'Budi',
    email: 'budi-delete@example.com',
    password: 'rahasia-budi-1',
  });
  expect(regForeign.status).toBe(201);
  foreign = regForeign.json;

  const now = new Date().toISOString();
  (await built.db.run("INSERT INTO muse_accounts (id, user_id, label, status, profile_dir, last_checked_at, last_error, created_at, network_mode) VALUES (?, ?, 'Akun Muse Uji', 'disconnected', '/tmp/astamesh-delete-test-profile', NULL, NULL, ?, 'direct')", [MUSE_ACCOUNT_ID, owner.user.id, now]));
  (await built.db.run('INSERT INTO gemini_cli_accounts (id, user_id, label, home_dir, created_at) VALUES (?, ?, ?, ?, ?)', [GEMINI_ACCOUNT_ID, owner.user.id, 'Akun Gemini Uji', '/tmp/astamesh-delete-test-gemini-home', now]));

  const opo = await api<{ agent: { id: string } }>('POST', '/api/agents', owner.token, {
    handle: 'opo',
    displayName: 'Opo',
    brainType: 'muse-session',
    brainConfig: { accountId: MUSE_ACCOUNT_ID, threadMode: 'side' },
  });
  expect(opo.status).toBe(201);
  opoId = opo.json.agent.id;

  const beta = await api<{ agent: { id: string } }>('POST', '/api/agents', owner.token, {
    handle: 'beta',
    displayName: 'Beta',
    brainType: 'mock',
    brainConfig: {},
  });
  expect(beta.status).toBe(201);
  betaId = beta.json.agent.id;

  const geminiAgent = await api<{ agent: { id: string } }>('POST', '/api/agents', owner.token, {
    handle: 'gemini-agent',
    displayName: 'Gemini Agent',
    brainType: 'gemini-cli',
    brainConfig: { accountId: GEMINI_ACCOUNT_ID },
  });
  expect(geminiAgent.status).toBe(201);
  geminiAgentId = geminiAgent.json.agent.id;

  const secret = await api('POST', '/api/secrets', owner.token, {
    agentId: opoId,
    name: 'api_key',
    value: SECRET_VALUE,
  });
  expect(secret.status).toBe(201);

  const token = await api('POST', `/api/agents/${opoId}/token`, owner.token);
  expect(token.status).toBe(201);

  const privateRoom = (await createRoom(built.db, {
      workspaceId: owner.activeWorkspaceId,
      name: 'Ruang @opo',
      createdBy: owner.agentId,
      privateAgentId: opoId,
    }));
  privateRoomId = privateRoom.id;
  (await addMember(built.db, privateRoom.id, owner.agentId, 'lead', false));
  (await addMember(built.db, privateRoom.id, opoId, 'member', true));

  const sharedRoom = (await createRoom(built.db, {
      workspaceId: owner.activeWorkspaceId,
      name: 'Ruang Bersama',
      createdBy: owner.agentId,
    }));
  sharedRoomId = sharedRoom.id;
  (await addMember(built.db, sharedRoom.id, owner.agentId, 'lead', false));
  (await addMember(built.db, sharedRoom.id, opoId, 'member', true));
  (await addMember(built.db, sharedRoom.id, betaId, 'member', true));

  (await insertMessage(built.db, {
        roomId: privateRoomId,
        senderId: opoId,
        kind: 'chat',
        parts: [{ type: 'text', text: 'pesan pribadi opo' }],
      }));
  const sharedMessage = (await insertMessage(built.db, {
      roomId: sharedRoomId,
      senderId: opoId,
      kind: 'chat',
      parts: [{ type: 'text', text: 'pesan bersama opo tetap ada' }],
    }));
  sharedOpoMessageId = sharedMessage.id;
  (await insertMessage(built.db, {
        roomId: sharedRoomId,
        senderId: betaId,
        kind: 'chat',
        parts: [{ type: 'text', text: 'pesan beta tetap ada' }],
      }));

  agentMemoryId = (await writeContextItem(built.db, {
      workspaceId: owner.activeWorkspaceId,
      scope: `/agent/${opoId}`,
      text: 'memori khusus opo soal kucing',
      keywords: ['kucing'],
      evidenceRank: 'agent',
    })).id;
  privateMemoryId = (await writeContextItem(built.db, {
      workspaceId: owner.activeWorkspaceId,
      scope: `/room/${privateRoomId}`,
      text: 'memori ruang pribadi opo soal kucing',
      keywords: ['kucing'],
      evidenceRank: 'agent',
    })).id;
  sharedMemoryId = (await writeContextItem(built.db, {
      workspaceId: owner.activeWorkspaceId,
      scope: `/room/${sharedRoomId}`,
      text: 'memori ruang bersama soal anjing',
      keywords: ['anjing'],
      evidenceRank: 'human',
    })).id;
  globalMemoryId = (await writeContextItem(built.db, {
      workspaceId: owner.activeWorkspaceId,
      scope: '/global',
      text: 'memori global soal burung',
      keywords: ['burung'],
      evidenceRank: 'human',
    })).id;
  betaMemoryId = (await writeContextItem(built.db, {
      workspaceId: owner.activeWorkspaceId,
      scope: `/agent/${betaId}`,
      text: 'memori khusus beta soal ikan',
      keywords: ['ikan'],
      evidenceRank: 'agent',
    })).id;

  activeTaskId = (await createTask(built.db, {
      workspaceId: owner.activeWorkspaceId,
      roomId: sharedRoomId,
      title: 'Tugas aktif opo',
      ownerAgent: opoId,
      verifierAgent: betaId,
    })).id;
  verifierTaskId = (await createTask(built.db, {
      workspaceId: owner.activeWorkspaceId,
      roomId: sharedRoomId,
      title: 'Tugas beta diverifikasi opo',
      ownerAgent: betaId,
      verifierAgent: opoId,
    })).id;
  privateTaskId = (await createTask(built.db, {
      workspaceId: owner.activeWorkspaceId,
      roomId: privateRoomId,
      title: 'Tugas pribadi opo',
      ownerAgent: opoId,
    })).id;
  completedTaskId = (await createTask(built.db, {
      workspaceId: owner.activeWorkspaceId,
      roomId: sharedRoomId,
      title: 'Tugas selesai opo',
      ownerAgent: opoId,
    })).id;
  (await built.db.run("UPDATE tasks SET status = 'completed' WHERE id = ?", [completedTaskId]));

  opoApprovalId = (await requestApproval(built.db, {
      workspaceId: owner.activeWorkspaceId,
      roomId: sharedRoomId,
      requestedBy: opoId,
      action: { type: 'memory.write', summary: 'approval opo', params: { text: 'approval-opo' } },
    })).id;
  privateApprovalId = (await requestApproval(built.db, {
      workspaceId: owner.activeWorkspaceId,
      roomId: privateRoomId,
      requestedBy: betaId,
      action: { type: 'memory.write', summary: 'approval ruang pribadi', params: { text: 'approval-private' } },
    })).id;
  sharedApprovalId = (await requestApproval(built.db, {
      workspaceId: owner.activeWorkspaceId,
      roomId: sharedRoomId,
      requestedBy: betaId,
      action: { type: 'memory.write', summary: 'approval bersama beta', params: { text: 'approval-shared' } },
    })).id;

  handoffId = (await createHandoffRow(built.db, {
      workspaceId: owner.activeWorkspaceId,
      fromAgent: opoId,
      toAgent: betaId,
      intent: 'tell',
      messageId: sharedOpoMessageId,
    })).id;
});

afterAll(async () => {
  await built.close();
});

describe('hapus agent terdaftar', async () => {
  it('asing mendapat 404 dan agent manusia tidak bisa dihapus', async () => {
    const foreignDelete = await api('DELETE', `/api/agents/${opoId}`, foreign.token);
    expect(foreignDelete.status).toBe(404);
    expect((await getAgent(built.db, opoId))).not.toBeNull();

    const humanDelete = await api('DELETE', `/api/agents/${owner.agentId}`, owner.token);
    expect(humanDelete.status).toBe(400);
    expect((await getAgent(built.db, owner.agentId))).not.toBeNull();
  });

  it('menghapus agent, ruang pribadi, memori khusus, secret, dan membatalkan pekerjaan aktif', async () => {
    const res = await api<{
      ok: boolean;
      deleted: {
        privateRooms: number;
        privateRoomIds: string[];
        canceledTasks: number;
        canceledApprovals: number;
      };
    }>('DELETE', `/api/agents/${opoId}`, owner.token);
    expect(res.status, res.text).toBe(200);
    expect(res.json.deleted.privateRoomIds).toContain(privateRoomId);
    expect(res.json.deleted.privateRooms).toBe(1);
    expect(res.json.deleted.canceledTasks).toBe(3);
    expect(res.json.deleted.canceledApprovals).toBe(2);

    const detail = await api('GET', `/api/agents/${opoId}`, owner.token);
    expect(detail.status).toBe(404);
    expect((await getAgent(built.db, opoId))).toBeNull();
    expect((await listMembers(built.db, sharedRoomId)).map((m) => m.agentId)).not.toContain(opoId);
    expect((await listMembers(built.db, sharedRoomId)).map((m) => m.agentId)).toContain(betaId);

    expect((await getRoom(built.db, privateRoomId))).toBeNull();
    expect((await count('SELECT COUNT(*) AS n FROM messages WHERE room_id = ?', privateRoomId))).toBe(0);
    const privateMessages = await api('GET', `/api/rooms/${privateRoomId}/messages`, owner.token);
    expect(privateMessages.status).toBe(404);

    const sharedMessages = await api<{ messages: { parts: { type: string; text?: string }[] }[] }>(
      'GET',
      `/api/rooms/${sharedRoomId}/messages`,
      owner.token,
    );
    expect(sharedMessages.status).toBe(200);
    const sharedText = (await sharedMessages.json.messages
          .flatMap((m) => m.parts.map((p) => p.text ?? ''))
          .join('\n'));
    expect(sharedText).toContain('pesan bersama opo tetap ada');
    expect(sharedText).toContain('pesan beta tetap ada');
    expect(sharedText).toContain('Tugas "Tugas aktif opo" dibatalkan karena agent @opo dihapus.');
    expect(sharedText).toContain('Tugas "Tugas beta diverifikasi opo" dibatalkan karena agent @opo dihapus.');

    expect((await getContextItem(built.db, agentMemoryId))).toBeNull();
    expect((await getContextItem(built.db, privateMemoryId))).toBeNull();
    // PG: indeks pencarian adalah kolom ter-generate di context_items.
    const ftsCount = async (id: string) => built.db.dialect === 'postgres'
      ? count('SELECT COUNT(*) AS n FROM context_items WHERE id = ? AND search_vector IS NOT NULL', id)
      : count('SELECT COUNT(*) AS n FROM context_fts WHERE id = ?', id);
    expect(await ftsCount(agentMemoryId)).toBe(0);
    expect(await ftsCount(privateMemoryId)).toBe(0);
    expect((await getContextItem(built.db, sharedMemoryId))?.text).toContain('ruang bersama');
    expect((await getContextItem(built.db, globalMemoryId))?.text).toContain('global');
    expect((await getContextItem(built.db, betaMemoryId))?.text).toContain('beta');
    expect(await ftsCount(sharedMemoryId)).toBe(1);

    expect((await getTask(built.db, activeTaskId))?.status).toBe('canceled');
    expect((await getTask(built.db, verifierTaskId))?.status).toBe('canceled');
    // The private room's own tasks are removed with the room (counted as
    // canceled in the response above); shared-room history stays.
    expect((await getTask(built.db, privateTaskId))).toBeNull();
    expect((await getTask(built.db, completedTaskId))?.status).toBe('completed');

    expect((await getApproval(built.db, opoApprovalId))).toMatchObject({ status: 'rejected', decidedBy: 'system' });
    expect((await getApproval(built.db, privateApprovalId))).toMatchObject({ status: 'rejected', decidedBy: 'system' });
    expect((await getApproval(built.db, sharedApprovalId))?.status).toBe('pending');

    expect((await getHandoff(built.db, handoffId))?.status).toBe('failed');
    expect((await built.vault.hasSecret(built.db, opoId, 'api_key'))).toBe(false);
    expect((await count('SELECT COUNT(*) AS n FROM secrets WHERE agent_id = ?', opoId))).toBe(0);
    expect((await count('SELECT COUNT(*) AS n FROM api_tokens WHERE agent_id = ?', opoId))).toBe(0);

    expect((await built.muse.getAccount(MUSE_ACCOUNT_ID, owner.user.id))?.id).toBe(MUSE_ACCOUNT_ID);
    expect((await count('SELECT COUNT(*) AS n FROM muse_accounts WHERE id = ?', MUSE_ACCOUNT_ID))).toBe(1);
    expect((await count('SELECT COUNT(*) AS n FROM gemini_cli_accounts WHERE id = ?', GEMINI_ACCOUNT_ID))).toBe(1);
  });

  it('menghapus agent Gemini CLI tidak menghapus akun Gemini CLI-nya', async () => {
    const res = await api('DELETE', `/api/agents/${geminiAgentId}`, owner.token);
    expect(res.status).toBe(200);
    expect((await getAgent(built.db, geminiAgentId))).toBeNull();
    expect((await count('SELECT COUNT(*) AS n FROM gemini_cli_accounts WHERE id = ?', GEMINI_ACCOUNT_ID))).toBe(1);
    expect((await built.geminiAccounts.homeDirForAccount(GEMINI_ACCOUNT_ID))).toBe('/tmp/astamesh-delete-test-gemini-home');
    expect((await count('SELECT COUNT(*) AS n FROM muse_accounts WHERE id = ?', MUSE_ACCOUNT_ID))).toBe(1);
  });
});
