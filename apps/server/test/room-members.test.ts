// Undang/keluarkan agent pada ruang yang sudah ada: agent yang diundang
// bisa langsung di-mention dan menjawab; yang dikeluarkan berhenti
// menerima mention tetapi riwayat pesannya tetap; pemilik ruang tidak
// bisa dikeluarkan dari ruangnya sendiri; asing 404.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';
import { messageText, type Message } from '@astamesh/core';

let built: BuiltApp;
let base: string;
let ownerToken: string;
let ownerAgentId: string;
let alphaId: string;
let betaId: string;
let roomId: string;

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

async function waitForMessage(room: string, senderId: string, includes: string, timeoutMs = 15000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { json } = await api<{ messages: Message[] }>(
      'GET', `/api/rooms/${room}/messages?limit=100`, ownerToken,
    );
    if (json.messages.some((m) => m.senderId === senderId && messageText(m).includes(includes))) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

beforeAll(async () => {
  built = (await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass' }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;

  const login = await api<{ token: string; agentId: string }>('POST', '/api/auth/login', undefined, { passphrase: 'uji-pass' });
  ownerToken = login.json.token;
  ownerAgentId = login.json.agentId;

  const mk = async (handle: string, reply: string) => {
    const r = await api<{ agent: { id: string } }>('POST', '/api/agents', ownerToken, {
      handle, displayName: handle, brainType: 'mock', permissionLevel: 3,
      brainConfig: { passAfterHop: 2, script: [{ match: 'cek', reply }], defaultReply: reply },
    });
    expect(r.status).toBe(201);
    return r.json.agent.id;
  };
  alphaId = await mk('alpha', 'Alpha menjawab dari ruang lama.');
  betaId = await mk('beta', 'Beta menjawab dari ruang lama.');

  // Ruang lama hanya berisi alpha; beta diundang belakangan.
  const room = await api<{ room: { id: string } }>('POST', '/api/rooms', ownerToken, {
    name: 'Ruang Lama', memberIds: [alphaId],
  });
  expect(room.status).toBe(201);
  roomId = room.json.room.id;
});

afterAll(async () => {
  await built.close();
});

describe('undang agent ke ruang yang sudah ada', () => {
  it('agent belum peserta tidak menjawab mention; setelah diundang langsung menjawab', async () => {
    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@beta tolong cek ini' });
    expect(await waitForMessage(roomId, betaId, 'Beta menjawab', 3000)).toBe(false);

    const invite = await api('POST', `/api/rooms/${roomId}/members`, ownerToken, { agentId: betaId });
    expect(invite.status).toBe(201);

    const room = await api<{ members: { agentId: string }[] }>('GET', `/api/rooms/${roomId}`, ownerToken);
    expect(room.json.members.map((m) => m.agentId)).toContain(betaId);

    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@beta tolong cek lagi' });
    expect(await waitForMessage(roomId, betaId, 'Beta menjawab dari ruang lama.')).toBe(true);
  });

  it('asing 404: ruang asing, agent asing, dan user workspace lain', async () => {
    expect((await api('POST', '/api/rooms/ruang-asing/members', ownerToken, { agentId: betaId })).status).toBe(404);
    expect((await api('POST', `/api/rooms/${roomId}/members`, ownerToken, { agentId: 'agent-asing' })).status).toBe(404);
    expect((await api('DELETE', `/api/rooms/${roomId}/members/agent-asing`, ownerToken)).status).toBe(404);

    const reg = await api<{ token: string }>('POST', '/api/auth/register', undefined, {
      name: 'Asing', email: 'asing-members@example.com', password: 'rahasia-asing-123',
    });
    expect(reg.status).toBe(201);
    expect((await api('POST', `/api/rooms/${roomId}/members`, reg.json.token, { agentId: alphaId })).status).toBe(404);
    expect((await api('DELETE', `/api/rooms/${roomId}/members/${betaId}`, reg.json.token)).status).toBe(404);
  });

  it('pemilik ruang tidak bisa dikeluarkan dari ruangnya sendiri', async () => {
    const res = await api('DELETE', `/api/rooms/${roomId}/members/${ownerAgentId}`, ownerToken);
    expect(res.status).toBe(400);
    const room = await api<{ members: { agentId: string }[] }>('GET', `/api/rooms/${roomId}`, ownerToken);
    expect(room.json.members.map((m) => m.agentId)).toContain(ownerAgentId);
  });

  it('keluarkan agent: berhenti menerima mention, riwayat tetap', async () => {
    const before = await api<{ messages: Message[] }>(
      'GET', `/api/rooms/${roomId}/messages?limit=100`, ownerToken,
    );
    const betaMessagesBefore = before.json.messages.filter((m) => m.senderId === betaId).length;
    expect(betaMessagesBefore).toBeGreaterThan(0);

    expect((await api('DELETE', `/api/rooms/${roomId}/members/${betaId}`, ownerToken)).status).toBe(200);
    const room = await api<{ members: { agentId: string }[] }>('GET', `/api/rooms/${roomId}`, ownerToken);
    expect(room.json.members.map((m) => m.agentId)).not.toContain(betaId);

    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@beta tolong cek sekali lagi' });
    await new Promise((r) => setTimeout(r, 3000));
    const after = await api<{ messages: Message[] }>(
      'GET', `/api/rooms/${roomId}/messages?limit=100`, ownerToken,
    );
    // Tidak ada jawaban baru dari beta, tetapi jawaban lamanya tetap ada.
    expect(after.json.messages.filter((m) => m.senderId === betaId)).toHaveLength(betaMessagesBefore);
  });
});
