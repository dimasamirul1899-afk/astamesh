// Private-room memory isolation: content from a 1:1 room ("Ruang
// @handle") must never enter another room's agent context, shared-room
// context must not enter a private room, and approved Knowledge is the
// one workspace-wide exception visible in both.
import { describe, expect, it } from 'vitest';
import { openDb, type Db } from '../src/db.js';
import {
  buildBrainMemory,
  isPrivateRoom,
  memoryScopesFor,
  proposeKnowledge,
  reviewKnowledge,
  writeContextItem,
} from '../src/memory.js';
import { addMember, createAgent, createRoom, ensureUserAgent, getRoom, USER_AGENT_ID } from '../src/store.js';
import { ToolGateway } from '../src/tools.js';
import type { Agent, Room } from '@astamesh/core';

interface Fixture {
  db: Db;
  agentA: Agent;
  agentB: Agent;
  privateRoom: Room;
  sharedRoom: Room;
  gateway: ToolGateway;
}

async function setup(): Promise<Fixture> {
  const db = (await openDb(':memory:'));
  (await ensureUserAgent(db));
  const agentA = (await createAgent(db, {
      handle: 'alpha',
      displayName: 'Alpha',
      kind: 'muse-session',
      brainType: 'muse-session',
      brainConfig: { accountId: 'akun-a' },
      permissionLevel: 3,
    }));
  const agentB = (await createAgent(db, {
      handle: 'beta',
      displayName: 'Beta',
      kind: 'api',
      brainType: 'mock',
      brainConfig: {},
      permissionLevel: 3,
    }));
  const privateRoom = (await createRoom(db, { name: 'Ruang @alpha', createdBy: USER_AGENT_ID }));
  (await addMember(db, privateRoom.id, USER_AGENT_ID, 'lead', false));
  (await addMember(db, privateRoom.id, agentA.id, 'member', true));
  const sharedRoom = (await createRoom(db, { name: 'Ruang Gabungan', createdBy: USER_AGENT_ID }));
  (await addMember(db, sharedRoom.id, USER_AGENT_ID, 'lead', false));
  (await addMember(db, sharedRoom.id, agentA.id, 'member', true));
  (await addMember(db, sharedRoom.id, agentB.id, 'member', true));

  const gateway = new ToolGateway(db, () => {}, {
    postAgentMessage: async () => {
      throw new Error('tidak dipakai di tes ini');
    },
    createHandoff: async () => ({}),
  });
  return { db, agentA, agentB, privateRoom, sharedRoom, gateway };
}

async function texts(db: Db, agent: Agent, room: Room, q: string): Promise<string[]> {
  return (await buildBrainMemory(db, {
      workspaceId: room.workspaceId,
      agentId: agent.id,
      roomId: room.id,
      q,
    })).map((i) => i.text);
}

