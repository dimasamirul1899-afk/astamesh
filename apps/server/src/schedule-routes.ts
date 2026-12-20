// Rute Agent Terjadwal (v0.23.0). Semua endpoint butuh sesi pengguna
// (sessionOnly): token agen tidak mengelola jadwal. Jadwal hanya bisa
// dikelola pembuatnya; pengguna lain melihat 404.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Db } from './db.js';
import type { RateLimiters } from './rate-limit.js';
import {
  createSchedule,
  deleteSchedule,
  describeTiming,
  getSchedule,
  listScheduleRuns,
  listSchedulesForAgent,
  ScheduleError,
  timingOf,
  updateSchedule,
  type AgentSchedule,
  type Scheduler,
} from './schedules.js';
import { getAgent } from './store.js';

type Guard = (req: FastifyRequest, reply: FastifyReply) => Promise<void>;

const inputSchema = z.object({
  name: z.string().min(1).max(80),
  prompt: z.string().min(1).max(4000),
  roomId: z.string().min(1),
  pattern: z.enum(['once', 'daily', 'weekly', 'interval']),
  timeOfDay: z.string().nullable().optional(),
  weekdays: z.array(z.number().int().min(0).max(6)).nullable().optional(),
  intervalMinutes: z.number().int().nullable().optional(),
  runAt: z.string().nullable().optional(),
  timezone: z.string().max(64).optional(),
  endsAt: z.string().nullable().optional(),
});

const patchSchema = inputSchema.partial().extend({ active: z.boolean().optional() });

function present(s: AgentSchedule) {
  return { ...s, summary: describeTiming(timingOf(s)) };
}

export function registerScheduleRoutes(
  app: FastifyInstance,
  deps: { db: Db; sessionOnly: Guard; scheduler: Scheduler; rateLimiters: RateLimiters },
): void {
  const { db, sessionOnly, scheduler, rateLimiters } = deps;

  const wrap = (fn: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) => async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      return await fn(req, reply);
    } catch (e) {
      if (e instanceof ScheduleError) return reply.code(e.status).send({ error: 'schedule_error', message: e.message });
      if (e instanceof z.ZodError) return reply.code(400).send({ error: 'invalid_input', message: 'Data jadwal tidak valid.' });
      throw e;
    }
  };

  const ownedSchedule = async (req: FastifyRequest): Promise<AgentSchedule | null> => {
    const id = (req.params as { id: string }).id;
    const schedule = await getSchedule(db, id);
    if (!schedule || schedule.userId !== req.auth!.userId || schedule.workspaceId !== req.auth!.workspaceId) return null;
    return schedule;
  };

  app.get('/api/agents/:id/schedules', { preHandler: sessionOnly }, wrap(async (req, reply) => {
    const agentId = (req.params as { id: string }).id;
    const agent = await getAgent(db, agentId);
    if (!agent || agent.workspaceId !== req.auth!.workspaceId) return reply.code(404).send({ error: 'not_found', message: 'Agent tidak ditemukan.' });
    const schedules = await listSchedulesForAgent(db, agentId, req.auth!.userId);
    return { schedules: schedules.map(present) };
  }));

  app.post('/api/agents/:id/schedules', { preHandler: sessionOnly }, wrap(async (req, reply) => {
    const userId = req.auth!.userId;
    if (!rateLimiters.scheduleCreate.allow(userId)) {
      return reply
        .code(429)
        .header('retry-after', String(rateLimiters.scheduleCreate.retryAfterSeconds(userId)))
        .send({ error: 'rate_limited', message: 'Terlalu banyak jadwal dibuat. Coba lagi sebentar lagi.' });
    }
    const body = inputSchema.parse(req.body);
    const schedule = await createSchedule(db, {
      ...body,
      workspaceId: req.auth!.workspaceId,
      userId,
      agentId: (req.params as { id: string }).id,
    });
    return reply.code(201).send({ schedule: present(schedule) });
  }));

  app.patch('/api/schedules/:id', { preHandler: sessionOnly }, wrap(async (req, reply) => {
    const schedule = await ownedSchedule(req);
    if (!schedule) return reply.code(404).send({ error: 'not_found', message: 'Jadwal tidak ditemukan.' });
    const patch = patchSchema.parse(req.body);
    const updated = await updateSchedule(db, schedule, patch);
    return { schedule: present(updated) };
  }));

  app.delete('/api/schedules/:id', { preHandler: sessionOnly }, wrap(async (req, reply) => {
    const schedule = await ownedSchedule(req);
    if (!schedule) return reply.code(404).send({ error: 'not_found', message: 'Jadwal tidak ditemukan.' });
    await deleteSchedule(db, schedule.id);
    return { ok: true };
  }));

  app.post('/api/schedules/:id/run-now', { preHandler: sessionOnly }, wrap(async (req, reply) => {
    const schedule = await ownedSchedule(req);
    if (!schedule) return reply.code(404).send({ error: 'not_found', message: 'Jadwal tidak ditemukan.' });
    const run = await scheduler.runNow(schedule);
    const fresh = await getSchedule(db, schedule.id);
    return { run, schedule: fresh ? present(fresh) : null };
  }));

  app.get('/api/schedules/:id/runs', { preHandler: sessionOnly }, wrap(async (req, reply) => {
    const schedule = await ownedSchedule(req);
    if (!schedule) return reply.code(404).send({ error: 'not_found', message: 'Jadwal tidak ditemukan.' });
    const runs = await listScheduleRuns(db, schedule.id);
    return { runs };
  }));
}
