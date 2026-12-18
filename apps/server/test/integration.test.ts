import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { ClientEvent } from '@astamesh/core';
import { buildApp, type BuiltApp } from '../src/app.js';

let built: BuiltApp;
let base: string;
let ownerToken: string;
let agentA: string;
let agentB: string;
let tokenA: string;
let tokenB: string;
let roomId: string;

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

beforeAll(async () => {
  built = (await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass' }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;

  const login = await api<{ token: string }>('POST', '/api/auth/login', undefined, {
    passphrase: 'uji-pass',
  });
  ownerToken = login.json.token;

  const a = await api<{ agent: { id: string } }>('POST', '/api/agents', ownerToken, {
    handle: 'alpha',
    displayName: 'Alpha',
    brainType: 'mock',
    permissionLevel: 4,
    brainConfig: {
      passAfterHop: 2,
      script: [
        {
          match: 'global',
          reply: 'Sudah saya ajukan ke approval owner.',
          toolCalls: [
            {
              name: 'memory.write',
              args: { text: 'Fakta global uji approval', scope: '/global', importance: 9, keywords: ['fakta', 'global'] },
            },
          ],
        },
        { match: 'mulai', reply: 'Alpha mulai. @beta lanjutkan pekerjaan ini.' },
      ],
      defaultReply: 'Alpha siap.',
    },
  });
  agentA = a.json.agent.id;

  const b = await api<{ agent: { id: string } }>('POST', '/api/agents', ownerToken, {
    handle: 'beta',
    displayName: 'Beta',
    brainType: 'mock',
    permissionLevel: 3,
    brainConfig: {
      passAfterHop: 2,
      script: [
        { match: 'tolong cek', reply: 'Sudah saya cek, hasilnya aman.' },
        { match: 'lanjutkan', reply: 'Beta menyelesaikan pekerjaan.' },
      ],
      defaultReply: 'Beta siap.',
    },
  });
  agentB = b.json.agent.id;

  tokenA = (await api<{ token: string }>('POST', `/api/agents/${agentA}/token`, ownerToken)).json.token;
  tokenB = (await api<{ token: string }>('POST', `/api/agents/${agentB}/token`, ownerToken)).json.token;

  const room = await api<{ room: { id: string } }>('POST', '/api/rooms', ownerToken, {
    name: 'Ruang Integrasi',
    memberIds: [agentA, agentB],
  });
  roomId = room.json.room.id;
});

afterAll(async () => {
  await built.close();
});

describe('auth', () => {
  it('rejects missing token and wrong passphrase', async () => {
    expect((await api('GET', '/api/agents')).status).toBe(401);
    expect(
      (await api('POST', '/api/auth/login', undefined, { passphrase: 'salah' })).status,
    ).toBe(401);
    expect((await api('GET', '/api/health')).status).toBe(200);
  });
});

describe('multi-agent conversation over WS', async () => {
  it('two mock agents reply in sequence with streaming deltas', async () => {
    const events: ClientEvent[] = [];
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?token=${ownerToken}`);
    await new Promise<void>((resolve, reject) => {
      ws.on('open', resolve);
      ws.on('error', reject);
    });
    ws.on('message', (data) => events.push(JSON.parse(String(data)) as ClientEvent));
    (await ws.send(JSON.stringify({ type: 'room.subscribe', roomId })));
    // Tunggu ack langganan agar event ruang tidak terlewat balapan.
    await expect
      .poll(() => events.some((e) => e.type === 'room.subscribed'), { timeout: 10000 })
      .toBe(true);

    const posted = await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, {
      text: '@alpha mulai',
    });
    expect(posted.status).toBe(201);
    await built.hub.whenIdle(roomId);
    // Pengiriman event WS asinkron; tunggu pass audit Alpha benar-benar
    // tiba (jeda tetap 100ms rapuh di bawah beban paralel).
    const isPassEvent = (e: ClientEvent) =>
      e.type === 'message.created' && (e.message.meta as { pass?: boolean } | undefined)?.pass === true;
    await expect.poll(() => events.some(isPassEvent), { timeout: 10000 }).toBe(true);
    (await ws.close());

    const created = events.filter(
      (e): e is Extract<ClientEvent, { type: 'message.created' }> => e.type === 'message.created',
    );
    // Substantive replies in sequence; Alpha's trailing pass is an audit
    // record (meta.pass), not a chat bubble, and ends the stretch.
    const isPass = (e: (typeof created)[number]) => (e.message.meta as { pass?: boolean } | undefined)?.pass === true;
    const senders = created.filter((e) => !isPass(e)).map((e) => e.message.senderId);
    expect(senders).toEqual(['user', agentA, agentB]);
    const passSenders = created.filter(isPass).map((e) => e.message.senderId);
    expect(passSenders).toEqual([agentA]);

    const deltas = events.filter((e) => e.type === 'message.delta');
    expect(deltas.length).toBeGreaterThan(0);
    const deltaAgents = new Set(deltas.map((d) => (d as { agentId: string }).agentId));
    expect(deltaAgents.has(agentA)).toBe(true);
    expect(deltaAgents.has(agentB)).toBe(true);

    const routing = events.filter((e) => e.type === 'routing.decided');
    expect(routing.length).toBeGreaterThanOrEqual(2);
  });
});

describe('handoff ask roll-up', async () => {
  it('completes exactly once and posts a directed roll-up', async () => {
    const res = await api<{ handoff: { id: string; status: string } }>(
      'POST',
      '/api/handoffs',
      ownerToken,
      { roomId, fromAgent: agentA, toAgent: agentB, intent: 'ask', text: 'tolong cek modul pembayaran' },
    );
    expect(res.status).toBe(201);
    await built.hub.whenIdle(roomId);

    const list = await api<{ handoffs: { id: string; status: string; resultMessageId: string | null }[] }>(
      'GET',
      `/api/handoffs?roomId=${roomId}`,
      ownerToken,
    );
    const handoff = list.json.handoffs.find((h) => h.id === res.json.handoff.id);
    expect(handoff?.status).toBe('completed');
    expect(handoff?.resultMessageId).toBeTruthy();

    const messages = await api<{ messages: { meta: Record<string, unknown>; audience: string[] | null }[] }>(
      'GET',
      `/api/rooms/${roomId}/messages?limit=100`,
      ownerToken,
    );
    const rollups = messages.json.messages.filter((m) => m.meta.rollup === true);
    expect(rollups).toHaveLength(1);
    expect(rollups[0].audience).toEqual([agentA]);
  });
});

describe('task evidence gate over API', () => {
  it('submit without evidence 422, owner verify 403, verifier completes', async () => {
    const created = await api<{ task: { id: string } }>('POST', '/api/tasks', ownerToken, {
      roomId,
      title: 'Tugas uji',
      ownerAgent: agentA,
      verifierAgent: agentB,
    });
    const taskId = created.json.task.id;
    expect((await api('POST', `/api/tasks/${taskId}/start`, tokenA)).status).toBe(200);
    expect((await api('POST', `/api/tasks/${taskId}/submit`, tokenA)).status).toBe(422);
    expect(
      (await api('POST', `/api/tasks/${taskId}/evidence`, tokenA, { kind: 'run_output', payload: '42 passed' }))
        .status,
    ).toBe(201);
    expect((await api('POST', `/api/tasks/${taskId}/submit`, tokenA)).status).toBe(200);
    expect(
      (await api('POST', `/api/tasks/${taskId}/verify`, tokenA, { decision: 'approve' })).status,
    ).toBe(403);
    const verified = await api<{ task: { status: string } }>(
      'POST',
      `/api/tasks/${taskId}/verify`,
      tokenB,
      { decision: 'approve' },
    );
    expect(verified.json.task.status).toBe('completed');
  });
});

describe('memory over API', () => {
  it('write then search finds the item; supersede hides the old one', async () => {
    const w1 = await api<{ item: { id: string } }>('POST', '/api/memory', ownerToken, {
      scope: `/room/${roomId}`,
      text: 'Token PLN naik lima ratus rupiah',
      keywords: ['pln'],
    });
    const w2 = await api<{ item: { id: string } }>('POST', '/api/memory', ownerToken, {
      scope: `/room/${roomId}`,
      text: 'Token PLN naik seribu rupiah',
      keywords: ['pln'],
      supersedesId: w1.json.item.id,
    });
    const search = await api<{ results: { id: string }[] }>(
      'GET',
      `/api/memory/search?q=pln&scope=/room/${roomId}`,
      ownerToken,
    );
    const ids = search.json.results.map((r) => r.id);
    expect(ids).toContain(w2.json.item.id);
    expect(ids).not.toContain(w1.json.item.id);
  });
});

describe('approval flow for risky action', async () => {
  it('global memory write waits for approval, then executes exactly once', async () => {
    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@alpha global' });
    await built.hub.whenIdle(roomId);

    const pending = await api<{ approvals: { id: string; action: { type: string } }[] }>(
      'GET',
      '/api/approvals?status=pending',
      ownerToken,
    );
    const approval = pending.json.approvals.find((a) => a.action.type === 'memory.write');
    expect(approval).toBeTruthy();

    const before = await api<{ results: unknown[] }>(
      'GET',
      '/api/memory/search?q=fakta%20global&scope=/global',
      ownerToken,
    );
    expect(before.json.results).toHaveLength(0);

    const decided = await api('POST', `/api/approvals/${approval!.id}/decide`, ownerToken, {
      decision: 'approve',
    });
    expect(decided.status).toBe(200);

    const after = await api<{ results: { text: string }[] }>(
      'GET',
      '/api/memory/search?q=fakta%20global&scope=/global',
      ownerToken,
    );
    expect(after.json.results.length).toBeGreaterThan(0);

    const again = await api('POST', `/api/approvals/${approval!.id}/decide`, ownerToken, {
      decision: 'approve',
    });
    expect(again.status).toBe(404);
  });
});

describe('quota guard', async () => {
  it('agent with exhausted quota does not run', async () => {
    await api('POST', `/api/agents/${agentB}/quota`, ownerToken, { remaining: 0, source: 'manual' });
    const before = await api<{ messages: unknown[] }>(
      'GET',
      `/api/rooms/${roomId}/messages?limit=500`,
      ownerToken,
    );
    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@beta lanjutkan' });
    await built.hub.whenIdle(roomId);
    const after = await api<{ messages: { senderId: string }[] }>(
      'GET',
      `/api/rooms/${roomId}/messages?limit=500`,
      ownerToken,
    );
    const newFromB = after.json.messages
      .slice(before.json.messages.length)
      .filter((m) => m.senderId === agentB);
    expect(newFromB).toHaveLength(0);
    await api('POST', `/api/agents/${agentB}/quota`, ownerToken, { remaining: 1000, source: 'manual' });
  });
});
