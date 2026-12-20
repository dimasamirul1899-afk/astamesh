// Agent terjadwal (v0.23.0): pengguna menjadwalkan agent menjalankan
// prompt ke ruang pada waktu tertentu, berulang, tanpa pengguna hadir.
//
// Eksekusi = pesan biasa dari agen manusia pemilik jadwal dengan
// audience [agent tujuan] + meta.schedule, sehingga routing, admission,
// semaphore, dan debit ASTAC Model A berlaku persis seperti run manual.
// clientMessageId per slot membuat fire idempoten lintas restart.
//
// Perilaku restart/catch-up: jadwal yang jatuh tempo saat engine mati
// dijalankan SEKALI saat engine naik bila keterlambatan ≤ 1 jam;
// lebih dari itu dilewati dengan catatan skipped_missed (tidak pernah
// mengejar semua slot yang terlewat).
import { nowIso, uuidv7 } from '@astamesh/core';
import type { Db } from './db.js';
import type { Hub } from './hub.js';
import type { PushNotifier } from './push.js';
import type { AstacService } from './astac-link.js';
import { ASTAC_FREE_SOURCE } from './astac-link.js';
import { getAgent, getMember, getRoom } from './store.js';

export type SchedulePattern = 'once' | 'daily' | 'weekly' | 'interval';

export type ScheduleRunStatus =
  | 'fired'
  | 'skipped_overlap'
  | 'skipped_paused'
  | 'skipped_missed'
  | 'failed'
  | 'agent_missing'
  | 'room_missing'
  | 'owner_missing'
  | 'completed_once';

export interface AgentSchedule {
  id: string;
  workspaceId: string;
  userId: string;
  agentId: string;
  roomId: string;
  name: string;
  prompt: string;
  pattern: SchedulePattern;
  timeOfDay: string | null;
  weekdays: number[] | null;
  intervalMinutes: number | null;
  runAt: string | null;
  timezone: string;
  active: boolean;
  endsAt: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastMessageId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduleRun {
  id: string;
  scheduleId: string;
  firedAt: string;
  status: ScheduleRunStatus;
  messageId: string | null;
  detail: string;
}

export interface ScheduleInput {
  name: string;
  prompt: string;
  roomId: string;
  pattern: SchedulePattern;
  timeOfDay?: string | null;
  weekdays?: number[] | null;
  intervalMinutes?: number | null;
  runAt?: string | null;
  timezone?: string;
  endsAt?: string | null;
}

export class ScheduleError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
  ) {
    super(message);
  }
}

export const MAX_ACTIVE_SCHEDULES_PER_USER = 20;
export const MIN_INTERVAL_MINUTES = 15;
export const MAX_INTERVAL_MINUTES = 60 * 24 * 30;
export const CATCH_UP_MS = 60 * 60 * 1000;
const RUNNING_CLEAR_MS = 15 * 60 * 1000;

// ---------- matematika waktu (sadar zona waktu) ----------

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number; // 0=Minggu
}

const WEEKDAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function zonedParts(ms: number, timezone: string): ZonedParts {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  });
  const parts = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: WEEKDAY_INDEX[parts.weekday] ?? 0,
  };
}

