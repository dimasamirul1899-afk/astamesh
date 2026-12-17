import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { buildApp, type BuiltApp } from '../src/app.js';
import { createSession, createUser, createWorkspace } from '../src/users.js';
import { authenticate } from '../src/auth.js';
import { addMember, createAgent, createRoom, insertMessage, listMessages } from '../src/store.js';

let built: BuiltApp;
let base: string;
let token: string;
let userId: string;
let workspaceId: string;
let ownerAgentId: string;
let roomId: string;
const sockets: WebSocket[] = [];

beforeEach(async () => {
  built = (await buildApp({ dbPath: ':memory:', passphrase: 'paket-c-test' }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  const user = (await createUser(built.db, { email: 'c@example.com', password: 'test-password', displayName: 'C' }));
  userId = user.id;
  workspaceId = (await createWorkspace(built.db, { name: 'C', ownerUserId: userId })).id;
  token = (await createSession(built.db, userId, workspaceId)).token;
  ownerAgentId = (await authenticate(built.db, token))!.agentId;
  roomId = (await createRoom(built.db, { workspaceId, name: 'Room', createdBy: ownerAgentId })).id;
  (await addMember(built.db, roomId, ownerAgentId, 'lead', false));
});

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  await built.hub.whenIdle();
  await built.close();
});

async function seedMessages(n: number, start = 1) {
  for (let i = start; i < start + n; i++) {
    (await insertMessage(built.db, { roomId, senderId: ownerAgentId, kind: 'chat', parts: [{ type: 'text', text: `m${i}` }] }));
  }
}

async function getMessages(qs: string) {
  const res = await built.app.inject({ method: 'GET', url: `/api/rooms/${roomId}/messages?${qs}`, headers: { authorization: `Bearer ${token}` } });
  return { status: res.statusCode, json: res.json() as { messages: { seq: number }[]; page: { oldestSeq: number | null; newestSeq: number | null; hasMore: boolean } } };
}

describe('B05 — halaman riwayat pesan', async () => {
  it('205 pesan: latest 60 memberi 146–205, before melanjutkan sampai habis', async () => {
    (await seedMessages(205));
    const latest = await getMessages('latest=1&limit=60');
    expect(latest.status).toBe(200);
    expect(latest.json.messages).toHaveLength(60);
    expect(latest.json.messages[0].seq).toBe(146);
    expect(latest.json.messages[59].seq).toBe(205);
    expect(latest.json.page.hasMore).toBe(true);

    const seen = new Set(latest.json.messages.map((m) => m.seq));
    let cursor = latest.json.page.oldestSeq!;
    for (let guard = 0; guard < 10; guard++) {
      const page = await getMessages(`before_seq=${cursor}&limit=60`);
      for (const m of page.json.messages) seen.add(m.seq);
      if (!page.json.page.hasMore) break;
      cursor = page.json.page.oldestSeq!;
    }
    expect(seen.size).toBe(205);
    expect(Math.min(...seen)).toBe(1);
  });

  it('after mengejar 401 pesan yang masuk saat offline tanpa celah', async () => {
    (await seedMessages(10));
    (await seedMessages(401, 11));
    const seen: number[] = [];
    let cursor = 10;
    for (let guard = 0; guard < 10; guard++) {
      const page = await getMessages(`after_seq=${cursor}&limit=200`);
      seen.push(...page.json.messages.map((m) => m.seq));
      if (!page.json.page.hasMore) break;
      cursor = page.json.page.newestSeq!;
    }
    expect(seen).toHaveLength(401);
    expect(seen[0]).toBe(11);
    expect(seen[400]).toBe(411);
    expect(new Set(seen).size).toBe(401);
  });

  it('parameter tidak valid ditolak 400; tanpa parameter berperilaku lama', async () => {
    (await seedMessages(3));
    expect((await getMessages('after_seq=0&latest=1')).status).toBe(400);
    expect((await getMessages('limit=0')).status).toBe(400);
    expect((await getMessages('limit=501')).status).toBe(400);
    expect((await getMessages('before_seq=0')).status).toBe(400);
    expect((await getMessages('after_seq=-1')).status).toBe(400);
    const legacy = await getMessages('');
    expect(legacy.status).toBe(200);
    expect(legacy.json.messages.map((m) => m.seq)).toEqual([1, 2, 3]);
  });

  it('seen_seq hanya maju dengan seen=1 pada halaman maju', async () => {
    (await seedMessages(5));
    const seenSeq = async () =>
      ((await built.db.get('SELECT seen_seq FROM room_members WHERE room_id = ? AND agent_id = ?', [roomId, ownerAgentId])) as { seen_seq: number }).seen_seq;
    await getMessages('latest=1&limit=60');
    expect((await seenSeq())).toBe(0);
    await getMessages('latest=1&limit=60&seen=1');
    expect((await seenSeq())).toBe(5);
    (await seedMessages(2, 6));
    await getMessages('before_seq=3&limit=2&seen=1');
    expect((await seenSeq())).toBe(5);
  });
});

