// REST API (DESIGN §7). Bearer auth on everything except health/login/card.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  addMemberSchema,
  approvalDecideSchema,
  createAgentSchema,
  createHandoffSchema,
  createRoomSchema,
  createTaskSchema,
  evidenceSchema,
  knowledgeProposeSchema,
  loginSchema,
  memoryWriteSchema,
  postMessageSchema,
  quotaSchema,
  secretSchema,
  updateAgentSchema,
  verifySchema,
  type AgentCard,
  type Part,
} from '@astamesh/core';
import { authenticate, issueToken, type AuthContext } from './auth.js';
import { latestQuota, recordQuota, usageSummary } from './budget.js';
import type { Db } from './db.js';
import type { Hub } from './hub.js';
import {
  listContextItems,
  listKnowledge,
  proposeKnowledge,
  reviewKnowledge,
  searchMemory,
  writeContextItem,
} from './memory.js';
import { decideApproval, getApproval, listApprovals } from './approvals.js';
import {
  addEvidence,
  cancelTask,
  createTask,
  DomainError,
  getTask,
  listEvidence,
  listHandoffs,
  listTasks,
  startTask,
  submitTask,
  verifyTask,
} from './tasks.js';
import {
  addMember,
  createAgent,
  createRoom,
  deleteAgent,
  getAgent,
  getMember,
  getRoom,
  listAgents,
  listMembers,
  listMessages,
  listRooms,
  removeMember,
  updateAgent,
  updateSeenSeq,
  USER_AGENT_ID,
} from './store.js';
import { createBrain } from './brains/index.js';
import type { Vault } from './vault.js';
import { safeEqual } from './vault.js';

export interface RouteDeps {
  db: Db;
  vault: Vault;
  hub: Hub;
  passphrase: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext;
  }
}

function fail(reply: FastifyReply, status: number, message: string): FastifyReply {
  return reply.code(status).send({ error: message });
}

