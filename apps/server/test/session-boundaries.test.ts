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
  built = buildApp({ dbPath: ':memory:', passphrase: 'boundary-test' });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  const user = createUser(built.db, { email: 'boundary@example.com', password: 'test-password', displayName: 'Boundary' });
  userId = user.id;
  workspaceId = createWorkspace(built.db, { name: 'Boundary', ownerUserId: userId }).id;
  token = createSession(built.db, userId, workspaceId).token;
  agentId = authenticate(built.db, token)!.agentId;
  roomId = createRoom(built.db, { workspaceId, name: 'Room', createdBy: agentId }).id;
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
  await expect.poll(() => events.some(e => e.type === 'presence')).toBe(true);
  events.length = 0;
  return { ws, events };
}

async function post(text: string, replyTo?: string) {
  return built.app.inject({
    method: 'POST', url: `/api/rooms/${roomId}/messages`,
    headers: { authorization: `Bearer ${token}` }, payload: { text, replyTo },
  });
}

describe('live WebSocket authorization', () => {
  it('allows a valid session to send messages', async () => {
    const { ws } = await connect();
    ws.send(JSON.stringify({ type: 'message.send', roomId, text: 'allowed' }));
    await expect.poll(() => listMessages(built.db, roomId).length).toBe(1);
    expect(listMessages(built.db, roomId)[0].parts).toEqual([{ type: 'text', text: 'allowed' }]);
  });

  it('rejects sending on a connection opened before logout', async () => {
    const { ws } = await connect();
    const logout = await built.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { authorization: `Bearer ${token}` } });
    expect(logout.statusCode).toBe(200);
    ws.send(JSON.stringify({ type: 'message.send', roomId, text: 'after logout' }));
    await expect.poll(() => ws.readyState === WebSocket.CLOSED || listMessages(built.db, roomId).length > 0).toBe(true);
    expect(listMessages(built.db, roomId)).toHaveLength(0);
    await expect.poll(() => ws.readyState).toBe(WebSocket.CLOSED);
  });

  it.each(['expired', 'password reset', 'API token revoked', 'workspace switched', 'membership removed'])(
    'stops outgoing workspace events when %s', async reason => {
      const credential = reason === 'API token revoked' ? issueToken(built.db, agentId, ['*']) : token;
      const { ws, events } = await connect(credential);
      if (reason === 'expired') built.db.prepare("UPDATE sessions SET expires_at = '2000-01-01T00:00:00.000Z' WHERE token_hash = ?").run(hashToken(token));
      if (reason === 'password reset') deleteAllSessions(built.db, userId);
      if (reason === 'API token revoked') revokeAgentTokens(built.db, agentId);
      if (reason === 'workspace switched') {
        const next = createWorkspace(built.db, { name: 'Next', ownerUserId: userId });
        setSessionWorkspace(built.db, authenticate(built.db, token)!.sessionId!, next.id);
      }
      if (reason === 'membership removed') built.db.prepare('DELETE FROM workspace_members WHERE user_id = ?').run(userId);
      built.ws.broadcast({ type: 'agent.status', agentId, status: 'busy' });
      await expect.poll(() => ws.readyState === WebSocket.CLOSED || events.length > 0).toBe(true);
      expect(events).toHaveLength(0);
      await expect.poll(() => ws.readyState).toBe(WebSocket.CLOSED);
    },
  );

  it('does not deliver device events to a revoked user session', async () => {
    const { ws, events } = await connect();
    deleteAllSessions(built.db, userId);
    built.ws.sendToUser(userId, { type: 'device.presence', deviceId: 'test-device', online: true, lastSeenAt: null });
    await expect.poll(() => ws.readyState === WebSocket.CLOSED || events.length > 0).toBe(true);
    expect(events).toHaveLength(0);
  });

  it('refreshes a downgraded role before accepting messages', async () => {
    // Ruang pribadi agent lain: owner lolos lewat bypass peran, member
    // yang diturunkan perannya harus ditolak — membuktikan peran segar
    // dibaca ulang, bukan peran lama saat koneksi dibuka.
    const other = createAgent(built.db, { workspaceId, handle: 'lain', displayName: 'Lain', avatarHue: 10, brainType: 'mock' });
    built.db.prepare('UPDATE rooms SET private_agent_id = ? WHERE id = ?').run(other.id, roomId);
    const { ws, events } = await connect();
    built.db.prepare("UPDATE workspace_members SET role = 'member' WHERE workspace_id = ? AND user_id = ?").run(workspaceId, userId);
    ws.send(JSON.stringify({ type: 'message.send', roomId, text: 'old owner privileges' }));
    await expect.poll(() => events.some(e => e.type === 'error') || listMessages(built.db, roomId).length > 0).toBe(true);
    expect(listMessages(built.db, roomId)).toHaveLength(0);
    expect(events.some(e => e.type === 'error')).toBe(true);
  });

  it('drops old room subscriptions when the session switches workspace', async () => {
    const { ws, events } = await connect();
    ws.send(JSON.stringify({ type: 'room.subscribe', roomId }));
    ws.send(JSON.stringify({ type: 'room.typing', roomId, typing: true }));
    await expect.poll(() => events.some(e => e.type === 'room.typing')).toBe(true);
    events.length = 0;
    const next = createWorkspace(built.db, { name: 'Next', ownerUserId: userId });
    setSessionWorkspace(built.db, authenticate(built.db, token)!.sessionId!, next.id);
    built.ws.broadcast({ type: 'room.typing', roomId, agentId, typing: true });
    await expect.poll(() => ws.readyState === WebSocket.CLOSED || events.length > 0).toBe(true);
    expect(events).toHaveLength(0);
  });
});

