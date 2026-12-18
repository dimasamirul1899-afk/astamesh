// Bootstrap batch (audit v22): GET /api/rooms, /api/agents, dan
// /api/friends tidak lagi N+1 — jumlah query tetap berapa pun
// jumlah ruang/agent/teman.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';
import { createSession, createUser, createWorkspace } from '../src/users.js';
import { authenticate } from '../src/auth.js';
import { addMember, createAgent, createRoom } from '../src/store.js';
import { acceptFriend, openDm, requestFriend } from '../src/friends.js';

let built: BuiltApp;
let token: string;
let userId: string;
let workspaceId: string;
let agentId: string;
let peerName: string;
let secretAgentId: string;

beforeEach(async () => {
  built = (await buildApp({ dbPath: ':memory:', passphrase: 'bootstrap-test' }));
  const user = (await createUser(built.db, { email: 'boot@example.com', password: 'test-password', displayName: 'Boot' }));
  userId = user.id;
  workspaceId = (await createWorkspace(built.db, { name: 'Boot', ownerUserId: userId })).id;
  token = (await createSession(built.db, userId, workspaceId)).token;
  agentId = (await authenticate(built.db, token))!.agentId;

  // 3 agent tambahan; satu dengan secret tersimpan.
  const agents: string[] = [];
  for (let i = 0; i < 3; i++) {
    const a = (await createAgent(built.db, {
      workspaceId, handle: `bot${i}`, displayName: `Bot ${i}`, brainType: 'openai-compat',
      brainConfig: { baseUrl: 'https://api.example.com', model: 'm' },
    }));
    agents.push(a.id);
  }
  secretAgentId = agents[0];
  await built.vault.setSecret(built.db, secretAgentId, 'api_key', 'sk-test');

  // 5 ruang bersama dengan anggota.
  for (let i = 0; i < 5; i++) {
    const room = (await createRoom(built.db, { workspaceId, name: `Ruang ${i}`, createdBy: agentId }));
    await addMember(built.db, room.id, agentId);
    await addMember(built.db, room.id, agents[i % agents.length]);
  }

  // Teman diterima + DM, dan satu permintaan masuk.
  const peer = (await createUser(built.db, { email: 'peer@example.com', password: 'test-password', displayName: 'Peer Name' }));
  peerName = 'Peer Name';
  const req = (await requestFriend(built.db, userId, 'peer@example.com'));
  await acceptFriend(built.db, req.friendshipId, peer.id);
  await openDm(built.db, req.friendshipId, userId, agentId);
  const third = (await createUser(built.db, { email: 'third@example.com', password: 'test-password', displayName: 'Third' }));
  await requestFriend(built.db, third.id, 'boot@example.com');
});

afterEach(async () => {
  await built.close();
});

/** Hitung query DB selama satu request (sesudah pemanasan cache). */
async function countQueries(fn: () => Promise<{ statusCode: number; json: () => any }>) {
  await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization: `Bearer ${token}` } });
  let n = 0;
  const orig = { get: built.db.get.bind(built.db), all: built.db.all.bind(built.db), run: built.db.run.bind(built.db) };
  built.db.get = (async (...a: unknown[]) => { n++; return (orig.get as (...x: unknown[]) => unknown)(...a); }) as typeof built.db.get;
  built.db.all = (async (...a: unknown[]) => { n++; return (orig.all as (...x: unknown[]) => unknown)(...a); }) as typeof built.db.all;
  built.db.run = (async (...a: unknown[]) => { n++; return (orig.run as (...x: unknown[]) => unknown)(...a); }) as typeof built.db.run;
  try {
    const res = await fn();
    return { res, queries: n };
  } finally {
    built.db.get = orig.get;
    built.db.all = orig.all;
    built.db.run = orig.run;
  }
}

describe('bootstrap batch', () => {
  it('GET /api/rooms ≤4 query untuk 5 ruang + 1 DM, isi benar', async () => {
    const { res, queries } = await countQueries(() =>
      built.app.inject({ method: 'GET', url: '/api/rooms', headers: { authorization: `Bearer ${token}` } }),
    );
    expect(res.statusCode).toBe(200);
    const rooms = res.json().rooms as any[];
    const wsRooms = rooms.filter((r) => r.kind === 'room');
    const dmRooms = rooms.filter((r) => r.kind === 'dm');
    expect(wsRooms).toHaveLength(5);
    expect(wsRooms.every((r) => r.members.length === 2)).toBe(true);
    expect(dmRooms).toHaveLength(1);
    expect(dmRooms[0].dmPeer.name).toBe(peerName);
    expect(dmRooms[0].dmCanSend).toBe(true);
    expect(dmRooms[0].members).toEqual([]);
    expect(queries).toBeLessThanOrEqual(4);
  });

  it('GET /api/agents ≤3 query, hasApiKey benar', async () => {
    const { res, queries } = await countQueries(() =>
      built.app.inject({ method: 'GET', url: '/api/agents', headers: { authorization: `Bearer ${token}` } }),
    );
    expect(res.statusCode).toBe(200);
    const agents = res.json().agents as any[];
    expect(agents.length).toBeGreaterThanOrEqual(4);
    expect(agents.find((a) => a.id === secretAgentId)?.hasApiKey).toBe(true);
    expect(agents.filter((a) => a.id !== secretAgentId).every((a) => a.hasApiKey === false)).toBe(true);
    expect(queries).toBeLessThanOrEqual(3);
  });

  it('GET /api/friends ≤3 query, daftar benar', async () => {
    const { res, queries } = await countQueries(() =>
      built.app.inject({ method: 'GET', url: '/api/friends', headers: { authorization: `Bearer ${token}` } }),
    );
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.friends).toHaveLength(1);
    expect(body.friends[0].name).toBe(peerName);
    expect(body.incoming).toHaveLength(1);
    expect(body.incoming[0].name).toBe('Third');
    expect(queries).toBeLessThanOrEqual(3);
  });
});
