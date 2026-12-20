// Agent terjadwal (v0.23.0): matematika pola waktu, CRUD + otorisasi,
// eksekusi tick (fire/overlap/paused/ASTAC fail-closed/catch-up/once),
// dan kaskade hapus agent.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';
import {
  createSchedule,
  nextRunAfter,
  type ScheduleTiming,
} from '../src/schedules.js';
import { addMember, createAgent, createRoom, setMemberPaused } from '../src/store.js';

let built: BuiltApp;
let base: string;

interface AuthPayload {
  token?: string;
  user: { id: string; email: string; displayName: string };
  activeWorkspaceId: string;
  agentId: string;
}

async function api<T = Record<string, unknown>>(
  method: string,
  path: string,
  token?: string,
  body?: unknown,
): Promise<{ status: number; json: T; text: string }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: (text ? JSON.parse(text) : {}) as T, text };
}

let owner: AuthPayload;
let other: AuthPayload;
let mockAgentId: string;
let roomId: string;
let lonelyRoomId: string;

async function setNextRun(scheduleId: string, iso: string): Promise<void> {
  await built.db.run('UPDATE agent_schedules SET next_run_at = ? WHERE id = ?', [iso, scheduleId]);
}

async function roomMessages(rid: string): Promise<Array<{ id: string; senderId: string; meta: Record<string, unknown>; parts: Array<{ type: string; text?: string }> }>> {
  const r = await api<{ messages: Array<{ id: string; senderId: string; meta: Record<string, unknown>; parts: Array<{ type: string; text?: string }> }> }>(
    'GET', `/api/rooms/${rid}/messages?latest=1&limit=100`, owner.token,
  );
  return r.json.messages;
}

beforeAll(async () => {
  built = await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass-jadwal', rateLimit: { scheduleCreatePerHour: 1000 } });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;

  const reg = async (name: string, email: string) => {
    const r = await api<AuthPayload>('POST', '/api/auth/register', undefined, { name, email, password: 'kata-sandi-uji-123' });
    expect(r.status).toBe(201);
    return r.json;
  };
  owner = await reg('Pemilik', 'pemilik@jadwal.test');
  other = await reg('Lain', 'lain@jadwal.test');

  const agent = await api<{ agent: { id: string } }>('POST', '/api/agents', owner.token, {
    handle: 'agen-jadwal', displayName: 'Agen Jadwal', brainType: 'mock',
  });
  expect(agent.status).toBe(201);
  mockAgentId = agent.json.agent.id;

  const room = await createRoom(built.db, { workspaceId: owner.activeWorkspaceId, name: 'Ruang Jadwal', createdBy: owner.agentId });
  roomId = room.id;
  await addMember(built.db, roomId, owner.agentId, 'lead', false);
  await addMember(built.db, roomId, mockAgentId, 'member', true);

  const lonely = await createRoom(built.db, { workspaceId: owner.activeWorkspaceId, name: 'Ruang Sepi', createdBy: owner.agentId });
  lonelyRoomId = lonely.id;
  await addMember(built.db, lonelyRoomId, owner.agentId, 'lead', false);
});

afterAll(async () => {
  await built.close();
});

// ---------- matematika pola waktu ----------

