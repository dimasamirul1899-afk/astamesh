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

describe('memory scoring & supersede', () => {
  it('search finds relevant item and excludes superseded', () => {
    const db = openDb(':memory:');
    const v1 = writeContextItem(db, {
      scope: '/global',
      text: 'Harga token PLN naik lima ratus rupiah',
      keywords: ['pln', 'token'],
      importance: 5,
    });
    const v2 = writeContextItem(db, {
      scope: '/global',
      text: 'Harga token PLN naik seribu rupiah',
      keywords: ['pln', 'token'],
      importance: 8,
      supersedesId: v1.id,
    });
    const results = searchMemory(db, { q: 'token pln', scopes: ['/global'] });
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].item.id).toBe(v2.id);
    expect(results.map((r) => r.item.id)).not.toContain(v1.id);
    db.close();
  });

  it('importance lifts ranking among equally relevant items', () => {
    const db = openDb(':memory:');
    writeContextItem(db, { scope: '/global', text: 'catatan kucing peliharaan', importance: 1 });
    const important = writeContextItem(db, {
      scope: '/global',
      text: 'catatan kucing peliharaan penting',
      importance: 10,
    });
    const results = searchMemory(db, { q: 'kucing', scopes: ['/global'] });
    expect(results[0].item.id).toBe(important.id);
    db.close();
  });
});

describe('evidence gate & independent verification', () => {
  it('submit without evidence is rejected; owner cannot self-verify', () => {
    const db = openDb(':memory:');
    ensureUserAgent(db);
    const room = createRoom(db, { name: 'R', createdBy: 'user' });
    const task = createTask(db, {
      roomId: room.id,
      title: 'Bangun fitur',
      ownerAgent: 'agent-a',
      verifierAgent: 'agent-b',
    });
    startTask(db, task.id, 'agent-a');
    expect(() => submitTask(db, task.id, 'agent-a')).toThrowError(DomainError);
    try {
      submitTask(db, task.id, 'agent-a');
    } catch (err) {
      expect((err as DomainError).statusCode).toBe(422);
    }
    addEvidence(db, task.id, 'agent-a', 'run_output', 'tes: 42 passed');
    const submitted = submitTask(db, task.id, 'agent-a');
    expect(submitted.status).toBe('input_required');
    expect(() => verifyTask(db, task.id, 'agent-a', 'approve')).toThrowError(/sendiri/);
    expect(() => verifyTask(db, task.id, 'agent-c', 'approve')).toThrowError(/verifier/);
    const done = verifyTask(db, task.id, 'agent-b', 'approve');
    expect(done.status).toBe('completed');
    db.close();
  });

  it('reject sends task back to working', () => {
    const db = openDb(':memory:');
    ensureUserAgent(db);
    const room = createRoom(db, { name: 'R', createdBy: 'user' });
    const task = createTask(db, { roomId: room.id, title: 'T', ownerAgent: 'a', verifierAgent: 'b' });
    startTask(db, task.id, 'a');
    addEvidence(db, task.id, 'a', 'note', 'bukti awal');
    submitTask(db, task.id, 'a');
    const back = verifyTask(db, task.id, 'b', 'reject');
    expect(back.status).toBe('working');
    db.close();
  });
});
