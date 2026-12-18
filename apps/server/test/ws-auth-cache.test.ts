// Cache auth WS (audit v22): fanout tidak membayar query sesi per
// event, invalidasi logout berlaku seketika, typing dibatasi.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { buildApp, type BuiltApp } from '../src/app.js';
import { createSession, createUser, createWorkspace } from '../src/users.js';
import { authenticate } from '../src/auth.js';
import { addMember, createRoom, listMessages } from '../src/store.js';

let built: BuiltApp;
let base: string;
let token: string;
let userId: string;
let workspaceId: string;
let agentId: string;
let roomId: string;
const sockets: WebSocket[] = [];

beforeEach(async () => {
  built = (await buildApp({ dbPath: ':memory:', passphrase: 'ws-cache-test' }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  const user = (await createUser(built.db, { email: 'cache@example.com', password: 'test-password', displayName: 'Cache' }));
  userId = user.id;
  workspaceId = (await createWorkspace(built.db, { name: 'Cache', ownerUserId: userId })).id;
  token = (await createSession(built.db, userId, workspaceId)).token;
  agentId = (await authenticate(built.db, token))!.agentId;
  roomId = (await createRoom(built.db, { workspaceId, name: 'Room', createdBy: agentId })).id;
  await addMember(built.db, roomId, agentId);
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

describe('cache auth WS', () => {
  it('fanout beruntun tidak mengulang query sesi', async () => {
    const { ws, events } = await connect();
    // Hitung query sesi sesudah koneksi stabil.
    let sessionQueries = 0;
    const origGet = built.db.get.bind(built.db);
    built.db.get = (async (sql: string, params?: readonly unknown[]) => {
      if (String(sql).includes('FROM sessions')) sessionQueries++;
      return origGet(sql, params as never);
    }) as typeof built.db.get;
    try {
      for (let i = 0; i < 10; i++) {
        (await built.ws.broadcast({ type: 'agent.status', agentId, status: i % 2 ? 'online' : 'busy' }));
      }
      await (await expect.poll(() => events.filter(e => e.type === 'agent.status').length)).toBe(10);
      // Cache 5 detik: paling banyak satu autentikasi ulang untuk 10 event.
      expect(sessionQueries).toBeLessThanOrEqual(1);
      expect(ws.readyState).toBe(WebSocket.OPEN);
    } finally {
      built.db.get = origGet;
    }
  });

  it('logout langsung menolak event dan pesan berikutnya', async () => {
    const { ws, events } = await connect();
    const logout = await built.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { authorization: `Bearer ${token}` } });
    expect(logout.statusCode).toBe(200);
    // Fanout pertama sesudah logout harus menutup soket (invalidasi
    // dari deleteSession), bukan menunggu TTL cache.
    (await built.ws.broadcast({ type: 'agent.status', agentId, status: 'busy' }));
    await (await expect.poll(() => ws.readyState)).toBe(WebSocket.CLOSED);
    expect(events.filter(e => e.type === 'agent.status')).toHaveLength(0);
    expect((await listMessages(built.db, roomId))).toHaveLength(0);
  });

  it('ganti workspace menutup soket lama seketika', async () => {
    const { ws, events } = await connect();
    const next = (await createWorkspace(built.db, { name: 'Next', ownerUserId: userId }));
    const switched = await built.app.inject({
      method: 'POST', url: '/api/auth/switch-workspace',
      headers: { authorization: `Bearer ${token}` }, payload: { workspaceId: next.id },
    });
    expect(switched.statusCode).toBe(200);
    (await built.ws.broadcast({ type: 'agent.status', agentId, status: 'busy' }));
    await (await expect.poll(() => ws.readyState)).toBe(WebSocket.CLOSED);
    expect(events.filter(e => e.type === 'agent.status')).toHaveLength(0);
  });

  it('typing dibatasi maks 5 per detik per koneksi', async () => {
    const sender = await connect();
    const receiver = await connect();
    (await sender.ws.send(JSON.stringify({ type: 'room.subscribe', roomId })));
    (await receiver.ws.send(JSON.stringify({ type: 'room.subscribe', roomId })));
    await (await expect.poll(() => receiver.events.some(e => e.type === 'room.subscribed'))).toBe(true);
    receiver.events.length = 0;
    for (let i = 0; i < 20; i++) {
      (await sender.ws.send(JSON.stringify({ type: 'room.typing', roomId, typing: true })));
    }
    await new Promise((r) => setTimeout(r, 600));
    const typingCount = receiver.events.filter(e => e.type === 'room.typing').length;
    expect(typingCount).toBeGreaterThanOrEqual(1);
    expect(typingCount).toBeLessThanOrEqual(6);
  });
});
