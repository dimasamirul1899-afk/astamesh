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
  built = buildApp({ dbPath: ':memory:', passphrase: 'paket-e-test' });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  const user = createUser(built.db, { email: 'e@example.com', password: 'test-password', displayName: 'E' });
  userId = user.id;
  workspaceId = createWorkspace(built.db, { name: 'E', ownerUserId: userId }).id;
  token = createSession(built.db, userId, workspaceId).token;
  ownerAgentId = authenticate(built.db, token)!.agentId;
  roomId = createRoom(built.db, { workspaceId, name: 'Room', createdBy: ownerAgentId }).id;
  addMember(built.db, roomId, ownerAgentId, 'lead', false);
});

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  await built.hub.whenIdle();
  await built.close();
});

function mkAgent(handle: string, brainConfig: Record<string, unknown> = {}): string {
  const id = createAgent(built.db, {
    workspaceId, userId, handle, displayName: handle, kind: 'api', brainType: 'mock', brainConfig, permissionLevel: 4,
  }).id;
  addMember(built.db, roomId, id, 'member', true);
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
  ws.send(JSON.stringify({ type: 'room.subscribe', roomId }));
  await expect.poll(() => events.some((e) => e.type === 'presence')).toBe(true);
  await new Promise((r) => setTimeout(r, 120));
  events.length = 0;
  return events;
}

async function postText(text: string): Promise<string> {
  const res = await api('POST', `/api/rooms/${roomId}/messages`, { text });
  expect(res.statusCode).toBe(201);
  return (res.json() as { message: { id: string } }).message.id;
}

function agentReplies(agentId: string) {
  return built.db
    .prepare("SELECT * FROM messages WHERE room_id = ? AND sender_id = ? AND kind = 'chat'")
    .all(roomId, agentId) as Record<string, unknown>[];
}

describe('B12 — jeda agen per ruang', () => {
  it('agen dijeda tidak dipilih router; dilanjutkan kembali dipilih; event member.paused terkirim', async () => {
    const a = mkAgent('agenjeda', { defaultReply: 'dari A' });
    const events = await connectWs();

    const paused = await api('POST', `/api/rooms/${roomId}/members/${a}/pause`, { paused: true });
    expect(paused.statusCode).toBe(200);
    expect(getMember(built.db, roomId, a)!.paused).toBe(true);
    await expect.poll(() => events.some((e) => e.type === 'member.paused' && e.paused === true)).toBe(true);

    await postText('@agenjeda halo');
    await built.hub.whenIdle(roomId);
    expect(agentReplies(a)).toHaveLength(0);

    const resumed = await api('POST', `/api/rooms/${roomId}/members/${a}/pause`, { paused: false });
    expect(resumed.statusCode).toBe(200);
    await postText('@agenjeda halo lagi');
    await built.hub.whenIdle(roomId);
    expect(agentReplies(a)).toHaveLength(1);
  });

  it('pause dengan body tidak valid ditolak 400; anggota asing 404', async () => {
    const bad = await api('POST', `/api/rooms/${roomId}/members/${ownerAgentId}/pause`, { paused: 'ya' });
    expect(bad.statusCode).toBe(400);
    const missing = await api('POST', `/api/rooms/${roomId}/members/tidak-ada/pause`, { paused: true });
    expect(missing.statusCode).toBe(404);
  });
});

describe('F02 — handoff terstruktur dari pesan', () => {
  it('handoff ask dari pesan sumber: tercatat, target menjawab, roll-up tepat sekali, status completed', async () => {
    const target = mkAgent('targeth', { defaultReply: 'hasil kerja target' });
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
    const done = getHandoff(built.db, handoff.id)!;
    expect(done.status).toBe('completed');
    expect(done.resultMessageId).toBeTruthy();

    const handoffMsg = built.db.prepare('SELECT * FROM messages WHERE id = ?').get(handoff.messageId) as Record<string, unknown>;
    expect(handoffMsg.reply_to).toBe(sourceId);

    const rollups = built.db
      .prepare("SELECT * FROM messages WHERE room_id = ? AND kind = 'handoff' AND meta LIKE '%\"rollup\":true%'")
      .all(roomId);
    expect(rollups).toHaveLength(1);
    await expect
      .poll(() => events.some((e) => e.type === 'handoff.updated' && (e.handoff as { status?: string }).status === 'completed'))
      .toBe(true);
  });

  it('pesan sumber dari ruang lain ditolak 404', async () => {
    const target = mkAgent('targetx', { defaultReply: 'ok' });
    const otherRoom = createRoom(built.db, { workspaceId, name: 'Lain', createdBy: ownerAgentId }).id;
    addMember(built.db, otherRoom, ownerAgentId, 'lead', false);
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
    expect(listHandoffs(built.db, workspaceId, roomId)).toHaveLength(0);
  });

  it('intent queue saat ruang sibuk menunggu lalu selesai; saat diam langsung delivered', async () => {
    const slow = mkAgent('lambat', { defaultReply: 'lambat selesai', delayMs: 500 });
    const target = mkAgent('antre', { defaultReply: 'antrean selesai' });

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
    expect(agentReplies(target)).toHaveLength(0);

    await built.hub.whenIdle(roomId);
    await expect.poll(() => getHandoff(built.db, queued.id)!.status).toBe('completed');
    const done = getHandoff(built.db, queued.id)!;
    const resultMsg = built.db.prepare('SELECT * FROM messages WHERE id = ?').get(done.resultMessageId) as Record<string, unknown>;
    expect(resultMsg.sender_id).toBe(target);
    // Hasil antrean datang setelah balasan agen lambat (urutan seq).
    const slowReply = agentReplies(slow)[0] as Record<string, unknown>;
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
