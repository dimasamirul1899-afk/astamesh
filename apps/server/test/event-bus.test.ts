// Tahap 3 Skala: bus event lokal vs Redis antar-instance.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { buildApp, type BuiltApp } from '../src/app.js';
import { createEventBus, type BusEnvelope } from '../src/event-bus.js';

const REDIS_URL = process.env.REDIS_URL;
const DB_URL = process.env.ASTAMESH_DB_URL;

function collect(bus: Awaited<ReturnType<typeof createEventBus>>): BusEnvelope[] {
  const got: BusEnvelope[] = [];
  bus.subscribe((env) => {
    got.push(env);
  });
  return got;
}

async function waitFor(pred: () => boolean, timeoutMs = 60_000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('bus lokal (tanpa Redis)', () => {
  it('publish mengantar ke handler lokal; presence & kunci lokal', async () => {
    const bus = await createEventBus();
    const got = collect(bus);
    await bus.publishBroadcast({ type: 'error', roomId: null, message: 'halo' });
    await bus.publishToUser('u1', { type: 'error', roomId: null, message: 'khusus' });
    expect(got).toHaveLength(2);
    expect(got[0].kind).toBe('broadcast');
    expect(got[1]).toMatchObject({ kind: 'user', userId: 'u1' });
    expect(bus.distributed).toBe(false);
    expect(await bus.acquireRoomLock('r1')).toBe('local');
    await bus.presenceUp('c1', { userId: 'u1', workspaceId: 'w1' });
    expect(await bus.presenceCount()).toBe(1);
    await bus.presenceDown('c1');
    expect(await bus.presenceCount()).toBe(0);
    await bus.close();
  });
});

describe.skipIf(!REDIS_URL)('bus Redis antar-instance', () => {
  it('broadcast, user, dan kontrol menyeberang; asal tidak dobel', async () => {
    const a = await createEventBus(REDIS_URL);
    const b = await createEventBus(REDIS_URL);
    try {
      const gotA = collect(a);
      const gotB = collect(b);
      await a.publishBroadcast({ type: 'error', roomId: 'r9', message: 'dari A' }, 'ws1');
      await waitFor(() => gotB.length === 1);
      expect(gotB[0]).toMatchObject({ kind: 'broadcast', scopeWorkspaceId: 'ws1' });
      // Asal menerima tepat sekali (antar lokal, gema Redis diabaikan).
      expect(gotA).toHaveLength(1);

      await b.publishToUser('u7', { type: 'error', roomId: null, message: 'untuk u7' });
      await waitFor(() => gotA.length === 2);
      expect(gotA[1]).toMatchObject({ kind: 'user', userId: 'u7' });

      await a.publishControl('stop-room', { roomId: 'r9' });
      await waitFor(() => gotB.some((e) => e.kind === 'control'));
      expect(gotB.find((e) => e.kind === 'control')).toMatchObject({ action: 'stop-room', roomId: 'r9' });
    } finally {
      await a.close();
      await b.close();
    }
  });

  it('kunci ruang eksklusif antar instance dan bebas setelah rilis', async () => {
    const a = await createEventBus(REDIS_URL);
    const b = await createEventBus(REDIS_URL);
    try {
      const tokenA = await a.acquireRoomLock('ruang-kunci');
      expect(tokenA).toBeTruthy();
      expect(await b.acquireRoomLock('ruang-kunci')).toBeNull();
      await a.releaseRoomLock('ruang-kunci', tokenA!);
      const tokenB = await b.acquireRoomLock('ruang-kunci');
      expect(tokenB).toBeTruthy();
      await b.releaseRoomLock('ruang-kunci', tokenB!);
    } finally {
      await a.close();
      await b.close();
    }
  });

  it('registry presence terlihat lintas instance', async () => {
    const a = await createEventBus(REDIS_URL);
    const b = await createEventBus(REDIS_URL);
    try {
      const before = await b.presenceCount();
      await a.presenceUp('conn-uji', { userId: 'u1', workspaceId: 'w1' });
      expect(await b.presenceCount()).toBe(before + 1);
      await a.presenceDown('conn-uji');
      expect(await b.presenceCount()).toBe(before);
    } finally {
      await a.close();
      await b.close();
    }
  });
});

describe.skipIf(!REDIS_URL)('dua engine satu basis data + Redis', () => {
  let appA: BuiltApp;
  let appB: BuiltApp;
  let baseA: string;
  let baseB: string;
  let ws: WebSocket | null = null;

  afterAll(async () => {
    ws?.close();
    await appA?.close();
    await appB?.close();
  });

  it('event pesan dari engine A sampai ke klien WS engine B; agent menjawab sekali', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'astamesh-bus-'));
    // Lewat dbPath saja: mode PG test memetakan path yang sama ke skema
    // yang sama (segar per proses). dbUrl langsung memakai skema public
    // persisten sehingga run kedua menabrak handle lama.
    const shared = { dbPath: join(dir, 'engine.db') };
    appA = await buildApp({ ...shared, redisUrl: REDIS_URL, passphrase: 'uji-pass' });
    appB = await buildApp({ ...shared, redisUrl: REDIS_URL, passphrase: 'uji-pass' });
    await appA.app.listen({ port: 0, host: '127.0.0.1' });
    await appB.app.listen({ port: 0, host: '127.0.0.1' });
    baseA = `http://127.0.0.1:${(appA.app.server.address() as { port: number }).port}`;
    baseB = `http://127.0.0.1:${(appB.app.server.address() as { port: number }).port}`;

    const api = async (base: string, method: string, path: string, token?: string, body?: unknown) => {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, never> };
    };

    const login = await api(baseA, 'POST', '/api/auth/login', undefined, { passphrase: 'uji-pass' });
    const token = (login.json as { token: string }).token;
    const agent = await api(baseA, 'POST', '/api/agents', token, {
      handle: 'busbot',
      displayName: 'BusBot',
      brainType: 'mock',
      permissionLevel: 3,
      brainConfig: { defaultReply: 'BusBot menjawab.' },
    });
    const agentId = (agent.json as { agent: { id: string } }).agent.id;
    const room = await api(baseA, 'POST', '/api/rooms', token, { name: 'Ruang Bus', memberIds: [agentId] });
    const roomId = (room.json as { room: { id: string } }).room.id;

    const events: Record<string, unknown>[] = [];
    ws = new WebSocket(`${baseB.replace('http', 'ws')}/ws?token=${token}`);
    // Handler dipasang sebelum open agar frame presence tidak hilang.
    ws.on('message', (raw) => events.push(JSON.parse(String(raw)) as Record<string, unknown>));
    await new Promise<void>((resolve, reject) => {
      ws!.once('open', resolve);
      ws!.once('error', reject);
    });
    ws.send(JSON.stringify({ type: 'room.subscribe', roomId }));
    await waitFor(() => events.some((e) => e.type === 'room.subscribed'), 120_000);

    const sent = await api(baseA, 'POST', `/api/rooms/${roomId}/messages`, token, { text: '@busbot halo lintas engine' });
    expect(sent.status).toBe(201);

    await waitFor(
      () =>
        events.some(
          (e) =>
            e.type === 'message.created' &&
            (e.message as { senderId?: string } | undefined)?.senderId === agentId,
        ),
      120_000,
    );
    // Beri waktu bila ada pemrosesan ganda, lalu pastikan tepat satu balasan.
    await new Promise((r) => setTimeout(r, 1500));
    const msgs = await api(baseB, 'GET', `/api/rooms/${roomId}/messages`, token);
    const list = (msgs.json as { messages: { senderId: string; kind: string }[] }).messages;
    expect(list.filter((m) => m.senderId === agentId)).toHaveLength(1);
    expect(await appA.bus.presenceCount()).toBeGreaterThanOrEqual(1);
  }, 300_000);
});