describe('isolasi memori ruang pribadi', async () => {
  it('deteksi ruang pribadi dari member non-human tunggal', async () => {
    const { db, agentA, privateRoom, sharedRoom } = (await setup());
    expect((await isPrivateRoom(db, privateRoom.id))).toBe(true);
    expect((await isPrivateRoom(db, sharedRoom.id))).toBe(false);
    expect((await memoryScopesFor(db, agentA.id, privateRoom.id))).toEqual([`/room/${privateRoom.id}`]);
    expect((await memoryScopesFor(db, agentA.id, sharedRoom.id))).toEqual([
      `/room/${sharedRoom.id}`,
      `/agent/${agentA.id}`,
      '/global',
    ]);
    (await db.close());
  });

  it('tulisan dari ruang pribadi dipaksa ke scope ruang itu', async () => {
    const { db, agentA, privateRoom, gateway } = (await setup());
    const room = (await getRoom(db, privateRoom.id))!;
    const res = await gateway.execute(agentA, room, 'memory.write', {
      text: 'rahasia pribadi soal kucing oren',
      scope: `/agent/${agentA.id}`,
      keywords: ['kucing'],
    });
    expect(res.ok).toBe(true);
    const stored = (res.result as { scope: string }).scope;
    expect(stored).toBe(`/room/${privateRoom.id}`);

    const globalAttempt = await gateway.execute(agentA, room, 'memory.write', {
      text: 'rahasia pribadi lain soal kucing',
      scope: '/global',
      keywords: ['kucing'],
    });
    expect(globalAttempt.ok).toBe(true);
    expect((globalAttempt.result as { scope: string }).scope).toBe(`/room/${privateRoom.id}`);
    (await db.close());
  });

  it('isi ruang pribadi tidak muncul di konteks ruang gabungan', async () => {
    const { db, agentA, privateRoom, sharedRoom, gateway } = (await setup());
    await gateway.execute(agentA, (await getRoom(db, privateRoom.id))!, 'memory.write', {
      text: 'rahasia pribadi soal kucing oren',
      scope: `/agent/${agentA.id}`,
      keywords: ['kucing'],
    });
    expect((await (await texts(db, agentA, privateRoom, 'kucing')).join('\n'))).toContain('kucing oren');
    expect((await (await texts(db, agentA, sharedRoom, 'kucing')).join('\n'))).not.toContain('kucing oren');
    (await db.close());
  });

  it('konteks ruang gabungan (agent + global) tidak masuk ruang pribadi', async () => {
    const { db, agentA, privateRoom, sharedRoom, gateway } = (await setup());
    await gateway.execute(agentA, (await getRoom(db, sharedRoom.id))!, 'memory.write', {
      text: 'catatan bersama soal anjing tetangga',
      scope: `/agent/${agentA.id}`,
      keywords: ['anjing'],
    });
    (await writeContextItem(db, {
            workspaceId: sharedRoom.workspaceId,
            scope: '/global',
            text: 'fakta global soal anjing penjaga',
            keywords: ['anjing'],
            evidenceRank: 'human',
          }));
    const shared = (await (await texts(db, agentA, sharedRoom, 'anjing')).join('\n'));
    expect(shared).toContain('anjing tetangga');
    expect(shared).toContain('anjing penjaga');
    const priv = (await (await texts(db, agentA, privateRoom, 'anjing')).join('\n'));
    expect(priv).not.toContain('anjing tetangga');
    expect(priv).not.toContain('anjing penjaga');
    (await db.close());
  });

  it('tool memory.search di ruang pribadi menolak scope luar', async () => {
    const { db, agentA, privateRoom, sharedRoom, gateway } = (await setup());
    (await writeContextItem(db, {
            workspaceId: sharedRoom.workspaceId,
            scope: '/global',
            text: 'fakta global soal burung',
            keywords: ['burung'],
            evidenceRank: 'human',
          }));
    const rejected = await gateway.execute(agentA, (await getRoom(db, privateRoom.id))!, 'memory.search', {
      q: 'burung',
      scope: '/global',
    });
    expect(rejected.ok).toBe(false);
    const scoped = await gateway.execute(agentA, (await getRoom(db, privateRoom.id))!, 'memory.search', { q: 'burung' });
    expect(scoped.ok).toBe(true);
    expect(JSON.stringify(scoped.result)).not.toContain('burung');
    (await db.close());
  });

  it('Knowledge ter-approve muncul di ruang pribadi dan gabungan; yang belum approve tidak', async () => {
    const { db, agentA, privateRoom, sharedRoom } = (await setup());
    const entry = (await proposeKnowledge(db, {
          workspaceId: sharedRoom.workspaceId,
          title: 'Jadwal rilis',
          body: 'Rilis dilakukan tiap Senin pagi',
          proposedBy: agentA.id,
        }));
    expect((await (await texts(db, agentA, privateRoom, 'rilis')).join('\n'))).not.toContain('Senin pagi');
    (await reviewKnowledge(db, entry.id, 'approve', USER_AGENT_ID));
    const priv = (await buildBrainMemory(db, {
          workspaceId: privateRoom.workspaceId,
          agentId: agentA.id,
          roomId: privateRoom.id,
          q: 'rilis',
        }));
    const shared = (await buildBrainMemory(db, {
          workspaceId: sharedRoom.workspaceId,
          agentId: agentA.id,
          roomId: sharedRoom.id,
          q: 'rilis',
        }));
    expect(priv.some((i) => i.scope === '/knowledge' && i.text.includes('Senin pagi'))).toBe(true);
    expect(shared.some((i) => i.scope === '/knowledge' && i.text.includes('Senin pagi'))).toBe(true);
    (await db.close());
  });
});