describe('nextRunAfter', () => {
  const daily: ScheduleTiming = { pattern: 'daily', timeOfDay: '09:00', weekdays: null, intervalMinutes: null, runAt: null, timezone: 'Asia/Jakarta', endsAt: null };

  it('harian Asia/Jakarta: sebelum jam → hari ini, sesudah → besok', () => {
    // 2026-12-20T00:00Z = 07:00 WIB → run 09:00 WIB = 02:00Z
    expect(nextRunAfter(daily, Date.parse('2026-12-20T00:00:00Z'))).toBe(Date.parse('2026-12-20T02:00:00Z'));
    // 2026-12-20T03:00Z = 10:00 WIB → besok 02:00Z
    expect(nextRunAfter(daily, Date.parse('2026-12-20T03:00:00Z'))).toBe(Date.parse('2026-12-21T02:00:00Z'));
  });

  it('mingguan Senin/Rabu 08:00 WIB', () => {
    const weekly: ScheduleTiming = { ...daily, pattern: 'weekly', timeOfDay: '08:00', weekdays: [1, 3] };
    // 2026-12-20 adalah Minggu. Sesudah Minggu 00:00Z → Senin 21 Des 08:00 WIB = 01:00Z
    expect(nextRunAfter(weekly, Date.parse('2026-12-20T00:00:00Z'))).toBe(Date.parse('2026-12-21T01:00:00Z'));
    // Sesudah Senin 02:00Z → Rabu 23 Des 01:00Z
    expect(nextRunAfter(weekly, Date.parse('2026-12-21T02:00:00Z'))).toBe(Date.parse('2026-12-23T01:00:00Z'));
  });

  it('interval berjangkar pada runAt', () => {
    const iv: ScheduleTiming = { pattern: 'interval', timeOfDay: null, weekdays: null, intervalMinutes: 90, runAt: '2026-12-20T00:00:00Z', timezone: 'Asia/Jakarta', endsAt: null };
    expect(nextRunAfter(iv, Date.parse('2026-12-19T23:00:00Z'))).toBe(Date.parse('2026-12-20T00:00:00Z'));
    expect(nextRunAfter(iv, Date.parse('2026-12-20T00:00:00Z'))).toBe(Date.parse('2026-12-20T01:30:00Z'));
    expect(nextRunAfter(iv, Date.parse('2026-12-20T04:00:00Z'))).toBe(Date.parse('2026-12-20T04:30:00Z'));
  });

  it('sekali di masa lalu → null; batas akhir memotong', () => {
    const once: ScheduleTiming = { pattern: 'once', timeOfDay: null, weekdays: null, intervalMinutes: null, runAt: '2026-12-20T00:00:00Z', timezone: 'Asia/Jakarta', endsAt: null };
    expect(nextRunAfter(once, Date.parse('2026-12-19T00:00:00Z'))).toBe(Date.parse('2026-12-20T00:00:00Z'));
    expect(nextRunAfter(once, Date.parse('2026-12-20T00:00:00Z'))).toBeNull();
    const cut: ScheduleTiming = { ...daily, endsAt: '2026-12-20T01:00:00Z' };
    expect(nextRunAfter(cut, Date.parse('2026-12-20T00:00:00Z'))).toBeNull();
  });

  it('DST America/New_York: 09:00 lokal tetap 09:00 sesudah spring-forward', () => {
    const ny: ScheduleTiming = { ...daily, timezone: 'America/New_York' };
    // 2026-03-07T15:00Z = 10:00 EST → berikutnya 2026-03-08 09:00 EDT = 13:00Z
    expect(nextRunAfter(ny, Date.parse('2026-03-07T15:00:00Z'))).toBe(Date.parse('2026-03-08T13:00:00Z'));
  });
});

// ---------- CRUD + otorisasi ----------

describe('CRUD jadwal', () => {
  let scheduleId: string;

  it('buat jadwal harian → 201 dengan nextRunAt + ringkasan', async () => {
    const r = await api<{ schedule: { id: string; nextRunAt: string; summary: string } }>('POST', `/api/agents/${mockAgentId}/schedules`, owner.token, {
      name: 'Ringkasan pagi', prompt: 'Buat ringkasan pagi ini.', roomId, pattern: 'daily', timeOfDay: '07:00', timezone: 'Asia/Jakarta',
    });
    expect(r.status).toBe(201);
    scheduleId = r.json.schedule.id;
    expect(r.json.schedule.nextRunAt).toBeTruthy();
    expect(r.json.schedule.summary).toContain('Setiap hari pukul 07:00');
  });

  it('daftar + riwayat kosong; pengguna lain 404', async () => {
    const list = await api<{ schedules: unknown[] }>('GET', `/api/agents/${mockAgentId}/schedules`, owner.token);
    expect(list.json.schedules).toHaveLength(1);
    const runs = await api<{ runs: unknown[] }>('GET', `/api/schedules/${scheduleId}/runs`, owner.token);
    expect(runs.json.runs).toHaveLength(0);
    const foreign = await api('GET', `/api/schedules/${scheduleId}/runs`, other.token);
    expect(foreign.status).toBe(404);
    const foreignPatch = await api('PATCH', `/api/schedules/${scheduleId}`, other.token, { name: 'Bajak' });
    expect(foreignPatch.status).toBe(404);
  });

  it('validasi: interval <15 ditolak; ruang tanpa agent ditolak; sekali lampau ditolak', async () => {
    const badInterval = await api('POST', `/api/agents/${mockAgentId}/schedules`, owner.token, {
      name: 'X', prompt: 'P', roomId, pattern: 'interval', intervalMinutes: 5,
    });
    expect(badInterval.status).toBe(400);
    const badRoom = await api('POST', `/api/agents/${mockAgentId}/schedules`, owner.token, {
      name: 'X', prompt: 'P', roomId: lonelyRoomId, pattern: 'daily', timeOfDay: '08:00',
    });
    expect(badRoom.status).toBe(400);
    const badOnce = await api('POST', `/api/agents/${mockAgentId}/schedules`, owner.token, {
      name: 'X', prompt: 'P', roomId, pattern: 'once', runAt: '2020-01-01T00:00:00Z',
    });
    expect(badOnce.status).toBe(400);
  });

  it('patch nonaktif mengosongkan nextRunAt; hapus bersih', async () => {
    const patch = await api<{ schedule: { active: boolean; nextRunAt: string | null } }>('PATCH', `/api/schedules/${scheduleId}`, owner.token, { active: false });
    expect(patch.json.schedule.active).toBe(false);
    expect(patch.json.schedule.nextRunAt).toBeNull();
    const del = await api('DELETE', `/api/schedules/${scheduleId}`, owner.token);
    expect(del.status).toBe(200);
    const list = await api<{ schedules: unknown[] }>('GET', `/api/agents/${mockAgentId}/schedules`, owner.token);
    expect(list.json.schedules).toHaveLength(0);
  });

  it('batas 20 jadwal aktif per pengguna', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 20; i++) {
      const s = await createSchedule(built.db, {
        workspaceId: owner.activeWorkspaceId, userId: owner.user.id, agentId: mockAgentId,
        name: `J${i}`, prompt: 'P', roomId, pattern: 'interval', intervalMinutes: 60,
      });
      ids.push(s.id);
    }
    await expect(createSchedule(built.db, {
      workspaceId: owner.activeWorkspaceId, userId: owner.user.id, agentId: mockAgentId,
      name: 'J21', prompt: 'P', roomId, pattern: 'interval', intervalMinutes: 60,
    })).rejects.toThrow(/Maksimal 20/);
    for (const id of ids) await built.db.run('DELETE FROM agent_schedules WHERE id = ?', [id]);
  });
});

