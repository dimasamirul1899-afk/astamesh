import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { buildApp, type BuiltApp } from '../src/app.js';
import { createSession, createUser, createWorkspace } from '../src/users.js';
import { authenticate } from '../src/auth.js';
import { decideApproval, getApproval, listApprovals, requestApproval } from '../src/approvals.js';
import {
  addMember,
  agentDeletionPreview,
  createAgent,
  createRoom,
  deleteAgentCascade,
  getAgent,
  getRoom,
  insertMessage,
  listMessages,
  removeMember,
} from '../src/store.js';
import { countHandoffsForTask, createTask } from '../src/tasks.js';

let built: BuiltApp;
let base: string;
let token: string;
let userId: string;
let workspaceId: string;
let ownerAgentId: string;
const sockets: WebSocket[] = [];

beforeEach(async () => {
  built = buildApp({ dbPath: ':memory:', passphrase: 'paket-ab-test' });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  const user = createUser(built.db, { email: 'ab@example.com', password: 'test-password', displayName: 'AB' });
  userId = user.id;
  workspaceId = createWorkspace(built.db, { name: 'AB', ownerUserId: userId }).id;
  token = createSession(built.db, userId, workspaceId).token;
  ownerAgentId = authenticate(built.db, token)!.agentId;
});

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  await built.hub.whenIdle();
  await built.close();
});

function mkAgent(handle: string): string {
  return createAgent(built.db, {
    workspaceId,
    userId,
    handle,
    displayName: handle,
    kind: 'api',
    brainType: 'mock',
  }).id;
}

