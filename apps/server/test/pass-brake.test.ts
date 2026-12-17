// Rem rantai [PASS] + batas giliran agent per ruang:
// dua [PASS] beruntun mengakhiri stretch, batas default 3 giliran,
// pengaturan per ruang menaikkan batas, handoff tugas tidak terpengaruh.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';
import { messageText, type Message } from '@astamesh/core';

let built: BuiltApp;
let base: string;
let ownerToken: string;
let alphaId: string;
let betaId: string;
let gammaId: string;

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

async function messages(roomId: string): Promise<Message[]> {
  const { json } = await api<{ messages: Message[] }>(
    'GET', `/api/rooms/${roomId}/messages?limit=200`, ownerToken,
  );
  return json.messages;
}

const isPass = (m: Message) => (m.meta as { pass?: boolean } | undefined)?.pass === true;
const agentSubstantive = (ms: Message[]) =>
  ms.filter((m) => m.kind === 'chat' && !isPass(m) && [alphaId, betaId, gammaId].includes(m.senderId));

async function mkAgent(handle: string, brainConfig: Record<string, unknown>): Promise<string> {
  const r = await api<{ agent: { id: string } }>('POST', '/api/agents', ownerToken, {
    handle, displayName: handle, brainType: 'mock', permissionLevel: 3, brainConfig,
  });
  expect(r.status).toBe(201);
  return r.json.agent.id;
}

async function mkRoom(name: string, memberIds: string[], hopLimit?: number): Promise<string> {
  const r = await api<{ room: { id: string } }>('POST', '/api/rooms', ownerToken, {
    name, memberIds, ...(hopLimit !== undefined ? { hopLimit } : {}),
  });
  expect(r.status).toBe(201);
  return r.json.room.id;
}

beforeAll(async () => {
  built = (await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass' }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  ownerToken = (await api<{ token: string }>('POST', '/api/auth/login', undefined, { passphrase: 'uji-pass' })).json.token;

  alphaId = await mkAgent('alpha', {
    replies: [
      'Alpha satu. @beta lanjut',
      'Alpha tiga. @beta lanjut',
      'Alpha lima. @beta lanjut',
      'Alpha tujuh. @beta lanjut',
    ],
    script: [{ match: 'passaja', reply: '[PASS]' }],
    defaultReply: '[PASS]',
  });
  betaId = await mkAgent('beta', {
    replies: [
      'Beta dua. @alpha lanjut',
      'Beta empat. @alpha lanjut',
      'Beta enam. @alpha lanjut',
    ],
    script: [{ match: 'passaja', reply: '[PASS]' }],
    defaultReply: '[PASS]',
  });
  gammaId = await mkAgent('gamma', { defaultReply: '[PASS]' });
});

afterAll(async () => {
  await built.close();
});

describe('rem rantai [PASS]', async () => {
  it('dua [PASS] beruntun mengakhiri stretch; agent ketiga tidak dipanggil', async () => {
    const roomId = await mkRoom('Ruang Pass', [alphaId, betaId, gammaId]);
    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: 'passaja ya semua' });
    await built.hub.whenIdle(roomId);

    const ms = await messages(roomId);
    const passes = ms.filter(isPass);
    expect(passes).toHaveLength(2);
    expect(agentSubstantive(ms)).toHaveLength(0);
    // Gamma tidak pernah dipanggil: tidak ada pesan apa pun darinya.
    expect(ms.some((m) => m.senderId === gammaId)).toBe(false);
    // [PASS] tidak menjadi gelembung chat biasa: hanya catatan audit.
    expect(ms.filter((m) => m.kind === 'chat' && messageText(m) === '[PASS]' && !isPass(m))).toHaveLength(0);
  });

  it('pesan manusia baru membuka stretch lagi setelah rem PASS', async () => {
    const roomId = await mkRoom('Ruang Pass Lagi', [alphaId, betaId]);
    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: 'passaja dulu' });
    await built.hub.whenIdle(roomId);
    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@alpha mulai kerja' });
    await built.hub.whenIdle(roomId);
    const ms = await messages(roomId);
    expect(agentSubstantive(ms).some((m) => m.senderId === alphaId && messageText(m).includes('Alpha'))).toBe(true);
  });
});