/** Offset zona (ms) pada momen tertentu: lokal = UTC + offset. */
function tzOffsetMs(ms: number, timezone: string): number {
  const p = zonedParts(ms, timezone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Waktu dinding (y/m/d H:M) di zona → epoch ms UTC. Iterasi offset 2× (cukup untuk DST). */
export function zonedTimeToUtc(year: number, month: number, day: number, hour: number, minute: number, timezone: string): number {
  let guess = Date.UTC(year, month - 1, day, hour, minute);
  for (let i = 0; i < 2; i++) {
    guess = Date.UTC(year, month - 1, day, hour, minute) - tzOffsetMs(guess, timezone);
  }
  return guess;
}

function parseTimeOfDay(value: string): { hour: number; minute: number } {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!m) throw new ScheduleError('Format jam harus HH:MM (00:00–23:59).');
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

export interface ScheduleTiming {
  pattern: SchedulePattern;
  timeOfDay: string | null;
  weekdays: number[] | null;
  intervalMinutes: number | null;
  runAt: string | null;
  timezone: string;
  endsAt: string | null;
}

/** Run berikutnya sesudah `afterMs` (eksklusif), atau null bila pola selesai. */
export function nextRunAfter(t: ScheduleTiming, afterMs: number): number | null {
  let next: number | null = null;
  if (t.pattern === 'once') {
    const at = t.runAt ? Date.parse(t.runAt) : NaN;
    next = Number.isFinite(at) && at > afterMs ? at : null;
  } else if (t.pattern === 'interval') {
    const interval = (t.intervalMinutes ?? 0) * 60_000;
    const anchor = t.runAt ? Date.parse(t.runAt) : NaN;
    if (interval > 0 && Number.isFinite(anchor)) {
      if (afterMs < anchor) next = anchor;
      else next = anchor + (Math.floor((afterMs - anchor) / interval) + 1) * interval;
    }
  } else if (t.pattern === 'daily' || t.pattern === 'weekly') {
    const { hour, minute } = parseTimeOfDay(t.timeOfDay ?? '09:00');
    const days = t.pattern === 'weekly' ? new Set(t.weekdays ?? []) : null;
    // Pindai 8 hari ke depan dari tanggal lokal saat ini.
    for (let add = 0; add < 8 && next === null; add++) {
      const probe = zonedParts(afterMs + add * 86_400_000, t.timezone);
      // Tanggal lokal probe bisa melompat karena offset; bangun kandidat
      // dari tanggal lokal probe lalu geser per hari kalender lokal.
      const base = zonedParts(afterMs, t.timezone);
      const candDate = new Date(Date.UTC(base.year, base.month - 1, base.day + add));
      const cy = candDate.getUTCFullYear();
      const cm = candDate.getUTCMonth() + 1;
      const cd = candDate.getUTCDate();
      const weekday = candDate.getUTCDay();
      void probe;
      if (days && !days.has(weekday)) continue;
      const candidate = zonedTimeToUtc(cy, cm, cd, hour, minute, t.timezone);
      if (candidate > afterMs) next = candidate;
    }
  }
  if (next !== null && t.endsAt) {
    const end = Date.parse(t.endsAt);
    if (Number.isFinite(end) && next > end) return null;
  }
  return next;
}

/** Ringkasan pola bahasa Indonesia untuk UI/riwayat. */
export function describeTiming(t: ScheduleTiming): string {
  if (t.pattern === 'once') return `Sekali pada ${t.runAt ?? '-'}`;
  if (t.pattern === 'daily') return `Setiap hari pukul ${t.timeOfDay ?? ''} (${t.timezone})`;
  if (t.pattern === 'weekly') {
    const names = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
    const days = (t.weekdays ?? []).map((d) => names[d] ?? String(d)).join(', ');
    return `Setiap ${days} pukul ${t.timeOfDay ?? ''} (${t.timezone})`;
  }
  const mins = t.intervalMinutes ?? 0;
  if (mins % 1440 === 0) return `Setiap ${mins / 1440} hari`;
  if (mins % 60 === 0) return `Setiap ${mins / 60} jam`;
  return `Setiap ${mins} menit`;
}

// ---------- validasi + CRUD ----------

function validateTimezone(tz: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    throw new ScheduleError(`Zona waktu tidak dikenal: ${tz}`);
  }
}

export function normalizeInput(input: ScheduleInput, nowMs: number): Required<Omit<ScheduleInput, 'endsAt'>> & { endsAt: string | null } {
  const name = input.name.trim();
  if (!name || name.length > 80) throw new ScheduleError('Nama jadwal wajib diisi (maks 80 karakter).');
  const prompt = input.prompt.trim();
  if (!prompt || prompt.length > 4000) throw new ScheduleError('Prompt tugas wajib diisi (maks 4000 karakter).');
  if (!input.roomId) throw new ScheduleError('Ruang tujuan wajib dipilih.');
  const timezone = validateTimezone(input.timezone?.trim() || 'Asia/Jakarta');
  let timeOfDay: string | null = null;
  let weekdays: number[] | null = null;
  let intervalMinutes: number | null = null;
  let runAt: string | null = null;
  if (input.pattern === 'once') {
    const at = input.runAt ? Date.parse(input.runAt) : NaN;
    if (!Number.isFinite(at)) throw new ScheduleError('Tanggal-jam untuk jadwal sekali wajib valid.');
    if (at <= nowMs) throw new ScheduleError('Waktu jadwal sekali harus di masa depan.');
    runAt = new Date(at).toISOString();
  } else if (input.pattern === 'daily') {
    timeOfDay = input.timeOfDay ?? '';
    parseTimeOfDay(timeOfDay);
  } else if (input.pattern === 'weekly') {
    timeOfDay = input.timeOfDay ?? '';
    parseTimeOfDay(timeOfDay);
    weekdays = [...new Set((input.weekdays ?? []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
    if (weekdays.length === 0) throw new ScheduleError('Pilih minimal satu hari untuk jadwal mingguan.');
  } else if (input.pattern === 'interval') {
    intervalMinutes = Math.floor(input.intervalMinutes ?? 0);
    if (intervalMinutes < MIN_INTERVAL_MINUTES) throw new ScheduleError(`Interval minimum ${MIN_INTERVAL_MINUTES} menit.`);
    if (intervalMinutes > MAX_INTERVAL_MINUTES) throw new ScheduleError('Interval terlalu besar (maks 30 hari).');
    // Anchor interval: runAt eksplisit atau sekarang + interval.
    const anchor = input.runAt ? Date.parse(input.runAt) : NaN;
    runAt = new Date(Number.isFinite(anchor) && anchor > nowMs ? anchor : nowMs + intervalMinutes * 60_000).toISOString();
  } else {
    throw new ScheduleError('Pola jadwal tidak dikenal.');
  }
  let endsAt: string | null = null;
  if (input.endsAt) {
    const end = Date.parse(input.endsAt);
    if (!Number.isFinite(end) || end <= nowMs) throw new ScheduleError('Batas akhir harus di masa depan.');
    endsAt = new Date(end).toISOString();
  }
  return { name, prompt, roomId: input.roomId, pattern: input.pattern, timeOfDay, weekdays, intervalMinutes, runAt, timezone, endsAt };
}

type Row = Record<string, unknown>;

function rowToSchedule(r: Row): AgentSchedule {
  return {
    id: String(r.id),
    workspaceId: String(r.workspace_id),
    userId: String(r.user_id),
    agentId: String(r.agent_id),
    roomId: String(r.room_id),
    name: String(r.name),
    prompt: String(r.prompt),
    pattern: String(r.pattern) as SchedulePattern,
    timeOfDay: r.time_of_day == null ? null : String(r.time_of_day),
    weekdays: r.weekdays == null ? null : (JSON.parse(String(r.weekdays)) as number[]),
    intervalMinutes: r.interval_minutes == null ? null : Number(r.interval_minutes),
    runAt: r.run_at == null ? null : String(r.run_at),
    timezone: String(r.timezone),
    active: Number(r.active) === 1,
    endsAt: r.ends_at == null ? null : String(r.ends_at),
    nextRunAt: r.next_run_at == null ? null : String(r.next_run_at),
    lastRunAt: r.last_run_at == null ? null : String(r.last_run_at),
    lastStatus: r.last_status == null ? null : String(r.last_status),
    lastMessageId: r.last_message_id == null ? null : String(r.last_message_id),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function rowToRun(r: Row): ScheduleRun {
  return {
    id: String(r.id),
    scheduleId: String(r.schedule_id),
    firedAt: String(r.fired_at),
    status: String(r.status) as ScheduleRunStatus,
    messageId: r.message_id == null ? null : String(r.message_id),
    detail: String(r.detail ?? ''),
  };
}

export function timingOf(s: AgentSchedule): ScheduleTiming {
  return {
    pattern: s.pattern,
    timeOfDay: s.timeOfDay,
    weekdays: s.weekdays,
    intervalMinutes: s.intervalMinutes,
    runAt: s.runAt,
    timezone: s.timezone,
    endsAt: s.endsAt,
  };
}

export async function getSchedule(db: Db, id: string): Promise<AgentSchedule | null> {
  const row = (await db.get('SELECT * FROM agent_schedules WHERE id = ?', [id])) as Row | undefined;
  return row ? rowToSchedule(row) : null;
}

export async function listSchedulesForAgent(db: Db, agentId: string, userId: string): Promise<AgentSchedule[]> {
  const rows = (await db.all(
    'SELECT * FROM agent_schedules WHERE agent_id = ? AND user_id = ? ORDER BY created_at ASC',
    [agentId, userId],
  )) as Row[];
  return rows.map(rowToSchedule);
}

export async function listScheduleRuns(db: Db, scheduleId: string, limit = 20): Promise<ScheduleRun[]> {
  const rows = (await db.all(
    'SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY fired_at DESC LIMIT ?',
    [scheduleId, Math.min(Math.max(limit, 1), 100)],
  )) as Row[];
  return rows.map(rowToRun);
}

export async function countActiveSchedules(db: Db, userId: string): Promise<number> {
  const row = (await db.get('SELECT COUNT(*) AS n FROM agent_schedules WHERE user_id = ? AND active = 1', [userId])) as Row;
  return Number(row.n ?? 0);
}

async function assertRoomUsable(db: Db, workspaceId: string, roomId: string, agentId: string): Promise<void> {
  const room = await getRoom(db, roomId);
  if (!room || room.workspaceId !== workspaceId || room.kind === 'dm') {
    throw new ScheduleError('Ruang tujuan tidak ditemukan di workspace ini.', 404);
  }
  const member = await getMember(db, roomId, agentId);
  if (!member) throw new ScheduleError('Agent bukan peserta ruang tujuan. Undang agent ke ruang itu dulu.', 400);
}

export async function createSchedule(
  db: Db,
  input: ScheduleInput & { workspaceId: string; userId: string; agentId: string },
  nowMs = Date.now(),
): Promise<AgentSchedule> {
  const agent = await getAgent(db, input.agentId);
  if (!agent || agent.workspaceId !== input.workspaceId || agent.kind === 'human') {
    throw new ScheduleError('Agent tidak ditemukan.', 404);
  }
  const clean = normalizeInput(input, nowMs);
  await assertRoomUsable(db, input.workspaceId, clean.roomId, input.agentId);
  if ((await countActiveSchedules(db, input.userId)) >= MAX_ACTIVE_SCHEDULES_PER_USER) {
    throw new ScheduleError(`Maksimal ${MAX_ACTIVE_SCHEDULES_PER_USER} jadwal aktif per pengguna. Nonaktifkan jadwal lain dulu.`, 409);
  }
  const timing: ScheduleTiming = {
    pattern: clean.pattern,
    timeOfDay: clean.timeOfDay,
    weekdays: clean.weekdays,
    intervalMinutes: clean.intervalMinutes,
    runAt: clean.runAt,
    timezone: clean.timezone,
    endsAt: clean.endsAt,
  };
  const next = nextRunAfter(timing, nowMs);
  if (next === null) throw new ScheduleError('Jadwal tidak punya waktu run berikutnya (periksa batas akhir).');
  const id = uuidv7();
  const now = nowIso();
  await db.run(
    `INSERT INTO agent_schedules (id, workspace_id, user_id, agent_id, room_id, name, prompt, pattern, time_of_day, weekdays, interval_minutes, run_at, timezone, active, ends_at, next_run_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
    [
      id, input.workspaceId, input.userId, input.agentId, clean.roomId, clean.name, clean.prompt, clean.pattern,
      clean.timeOfDay, clean.weekdays ? JSON.stringify(clean.weekdays) : null, clean.intervalMinutes, clean.runAt,
      clean.timezone, clean.endsAt, new Date(next).toISOString(), now, now,
    ],
  );
  return (await getSchedule(db, id))!;
}

export async function updateSchedule(
  db: Db,
  schedule: AgentSchedule,
  patch: Partial<ScheduleInput> & { active?: boolean },
  nowMs = Date.now(),
): Promise<AgentSchedule> {
  const merged: ScheduleInput = {
    name: patch.name ?? schedule.name,
    prompt: patch.prompt ?? schedule.prompt,
    roomId: patch.roomId ?? schedule.roomId,
    pattern: patch.pattern ?? schedule.pattern,
    timeOfDay: patch.timeOfDay !== undefined ? patch.timeOfDay : schedule.timeOfDay,
    weekdays: patch.weekdays !== undefined ? patch.weekdays : schedule.weekdays,
    intervalMinutes: patch.intervalMinutes !== undefined ? patch.intervalMinutes : schedule.intervalMinutes,
    runAt: patch.runAt !== undefined ? patch.runAt : schedule.runAt,
    timezone: patch.timezone ?? schedule.timezone,
    endsAt: patch.endsAt !== undefined ? patch.endsAt : schedule.endsAt,
  };
  // Jadwal sekali yang sudah lewat tidak bisa diedit polanya tanpa runAt baru.
  const clean = normalizeInput(merged, nowMs);
  await assertRoomUsable(db, schedule.workspaceId, clean.roomId, schedule.agentId);
  const active = patch.active !== undefined ? patch.active : schedule.active;
  if (active && !schedule.active && (await countActiveSchedules(db, schedule.userId)) >= MAX_ACTIVE_SCHEDULES_PER_USER) {
    throw new ScheduleError(`Maksimal ${MAX_ACTIVE_SCHEDULES_PER_USER} jadwal aktif per pengguna.`, 409);
  }
  const timing: ScheduleTiming = {
    pattern: clean.pattern, timeOfDay: clean.timeOfDay, weekdays: clean.weekdays,
    intervalMinutes: clean.intervalMinutes, runAt: clean.runAt, timezone: clean.timezone, endsAt: clean.endsAt,
  };
  const next = active ? nextRunAfter(timing, nowMs) : null;
  if (active && next === null) throw new ScheduleError('Jadwal tidak punya waktu run berikutnya (periksa batas akhir).');
  await db.run(
    `UPDATE agent_schedules SET name = ?, prompt = ?, room_id = ?, pattern = ?, time_of_day = ?, weekdays = ?, interval_minutes = ?, run_at = ?, timezone = ?, active = ?, ends_at = ?, next_run_at = ?, updated_at = ? WHERE id = ?`,
    [
      clean.name, clean.prompt, clean.roomId, clean.pattern, clean.timeOfDay,
      clean.weekdays ? JSON.stringify(clean.weekdays) : null, clean.intervalMinutes, clean.runAt,
      clean.timezone, active ? 1 : 0, clean.endsAt, next ? new Date(next).toISOString() : null, nowIso(), schedule.id,
    ],
  );
  return (await getSchedule(db, schedule.id))!;
}

export async function deleteSchedule(db: Db, id: string): Promise<void> {
  await db.run('DELETE FROM schedule_runs WHERE schedule_id = ?', [id]);
  await db.run('DELETE FROM agent_schedules WHERE id = ?', [id]);
}

// ---------- penjadwal ----------

export interface SchedulerOptions {
  tickMs?: number;
  catchUpMs?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

export class Scheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  private push: PushNotifier | null = null;
  private running = new Map<string, { messageId: string; startedAt: number }>();
  private readonly tickMs: number;
  private readonly catchUpMs: number;
  private readonly now: () => number;

  constructor(
    private readonly db: Db,
    private readonly hub: Hub,
    private readonly astac: AstacService,
    opts: SchedulerOptions = {},
  ) {
    this.tickMs = opts.tickMs ?? 30_000;
    this.catchUpMs = opts.catchUpMs ?? CATCH_UP_MS;
    this.now = opts.now ?? (() => Date.now());
  }

  /** Notifikasi push (v0.24.0): kegagalan jadwal memberi tahu pemiliknya. */
  attachPush(push: PushNotifier): void {
    this.push = push;
  }

  start(): void {
    if (this.timer) return;
    // Catch-up sekali saat naik, lalu tick berkala.
    void this.tickOnce().catch(() => {});
    this.timer = setInterval(() => {
      void this.tickOnce().catch(() => {});
    }, this.tickMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Satu putaran pemeriksaan jadwal jatuh tempo (dipakai test). */
  async tickOnce(nowMs = this.now()): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const rows = (await this.db.all(
        'SELECT * FROM agent_schedules WHERE active = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at ASC LIMIT 20',
        [new Date(nowMs).toISOString()],
      )) as Row[];
      for (const row of rows) {
        await this.handleDue(rowToSchedule(row), nowMs);
      }
    } finally {
      this.ticking = false;
    }
  }

  /** Jalankan sekarang (tombol UI); tidak mengubah pola berikutnya kecuali sekali. */
  async runNow(schedule: AgentSchedule): Promise<ScheduleRun> {
    const nowMs = this.now();
    return this.fire(schedule, nowMs, nowMs, true);
  }

  private async handleDue(schedule: AgentSchedule, nowMs: number): Promise<void> {
    const slotMs = schedule.nextRunAt ? Date.parse(schedule.nextRunAt) : NaN;
    if (!Number.isFinite(slotMs)) return;
    if (nowMs - slotMs > this.catchUpMs) {
      await this.recordAndAdvance(schedule, slotMs, nowMs, 'skipped_missed', null, 'Engine tidak berjalan saat jadwal jatuh tempo; slot dilewati.');
      return;
    }
    await this.fire(schedule, slotMs, nowMs, false);
  }

  private async fire(schedule: AgentSchedule, slotMs: number, nowMs: number, manual: boolean): Promise<ScheduleRun> {
    const finish = async (status: ScheduleRunStatus, messageId: string | null, detail: string): Promise<ScheduleRun> => {
      if (manual) {
        const run = await this.recordRun(schedule, nowMs, status, messageId, detail);
        if (schedule.pattern === 'once' && status === 'fired') {
          await this.db.run('UPDATE agent_schedules SET active = 0, next_run_at = NULL, last_status = ?, updated_at = ? WHERE id = ?', ['completed_once', nowIso(), schedule.id]);
        }
        return run;
      }
      return this.recordAndAdvance(schedule, slotMs, nowMs, status, messageId, detail);
    };

    // Anti-tumpang-tindih: run sebelumnya masih berjalan.
    const inFlight = this.running.get(schedule.id);
    if (inFlight && nowMs - inFlight.startedAt < RUNNING_CLEAR_MS) {
      return finish('skipped_overlap', null, 'Run sebelumnya masih berjalan; slot ini dilewati.');
    }
    if (inFlight) this.running.delete(schedule.id);

    const agent = await getAgent(this.db, schedule.agentId);
    if (!agent || agent.workspaceId !== schedule.workspaceId) {
      const run = await this.recordRun(schedule, nowMs, 'agent_missing', null, 'Agent sudah dihapus; jadwal dinonaktifkan.');
      await this.deactivate(schedule.id, 'agent_missing');
      return run;
    }
    const room = await getRoom(this.db, schedule.roomId);
    if (!room || room.workspaceId !== schedule.workspaceId || room.kind === 'dm') {
      const run = await this.recordRun(schedule, nowMs, 'room_missing', null, 'Ruang tujuan sudah dihapus; jadwal dinonaktifkan.');
      await this.deactivate(schedule.id, 'room_missing');
      return run;
    }
    const human = (await this.db.get(
      "SELECT id FROM agents WHERE user_id = ? AND workspace_id = ? AND kind = 'human' LIMIT 1",
      [schedule.userId, schedule.workspaceId],
    )) as { id: string } | undefined;
    if (!human) {
      const run = await this.recordRun(schedule, nowMs, 'owner_missing', null, 'Pemilik jadwal tidak lagi di workspace; jadwal dinonaktifkan.');
      await this.deactivate(schedule.id, 'owner_missing');
      return run;
    }
    const member = await getMember(this.db, schedule.roomId, schedule.agentId);
    if (!member) {
      return finish('failed', null, 'Agent bukan lagi peserta ruang tujuan.');
    }
    if (member.paused) {
      return finish('skipped_paused', null, 'Agent sedang dijeda di ruang ini; slot dilewati.');
    }
    // ASTAC fail-closed: periksa gerbang Model A sebelum posting agar
    // kegagalan tercatat di riwayat jadwal tanpa debit.
    if (agent.source === ASTAC_FREE_SOURCE) {
      const pre = await this.astac.preflight(agent);
      if (!pre.ok) {
        return finish('failed', null, pre.message);
      }
    }
    let messageId: string | null = null;
    try {
      const message = await this.hub.postMessage(
        schedule.roomId,
        human.id,
        {
          kind: 'chat',
          text: schedule.prompt,
          audience: [schedule.agentId],
          meta: { schedule: { id: schedule.id, name: schedule.name } },
          clientMessageId: manual ? `sched-${schedule.id}-manual-${nowMs}` : `sched-${schedule.id}-${slotMs}`,
        },
        { senderKind: 'human' },
      );
      messageId = message.id;
    } catch (err) {
      return finish('failed', null, err instanceof Error ? err.message : String(err));
    }
    this.running.set(schedule.id, { messageId: messageId ?? '', startedAt: nowMs });
    void this.hub.whenIdle(schedule.roomId).then(() => {
      const cur = this.running.get(schedule.id);
      if (cur && cur.messageId === messageId) this.running.delete(schedule.id);
    }).catch(() => {});
    const lateNote = !manual && nowMs - slotMs > this.tickMs * 2 ? ' (catch-up sesudah engine naik)' : '';
    return finish('fired', messageId, manual ? 'Dijalankan manual dari UI.' : `Jadwal jatuh tempo.${lateNote}`);
  }

  private async recordRun(schedule: AgentSchedule, nowMs: number, status: ScheduleRunStatus, messageId: string | null, detail: string): Promise<ScheduleRun> {
    const run: ScheduleRun = {
      id: uuidv7(),
      scheduleId: schedule.id,
      firedAt: new Date(nowMs).toISOString(),
      status,
      messageId,
      detail,
    };
    await this.db.run(
      'INSERT INTO schedule_runs (id, schedule_id, fired_at, status, message_id, detail) VALUES (?, ?, ?, ?, ?, ?)',
      [run.id, run.scheduleId, run.firedAt, run.status, run.messageId, run.detail],
    );
    await this.db.run(
      'UPDATE agent_schedules SET last_run_at = ?, last_status = ?, last_message_id = ?, updated_at = ? WHERE id = ?',
      [run.firedAt, status, messageId, nowIso(), schedule.id],
    );
    // Push kegagalan jadwal (v0.24.0). Status 'fired' tidak di-push di
    // sini: selesai/gagalnya run agent dilaporkan Hub saat run berakhir.
    // skipped_overlap/skipped_paused adalah lewatan wajar, bukan gagal.
    if (this.push && (status === 'failed' || status === 'agent_missing' || status === 'room_missing' || status === 'owner_missing' || status === 'skipped_missed')) {
      void this.push.notifyScheduledRun({
        userId: schedule.userId,
        scheduleId: schedule.id,
        scheduleName: schedule.name,
        roomId: schedule.roomId,
        status: 'failed',
        detail,
        eventId: run.id,
      }).catch(() => {});
    }
    return run;
  }

  private async recordAndAdvance(
    schedule: AgentSchedule,
    slotMs: number,
    nowMs: number,
    status: ScheduleRunStatus,
    messageId: string | null,
    detail: string,
  ): Promise<ScheduleRun> {
    const run = await this.recordRun(schedule, nowMs, status, messageId, detail);
    if (schedule.pattern === 'once') {
      await this.db.run(
        'UPDATE agent_schedules SET active = 0, next_run_at = NULL, last_status = ?, updated_at = ? WHERE id = ?',
        [status === 'fired' ? 'completed_once' : status, nowIso(), schedule.id],
      );
      return run;
    }
    // Lanjut dari slot (menjaga irama); bila hasilnya masih di masa lalu
    // (downtime panjang), lompat ke sesudah sekarang — tidak mengejar slot.
    let next = nextRunAfter(timingOf(schedule), slotMs);
    if (next !== null && next <= nowMs) next = nextRunAfter(timingOf(schedule), nowMs);
    await this.db.run(
      'UPDATE agent_schedules SET next_run_at = ?, active = ?, updated_at = ? WHERE id = ?',
      [next ? new Date(next).toISOString() : null, next ? 1 : 0, nowIso(), schedule.id],
    );
    return run;
  }

  private async deactivate(id: string, status: ScheduleRunStatus): Promise<void> {
    await this.db.run(
      'UPDATE agent_schedules SET active = 0, next_run_at = NULL, last_status = ?, updated_at = ? WHERE id = ?',
      [status, nowIso(), id],
    );
  }
}