// ---------- eksekusi ----------

describe('eksekusi jadwal', () => {
  async function makeDueSchedule(name: string, prompt: string, agentId = mockAgentId): Promise<string> {
    const s = await createSchedule(built.db, {
      workspaceId: owner.activeWorkspaceId, userId: owner.user.id, agentId,
      name, prompt, roomId, pattern: 'interval', intervalMinutes: 15,
    });
    await setNextRun(s.id, new Date(Date.now() - 1000).toISOString());
    return s.id;
  }

  it('tick menjalankan agent: pesan pemicu berpenanda + balasan agent tampil', async () => {
    const id = await makeDueSchedule('Uji fire', 'Halo dari jadwal uji');
    await built.scheduler.tickOnce();
    await built.hub.whenIdle(roomId);
    const messages = await roomMessages(roomId);
    const trigger = messages.find((m) => (m.meta as { schedule?: { id: string } }).schedule?.id === id);
    expect(trigger).toBeTruthy();
    expect(trigger!.senderId).toBe(owner.agentId);
    const reply = messages.find((m) => m.senderId === mockAgentId);
    expect(reply).toBeTruthy();
    const runs = await api<{ runs: Array<{ status: string; messageId: string | null }> }>('GET', `/api/schedules/${id}/runs`, owner.token);
    expect(runs.json.runs[0].status).toBe('fired');
    expect(runs.json.runs[0].messageId).toBe(trigger!.id);
    // next_run_at maju ke masa depan
    const list = await api<{ schedules: Array<{ id: string; nextRunAt: string }> }>('GET', `/api/agents/${mockAgentId}/schedules`, owner.token);
    const mine = list.json.schedules.find((s) => s.id === id)!;
    expect(Date.parse(mine.nextRunAt)).toBeGreaterThan(Date.now());
  });

  it('tumpang tindih: run kedua saat run pertama berjalan dilewati', async () => {
    const id = await makeDueSchedule('Uji overlap', 'Prompt overlap');
    const original = built.hub.whenIdle.bind(built.hub);
    // Tahan penanda running: whenIdle tidak pernah selesai selama uji ini.
    (built.hub as { whenIdle: (roomId?: string) => Promise<void> }).whenIdle = () => new Promise<void>(() => {});
    try {
      await built.scheduler.tickOnce();
      await setNextRun(id, new Date(Date.now() - 1000).toISOString());
      await built.scheduler.tickOnce();
    } finally {
      (built.hub as { whenIdle: (roomId?: string) => Promise<void> }).whenIdle = original;
    }
    const runs = await api<{ runs: Array<{ status: string }> }>('GET', `/api/schedules/${id}/runs`, owner.token);
    expect(runs.json.runs.map((r) => r.status)).toContain('skipped_overlap');
    await original(roomId);
  });

  it('agent dijeda → skipped_paused tanpa pesan', async () => {
    const id = await makeDueSchedule('Uji paused', 'Prompt paused');
    await setMemberPaused(built.db, roomId, mockAgentId, true);
    const before = (await roomMessages(roomId)).length;
    await built.scheduler.tickOnce();
    await setMemberPaused(built.db, roomId, mockAgentId, false);
    const runs = await api<{ runs: Array<{ status: string }> }>('GET', `/api/schedules/${id}/runs`, owner.token);
    expect(runs.json.runs[0].status).toBe('skipped_paused');
    expect((await roomMessages(roomId)).length).toBe(before);
  });

  it('ASTAC fail-closed: agent astac-free tanpa tautan → failed, tanpa pesan', async () => {
    const free = await createAgent(built.db, {
      workspaceId: owner.activeWorkspaceId, userId: owner.user.id,
      handle: 'free-jadwal', displayName: 'Free Jadwal', kind: 'api', brainType: 'openai-compat',
      brainConfig: { baseUrl: 'http://127.0.0.1:9', model: 'deepseek-flash', astacFree: true },
      source: 'astac-free',
    });
    await addMember(built.db, roomId, free.id, 'member', true);
    const id = await makeDueSchedule('Uji ASTAC', 'Prompt ASTAC', free.id);
    const before = (await roomMessages(roomId)).length;
    await built.scheduler.tickOnce();
    const runs = await api<{ runs: Array<{ status: string; detail: string }> }>('GET', `/api/schedules/${id}/runs`, owner.token);
    expect(runs.json.runs[0].status).toBe('failed');
    expect(runs.json.runs[0].detail.length).toBeGreaterThan(0);
    expect((await roomMessages(roomId)).length).toBe(before);
  });

  it('catch-up ≤1 jam dijalankan; >1 jam dilewati sebagai skipped_missed', async () => {
    const idA = await makeDueSchedule('Catchup A', 'Prompt catchup A');
    await setNextRun(idA, new Date(Date.now() - 30 * 60_000).toISOString());
    await built.scheduler.tickOnce();
    await built.hub.whenIdle(roomId);
    const runsA = await api<{ runs: Array<{ status: string }> }>('GET', `/api/schedules/${idA}/runs`, owner.token);
    expect(runsA.json.runs[0].status).toBe('fired');

    const idB = await makeDueSchedule('Catchup B', 'Prompt catchup B');
    await setNextRun(idB, new Date(Date.now() - 2 * 3600_000).toISOString());
    await built.scheduler.tickOnce();
    const runsB = await api<{ runs: Array<{ status: string }> }>('GET', `/api/schedules/${idB}/runs`, owner.token);
    expect(runsB.json.runs[0].status).toBe('skipped_missed');
  });

  it('jadwal sekali selesai → nonaktif completed_once; run-now bekerja', async () => {
    const s = await createSchedule(built.db, {
      workspaceId: owner.activeWorkspaceId, userId: owner.user.id, agentId: mockAgentId,
      name: 'Sekali saja', prompt: 'Prompt sekali', roomId, pattern: 'once',
      runAt: new Date(Date.now() + 3600_000).toISOString(),
    });
    const runNow = await api<{ run: { status: string }; schedule: { active: boolean; lastStatus: string } }>(
      'POST', `/api/schedules/${s.id}/run-now`, owner.token,
    );
    expect(runNow.json.run.status).toBe('fired');
    expect(runNow.json.schedule.active).toBe(false);
    expect(runNow.json.schedule.lastStatus).toBe('completed_once');
    await built.hub.whenIdle(roomId);
  });

  it('hapus agent membersihkan jadwalnya', async () => {
    const doomed = await createAgent(built.db, {
      workspaceId: owner.activeWorkspaceId, userId: owner.user.id,
      handle: 'agen-hapus', displayName: 'Agen Hapus', kind: 'api', brainType: 'mock',
    });
    await addMember(built.db, roomId, doomed.id, 'member', true);
    await makeDueSchedule('Jadwal hapus', 'Prompt hapus', doomed.id);
    const del = await api('DELETE', `/api/agents/${doomed.id}`, owner.token);
    expect(del.status).toBe(200);
    const row = (await built.db.get('SELECT COUNT(*) AS n FROM agent_schedules WHERE agent_id = ?', [doomed.id])) as { n: number };
    expect(Number(row.n)).toBe(0);
  });
});
