import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db.js';
import { searchMemory, writeContextItem } from '../src/memory.js';
import {
  addEvidence,
  createTask,
  DomainError,
  startTask,
  submitTask,
  verifyTask,
} from '../src/tasks.js';
import { createRoom, ensureUserAgent } from '../src/store.js';

describe('memory scoring & supersede', async () => {
  it('search finds relevant item and excludes superseded', async () => {
    const db = (await openDb(':memory:'));
    const v1 = (await writeContextItem(db, {
          scope: '/global',
          text: 'Harga token PLN naik lima ratus rupiah',
          keywords: ['pln', 'token'],
          importance: 5,
        }));
    const v2 = (await writeContextItem(db, {
          scope: '/global',
          text: 'Harga token PLN naik seribu rupiah',
          keywords: ['pln', 'token'],
          importance: 8,
          supersedesId: v1.id,
        }));
    const results = (await searchMemory(db, { q: 'token pln', scopes: ['/global'] }));
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].item.id).toBe(v2.id);
    expect(results.map((r) => r.item.id)).not.toContain(v1.id);
    (await db.close());
  });

  it('importance lifts ranking among equally relevant items', async () => {
    const db = (await openDb(':memory:'));
    (await writeContextItem(db, { scope: '/global', text: 'catatan kucing peliharaan', importance: 1 }));
    const important = (await writeContextItem(db, {
          scope: '/global',
          text: 'catatan kucing peliharaan penting',
          importance: 10,
        }));
    const results = (await searchMemory(db, { q: 'kucing', scopes: ['/global'] }));
    expect(results[0].item.id).toBe(important.id);
    (await db.close());
  });
});

describe('evidence gate & independent verification', async () => {
  it('submit without evidence is rejected; owner cannot self-verify', async () => {
    const db = (await openDb(':memory:'));
    (await ensureUserAgent(db));
    const room = (await createRoom(db, { name: 'R', createdBy: 'user' }));
    const task = (await createTask(db, {
          roomId: room.id,
          title: 'Bangun fitur',
          ownerAgent: 'agent-a',
          verifierAgent: 'agent-b',
        }));
    (await startTask(db, task.id, 'agent-a'));
    await expect(submitTask(db, task.id, 'agent-a')).rejects.toThrowError(DomainError);
    try {
      (await submitTask(db, task.id, 'agent-a'));
    } catch (err) {
      expect((err as DomainError).statusCode).toBe(422);
    }
    (await addEvidence(db, task.id, 'agent-a', 'run_output', 'tes: 42 passed'));
    const submitted = (await submitTask(db, task.id, 'agent-a'));
    expect(submitted.status).toBe('input_required');
    await expect(verifyTask(db, task.id, 'agent-a', 'approve')).rejects.toThrowError(/sendiri/);
    await expect(verifyTask(db, task.id, 'agent-c', 'approve')).rejects.toThrowError(/verifier/);
    const done = (await verifyTask(db, task.id, 'agent-b', 'approve'));
    expect(done.status).toBe('completed');
    (await db.close());
  });

  it('reject sends task back to working', async () => {
    const db = (await openDb(':memory:'));
    (await ensureUserAgent(db));
    const room = (await createRoom(db, { name: 'R', createdBy: 'user' }));
    const task = (await createTask(db, { roomId: room.id, title: 'T', ownerAgent: 'a', verifierAgent: 'b' }));
    (await startTask(db, task.id, 'a'));
    (await addEvidence(db, task.id, 'a', 'note', 'bukti awal'));
    (await submitTask(db, task.id, 'a'));
    const back = (await verifyTask(db, task.id, 'b', 'reject'));
    expect(back.status).toBe('working');
    (await db.close());
  });
});