describe('B08 — idempotensi pengiriman', async () => {
  it('clientMessageId sama + isi sama: satu pesan, satu routing; isi beda: 409', async () => {
    const agentId = (await createAgent(built.db, { workspaceId, userId, handle: 'mockc', displayName: 'MockC', kind: 'api', brainType: 'mock' })).id;
    (await addMember(built.db, roomId, agentId, 'member', true));
    const post = (text: string) =>
      built.app.inject({
        method: 'POST',
        url: `/api/rooms/${roomId}/messages`,
        headers: { authorization: `Bearer ${token}` },
        payload: { text, clientMessageId: 'cmid-1' },
      });
    const first = await post('halo idempoten');
    expect(first.statusCode).toBe(201);
    await built.hub.whenIdle(roomId);
    const afterFirst = (await listMessages(built.db, roomId)).length;

    const retry = await post('halo idempoten');
    expect(retry.statusCode).toBe(201);
    expect((retry.json() as { message: { id: string } }).message.id).toBe((first.json() as { message: { id: string } }).message.id);
    await built.hub.whenIdle(roomId);
    expect((await listMessages(built.db, roomId))).toHaveLength(afterFirst);

    const conflict = await post('isi lain');
    expect(conflict.statusCode).toBe(409);
  });
});

describe('B06 — event terminal message.done', async () => {
  it('run selesai mengirim message.done completed dengan finalMessageId', async () => {
    const agentId = (await createAgent(built.db, { workspaceId, userId, handle: 'mockd', displayName: 'MockD', kind: 'api', brainType: 'mock', brainConfig: { defaultReply: 'MockD siap.' } })).id;
    (await addMember(built.db, roomId, agentId, 'member', true));
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws?token=' + token);
    sockets.push(ws);
    const events: Record<string, unknown>[] = [];
    ws.on('message', (raw) => events.push(JSON.parse(String(raw))));
    await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    (await ws.send(JSON.stringify({ type: 'room.subscribe', roomId })));
    await (await expect.poll(() => events.some((e) => e.type === 'presence'))).toBe(true);
    await new Promise((r) => setTimeout(r, 150));

    await built.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomId}/messages`,
      headers: { authorization: `Bearer ${token}` },
      payload: { text: '@mockd halo' },
    });
    await (await expect.poll(() => events.some((e) => e.type === 'message.done'), { timeout: 15000 })).toBe(true);
    const done = events.find((e) => e.type === 'message.done')!;
    expect(done.outcome).toBe('completed');
    expect(typeof done.finalMessageId).toBe('string');
    const created = events.filter((e) => e.type === 'message.created').map((e) => (e.message as { id: string }).id);
    expect(created).toContain(done.finalMessageId);
    // Tepat satu event terminal untuk run ini.
    expect(events.filter((e) => e.type === 'message.done')).toHaveLength(1);
  });

  it('Stop di tengah stream: message.done stopped, tanpa pesan gagal, kirim berikutnya jalan', async () => {
    const agentId = (await createAgent(built.db, {
          workspaceId, userId, handle: 'mockstop', displayName: 'MockStop', kind: 'api', brainType: 'mock',
          brainConfig: { defaultReply: 'jawaban panjang '.repeat(30), delayMs: 40, chunkSize: 8 },
        })).id;
    (await addMember(built.db, roomId, agentId, 'member', true));
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws?token=' + token);
    sockets.push(ws);
    const events: Record<string, unknown>[] = [];
    ws.on('message', (raw) => events.push(JSON.parse(String(raw))));
    await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    (await ws.send(JSON.stringify({ type: 'room.subscribe', roomId })));
    await (await expect.poll(() => events.some((e) => e.type === 'presence'))).toBe(true);
    await new Promise((r) => setTimeout(r, 150));

    await built.app.inject({ method: 'POST', url: `/api/rooms/${roomId}/messages`, headers: { authorization: `Bearer ${token}` }, payload: { text: '@mockstop mulai' } });
    await (await expect.poll(() => events.some((e) => e.type === 'message.delta'), { timeout: 10000 })).toBe(true);
    await built.app.inject({ method: 'POST', url: `/api/rooms/${roomId}/stop`, headers: { authorization: `Bearer ${token}` }, payload: {} });
    await (await expect.poll(() => events.some((e) => e.type === 'message.done'), { timeout: 10000 })).toBe(true);
    const done = events.find((e) => e.type === 'message.done')!;
    expect(done.outcome).toBe('stopped');
    await built.hub.whenIdle(roomId);
    const msgs = (await listMessages(built.db, roomId));
    expect(msgs.some((m) => m.kind === 'error')).toBe(false);

    // Pesan berikutnya tetap diproses (composer tidak terkunci).
    events.length = 0;
    await built.app.inject({ method: 'POST', url: `/api/rooms/${roomId}/messages`, headers: { authorization: `Bearer ${token}` }, payload: { text: '@mockstop lagi' } });
    await (await expect.poll(() => events.some((e) => e.type === 'message.done' && e.outcome === 'completed'), { timeout: 15000 })).toBe(true);
  });
});
