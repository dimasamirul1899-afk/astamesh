import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { buildApp, type BuiltApp } from '../src/app.js';
import { createSession, createUser, createWorkspace, deleteAllSessions, setSessionWorkspace } from '../src/users.js';
import { authenticate, hashToken, issueToken, revokeAgentTokens } from '../src/auth.js';
import { createAgent, createRoom, insertMessage, listMessages } from '../src/store.js';

let built: BuiltApp;
let base: string;
let token: string;
let userId: string;
let workspaceId: string;
let agentId: string;
let roomId: string;
const sockets: WebSocket[] = [];

beforeEach(async () => {
  built = (await buildApp({ dbPath: ':memory:', passphrase: 'boundary-test' }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  const user = (await createUser(built.db, { email: 'boundary@example.com', password: 'test-password', displayName: 'Boundary' }));
  userId = user.id;
  workspaceId = (await createWorkspace(built.db, { name: 'Boundary', ownerUserId: userId })).id;
  token = (await createSession(built.db, userId, workspaceId)).token;
  agentId = (await authenticate(built.db, token))!.agentId;
  roomId = (await createRoom(built.db, { workspaceId, name: 'Room', createdBy: agentId })).id;
});

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  await built.hub.whenIdle();
  await built.close();
});

async function connect(credential = token) {
  const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws?token=' + credential);
  sockets.push(ws);
  const events: Record<string, unknown>[] = [];
  ws.on('message', raw => events.push(JSON.parse(String(raw))));
  await new Promise<void>((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  await (await expect.poll(() => events.some(e => e.type === 'presence'))).toBe(true);
  events.length = 0;
  return { ws, events };
}

async function post(text: string, replyTo?: string) {
  return built.app.inject({
    method: 'POST', url: `/api/rooms/${roomId}/messages`,
    headers: { authorization: `Bearer ${token}` }, payload: { text, replyTo },
  });
}

describe('live WebSocket authorization', async () => {
  it('allows a valid session to send messages', async () => {
    const { ws } = await connect();
    (await ws.send(JSON.stringify({ type: 'message.send', roomId, text: 'allowed' })));
    await (await expect.poll(async () => (await listMessages(built.db, roomId)).length)).toBe(1);
    expect((await listMessages(built.db, roomId))[0].parts).toEqual([{ type: 'text', text: 'allowed' }]);
  });

  it('rejects sending on a connection opened before logout', async () => {
    const { ws } = await connect();
    const logout = await built.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { authorization: `Bearer ${token}` } });
    expect(logout.statusCode).toBe(200);
    (await ws.send(JSON.stringify({ type: 'message.send', roomId, text: 'after logout' })));
    await (await expect.poll(async () => ws.readyState === WebSocket.CLOSED || (await listMessages(built.db, roomId)).length > 0)).toBe(true);
    expect((await listMessages(built.db, roomId))).toHaveLength(0);
    await (await expect.poll(() => ws.readyState)).toBe(WebSocket.CLOSED);
  });

  it.each(['password reset', 'API token revoked', 'workspace switched'])(
    'stops outgoing workspace events when %s', async reason => {
      const credential = reason === 'API token revoked' ? (await issueToken(built.db, agentId, ['*'])) : token;
      const { ws, events } = await connect(credential);
      if (reason === 'password reset') (await deleteAllSessions(built.db, userId));
      if (reason === 'API token revoked') (await revokeAgentTokens(built.db, agentId));
      if (reason === 'workspace switched') {
        const next = (await createWorkspace(built.db, { name: 'Next', ownerUserId: userId }));
        (await setSessionWorkspace(built.db, (await authenticate(built.db, token))!.sessionId!, next.id));
      }
      (await built.ws.broadcast({ type: 'agent.status', agentId, status: 'busy' }));
      await (await expect.poll(() => ws.readyState === WebSocket.CLOSED || events.length > 0)).toBe(true);
      expect(events).toHaveLength(0);
      await (await expect.poll(() => ws.readyState)).toBe(WebSocket.CLOSED);
    },
  );

  it('stops outgoing workspace events when the session expiry passes', async () => {
    // expires_at tidak pernah ditulis ulang sesudah sesi dibuat; yang
    // terjadi di produksi adalah waktu melewati expires_at. Cache auth
    // menyimpan expires_at sesi dan menolak entri yang sudah lewat.
    (await built.db.run('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', [new Date(Date.now() + 400).toISOString(), hashToken(token)]));
    const { ws, events } = await connect();
    await new Promise((r) => setTimeout(r, 600));
    (await built.ws.broadcast({ type: 'agent.status', agentId, status: 'busy' }));
    await (await expect.poll(() => ws.readyState === WebSocket.CLOSED || events.length > 0)).toBe(true);
    expect(events).toHaveLength(0);
    await (await expect.poll(() => ws.readyState)).toBe(WebSocket.CLOSED);
  });

  it('stops outgoing workspace events within the auth-cache TTL when membership is removed', async () => {
    // Penghapusan keanggotaan tidak punya jalur mutasi produksi yang
    // memancarkan invalidasi (tidak ada rute hapus member workspace);
    // fanout memakai cache auth 5 detik, jadi penghentian terikat TTL.
    // Aksi klien (kirim pesan) tetap segar seketika — lihat test peran.
    const { ws, events } = await connect();
    (await built.db.run('DELETE FROM workspace_members WHERE user_id = ?', [userId]));
    const deadline = Date.now() + 8_000;
    while (ws.readyState !== WebSocket.CLOSED && Date.now() < deadline) {
      (await built.ws.broadcast({ type: 'agent.status', agentId, status: 'busy' }));
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(ws.readyState).toBe(WebSocket.CLOSED);
    const deliveredAfterClose = events.length;
    (await built.ws.broadcast({ type: 'agent.status', agentId, status: 'online' }));
    await new Promise((r) => setTimeout(r, 300));
    expect(events).toHaveLength(deliveredAfterClose);
  }, 15_000);

  it('does not deliver device events to a revoked user session', async () => {
    const { ws, events } = await connect();
    (await deleteAllSessions(built.db, userId));
    (await built.ws.sendToUser(userId, { type: 'device.presence', deviceId: 'test-device', online: true, lastSeenAt: null }));
    await (await expect.poll(() => ws.readyState === WebSocket.CLOSED || events.length > 0)).toBe(true);
    expect(events).toHaveLength(0);
  });

  it('refreshes a downgraded role before accepting messages', async () => {
    // Ruang pribadi agent lain: owner lolos lewat bypass peran, member
    // yang diturunkan perannya harus ditolak — membuktikan peran segar
    // dibaca ulang, bukan peran lama saat koneksi dibuka.
    const other = (await createAgent(built.db, { workspaceId, handle: 'lain', displayName: 'Lain', avatarHue: 10, brainType: 'mock' }));
    (await built.db.run('UPDATE rooms SET private_agent_id = ? WHERE id = ?', [other.id, roomId]));
    const { ws, events } = await connect();
    (await built.db.run("UPDATE workspace_members SET role = 'member' WHERE workspace_id = ? AND user_id = ?", [workspaceId, userId]));
    (await ws.send(JSON.stringify({ type: 'message.send', roomId, text: 'old owner privileges' })));
    await (await expect.poll(async () => events.some(e => e.type === 'error') || (await listMessages(built.db, roomId)).length > 0)).toBe(true);
    expect((await listMessages(built.db, roomId))).toHaveLength(0);
    expect(events.some(e => e.type === 'error')).toBe(true);
  });

  it('drops old room subscriptions when the session switches workspace', async () => {
    const { ws, events } = await connect();
    (await ws.send(JSON.stringify({ type: 'room.subscribe', roomId })));
    (await ws.send(JSON.stringify({ type: 'room.typing', roomId, typing: true })));
    await (await expect.poll(() => events.some(e => e.type === 'room.typing'))).toBe(true);
    events.length = 0;
    const next = (await createWorkspace(built.db, { name: 'Next', ownerUserId: userId }));
    (await setSessionWorkspace(built.db, (await authenticate(built.db, token))!.sessionId!, next.id));
    (await built.ws.broadcast({ type: 'room.typing', roomId, agentId, typing: true }));
    await (await expect.poll(() => ws.readyState === WebSocket.CLOSED || events.length > 0)).toBe(true);
    expect(events).toHaveLength(0);
  });
});

describe('message reply boundaries', async () => {
  it('accepts a reply to a message in the same room', async () => {
    const parent = (await insertMessage(built.db, { roomId, senderId: agentId, kind: 'chat', parts: [{ type: 'text', text: 'parent' }] }));
    const response = await post('reply', parent.id);
    expect(response.statusCode).toBe(201);
    expect(response.json().message.replyTo).toBe(parent.id);
    expect(response.json().message.hop).toBe(1);
  });

  it.each(['another room', 'another workspace', 'missing message', 'empty ID'])('rejects a reply referencing %s without storing it', async target => {
    let parentId = target === 'empty ID' ? '' : 'missing-parent';
    if (target === 'another room' || target === 'another workspace') {
      const parentWorkspace = target === 'another workspace'
        ? (await createWorkspace(built.db, { name: 'Other', ownerUserId: userId })).id : workspaceId;
      const otherRoom = (await createRoom(built.db, { workspaceId: parentWorkspace, name: 'Other room', createdBy: agentId }));
      parentId = (await insertMessage(built.db, { roomId: otherRoom.id, senderId: agentId, kind: 'chat', parts: [{ type: 'text', text: 'private parent' }] })).id;
    }
    const response = await post('invalid reply', parentId);
    expect(response.statusCode).toBe(404);
    expect((await listMessages(built.db, roomId))).toHaveLength(0);
  });

  it('also rejects cross-room replies sent through WebSocket', async () => {
    const other = (await createRoom(built.db, { workspaceId, name: 'Other', createdBy: agentId }));
    const parent = (await insertMessage(built.db, { roomId: other.id, senderId: agentId, kind: 'chat', parts: [{ type: 'text', text: 'parent' }] }));
    const { ws, events } = await connect();
    (await ws.send(JSON.stringify({ type: 'message.send', roomId, text: 'invalid reply', replyTo: parent.id })));
    await (await expect.poll(async () => events.some(e => e.type === 'error') || (await listMessages(built.db, roomId)).length > 0)).toBe(true);
    expect((await listMessages(built.db, roomId))).toHaveLength(0);
    expect(events.some(e => e.type === 'error')).toBe(true);
  });

  it('rejects an empty reply ID through WebSocket', async () => {
    const { ws, events } = await connect();
    (await ws.send(JSON.stringify({ type: 'message.send', roomId, text: 'invalid reply', replyTo: '' })));
    await (await expect.poll(async () => events.some(e => e.type === 'error') || (await listMessages(built.db, roomId)).length > 0)).toBe(true);
    expect((await listMessages(built.db, roomId))).toHaveLength(0);
    expect(events.some(e => e.type === 'error')).toBe(true);
  });
});