async function connect(credential = token) {
  const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws?token=' + credential);
  sockets.push(ws);
  const events: Record<string, unknown>[] = [];
  ws.on('message', (raw) => events.push(JSON.parse(String(raw))));
  await new Promise<void>((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  await expect.poll(() => events.some((e) => e.type === 'presence')).toBe(true);
  events.length = 0;
  return { ws, events };
}

describe('B01 — ruang tim tidak ikut terhapus bersama agen terakhir', () => {
  it('ruang tim yang menyusut jadi satu agen tetap bertahan beserta pesannya', () => {
    const a = mkAgent('agen-a');
    const b = mkAgent('agen-b');
    const room = createRoom(built.db, { workspaceId, name: 'Tim', createdBy: ownerAgentId });
    addMember(built.db, room.id, ownerAgentId, 'lead', false);
    addMember(built.db, room.id, a, 'member', true);
    addMember(built.db, room.id, b, 'member', true);
    insertMessage(built.db, { roomId: room.id, senderId: a, kind: 'chat', parts: [{ type: 'text', text: 'riwayat tim' }] });
    removeMember(built.db, room.id, b);

    const preview = agentDeletionPreview(built.db, getAgent(built.db, a)!);
    expect(preview.privateRooms).toHaveLength(0);
    expect(preview.keptSoleRooms.map((r) => r.id)).toContain(room.id);

    const result = deleteAgentCascade(built.db, getAgent(built.db, a)!);
    expect(result.privateRoomIds).toHaveLength(0);
    expect(getRoom(built.db, room.id)).not.toBeNull();
    expect(listMessages(built.db, room.id)).toHaveLength(1);
  });

  it('ruang bertanda pribadi terhapus, dan penanda lepas permanen saat agen lain masuk', () => {
    const a = mkAgent('solo-a');
    const b = mkAgent('solo-b');
    const room = createRoom(built.db, { workspaceId, name: 'Pribadi A', createdBy: ownerAgentId, privateAgentId: a });
    addMember(built.db, room.id, ownerAgentId, 'lead', false);
    addMember(built.db, room.id, a, 'member', true);
    insertMessage(built.db, { roomId: room.id, senderId: a, kind: 'chat', parts: [{ type: 'text', text: 'rahasia' }] });

    // Agen lain masuk → penanda lepas; mengeluarkannya tidak mengaktifkan lagi.
    addMember(built.db, room.id, b, 'member', true);
    removeMember(built.db, room.id, b);
    const row = built.db.prepare('SELECT private_agent_id FROM rooms WHERE id = ?').get(room.id) as { private_agent_id: string | null };
    expect(row.private_agent_id).toBeNull();

    const result = deleteAgentCascade(built.db, getAgent(built.db, a)!);
    expect(result.privateRoomIds).toHaveLength(0);
    expect(getRoom(built.db, room.id)).not.toBeNull();
    expect(listMessages(built.db, room.id)).toHaveLength(1);

    // Ruang bertanda yang tetap solo benar-benar terhapus.
    const c = mkAgent('solo-c');
    const room2 = createRoom(built.db, { workspaceId, name: 'Pribadi C', createdBy: ownerAgentId, privateAgentId: c });
    addMember(built.db, room2.id, ownerAgentId, 'lead', false);
    addMember(built.db, room2.id, c, 'member', true);
    const result2 = deleteAgentCascade(built.db, getAgent(built.db, c)!);
    expect(result2.privateRoomIds).toContain(room2.id);
    expect(getRoom(built.db, room2.id)).toBeNull();
  });
});

describe('B02 — event penghapusan agen terbatas workspace', () => {
  it('hanya workspace asal yang menerima agent.deleted; tanpa konteks dibuang', async () => {
    const { events } = await connect();
    const otherWs = createWorkspace(built.db, { name: 'Lain', ownerUserId: userId }).id;
    const otherToken = createSession(built.db, userId, otherWs).token;
    const other = await connect(otherToken);

    built.ws.broadcast({ type: 'agent.deleted', agentId: 'x', privateRoomIds: [] }, workspaceId);
    await expect.poll(() => events.some((e) => e.type === 'agent.deleted')).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    expect(other.events.some((e) => e.type === 'agent.deleted')).toBe(false);

    // Tanpa konteks workspace: tidak dikirim ke siapa pun.
    events.length = 0;
    built.ws.broadcast({ type: 'agent.deleted', agentId: 'y', privateRoomIds: [] });
    await new Promise((r) => setTimeout(r, 200));
    expect(events.some((e) => e.type === 'agent.deleted')).toBe(false);
  });
});

describe('B03 — persetujuan handoff tambahan tereksekusi tepat sekali', () => {
  it('handoff keempat terkirim tanpa pending pengganti; klik kedua tidak menambah', async () => {
    const from = mkAgent('pengirim');
    const to = mkAgent('penerima');
    const room = createRoom(built.db, { workspaceId, name: 'Handoff', createdBy: ownerAgentId });
    addMember(built.db, room.id, ownerAgentId, 'lead', false);
    addMember(built.db, room.id, from, 'member', true);
    addMember(built.db, room.id, to, 'member', true);
    const task = createTask(built.db, { workspaceId, roomId: room.id, title: 'Tugas' });

    for (let i = 0; i < 3; i++) {
      const r = await built.hub.createHandoff({ roomId: room.id, fromAgent: from, toAgent: to, intent: 'tell', taskId: task.id, text: `h${i}` });
      expect(r.handoff).toBeTruthy();
    }
    const fourth = await built.hub.createHandoff({ roomId: room.id, fromAgent: from, toAgent: to, intent: 'tell', taskId: task.id, text: 'h3' });
    expect(fourth.approval).toBeTruthy();
    expect(countHandoffsForTask(built.db, task.id)).toBe(3);

    const decided = decideApproval(built.db, fourth.approval!.id, 'approve', ownerAgentId)!;
    await built.hub.executeApproval(decided);
    expect(countHandoffsForTask(built.db, task.id)).toBe(4);
    expect(listApprovals(built.db, workspaceId, 'pending')).toHaveLength(0);
    const executedRow = built.db.prepare('SELECT executed_at FROM approvals WHERE id = ?').get(fourth.approval!.id) as { executed_at: string | null };
    expect(executedRow.executed_at).toBeTruthy();

    // Eksekusi kedua (klik ganda) tidak menambah handoff kelima.
    await built.hub.executeApproval(decided);
    expect(countHandoffsForTask(built.db, task.id)).toBe(4);

    // Permintaan kelima tetap butuh izin baru.
    const fifth = await built.hub.createHandoff({ roomId: room.id, fromAgent: from, toAgent: to, intent: 'tell', taskId: task.id, text: 'h4' });
    expect(fifth.approval).toBeTruthy();
    expect(countHandoffsForTask(built.db, task.id)).toBe(4);
  });
});

describe('B04 — keputusan persetujuan disiarkan dan kedaluwarsa dihormati', () => {
  it('penolakan menghasilkan event approval.decided', async () => {
    const { events } = await connect();
    const approval = requestApproval(built.db, {
      workspaceId,
      roomId: null,
      requestedBy: ownerAgentId,
      action: { type: 'memory.write', summary: 'uji', params: { scope: '/global', text: 'x' } },
    });
    const res = await built.app.inject({
      method: 'POST',
      url: `/api/approvals/${approval.id}/decide`,
      headers: { authorization: `Bearer ${token}` },
      payload: { decision: 'reject' },
    });
    expect(res.statusCode).toBe(200);
    await expect
      .poll(() => events.some((e) => e.type === 'approval.decided' && (e.approval as { status?: string })?.status === 'rejected'))
      .toBe(true);
  });

  it('persetujuan kedaluwarsa tidak bisa disetujui dan berstatus expired', async () => {
    const approval = requestApproval(built.db, {
      workspaceId,
      roomId: null,
      requestedBy: ownerAgentId,
      action: { type: 'memory.write', summary: 'uji', params: { scope: '/global', text: 'y' } },
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const res = await built.app.inject({
      method: 'POST',
      url: `/api/approvals/${approval.id}/decide`,
      headers: { authorization: `Bearer ${token}` },
      payload: { decision: 'approve' },
    });
    expect(res.statusCode).toBe(410);
    expect(getApproval(built.db, approval.id)!.status).toBe('expired');
    const expiredRow = built.db.prepare('SELECT executed_at FROM approvals WHERE id = ?').get(approval.id) as { executed_at: string | null };
    expect(expiredRow.executed_at).toBeNull();
  });

  it('izin CLI per permintaan: pemicu berbeda menghasilkan persetujuan berbeda', () => {
    const mk = (triggerMessageId: string) =>
      requestApproval(built.db, {
        workspaceId,
        roomId: null,
        requestedBy: ownerAgentId,
        action: { type: 'cli.run', summary: 'cli', params: { agentId: 'a1', triggerMessageId, command: 'echo', args: [] } },
      });
    const first = mk('msg-1');
    const second = mk('msg-2');
    expect(second.id).not.toBe(first.id);
    expect(listApprovals(built.db, workspaceId, 'pending')).toHaveLength(2);
  });
});