describe('batas giliran agent', async () => {
  it('default 3: pertukaran substantif 3 hop berjalan, hop ke-4 tidak dipanggil', async () => {
    const roomId = await mkRoom('Ruang Tiga Hop', [alphaId, betaId]);
    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@alpha mulai' });
    await built.hub.whenIdle(roomId);

    const ms = await messages(roomId);
    const substantive = agentSubstantive(ms);
    expect(substantive.map((m) => messageText(m))).toEqual([
      'Alpha satu. @beta lanjut',
      'Beta dua. @alpha lanjut',
      'Alpha tiga. @beta lanjut',
    ]);
    expect(ms.some((m) => messageText(m).includes('Beta empat'))).toBe(false);
    const note = ms.find((m) => m.kind === 'system' && messageText(m).includes('batas 3 giliran'));
    expect(note).toBeTruthy();
  });

  it('pengaturan per ruang menaikkan batas (PATCH hopLimit)', async () => {
    const roomId = await mkRoom('Ruang Lima Hop', [alphaId, betaId]);
    const patched = await api<{ room: { hopLimit: number } }>('PATCH', `/api/rooms/${roomId}`, ownerToken, { hopLimit: 5 });
    expect(patched.status).toBe(200);
    expect(patched.json.room.hopLimit).toBe(5);

    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@alpha mulai' });
    await built.hub.whenIdle(roomId);
    const ms = await messages(roomId);
    expect(agentSubstantive(ms).map((m) => messageText(m))).toEqual([
      'Alpha satu. @beta lanjut',
      'Beta dua. @alpha lanjut',
      'Alpha tiga. @beta lanjut',
      'Beta empat. @alpha lanjut',
      'Alpha lima. @beta lanjut',
    ]);
    expect(ms.some((m) => messageText(m).includes('Beta enam'))).toBe(false);
  });

  it('PATCH hopLimit tidak valid 400, ruang asing 404', async () => {
    const roomId = await mkRoom('Ruang Validasi', [alphaId]);
    expect((await api('PATCH', `/api/rooms/${roomId}`, ownerToken, { hopLimit: 0 })).status).toBe(400);
    expect((await api('PATCH', `/api/rooms/${roomId}`, ownerToken, { hopLimit: 21 })).status).toBe(400);
    expect((await api('PATCH', `/api/rooms/${roomId}`, ownerToken, { hopLimit: 2.5 })).status).toBe(400);
    expect((await api('PATCH', '/api/rooms/ruang-asing', ownerToken, { hopLimit: 5 })).status).toBe(404);
  });

  it('handoff tugas tetap jalan pada batas 1; chat biasa berhenti di 1', async () => {
    const roomId = await mkRoom('Ruang Handoff', [alphaId, betaId], 1);

    // Chat biasa: alpha menjawab sekali (hop 1), beta tidak dipanggil.
    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@alpha mulai' });
    await built.hub.whenIdle(roomId);
    let ms = await messages(roomId);
    expect(agentSubstantive(ms).map((m) => messageText(m))).toEqual(['Alpha satu. @beta lanjut']);

    // Handoff ask: beta tetap menjalankan dan roll-up tetap terkirim.
    const res = await api<{ handoff: { id: string } }>('POST', '/api/handoffs', ownerToken, {
      roomId, fromAgent: alphaId, toAgent: betaId, intent: 'ask', text: 'tolong kerjakan bagianmu',
    });
    expect(res.status).toBe(201);
    await built.hub.whenIdle(roomId);

    const list = await api<{ handoffs: { id: string; status: string }[] }>(
      'GET', `/api/handoffs?roomId=${roomId}`, ownerToken,
    );
    expect(list.json.handoffs.find((h) => h.id === res.json.handoff.id)?.status).toBe('completed');

    ms = await messages(roomId);
    expect(ms.some((m) => (m.meta as { rollup?: boolean })?.rollup === true)).toBe(true);
    expect(ms.some((m) => m.senderId === betaId && messageText(m).includes('Beta dua'))).toBe(true);
  });
});
