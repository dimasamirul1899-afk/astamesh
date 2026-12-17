import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { buildApp, type BuiltApp } from '../src/app.js';
import { createSession, createUser, createWorkspace } from '../src/users.js';
import { authenticate } from '../src/auth.js';
import { addMember, createAgent, createRoom, getMember } from '../src/store.js';
import { getHandoff, listHandoffs } from '../src/tasks.js';

let built: BuiltApp;
let base: string;
let token: string;
let userId: string;
let workspaceId: string;
let ownerAgentId: string;
let roomId: string;
const sockets: WebSocket[] = [];

beforeEach(async () => {
  built = (await buildApp({ dbPath: ':memory:', passphrase: 'paket-e-test' }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  const user = (await createUser(built.db, { email: 'e@example.com', password: 'test-password', displayName: 'E' }));
  userId = user.id;
  workspaceId = (await createWorkspace(built.db, { name: 'E', ownerUserId: userId })).id;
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

async function mkAgent(handle: string, brainConfig: Record<string, unknown> = {}): Promise<string> {
  const id = (await createAgent(built.db, {
      workspaceId, userId, handle, displayName: handle, kind: 'api', brainType: 'mock', brainConfig, permissionLevel: 4,
    })).id;
  (await addMember(built.db, roomId, id, 'member', true));
  return id;
}

function api(method: string, url: string, payload?: unknown) {
  return built.app.inject({ method: method as 'GET' | 'POST', url, headers: { authorization: `Bearer ${token}` }, payload: payload as never });
}

async function connectWs() {
  const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws?token=' + token);
  sockets.push(ws);
  const events: Record<string, unknown>[] = [];
  ws.on('message', (raw) => events.push(JSON.parse(String(raw))));
  await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  (await ws.send(JSON.stringify({ type: 'room.subscribe', roomId })));
  await (await expect.poll(() => events.some((e) => e.type === 'presence'))).toBe(true);
  await new Promise((r) => setTimeout(r, 120));
  events.length = 0;
  return events;
}

async function postText(text: string): Promise<string> {
  const res = await api('POST', `/api/rooms/${roomId}/messages`, { text });
  expect(res.statusCode).toBe(201);
  return (res.json() as { message: { id: string } }).message.id;
}

async function agentReplies(agentId: string) {
  return (await built.db.all("SELECT * FROM messages WHERE room_id = ? AND sender_id = ? AND kind = 'chat'", [roomId, agentId])) as Record<string, unknown>[];
}

describe('B12 — jeda agen per ruang', async () => {
  it('agen dijeda tidak dipilih router; dilanjutkan kembali dipilih; event member.paused terkirim', async () => {
    const a = (await mkAgent('agenjeda', { defaultReply: 'dari A' }));
    const events = await connectWs();

    const paused = await api('POST', `/api/rooms/${roomId}/members/${a}/pause`, { paused: true });
    expect(paused.statusCode).toBe(200);
    expect((await getMember(built.db, roomId, a))!.paused).toBe(true);
    await (await expect.poll(() => events.some((e) => e.type === 'member.paused' && e.paused === true))).toBe(true);

    await postText('@agenjeda halo');
    await built.hub.whenIdle(roomId);
    expect((await agentReplies(a))).toHaveLength(0);

    const resumed = await api('POST', `/api/rooms/${roomId}/members/${a}/pause`, { paused: false });
    expect(resumed.statusCode).toBe(200);
    await postText('@agenjeda halo lagi');
    await built.hub.whenIdle(roomId);
    expect((await agentReplies(a))).toHaveLength(1);
  });

  it('pause dengan body tidak valid ditolak 400; anggota asing 404', async () => {
    const bad = await api('POST', `/api/rooms/${roomId}/members/${ownerAgentId}/pause`, { paused: 'ya' });
    expect(bad.statusCode).toBe(400);
    const missing = await api('POST', `/api/rooms/${roomId}/members/tidak-ada/pause`, { paused: true });
    expect(missing.statusCode).toBe(404);
  });
});

describe('F02 — handoff terstruktur dari pesan', async () => {
  it('handoff ask dari pesan sumber: tercatat, target menjawab, roll-up tepat sekali, status completed', async () => {
    const target = (await mkAgent('targeth', { defaultReply: 'hasil kerja target' }));
    const events = await connectWs();
    const sourceId = await postText('tolong riset topik X');
    await built.hub.whenIdle(roomId);

    const res = await api('POST', '/api/handoffs', {
      roomId,
      toAgent: target,
      intent: 'ask',
      text: 'Riset topik X lalu laporkan',
      sourceMessageId: sourceId,
    });
    expect(res.statusCode).toBe(201);
    const handoff = (res.json() as { handoff: { id: string; sourceMessageId: string; messageId: string } }).handoff;
    expect(handoff.sourceMessageId).toBe(sourceId);

    await built.hub.whenIdle(roomId);
    const done = (await getHandoff(built.db, handoff.id))!;
    expect(done.status).toBe('completed');
    expect(done.resultMessageId).toBeTruthy();

    const handoffMsg = (await built.db.get('SELECT * FROM messages WHERE id = ?', [handoff.messageId])) as Record<string, unknown>;
    expect(handoffMsg.reply_to).toBe(sourceId);

    const rollups = (await built.db.all("SELECT * FROM messages WHERE room_id = ? AND kind = 'handoff' AND meta LIKE '%\"rollup\":true%'", [roomId]));
    expect(rollups).toHaveLength(1);
    await (await expect
          .poll(() => events.some((e) => e.type === 'handoff.updated' && (e.handoff as { status?: string }).status === 'completed')))
      .toBe(true);
  });

  it('pesan sumber dari ruang lain ditolak 404', async () => {
    const target = (await mkAgent('targetx', { defaultReply: 'ok' }));
    const otherRoom = (await createRoom(built.db, { workspaceId, name: 'Lain', createdBy: ownerAgentId })).id;
    (await addMember(built.db, otherRoom, ownerAgentId, 'lead', false));
    const foreign = await api('POST', `/api/rooms/${otherRoom}/messages`, { text: 'pesan ruang lain' });
    const foreignId = (foreign.json() as { message: { id: string } }).message.id;
    await built.hub.whenIdle(otherRoom);

    const res = await api('POST', '/api/handoffs', {
      roomId,
      toAgent: target,
      intent: 'ask',
      text: 'teruskan ini',
      sourceMessageId: foreignId,
    });
    expect(res.statusCode).toBe(404);
    expect((await listHandoffs(built.db, workspaceId, roomId))).toHaveLength(0);
  });

  it('intent queue saat ruang sibuk menunggu lalu selesai; saat diam langsung delivered', async () => {
    const slow = (await mkAgent('lambat', { defaultReply: 'lambat selesai', delayMs: 500 }));
    const target = (await mkAgent('antre', { defaultReply: 'antrean selesai' }));

    await postText('@lambat kerjakan');
    await new Promise((r) => setTimeout(r, 100)); // rantai sedang berjalan

    const res = await api('POST', '/api/handoffs', {
      roomId,
      toAgent: target,
      intent: 'queue',
      text: 'Kerjakan setelah rantai selesai',
    });
    expect(res.statusCode).toBe(201);
    const queued = (res.json() as { handoff: { id: string; status: string } }).handoff;
    expect(queued.status).toBe('stored');
    expect((await agentReplies(target))).toHaveLength(0);

    await built.hub.whenIdle(roomId);
    await (await expect.poll(async () => (await getHandoff(built.db, queued.id))!.status)).toBe('completed');
    const done = (await getHandoff(built.db, queued.id))!;
    const resultMsg = (await built.db.get('SELECT * FROM messages WHERE id = ?', [done.resultMessageId])) as Record<string, unknown>;
    expect(resultMsg.sender_id).toBe(target);
    // Hasil antrean datang setelah balasan agen lambat (urutan seq).
    const slowReply = (await agentReplies(slow))[0] as Record<string, unknown>;
    expect(Number(resultMsg.seq)).toBeGreaterThan(Number(slowReply.seq));

    // Ruang diam: queue langsung delivered.
    const res2 = await api('POST', '/api/handoffs', {
      roomId,
      toAgent: target,
      intent: 'queue',
      text: 'Kerjakan sekarang',
    });
    const direct = (res2.json() as { handoff: { status: string } }).handoff;
    expect(direct.status).toBe('delivered');
    await built.hub.whenIdle(roomId);
  });
});
