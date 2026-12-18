// Deadline kunci ruang (audit v22): kunci Redis yang tidak kunjung
// bebas menjadi error jujur dalam batas, bukan polling selamanya.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ClientEvent } from '@astamesh/core';
import { openDb, type Db } from '../src/db.js';
import { Vault } from '../src/vault.js';
import { Hub } from '../src/hub.js';
import type { EventBus } from '../src/event-bus.js';
import { createSession, createUser, createWorkspace } from '../src/users.js';
import { authenticate } from '../src/auth.js';
import { createRoom, listMessages } from '../src/store.js';

let db: Db;
let roomId: string;
let agentId: string;

beforeEach(async () => {
  process.env.ASTAMESH_ROOM_LOCK_DEADLINE_MS = '300';
  db = await openDb(':memory:', { ownerEmail: 'lock@example.com', ownerPassphrase: 'lock-test' });
  const user = (await createUser(db, { email: 'lock-user@example.com', password: 'test-password', displayName: 'Lock' }));
  const workspaceId = (await createWorkspace(db, { name: 'Lock', ownerUserId: user.id })).id;
  const token = (await createSession(db, user.id, workspaceId)).token;
  agentId = (await authenticate(db, token))!.agentId;
  roomId = (await createRoom(db, { workspaceId, name: 'Room', createdBy: agentId })).id;
});

afterEach(async () => {
  delete process.env.ASTAMESH_ROOM_LOCK_DEADLINE_MS;
  await db.close();
});

function fakeBus(acquire: () => Promise<string | null>): EventBus {
  return {
    instanceId: 'test-instance',
    distributed: true,
    publishBroadcast: async () => {},
    publishToUser: async () => {},
    publishControl: async () => {},
    subscribe: () => {},
    acquireRoomLock: acquire,
    releaseRoomLock: async () => {},
    presenceUp: async () => {},
    presenceDown: async () => {},
    presenceCount: async () => 0,
    presenceUserIds: async () => new Set<string>(),
    close: async () => {},
  };
}

async function makeHub(bus: EventBus, events: ClientEvent[]): Promise<Hub> {
  const vault = await Vault.open(db, 'lock-test');
  return new Hub(db, vault, async (ev) => { events.push(ev); }, null, null, null, null, bus);
}

describe('deadline kunci ruang', () => {
  it('kunci tidak pernah bebas → error jujur dalam batas', async () => {
    const events: ClientEvent[] = [];
    const hub = await makeHub(fakeBus(async () => null), events);
    const t0 = Date.now();
    await hub.postMessage(roomId, agentId, { kind: 'chat', text: 'halo' });
    await hub.whenIdle(roomId);
    const elapsed = Date.now() - t0;
    const err = events.find((e) => e.type === 'error');
    expect(err).toBeDefined();
    expect((err as { message: string }).message).toContain('kunci ruang tidak didapat');
    expect(elapsed).toBeLessThan(3_000);
    // Pesan tetap tersimpan; hanya pemrosesan routing yang gagal.
    expect((await listMessages(db, roomId)).length).toBe(1);
  });

  it('kunci bebas setelah beberapa percobaan → pemrosesan jalan', async () => {
    const events: ClientEvent[] = [];
    let attempts = 0;
    const hub = await makeHub(fakeBus(async () => (++attempts >= 3 ? 'token-1' : null)), events);
    await hub.postMessage(roomId, agentId, { kind: 'chat', text: 'halo' });
    await hub.whenIdle(roomId);
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(events.some((e) => e.type === 'routing.decided')).toBe(true);
  });
});