export function registerRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { db, vault, hub } = deps;

  app.setErrorHandler((err: Error, _req, reply) => {
    if (err instanceof DomainError) return fail(reply, err.statusCode, err.message);
    app.log.error(err);
    return fail(reply, 500, String(err.message ?? err));
  });

  const authGuard = async (req: FastifyRequest, reply: FastifyReply) => {
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    const auth = authenticate(db, token);
    if (!auth) return fail(reply, 401, 'token tidak valid');
    req.auth = auth;
  };
  const ownerOnly = async (req: FastifyRequest, reply: FastifyReply) => {
    await authGuard(req, reply);
    if (reply.sent) return;
    if (!req.auth?.isOwner) return fail(reply, 403, 'hanya owner');
  };

  // ---- public ----
  app.get('/api/health', async () => ({ ok: true, service: 'astamesh', version: '0.1.0' }));

  app.post('/api/auth/login', async (req, reply) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'passphrase wajib diisi');
    if (!safeEqual(parsed.data.passphrase, deps.passphrase)) {
      return fail(reply, 401, 'passphrase salah');
    }
    const token = issueToken(db, USER_AGENT_ID, ['*']);
    return { token, agentId: USER_AGENT_ID };
  });

  app.get('/.well-known/agent-card.json', async () => ({
    name: 'AstaMesh Engine',
    description: 'Multi-agent workspace engine',
    version: '0.1.0',
    capabilities: { streaming: true, tools: true, handoff: true, memory: true },
    security: { schemes: ['bearer'] },
    agents: listAgents(db).map((a) => ({ handle: a.handle, card: `/api/agents/${a.id}/card` })),
  }));

  // ---- agents ----
  app.get('/api/agents', { preHandler: authGuard }, async () => ({ agents: listAgents(db) }));

  app.post('/api/agents', { preHandler: ownerOnly }, async (req, reply) => {
    const parsed = createAgentSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    try {
      const agent = createAgent(db, parsed.data);
      return reply.code(201).send({ agent });
    } catch (err) {
      return fail(reply, 409, `gagal membuat agent: ${String(err)}`);
    }
  });

  app.get('/api/agents/:id', { preHandler: authGuard }, async (req, reply) => {
    const agent = getAgent(db, (req.params as { id: string }).id);
    if (!agent) return fail(reply, 404, 'agent tidak ditemukan');
    return { agent, quota: latestQuota(db, agent.id) };
  });

  app.patch('/api/agents/:id', { preHandler: ownerOnly }, async (req, reply) => {
    const parsed = updateAgentSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const id = (req.params as { id: string }).id;
    const current = getAgent(db, id);
    if (!current) return fail(reply, 404, 'agent tidak ditemukan');
    const card: AgentCard = {
      ...current.card,
      ...(parsed.data.card ?? {}),
      name: parsed.data.displayName ?? current.card.name,
      brainType: parsed.data.brainType ?? current.brainType,
    } as AgentCard;
    const agent = updateAgent(db, id, {
      displayName: parsed.data.displayName,
      avatarHue: parsed.data.avatarHue,
      brainType: parsed.data.brainType,
      brainConfig: parsed.data.brainConfig,
      card,
      status: parsed.data.status,
      permissionLevel: parsed.data.permissionLevel,
    });
    return { agent };
  });

  app.delete('/api/agents/:id', { preHandler: ownerOnly }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (id === USER_AGENT_ID) return fail(reply, 400, 'owner tidak bisa dihapus');
    if (!deleteAgent(db, id)) return fail(reply, 404, 'agent tidak ditemukan');
    return { ok: true };
  });

  app.get('/api/agents/:id/card', { preHandler: authGuard }, async (req, reply) => {
    const agent = getAgent(db, (req.params as { id: string }).id);
    if (!agent) return fail(reply, 404, 'agent tidak ditemukan');
    return { card: agent.card };
  });

  app.post('/api/agents/:id/test', { preHandler: ownerOnly }, async (req, reply) => {
    const agent = getAgent(db, (req.params as { id: string }).id);
    if (!agent) return fail(reply, 404, 'agent tidak ditemukan');
    const brain = createBrain(agent, { db, vault });
    const caps = brain.capabilities();
    const quota = await brain.quota();
    if (agent.brainType === 'cli' && !String(agent.brainConfig.command ?? '')) {
      return fail(reply, 400, 'brain cli butuh brainConfig.command');
    }
    return { ok: true, brainType: agent.brainType, capabilities: caps, quota };
  });

  app.post('/api/agents/:id/token', { preHandler: ownerOnly }, async (req, reply) => {
    const agent = getAgent(db, (req.params as { id: string }).id);
    if (!agent) return fail(reply, 404, 'agent tidak ditemukan');
    const token = issueToken(db, agent.id, ['agent']);
    return reply.code(201).send({ token, agentId: agent.id });
  });

  app.post('/api/agents/:id/quota', { preHandler: ownerOnly }, async (req, reply) => {
    const parsed = quotaSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'payload kuota tidak valid');
    const agent = getAgent(db, (req.params as { id: string }).id);
    if (!agent) return fail(reply, 404, 'agent tidak ditemukan');
    const snapshot = recordQuota(db, agent.id, parsed.data.remaining, parsed.data.resetAt ?? null, parsed.data.source);
    return { quota: snapshot };
  });

  app.post('/api/secrets', { preHandler: ownerOnly }, async (req, reply) => {
    const parsed = secretSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'payload secret tidak valid');
    vault.setSecret(db, parsed.data.agentId ?? null, parsed.data.name, parsed.data.value);
    return reply.code(201).send({ ok: true });
  });

  // ---- rooms ----
  app.get('/api/rooms', { preHandler: authGuard }, async () => ({
    rooms: listRooms(db).map((r) => ({ ...r, members: listMembers(db, r.id) })),
  }));

  app.post('/api/rooms', { preHandler: authGuard }, async (req, reply) => {
    const parsed = createRoomSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const room = createRoom(db, { ...parsed.data, createdBy: req.auth!.agentId });
    addMember(db, room.id, req.auth!.agentId, 'lead', false);
    for (const id of parsed.data.memberIds) {
      if (getAgent(db, id)) addMember(db, room.id, id, 'member', true);
    }
    return reply.code(201).send({ room, members: listMembers(db, room.id) });
  });

  app.get('/api/rooms/:id', { preHandler: authGuard }, async (req, reply) => {
    const room = getRoom(db, (req.params as { id: string }).id);
    if (!room) return fail(reply, 404, 'room tidak ditemukan');
    return { room, members: listMembers(db, room.id) };
  });

  app.post('/api/rooms/:id/members', { preHandler: authGuard }, async (req, reply) => {
    const parsed = addMemberSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'payload member tidak valid');
    const roomId = (req.params as { id: string }).id;
    if (!getRoom(db, roomId)) return fail(reply, 404, 'room tidak ditemukan');
    if (!getAgent(db, parsed.data.agentId)) return fail(reply, 404, 'agent tidak ditemukan');
    const member = addMember(db, roomId, parsed.data.agentId, parsed.data.role, parsed.data.autoReply);
    return reply.code(201).send({ member });
  });

  app.delete('/api/rooms/:id/members/:agentId', { preHandler: authGuard }, async (req, reply) => {
    const { id, agentId } = req.params as { id: string; agentId: string };
    if (!removeMember(db, id, agentId)) return fail(reply, 404, 'member tidak ditemukan');
    return { ok: true };
  });

  app.get('/api/rooms/:id/messages', { preHandler: authGuard }, async (req, reply) => {
    const roomId = (req.params as { id: string }).id;
    if (!getRoom(db, roomId)) return fail(reply, 404, 'room tidak ditemukan');
    const q = req.query as { after_seq?: string; limit?: string };
    const afterSeq = Number(q.after_seq ?? 0) || 0;
    const limit = Math.min(500, Number(q.limit ?? 100) || 100);
    const messages = listMessages(db, roomId, afterSeq, limit);
    if (messages.length > 0) {
      updateSeenSeq(db, roomId, req.auth!.agentId, messages[messages.length - 1].seq);
    }
    return { messages };
  });

  app.post('/api/rooms/:id/stop', { preHandler: authGuard }, async (req, reply) => {
    const { id } = req.params as { id: string };
    hub.stopRoom(id);
    return { ok: true };
  });

  app.post('/api/rooms/:id/messages', { preHandler: authGuard }, async (req, reply) => {
    const parsed = postMessageSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const roomId = (req.params as { id: string }).id;
    if (!getRoom(db, roomId)) return fail(reply, 404, 'room tidak ditemukan');
    if (!req.auth!.isOwner && !getMember(db, roomId, req.auth!.agentId)) {
      return fail(reply, 403, 'bukan member room');
    }
    const message = await hub.postMessage(roomId, req.auth!.agentId, {
      kind: parsed.data.kind,
      parts: parsed.data.parts as Part[] | undefined,
      text: parsed.data.text,
      replyTo: parsed.data.replyTo ?? null,
      taskId: parsed.data.taskId ?? null,
      audience: parsed.data.audience ?? null,
      meta: parsed.data.meta,
    });
    return reply.code(201).send({ message });
  });

  // ---- tasks ----
  app.get('/api/tasks', { preHandler: authGuard }, async (req) => {
    const q = req.query as { roomId?: string };
    return { tasks: listTasks(db, q.roomId) };
  });

  app.post('/api/tasks', { preHandler: authGuard }, async (req, reply) => {
    const parsed = createTaskSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const task = createTask(db, parsed.data);
    return reply.code(201).send({ task });
  });

  app.get('/api/tasks/:id', { preHandler: authGuard }, async (req, reply) => {
    const task = getTask(db, (req.params as { id: string }).id);
    if (!task) return fail(reply, 404, 'tugas tidak ditemukan');
    return { task, evidence: listEvidence(db, task.id) };
  });

  app.post('/api/tasks/:id/start', { preHandler: authGuard }, async (req) => {
    const task = startTask(db, (req.params as { id: string }).id, req.auth!.agentId);
    return { task };
  });

  app.post('/api/tasks/:id/evidence', { preHandler: authGuard }, async (req, reply) => {
    const parsed = evidenceSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'payload evidence tidak valid');
    const evidence = addEvidence(db, (req.params as { id: string }).id, req.auth!.agentId, parsed.data.kind, parsed.data.payload);
    return reply.code(201).send({ evidence });
  });

  app.post('/api/tasks/:id/submit', { preHandler: authGuard }, async (req) => {
    const task = submitTask(db, (req.params as { id: string }).id, req.auth!.agentId);
    return { task };
  });

  app.post('/api/tasks/:id/verify', { preHandler: authGuard }, async (req, reply) => {
    const parsed = verifySchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'payload verify tidak valid');
    const task = verifyTask(db, (req.params as { id: string }).id, req.auth!.agentId, parsed.data.decision);
    return { task };
  });

  app.post('/api/tasks/:id/cancel', { preHandler: authGuard }, async (req) => {
    const task = cancelTask(db, (req.params as { id: string }).id);
    return { task };
  });

  // ---- handoffs ----
  app.get('/api/handoffs', { preHandler: authGuard }, async (req) => {
    const q = req.query as { roomId?: string };
    return { handoffs: listHandoffs(db, q.roomId) };
  });

  app.post('/api/handoffs', { preHandler: authGuard }, async (req, reply) => {
    const parsed = createHandoffSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const body = req.body as { roomId?: string };
    if (!body.roomId) return fail(reply, 400, 'roomId wajib diisi');
    const res = await hub.createHandoff({ roomId: body.roomId, ...parsed.data });
    if (res.approval) return reply.code(202).send({ approval: res.approval });
    return reply.code(201).send({ handoff: res.handoff });
  });

  // ---- memory & knowledge ----
  app.get('/api/memory/search', { preHandler: authGuard }, async (req) => {
    const q = req.query as { q?: string; scope?: string; limit?: string };
    const scopes = q.scope ? [q.scope] : undefined;
    const results = searchMemory(db, { q: q.q ?? '', scopes, limit: Number(q.limit ?? 10) || 10 });
    return { results: results.map((r) => ({ ...r.item, score: Number(r.score.toFixed(3)) })) };
  });

  app.get('/api/memory', { preHandler: authGuard }, async (req) => {
    const q = req.query as { scope?: string; limit?: string };
    return { items: listContextItems(db, q.scope, Number(q.limit ?? 50) || 50) };
  });

  app.post('/api/memory', { preHandler: authGuard }, async (req, reply) => {
    const parsed = memoryWriteSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const item = writeContextItem(db, {
      ...parsed.data,
      evidenceRank: req.auth!.isOwner ? 'human' : parsed.data.evidenceRank,
    });
    return reply.code(201).send({ item });
  });

  app.get('/api/knowledge', { preHandler: authGuard }, async (req) => {
    const q = req.query as { status?: string };
    return { knowledge: listKnowledge(db, q.status) };
  });

  app.post('/api/knowledge', { preHandler: authGuard }, async (req, reply) => {
    const parsed = knowledgeProposeSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'payload knowledge tidak valid');
    const entry = proposeKnowledge(db, { ...parsed.data, proposedBy: req.auth!.agentId });
    return reply.code(201).send({ knowledge: entry });
  });

  app.post('/api/knowledge/:id/review', { preHandler: ownerOnly }, async (req, reply) => {
    const parsed = approvalDecideSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'payload review tidak valid');
    const entry = reviewKnowledge(db, (req.params as { id: string }).id, parsed.data.decision, req.auth!.agentId);
    if (!entry) return fail(reply, 404, 'knowledge tidak ditemukan atau sudah direview');
    return { knowledge: entry };
  });

  // ---- approvals ----
  app.get('/api/approvals', { preHandler: authGuard }, async (req) => {
    const q = req.query as { status?: string };
    return { approvals: listApprovals(db, q.status) };
  });

  app.post('/api/approvals/:id/decide', { preHandler: ownerOnly }, async (req, reply) => {
    const parsed = approvalDecideSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'payload decide tidak valid');
    const id = (req.params as { id: string }).id;
    const approval = decideApproval(db, id, parsed.data.decision, req.auth!.agentId);
    if (!approval) return fail(reply, 404, 'approval tidak ditemukan atau sudah diputuskan');
    if (parsed.data.decision === 'approve') {
      await hub.executeApproval(approval);
    } else {
      const fresh = getApproval(db, id)!;
      return { approval: fresh };
    }
    return { approval: getApproval(db, id) };
  });

  // ---- usage ----
  app.get('/api/usage/summary', { preHandler: authGuard }, async () => ({ usage: usageSummary(db) }));
}
