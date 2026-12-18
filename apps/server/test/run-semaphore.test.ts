// Semaphore konkurensi run (tangga 4 audit v22): konkurensi tidak
// pernah melebihi batas, antrean penuh/timeout → penolakan jujur,
// run berjalan tidak dibatalkan. Termasuk integrasi Hub (server_busy)
// dan gate Docker code.run.
import { describe, expect, it } from 'vitest';
import { RunSemaphore, SemaphoreBusyError } from '../src/run-semaphore.js';
import { buildApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { AgentToolsService } from '../src/agent-tools.js';
import type { Agent, Room } from '@astamesh/core';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('RunSemaphore', () => {
  it('konkurensi tidak pernah melebihi batas; antrean FIFO', async () => {
    const sem = new RunSemaphore({ maxConcurrent: 2, maxQueue: 8, queueTimeoutMs: 5_000 });
    let active = 0;
    let peak = 0;
    const order: number[] = [];
    const tasks = Array.from({ length: 6 }, (_, i) =>
      sem.run(async () => {
        active++;
        peak = Math.max(peak, active);
        order.push(i);
        await sleep(30);
        active--;
      }),
    );
    await Promise.all(tasks);
    expect(peak).toBe(2);
    expect(order).toEqual([0, 1, 2, 3, 4, 5]);
    expect(sem.activeCount).toBe(0);
    expect(sem.queuedCount).toBe(0);
  });

  it('antrean penuh → SemaphoreBusyError; pemegang slot tidak dibatalkan', async () => {
    const sem = new RunSemaphore({ maxConcurrent: 1, maxQueue: 1, queueTimeoutMs: 5_000 });
    let finished = false;
    const first = sem.run(async () => {
      await sleep(80);
      finished = true;
    });
    const queued = sem.run(async () => {});
    await expect(sem.acquire()).rejects.toBeInstanceOf(SemaphoreBusyError);
    await first;
    expect(finished).toBe(true);
    await queued;
  });

  it('timeout antre → SemaphoreBusyError dan antrean bersih', async () => {
    const sem = new RunSemaphore({ maxConcurrent: 1, maxQueue: 4, queueTimeoutMs: 40 });
    const first = sem.run(async () => {
      await sleep(150);
    });
    await expect(sem.acquire()).rejects.toBeInstanceOf(SemaphoreBusyError);
    expect(sem.queuedCount).toBe(0);
    await first;
    // Slot bebas lagi sesudah pemegang selesai.
    const release = await sem.acquire();
    release();
    release(); // idempoten
    expect(sem.activeCount).toBe(0);
  });
});

describe('Hub: gate run global', () => {
  it('run kedua lintas ruang saat gate penuh → pesan server sibuk, tanpa balasan agent', async () => {
    process.env.ASTAMESH_MAX_CONCURRENT_RUNS = '1';
    process.env.ASTAMESH_MAX_QUEUED_RUNS = '0';
    const built = await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass' });
    delete process.env.ASTAMESH_MAX_CONCURRENT_RUNS;
    delete process.env.ASTAMESH_MAX_QUEUED_RUNS;
    try {
      const reg = await built.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { name: 'Ani', email: 'ani@gate.test', password: 'kata-sandi-uji-123' },
      });
      const token = (reg.json() as { token: string }).token;
      const auth = { authorization: `Bearer ${token}` };
      const mkAgent = async (handle: string) => {
        const res = await built.app.inject({
          method: 'POST',
          url: '/api/agents',
          headers: auth,
          payload: {
            handle,
            displayName: handle,
            brainType: 'mock',
            permissionLevel: 3,
            brainConfig: { delayMs: 2500, defaultReply: 'Siap.' },
          },
        });
        expect(res.statusCode).toBe(201);
        return (res.json() as { agent: { id: string } }).agent.id;
      };
      const mkRoom = async (name: string, agentId: string) => {
        const res = await built.app.inject({
          method: 'POST',
          url: '/api/rooms',
          headers: auth,
          payload: { name, memberIds: [agentId] },
        });
        expect(res.statusCode).toBe(201);
        return (res.json() as { room: { id: string } }).room.id;
      };
      const agentA = await mkAgent('botgatea');
      const roomA = await mkRoom('Ruang A', agentA);
      const roomB = await mkRoom('Ruang B', await mkAgent('botgateb'));

      await built.hub.postMessage(roomA, 'user', { kind: 'chat', text: 'halo A' });
      // Tunggu run A benar-benar memegang slot (status busy), bukan
      // tidur tetap: di PG/di bawah beban routing A bisa lebih lambat
      // dari jeda tetap dan urutan slot terbalik.
      for (let i = 0; i < 200; i++) {
        const row = await built.db.get<{ status: string }>('SELECT status FROM agents WHERE id = ?', [agentA]);
        if (row?.status === 'busy') break;
        await sleep(50);
      }
      await built.hub.postMessage(roomB, 'user', { kind: 'chat', text: 'halo B' });
      await built.hub.whenIdle();

      const msgsA = await built.db.all<{ kind: string; parts: string }>(
        'SELECT kind, parts FROM messages WHERE room_id = ? ORDER BY seq',
        [roomA],
      );
      const msgsB = await built.db.all<{ kind: string; parts: string }>(
        'SELECT kind, parts FROM messages WHERE room_id = ? ORDER BY seq',
        [roomB],
      );
      const textOf = (rows: { parts: string }[]) => rows.map((r) => r.parts).join('\n');
      expect(textOf(msgsA)).toContain('Siap.');
      expect(textOf(msgsB)).toContain('server sibuk');
      expect(textOf(msgsB)).not.toContain('Siap.');
    } finally {
      await built.close();
    }
  }, 30_000);
});

describe('gate Docker code.run', () => {
  it('code.run simultan dibatasi; penolakan sibuk tidak membakar kuota', async () => {
    const db = await openDb(':memory:');
    try {
      let running = 0;
      let peak = 0;
      const gate = new RunSemaphore({ maxConcurrent: 1, maxQueue: 0, queueTimeoutMs: 1_000 });
      const svc = new AgentToolsService(db, null, {
        dockerAvailable: async () => true,
        codeRunGate: gate,
        dockerRun: async () => {
          running++;
          peak = Math.max(peak, running);
          await sleep(120);
          running--;
          return { status: 'done', exitCode: 0, stdout: 'ok', stderr: '', truncated: false };
        },
      });
      const agent = { id: 'agent-uji', userId: 'user-uji', workspaceId: 'ws-uji' } as unknown as Agent;
      const room = { id: 'room-uji', workspaceId: 'ws-uji' } as unknown as Room;
      await db.run(
        'INSERT INTO users(id,email,password_hash,display_name,created_at) VALUES (?,?,?,?,?)',
        ['user-uji', 'uji@gate.test', '', 'Uji', new Date().toISOString()],
      );
      const first = svc.execute(agent, room, 'code.run', { language: 'python', code: 'print(1)' });
      await sleep(20);
      const second = await svc.execute(agent, room, 'code.run', { language: 'python', code: 'print(2)' });
      expect(second.ok).toBe(false);
      expect(second.ok === false && second.error).toContain('server sibuk');
      const firstResult = await first;
      expect(firstResult.ok).toBe(true);
      expect(peak).toBe(1);
      // Kuota hanya terpakai sekali (run pertama); penolakan sibuk gratis.
      const usage = await db.get<{ count: number }>(
        "SELECT count FROM tool_usage_daily WHERE user_id = ? AND tool = 'code.run'",
        ['user-uji'],
      );
      expect(usage?.count).toBe(1);
    } finally {
      await db.close();
    }
  });
});
