// Member workspace yang diundang harus bisa langsung chat di ruang
// bersama yang sudah ada (bukan ditolak "bukan member room"), termasuk
// ruang bersama yang dibuat setelah ia bergabung. Ruang pribadi agent
// tetap tertutup bagi yang bukan pesertanya.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';

let built: BuiltApp;
let base: string;

interface AuthPayload {
  token?: string;
  user: { id: string; email: string; displayName: string };
  activeWorkspaceId: string;
  agentId: string;
  role: string;
}

async function api<T = Record<string, unknown>>(
  method: string, path: string, token?: string, body?: unknown,
): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, json };
}

let owner: AuthPayload;
let member: AuthPayload;
let memberTokenInWs: string;
let sharedRoomId: string;
let privateRoomId: string;

beforeAll(async () => {
  built = (await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass' }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;

  const regOwner = await api<AuthPayload>('POST', '/api/auth/register', undefined, {
    name: 'Pemilik', email: 'pemilik@example.com', password: 'rahasia-pemilik-1',
  });
  expect(regOwner.status).toBe(201);
  owner = regOwner.json;

  const regMember = await api<AuthPayload>('POST', '/api/auth/register', undefined, {
    name: 'Anggota', email: 'anggota@example.com', password: 'rahasia-anggota-1',
  });
  expect(regMember.status).toBe(201);
  member = regMember.json;

  // Ruang bersama dibuat SEBELUM member diundang.
  const room = await api<{ room: { id: string } }>('POST', '/api/rooms', owner.token, {
    name: 'Ruang Bersama',
  });
  expect(room.status).toBe(201);
  sharedRoomId = room.json.room.id;

  // Ruang pribadi untuk satu agent.
  const agent = await api<{ agent: { id: string } }>('POST', '/api/agents', owner.token, {
    handle: 'agen-pribadi', displayName: 'Agen Pribadi', brainType: 'mock',
  });
  const priv = await api<{ room: { id: string } }>('POST', '/api/rooms', owner.token, {
    name: 'Ruang @agen-pribadi',
    memberIds: [agent.json.agent.id],
    privateAgentId: agent.json.agent.id,
  });
  expect(priv.status).toBe(201);
  privateRoomId = priv.json.room.id;

  // Undang member, lalu switch ke workspace owner.
  const invited = await api('POST', `/api/workspaces/${owner.activeWorkspaceId}/members`, owner.token, {
    email: 'anggota@example.com',
  });
  expect(invited.status).toBe(201);
  const switched = await api<AuthPayload>('POST', '/api/auth/switch-workspace', member.token, {
    workspaceId: owner.activeWorkspaceId,
  });
  expect(switched.status).toBe(200);
  memberTokenInWs = switched.json.token ?? member.token!;
});

afterAll(async () => {
  await built.app.close();
});

describe('member workspace & ruang bersama', () => {
  it('member bisa chat di ruang bersama yang dibuat sebelum ia diundang', async () => {
    const posted = await api('POST', `/api/rooms/${sharedRoomId}/messages`, memberTokenInWs, {
      kind: 'chat', text: 'halo guys',
    });
    expect(posted.status).toBe(201);
  });

  it('member menjadi peserta ruang bersama baru yang dibuat setelah ia bergabung', async () => {
    const room = await api<{ room: { id: string }; members: Array<{ agentId: string }> }>(
      'POST', '/api/rooms', owner.token, { name: 'Ruang Baru' },
    );
    expect(room.status).toBe(201);
    const posted = await api('POST', `/api/rooms/${room.json.room.id}/messages`, memberTokenInWs, {
      kind: 'chat', text: 'ikut nimbrung',
    });
    expect(posted.status).toBe(201);
  });

  it('ruang pribadi agent tetap tertutup bagi member yang bukan pesertanya', async () => {
    const posted = await api<{ error: string }>('POST', `/api/rooms/${privateRoomId}/messages`, memberTokenInWs, {
      kind: 'chat', text: 'boleh masuk?',
    });
    expect(posted.status).toBe(403);
    expect(posted.json.error).toContain('Ruang pribadi');
  });
});