describe('message reply boundaries', () => {
  it('accepts a reply to a message in the same room', async () => {
    const parent = insertMessage(built.db, { roomId, senderId: agentId, kind: 'chat', parts: [{ type: 'text', text: 'parent' }] });
    const response = await post('reply', parent.id);
    expect(response.statusCode).toBe(201);
    expect(response.json().message.replyTo).toBe(parent.id);
    expect(response.json().message.hop).toBe(1);
  });

  it.each(['another room', 'another workspace', 'missing message', 'empty ID'])('rejects a reply referencing %s without storing it', async target => {
    let parentId = target === 'empty ID' ? '' : 'missing-parent';
    if (target === 'another room' || target === 'another workspace') {
      const parentWorkspace = target === 'another workspace'
        ? createWorkspace(built.db, { name: 'Other', ownerUserId: userId }).id : workspaceId;
      const otherRoom = createRoom(built.db, { workspaceId: parentWorkspace, name: 'Other room', createdBy: agentId });
      parentId = insertMessage(built.db, { roomId: otherRoom.id, senderId: agentId, kind: 'chat', parts: [{ type: 'text', text: 'private parent' }] }).id;
    }
    const response = await post('invalid reply', parentId);
    expect(response.statusCode).toBe(404);
    expect(listMessages(built.db, roomId)).toHaveLength(0);
  });

  it('also rejects cross-room replies sent through WebSocket', async () => {
    const other = createRoom(built.db, { workspaceId, name: 'Other', createdBy: agentId });
    const parent = insertMessage(built.db, { roomId: other.id, senderId: agentId, kind: 'chat', parts: [{ type: 'text', text: 'parent' }] });
    const { ws, events } = await connect();
    ws.send(JSON.stringify({ type: 'message.send', roomId, text: 'invalid reply', replyTo: parent.id }));
    await expect.poll(() => events.some(e => e.type === 'error') || listMessages(built.db, roomId).length > 0).toBe(true);
    expect(listMessages(built.db, roomId)).toHaveLength(0);
    expect(events.some(e => e.type === 'error')).toBe(true);
  });

  it('rejects an empty reply ID through WebSocket', async () => {
    const { ws, events } = await connect();
    ws.send(JSON.stringify({ type: 'message.send', roomId, text: 'invalid reply', replyTo: '' }));
    await expect.poll(() => events.some(e => e.type === 'error') || listMessages(built.db, roomId).length > 0).toBe(true);
    expect(listMessages(built.db, roomId)).toHaveLength(0);
    expect(events.some(e => e.type === 'error')).toBe(true);
  });
});
