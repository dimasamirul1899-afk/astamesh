import { isMuseLocalOrigin, isMuseLoopback } from './muse-manual-browser.js';
import { registerScreenShareRoutes } from './screen-share.js';
import { registerDownloadRoutes } from './downloads.js';
// REST API (DESIGN §7 + SaaS tenancy). Bearer auth on everything except
// health/login/register/card. Every tenant query is scoped to the
// session's active workspace; cross-workspace access returns 404.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  addMemberSchema,
  approvalDecideSchema,
  changePasswordSchema,
  createAgentSchema,
  createGeminiCliAccountSchema,
  createMuseAccountSchema,
  importMuseCookiesSchema,
  importMuseSessionSchema,
  museDefaultVpnSchema,
  createProxyProfileSchema,
  museNetworkSchema,
  updateProxyProfileSchema,
  deviceExecSchema,
  pairDeviceSchema,
  updateDeviceSchema,
  createHandoffSchema,
  createRoomSchema,
  updateRoomSchema,
  createTaskSchema,
  createWorkspaceSchema,
  emailLoginSchema,
  evidenceSchema,
  forgotPasswordSchema,
  inviteMemberSchema,
  knowledgeProposeSchema,
  memoryWriteSchema,
  postMessageSchema,
  quotaSchema,
  registerSchema,
  renameWorkspaceSchema,
  resetPasswordSchema,
  secretSchema,
  switchWorkspaceSchema,
  updateAgentSchema,
  updateProfileSchema,
  verifyEmailSchema,
  verifySchema,
  type Agent,
  type AgentCard,
  type Part,
  type Room,
  type Task,
  type User,
} from '@astamesh/core';
import {
  authenticate,
  clearAuthFailures,
  issueToken,
  rateLimitExceeded,
  recordAuthFailure,
  requestLimited,
  type AuthContext,
} from './auth.js';
import { consumeEmailToken, countRecentEmailTokens, createEmailToken } from './email-tokens.js';
import type { Mailer } from './mailer.js';
import type { Turnstile } from './turnstile.js';
import type { GoogleAuthService } from './google-auth.js';
import { latestQuota, recordQuota } from './budget.js';
import { bootstrapOwnerId, type Db } from './db.js';
import type { Hub } from './hub.js';
import {
  getContextItem,
  getKnowledge,
  listContextItems,
  listKnowledge,
  proposeKnowledge,
  reviewKnowledge,
  isMemoryCategory,
  MemorySearchError,
  searchMemoryStrict,
  writeContextItem,
  type MemoryCategory,
} from './memory.js';
import { decideApproval, getApproval, listApprovals } from './approvals.js';
import { verifyPassword } from './passwords.js';
import {
  addEvidence,
  createTask,
  DomainError,
  getTask,
  listEvidence,
  listVerifications,
  listHandoffs,
  listTasks,
} from './tasks.js';
import {
  addMember,
  createAgent,
  createRoom,
  agentDeletionPreview,
  deleteAgentCascade,
  getAgent,
  getAgentByHandle,
  getAgentInWorkspace,
  ensureRoomAccess,
  getMember,
  getRoomInWorkspace,
  listAgents,
  listMembers,
  listMessages,
  listMessagesPage,
  listRooms,
  removeMember,
  setMemberPaused,
  renameRoom,
  updateAgent,
  updateRoomHopLimit,
  updateSeenSeq,
} from './store.js';
import { agentUsageToday, jakartaToday, museAttribution, usageHistory } from './agent-usage.js';
import {
  addWorkspaceMember,
  createGoogleUser,
  createSession,
  createUser,
  createWorkspace,
  deleteAllSessions,
  deleteOtherSessions,
  deleteSession,
  ensureHumanAgent,
  getMembership,
  getUserByEmail,
  getUserByGoogleSub,
  getUserById,
  getWorkspace,
  linkGoogleSub,
  listWorkspaceMembers,
  renameWorkspace,
  seedWorkspace,
  sessionInfo,
  setEmailVerified,
  setSessionWorkspace,
  setUserPassword,
  updateUserDisplayName,
} from './users.js';
import { createBrain } from './brains/index.js';
import { brainConfigPolicyError, isInternalSecretName } from './brain-policy.js';
import { MuseBrainError, type MuseSessionManager } from './muse-accounts.js';
import { ASTAC_FREE_SOURCE, type AstacService } from './astac-link.js';
import { isLoopbackIp, secretMatches } from './astac-bot.js';
import { RemoteLoginBusyError, type RemoteLoginManager } from './muse-remote-login.js';
import { rowToDevice, type DeviceHub } from './devices.js';
import type { GeminiCliService } from './gemini-cli.js';
import type { GeminiAccountsManager } from './gemini-accounts.js';
import type { Vault } from './vault.js';
import { safeEqual } from './vault.js';

export interface RouteDeps {
  db: Db;
  vault: Vault;
  hub: Hub;
  passphrase: string;
  mailer: Mailer;
  turnstile: Turnstile;
  googleAuth: GoogleAuthService;
  muse: MuseSessionManager;
  remoteLogin: RemoteLoginManager;
  geminiCli: GeminiCliService;
  geminiAccounts: GeminiAccountsManager;
  devices: DeviceHub;
  downloadsDir: string;
  astac: AstacService;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext;
  }
}

function fail(reply: FastifyReply, status: number, message: string): FastifyReply {
  return reply.code(status).send({ error: message });
}

function zodFail(reply: FastifyReply, issues: { path: (string | number)[]; message: string }[]): FastifyReply {
  return fail(reply, 400, issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
}

export function registerRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { db, vault, hub, mailer, turnstile, googleAuth, muse, remoteLogin, geminiCli, geminiAccounts, devices, astac } = deps;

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
  /** Workspace owner only (session owner or owner's human-agent token). */
  const ownerOnly = async (req: FastifyRequest, reply: FastifyReply) => {
    await authGuard(req, reply);
    if (reply.sent) return;
    if (req.auth?.workspaceRole !== 'owner' || !req.auth?.isOwner) {
      return fail(reply, 403, 'hanya owner workspace');
    }
  };
  /** User session only (agent API tokens cannot manage accounts/workspaces). */
  const sessionOnly = async (req: FastifyRequest, reply: FastifyReply) => {
    await authGuard(req, reply);
    if (reply.sent) return;
    if (!req.auth?.sessionId) return fail(reply, 403, 'endpoint ini butuh sesi pengguna');
  };
  /**
   * Engine owner only: used for engine-level resources (the shared Gemini
   * CLI login session, global secrets). Muse accounts are per-user and
   * use sessionOnly + user scoping instead. The legacy passphrase login
   * is a session for the bootstrap owner, so it passes this guard too.
   */
  const engineOwnerOnly = async (req: FastifyRequest, reply: FastifyReply) => {
    await sessionOnly(req, reply);
    if (reply.sent) return;
    if (!req.auth?.isEngineOwner) return fail(reply, 403, 'hanya owner engine');
  };

  /**
   * Internal bot↔mesh (kontrak ASTAC): hanya loopback + header
   * x-asta-secret yang cocok dengan berkas rahasia bersama. Tanpa
   * berkas rahasia endpoint gagal tertutup (503).
   */
  const internalOnly = async (req: FastifyRequest, reply: FastifyReply) => {
    const secret = astac.bot.secret();
    if (!secret) return fail(reply, 503, 'link_unavailable');
    const presented = req.headers['x-asta-secret'];
    if (!isLoopbackIp(req.ip) || !secretMatches(secret, typeof presented === 'string' ? presented : undefined)) {
      return fail(reply, 401, 'unauthorized');
    }
  };

  registerScreenShareRoutes(app, sessionOnly, req => ({ userId: req.auth!.userId, workspaceId: req.auth!.workspaceId }));
  registerDownloadRoutes(app, deps.downloadsDir);

  // Workspace-scoped lookups: foreign ids resolve to null → 404 (no leak).
  const roomInWs = (req: FastifyRequest, id: string): Room | null =>
    getRoomInWorkspace(db, req.auth!.workspaceId, id);
  const agentInWs = (req: FastifyRequest, id: string): Agent | null =>
    getAgentInWorkspace(db, req.auth!.workspaceId, id);
  const taskInWs = (req: FastifyRequest, id: string): Task | null => {
    const task = getTask(db, id);
    return task && task.workspaceId === req.auth!.workspaceId ? task : null;
  };

  function authPayload(user: User, activeWorkspaceId: string | null, token?: string) {
    const info = sessionInfo(db, user, activeWorkspaceId);
    if (!info) return null;
    return {
      ...(token ? { token } : {}),
      user: info.user,
      workspaces: info.workspaces,
      activeWorkspaceId: info.activeWorkspaceId,
      agentId: info.agentId,
      role: info.role,
    };
  }

  function startSession(reply: FastifyReply, user: User, status = 200) {
    const info = sessionInfo(db, user, null);
    if (!info) return fail(reply, 500, 'pengguna tidak punya workspace');
    const { token } = createSession(db, user.id, info.activeWorkspaceId);
    return reply.code(status).send(authPayload(user, info.activeWorkspaceId, token));
  }

  // ---- public ----
  app.get('/api/health', async () => ({ ok: true, service: 'astamesh', version: '0.16.2' }));

  /** Public auth configuration for the SPA (site key only, never the secret). */
  app.get('/api/auth/config', async () => ({
    turnstileSiteKey: turnstile.siteKey,
    googleLogin: googleAuth.enabled,
  }));

  // ---- login Google (OAuth 2.0 + PKCE, env-gated) ----
  app.get('/api/auth/google/start', async (_req, reply) => {
    if (!googleAuth.enabled) return fail(reply, 404, 'login Google tidak aktif');
    return reply.redirect(googleAuth.startAuthorization(), 302);
  });

  app.get('/api/auth/google/callback', async (req, reply) => {
    const failRedirect = () => reply.redirect(`${googleAuth.publicUrl}/?auth_error=google`, 302);
    if (!googleAuth.enabled) return fail(reply, 404, 'login Google tidak aktif');
    const query = (req.query ?? {}) as { code?: string; state?: string; error?: string };
    if (query.error || !query.code) return failRedirect();
    const pending = googleAuth.consumeState(query.state);
    if (!pending) return failRedirect();
    const profile = await googleAuth.exchangeCode(query.code, pending.codeVerifier);
    if (!profile) return failRedirect();

    let user = getUserByGoogleSub(db, profile.sub);
    if (!user) {
      const byEmail = getUserByEmail(db, profile.email);
      if (byEmail) {
        linkGoogleSub(db, byEmail.id, profile.sub);
        setEmailVerified(db, byEmail.id);
        const { passwordHash: _pw, ...rest } = byEmail;
        user = { ...rest, emailVerified: true };
      } else {
        user = createGoogleUser(db, {
          email: profile.email,
          displayName: profile.name,
          googleSub: profile.sub,
        });
        const workspace = createWorkspace(db, { name: `Workspace ${user.displayName}`, ownerUserId: user.id });
        const human = ensureHumanAgent(db, user, workspace.id, 'owner');
        seedWorkspace(db, workspace.id, human.id);
      }
    }
    const info = sessionInfo(db, user, null);
    if (!info) return failRedirect();
    const { token } = createSession(db, user.id, info.activeWorkspaceId);
    // Token di fragment: tidak terkirim ke server/log, dibaca SPA lalu dibersihkan.
    return reply.redirect(`${googleAuth.publicUrl}/#token=${encodeURIComponent(token)}`, 302);
  });

  const TURNSTILE_FAIL = 'Verifikasi keamanan gagal. Coba lagi.';
  const checkTurnstile = async (
    req: FastifyRequest,
    reply: FastifyReply,
    token: string | undefined,
  ): Promise<boolean> => {
    if (await turnstile.verify(token, req.ip)) return true;
    fail(reply, 400, TURNSTILE_FAIL);
    return false;
  };

  app.post('/api/auth/register', async (req, reply) => {
    const body = (req.body ?? {}) as { email?: unknown };
    const rateKey = `${req.ip}:${typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''}`;
    if (rateLimitExceeded(rateKey)) {
      return fail(reply, 429, 'terlalu banyak percobaan. Coba lagi dalam 15 menit.');
    }
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    if (!(await checkTurnstile(req, reply, parsed.data.turnstileToken))) return reply;
    const { name, email, password } = parsed.data;
    if (getUserByEmail(db, email)) {
      recordAuthFailure(rateKey);
      return fail(reply, 409, 'Email sudah terdaftar. Silakan masuk.');
    }
    const user = createUser(db, { email, password, displayName: name });
    const workspace = createWorkspace(db, { name: `Workspace ${name}`, ownerUserId: user.id });
    const human = ensureHumanAgent(db, user, workspace.id, 'owner');
    seedWorkspace(db, workspace.id, human.id);
    const verifyToken = createEmailToken(db, user.id, 'verify');
    await mailer.sendVerificationEmail(user, verifyToken);
    clearAuthFailures(rateKey);
    return startSession(reply, user, 201);
  });

  app.post('/api/auth/login', async (req, reply) => {
    const body = (req.body ?? {}) as { email?: unknown; passphrase?: unknown };

    // Legacy clients: { passphrase } → bootstrap owner session.
    if (typeof body.passphrase === 'string') {
      const rateKey = `${req.ip}:legacy`;
      if (rateLimitExceeded(rateKey)) {
        return fail(reply, 429, 'terlalu banyak percobaan. Coba lagi dalam 15 menit.');
      }
      if (!safeEqual(body.passphrase, deps.passphrase)) {
        recordAuthFailure(rateKey);
        return fail(reply, 401, 'passphrase salah');
      }
      const ownerId = bootstrapOwnerId(db);
      const owner = ownerId ? getUserById(db, ownerId) : null;
      if (!owner) return fail(reply, 500, 'owner bootstrap tidak ditemukan');
      clearAuthFailures(rateKey);
      return startSession(reply, owner);
    }

    const rateKey = `${req.ip}:${typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''}`;
    if (rateLimitExceeded(rateKey)) {
      return fail(reply, 429, 'terlalu banyak percobaan. Coba lagi dalam 15 menit.');
    }
    const parsed = emailLoginSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    if (!(await checkTurnstile(req, reply, parsed.data.turnstileToken))) return reply;
    const found = getUserByEmail(db, parsed.data.email);
    if (!found || !verifyPassword(parsed.data.password, found.passwordHash)) {
      recordAuthFailure(rateKey);
      return fail(reply, 401, 'Email atau kata sandi salah.');
    }
    clearAuthFailures(rateKey);
    const { passwordHash: _pw, ...user } = found;
    return startSession(reply, user);
  });

  app.post('/api/auth/logout', { preHandler: authGuard }, async (req) => {
    if (req.auth!.sessionId) deleteSession(db, req.auth!.sessionId);
    return { ok: true };
  });

  app.get('/api/auth/me', { preHandler: sessionOnly }, async (req, reply) => {
    const user = getUserById(db, req.auth!.userId);
    if (!user) return fail(reply, 401, 'token tidak valid');
    return authPayload(user, req.auth!.workspaceId);
  });

  app.patch('/api/auth/me', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = updateProfileSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    updateUserDisplayName(db, req.auth!.userId, parsed.data.displayName);
    const user = getUserById(db, req.auth!.userId)!;
    return authPayload(user, req.auth!.workspaceId);
  });

  app.post('/api/auth/switch-workspace', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = switchWorkspaceSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    if (!getMembership(db, parsed.data.workspaceId, req.auth!.userId)) {
      return fail(reply, 404, 'Workspace tidak ditemukan');
    }
    setSessionWorkspace(db, req.auth!.sessionId!, parsed.data.workspaceId);
    const user = getUserById(db, req.auth!.userId)!;
    return authPayload(user, parsed.data.workspaceId);
  });

  app.post('/api/auth/change-password', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    const found = getUserByEmail(db, req.auth!.email);
    if (!found || !verifyPassword(parsed.data.currentPassword, found.passwordHash)) {
      return fail(reply, 401, 'Kata sandi saat ini salah.');
    }
    setUserPassword(db, req.auth!.userId, parsed.data.newPassword);
    deleteOtherSessions(db, req.auth!.userId, req.auth!.sessionId!);
    return { ok: true };
  });

  // ---- email verification & password reset ----

  const tokenFail = (reply: FastifyReply, purpose: 'verify' | 'reset', reason: 'invalid' | 'expired' | 'used') => {
    const label = purpose === 'verify' ? 'verifikasi' : 'reset kata sandi';
    if (reason === 'expired') {
      return fail(
        reply,
        400,
        purpose === 'verify'
          ? 'Tautan verifikasi sudah kedaluwarsa. Minta tautan baru dari banner di aplikasi.'
          : 'Tautan reset sudah kedaluwarsa. Minta tautan baru lewat "Lupa kata sandi?".',
      );
    }
    if (reason === 'used') return fail(reply, 400, `Tautan ${label} sudah dipakai.`);
    return fail(reply, 400, `Tautan ${label} tidak valid.`);
  };

  app.post('/api/auth/verify', async (req, reply) => {
    if (requestLimited(`email-token:${req.ip}`, 10, 15 * 60 * 1000)) {
      return fail(reply, 429, 'terlalu banyak percobaan. Coba lagi dalam 15 menit.');
    }
    const parsed = verifyEmailSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    const result = consumeEmailToken(db, parsed.data.token, 'verify');
    if (!result.ok) return tokenFail(reply, 'verify', result.reason);
    setEmailVerified(db, result.userId);
    return { ok: true };
  });

  app.post('/api/auth/resend-verification', { preHandler: sessionOnly }, async (req, reply) => {
    const user = getUserById(db, req.auth!.userId);
    if (!user) return fail(reply, 401, 'token tidak valid');
    if (user.emailVerified) return { ok: true, alreadyVerified: true };
    // Maks 3 email verifikasi per jam (token yang diterbitkan dalam 1 jam).
    if (countRecentEmailTokens(db, user.id, 'verify', 60 * 60 * 1000) >= 3) {
      return fail(reply, 429, 'Terlalu banyak permintaan kirim ulang. Coba lagi dalam 1 jam.');
    }
    const token = createEmailToken(db, user.id, 'verify');
    await mailer.sendVerificationEmail(user, token);
    return { ok: true, alreadyVerified: false };
  });

  app.post('/api/auth/forgot', async (req, reply) => {
    // Selalu 200 { ok: true } — jangan bocorkan apakah email terdaftar.
    const parsed = forgotPasswordSchema.safeParse(req.body);
    if (!parsed.success) return { ok: true };
    const rateKey = `forgot:${req.ip}:${parsed.data.email}`;
    if (requestLimited(rateKey, 10, 15 * 60 * 1000)) {
      return fail(reply, 429, 'terlalu banyak percobaan. Coba lagi dalam 15 menit.');
    }
    if (!(await turnstile.verify(parsed.data.turnstileToken, req.ip))) {
      return fail(reply, 400, TURNSTILE_FAIL);
    }
    const found = getUserByEmail(db, parsed.data.email);
    if (found) {
      const { passwordHash: _pw, ...user } = found;
      const token = createEmailToken(db, user.id, 'reset');
      await mailer.sendResetEmail(user, token);
    }
    return { ok: true };
  });

  app.post('/api/auth/reset', async (req, reply) => {
    if (requestLimited(`email-token:${req.ip}`, 10, 15 * 60 * 1000)) {
      return fail(reply, 429, 'terlalu banyak percobaan. Coba lagi dalam 15 menit.');
    }
    const parsed = resetPasswordSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    const result = consumeEmailToken(db, parsed.data.token, 'reset');
    if (!result.ok) return tokenFail(reply, 'reset', result.reason);
    setUserPassword(db, result.userId, parsed.data.newPassword);
    deleteAllSessions(db, result.userId);
    return { ok: true };
  });

  // ---- workspaces ----
  app.post('/api/workspaces', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = createWorkspaceSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    const user = getUserById(db, req.auth!.userId)!;
    const workspace = createWorkspace(db, { name: parsed.data.name, ownerUserId: user.id });
    const human = ensureHumanAgent(db, user, workspace.id, 'owner');
    seedWorkspace(db, workspace.id, human.id);
    setSessionWorkspace(db, req.auth!.sessionId!, workspace.id);
    return reply.code(201).send({ workspace, ...authPayload(user, workspace.id) });
  });

  app.patch('/api/workspaces/:id', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = renameWorkspaceSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    const id = (req.params as { id: string }).id;
    const membership = getMembership(db, id, req.auth!.userId);
    if (!membership) return fail(reply, 404, 'Workspace tidak ditemukan');
    if (membership.role !== 'owner') return fail(reply, 403, 'hanya owner workspace');
    renameWorkspace(db, id, parsed.data.name);
    return { workspace: getWorkspace(db, id) };
  });

  app.get('/api/workspaces/:id/members', { preHandler: sessionOnly }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!getMembership(db, id, req.auth!.userId)) return fail(reply, 404, 'Workspace tidak ditemukan');
    return { members: listWorkspaceMembers(db, id) };
  });

  app.post('/api/workspaces/:id/members', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = inviteMemberSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    const id = (req.params as { id: string }).id;
    const membership = getMembership(db, id, req.auth!.userId);
    if (!membership) return fail(reply, 404, 'Workspace tidak ditemukan');
    if (membership.role !== 'owner') return fail(reply, 403, 'hanya owner workspace');
    const found = getUserByEmail(db, parsed.data.email);
    if (!found) return fail(reply, 404, 'Pengguna dengan email itu belum terdaftar.');
    if (getMembership(db, id, found.id)) {
      return fail(reply, 409, 'Pengguna sudah menjadi member workspace ini.');
    }
    const { passwordHash: _pw, ...invitee } = found;
    const agent = addWorkspaceMember(db, id, invitee, 'member');
    return reply.code(201).send({
      member: {
        userId: invitee.id,
        email: invitee.email,
        displayName: invitee.displayName,
        role: 'member',
        agentId: agent.id,
        handle: agent.handle,
      },
    });
  });

  app.get('/.well-known/agent-card.json', async () => ({
    name: 'AstaMesh Engine',
    description: 'Multi-agent workspace engine',
    version: '0.16.2',
    capabilities: { streaming: true, tools: true, handoff: true, memory: true },
    security: { schemes: ['bearer'] },
  }));

  // ---- tautan Telegram + agent gratis ASTAC ----
  app.post('/api/link/telegram/issue', { preHandler: sessionOnly }, async (req) => {
    const issued = astac.issueCode(req.auth!.userId);
    if (issued.linked) {
      return { linked: true, status: issued.status, telegram_username: issued.telegramUsername };
    }
    return { linked: false, code: issued.code, deep_link: issued.deepLink, expires_at: issued.expiresAt };
  });

  app.get('/api/link/telegram/status', { preHandler: sessionOnly }, async (req) => {
    const info = await astac.statusForUser(req.auth!.userId);
    return {
      status: info.status,
      telegram_username: info.telegramUsername,
      agent_id: info.agentId,
      agent_name: info.agentName,
      meter: info.meter
        ? {
            balance: info.meter.balance,
            today_tokens: info.meter.todayTokens,
            cap: info.meter.cap,
            last_debit_astac: info.meter.lastDebitAstac,
            last_debit_at: info.meter.lastDebitAt,
            checked_at: info.meter.checkedAt,
          }
        : null,
      tariff: {
        tokens_per_astac: info.tariff.tokensPerAstac,
        min_charge_astac: info.tariff.minChargeAstac,
        cap_tokens: info.tariff.capTokens,
        bonus_astac: info.tariff.bonusAstac,
      },
    };
  });

  app.post('/api/link/telegram/unlink', { preHandler: sessionOnly }, async (req) => {
    const { botNotified } = await astac.unlink(req.auth!.userId);
    return { ok: true, bot_notified: botNotified };
  });

  app.post('/api/internal/link/verify', { preHandler: internalOnly }, async (req, reply) => {
    const body = (req.body ?? {}) as { code?: unknown; telegram_id?: unknown; telegram_username?: unknown };
    const code = typeof body.code === 'string' ? body.code : '';
    const telegramId = body.telegram_id === undefined || body.telegram_id === null ? '' : String(body.telegram_id);
    if (!code || !telegramId) return fail(reply, 400, 'invalid_code');
    const result = astac.verifyCode({
      code,
      telegramId,
      telegramUsername: typeof body.telegram_username === 'string' ? body.telegram_username : null,
    });
    if (!result.ok) return fail(reply, 400, result.error);
    return { mesh_user_id: result.meshUserId, mesh_name: result.meshName };
  });

  app.post('/api/internal/free-agent/provision', { preHandler: internalOnly }, async (req, reply) => {
    const body = (req.body ?? {}) as { mesh_user_id?: unknown; telegram_id?: unknown };
    const meshUserId = typeof body.mesh_user_id === 'string' ? body.mesh_user_id : '';
    const telegramId = body.telegram_id === undefined || body.telegram_id === null ? '' : String(body.telegram_id);
    if (!meshUserId || !telegramId) return fail(reply, 400, 'invalid_request');
    const result = astac.provision({ meshUserId, telegramId });
    if (!result.ok) return fail(reply, result.status, result.error);
    // Provision terjadi di luar sesi UI pengguna — siarkan agar daftar
    // agent & ruang di klien yang sedang terbuka langsung segar.
    hub.announceAgentCreated(result.agentId, result.workspaceId);
    if (result.roomId) hub.announceRoomCreated(result.roomId, result.workspaceId);
    return { agent_id: result.agentId, agent_name: result.agentName };
  });

  app.post('/api/internal/free-agent/disable', { preHandler: internalOnly }, async (req, reply) => {
    const body = (req.body ?? {}) as { mesh_user_id?: unknown };
    const meshUserId = typeof body.mesh_user_id === 'string' ? body.mesh_user_id : '';
    if (!meshUserId) return fail(reply, 400, 'invalid_request');
    const link = astac.getLink(meshUserId);
    astac.disable(meshUserId);
    if (link?.agentId) {
      const agent = getAgent(db, link.agentId);
      if (agent) hub.announceAgentUpdated(agent.id, agent.workspaceId);
    }
    return { ok: true };
  });

  // ---- agents ----
  /**
   * Agent serialization for API responses: the API key itself never leaves
   * the vault — clients only learn whether one is stored (hasApiKey), and
   * a stray brainConfig.apiKey from legacy data is stripped defensively.
   */
  const serializeAgent = (agent: Agent) => {
    const secretName =
      typeof agent.brainConfig.apiKeySecret === 'string' ? agent.brainConfig.apiKeySecret : 'api_key';
    const { apiKey: _stripped, ...brainConfig } = agent.brainConfig as Record<string, unknown>;
    const meter = astac.meterForAgent(agent);
    return {
      ...agent,
      brainConfig,
      hasApiKey: vault.hasSecret(db, agent.id, secretName),
      ...(meter
        ? {
            astac: {
              balance: meter.balance,
              todayTokens: meter.todayTokens,
              cap: meter.cap,
              lastDebitAstac: meter.lastDebitAstac,
              lastDebitAt: meter.lastDebitAt,
              checkedAt: meter.checkedAt,
            },
          }
        : {}),
    };
  };

  /** Brain-config validation for agent edits; returns an error message or null. */
  const validateBrainConfig = (brainType: string, cfg: Record<string, unknown>): string | null => {
    if (brainType === 'openai-compat') {
      const baseUrl = String(cfg.baseUrl ?? '');
      let parsed: URL;
      try {
        parsed = new URL(baseUrl);
      } catch {
        return 'Base URL tidak valid — isi URL lengkap, mis. https://api.deepseek.com';
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return 'Base URL harus diawali http:// atau https://';
      }
      if (!String(cfg.model ?? '').trim()) return 'model wajib diisi untuk brain API';
    }
    if (brainType === 'anthropic' || brainType === 'gemini') {
      if (!String(cfg.model ?? '').trim()) return 'model wajib diisi untuk brain API';
    }
    if (brainType === 'cli') {
      if (!String(cfg.command ?? '').trim()) return 'brain cli butuh brainConfig.command';
    }
    return null;
  };

  app.get('/api/agents', { preHandler: authGuard }, async (req) => ({
    agents: listAgents(db, req.auth!.workspaceId).map(serializeAgent),
  }));

  app.post('/api/agents', { preHandler: ownerOnly }, async (req, reply) => {
    const parsed = createAgentSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    if (parsed.data.kind === 'human') {
      return fail(reply, 400, 'agent manusia dibuat otomatis dari akun pengguna');
    }
    if (parsed.data.brainType === 'muse-session') {
      // Every user may use brain Sesi Muse with their OWN Muse account;
      // the account must belong to the creating user.
      const accountId = String(parsed.data.brainConfig.accountId ?? '');
      if (!accountId || !muse.getAccount(accountId, req.auth!.userId)) {
        return fail(reply, 400, 'brain Sesi Muse butuh brainConfig.accountId akun Muse milikmu sendiri');
      }
      if (muse.isManualOnlyAccount(accountId, req.auth!.userId)) {
        return fail(reply, 400, 'Akun slot manual tidak bisa menjadi otak agent. Gunakan akun mode otak agent — login dari form Tambah Agent.');
      }
    }
    if (parsed.data.brainType === 'gemini-cli') {
      // Every user may use brain Gemini CLI with their OWN Gemini CLI
      // account; the account must belong to the creating user.
      const accountId = String(parsed.data.brainConfig.accountId ?? '');
      if (!accountId || !(await geminiAccounts.getAccount(accountId, req.auth!.userId))) {
        return fail(reply, 400, 'brain Gemini CLI butuh brainConfig.accountId akun Gemini CLI milikmu sendiri');
      }
    }
    // Kebijakan kemampuan host: CLI host hanya pemilik engine, override
    // Gemini tenant ditolak, secret internal tidak dapat dipilih.
    const policyError = brainConfigPolicyError(
      db, req.auth!.userId, parsed.data.brainType, parsed.data.brainConfig ?? {},
    );
    if (policyError) return fail(reply, parsed.data.brainType === 'cli' ? 403 : 400, policyError);
    try {
      const agent = createAgent(db, { ...parsed.data, workspaceId: req.auth!.workspaceId, userId: req.auth!.userId });
      hub.announceAgentCreated(agent.id, req.auth!.workspaceId);
      return reply.code(201).send({ agent: serializeAgent(agent) });
    } catch (err) {
      return fail(reply, 409, `gagal membuat agent: ${String(err)}`);
    }
  });

  app.get('/api/agents/:id', { preHandler: authGuard }, async (req, reply) => {
    const agent = agentInWs(req, (req.params as { id: string }).id);
    if (!agent) return fail(reply, 404, 'agent tidak ditemukan');
    return { agent: serializeAgent(agent), quota: latestQuota(db, agent.id) };
  });

  app.patch('/api/agents/:id', { preHandler: ownerOnly }, async (req, reply) => {
    // Accept handles typed with a leading @ (the UI shows @handle).
    const rawBody = (req.body ?? {}) as Record<string, unknown>;
    if (typeof rawBody.handle === 'string') {
      rawBody.handle = rawBody.handle.trim().replace(/^@/, '').toLowerCase();
    }
    const parsed = updateAgentSchema.safeParse(rawBody);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    const id = (req.params as { id: string }).id;
    const current = agentInWs(req, id);
    if (!current) return fail(reply, 404, 'agent tidak ditemukan');

    // ASTA Free terkunci: nama, handle, otak, dan izin tidak dapat diubah
    // pengguna — hanya persona (card) dan rupa yang boleh disesuaikan.
    if (current.source === ASTAC_FREE_SOURCE) {
      if (parsed.data.displayName !== undefined && parsed.data.displayName !== current.displayName) {
        return fail(reply, 400, 'nama ASTA Free terkunci');
      }
      if (parsed.data.handle !== undefined && parsed.data.handle !== current.handle) {
        return fail(reply, 400, 'handle ASTA Free terkunci');
      }
      if (parsed.data.permissionLevel !== undefined && parsed.data.permissionLevel !== current.permissionLevel) {
        return fail(reply, 400, 'izin ASTA Free terkunci (chat polos tanpa tools)');
      }
      if (typeof parsed.data.apiKey === 'string' && parsed.data.apiKey.length > 0) {
        return fail(reply, 400, 'ASTA Free memakai kunci operator; API key pribadi tidak dapat dipasang');
      }
    }

    // The brain type is fixed at creation; switching brains means
    // deleting the agent and creating a new one.
    if (parsed.data.brainType !== undefined && parsed.data.brainType !== current.brainType) {
      return fail(reply, 400, 'jenis otak tidak bisa diganti lewat edit — hapus agent ini dan buat baru untuk mengganti otak');
    }
    const nextBrain = current.brainType;

    // Handle: editable with format + workspace-uniqueness validation.
    // Human agents keep their account handle.
    let nextHandle = current.handle;
    if (parsed.data.handle !== undefined && parsed.data.handle !== current.handle) {
      if (current.kind === 'human') {
        return fail(reply, 400, 'handle agent manusia mengikuti akun pengguna dan tidak bisa diganti');
      }
      const clash = getAgentByHandle(db, req.auth!.workspaceId, parsed.data.handle);
      if (clash && clash.id !== id) {
        return fail(reply, 409, `handle @${parsed.data.handle} sudah dipakai agent lain di workspace ini`);
      }
      nextHandle = parsed.data.handle;
    }

    // Merge brain config so partial edits keep untouched fields; a stray
    // plaintext apiKey inside brainConfig is dropped (keys live in vault).
    const { apiKey: _droppedKey, ...incomingConfig } = (parsed.data.brainConfig ?? {}) as Record<string, unknown>;
    const nextConfig: Record<string, unknown> = { ...current.brainConfig, ...incomingConfig };
    delete nextConfig.apiKey;
    // ASTA Free: brainConfig hasil merge tidak boleh mengubah parameter
    // terkunci (klien selalu mengirim baseUrl/model saat simpan persona).
    if (current.source === ASTAC_FREE_SOURCE && parsed.data.brainConfig !== undefined) {
      const lockedChanged =
        nextConfig.baseUrl !== current.brainConfig.baseUrl ||
        nextConfig.model !== current.brainConfig.model ||
        nextConfig.maxTokens !== current.brainConfig.maxTokens ||
        nextConfig.astacFree !== true ||
        'apiKeySecret' in incomingConfig;
      if (lockedChanged) {
        return fail(reply, 400, 'otak ASTA Free terkunci (DeepSeek Flash operator)');
      }
    }
    if (parsed.data.brainConfig !== undefined) {
      const configError = validateBrainConfig(nextBrain, nextConfig);
      if (configError) return fail(reply, 400, configError);
      const policyError = brainConfigPolicyError(db, req.auth!.userId, nextBrain, nextConfig);
      if (policyError) return fail(reply, nextBrain === 'cli' ? 403 : 400, policyError);
    }

    if (nextBrain === 'muse-session') {
      // Enforce account ownership when the patch sets the account; a
      // rename-only patch on an existing muse-session agent must not break.
      if (parsed.data.brainConfig !== undefined) {
        const accountId = String(nextConfig.accountId ?? '');
        if (!accountId || !muse.getAccount(accountId, req.auth!.userId)) {
          return fail(reply, 400, 'brain Sesi Muse butuh brainConfig.accountId akun Muse milikmu sendiri');
        }
        if (muse.isManualOnlyAccount(accountId, req.auth!.userId)) {
          return fail(reply, 400, 'Akun slot manual tidak bisa menjadi otak agent. Gunakan akun mode otak agent — login dari form Tambah Agent.');
        }
      }
    }
    if (nextBrain === 'gemini-cli') {
      // Same rule as muse-session: enforce account ownership when the
      // patch sets the account; rename-only patches pass.
      if (parsed.data.brainConfig !== undefined) {
        const accountId = String(nextConfig.accountId ?? '');
        if (!accountId || !(await geminiAccounts.getAccount(accountId, req.auth!.userId))) {
          return fail(reply, 400, 'brain Gemini CLI butuh brainConfig.accountId akun Gemini CLI milikmu sendiri');
        }
      }
    }
    const card: AgentCard = {
      ...current.card,
      ...(parsed.data.card ?? {}),
      name: parsed.data.displayName ?? current.card.name,
      handle: nextHandle,
      brainType: nextBrain,
    } as AgentCard;
    const brainTouched = parsed.data.brainConfig !== undefined;
    let agent: Agent | null;
    try {
      agent = updateAgent(db, id, {
        displayName: parsed.data.displayName,
        handle: nextHandle,
        avatarHue: parsed.data.avatarHue,
        brainConfig: parsed.data.brainConfig !== undefined ? nextConfig : undefined,
        card,
        status: parsed.data.status,
        permissionLevel: parsed.data.permissionLevel,
        // Login-brain agents run on the patching user's own account, so
        // agent ownership follows the account owner when the brain is set.
        ...(brainTouched && (nextBrain === 'gemini-cli' || nextBrain === 'muse-session')
          ? { userId: req.auth!.userId }
          : {}),
      });
    } catch (err) {
      // UNIQUE(workspace_id, handle) backstop for racing renames.
      return fail(reply, 409, `gagal mengubah agent: ${String(err)}`);
    }
    if (!agent) return fail(reply, 404, 'agent tidak ditemukan');

    // Private rooms follow the handle: "Ruang @lama" → "Ruang @baru" where
    // this agent is the only non-human member.
    if (nextHandle !== current.handle) {
      const oldRoomName = `Ruang @${current.handle}`;
      for (const room of listRooms(db, req.auth!.workspaceId)) {
        if (room.name !== oldRoomName) continue;
        const nonHuman = listMembers(db, room.id).filter((m) => getAgent(db, m.agentId)?.kind !== 'human');
        if (nonHuman.length === 1 && nonHuman[0].agentId === id) {
          renameRoom(db, room.id, `Ruang @${nextHandle}`);
        }
      }
    }

    // Write-only API key: a non-empty value replaces the stored secret;
    // absent/empty keeps it. The value is never echoed back.
    if (typeof parsed.data.apiKey === 'string' && parsed.data.apiKey.length > 0) {
      const secretName =
        typeof nextConfig.apiKeySecret === 'string' ? nextConfig.apiKeySecret : 'api_key';
      vault.setSecret(db, id, secretName, parsed.data.apiKey);
    }
    hub.announceAgentUpdated(agent.id, req.auth!.workspaceId);
    return { agent: serializeAgent(agent) };
  });

  app.get('/api/agents/:id/delete-preview', { preHandler: ownerOnly }, async (req, reply) => {
    const agent = agentInWs(req, (req.params as { id: string }).id);
    if (!agent) return fail(reply, 404, 'agent tidak ditemukan');
    return { preview: agentDeletionPreview(db, agent) };
  });

  app.delete('/api/agents/:id', { preHandler: ownerOnly }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const agent = agentInWs(req, id);
    if (!agent) return fail(reply, 404, 'agent tidak ditemukan');
    if (agent.kind === 'human') return fail(reply, 400, 'agent manusia tidak bisa dihapus');
    // Cancel any in-flight run first so no orphan process keeps working
    // for the deleted agent; bounded wait, deletion proceeds regardless.
    const affectedRooms = hub.cancelAgentRuns(id);
    if (affectedRooms.length > 0) {
      await Promise.race([
        Promise.all(affectedRooms.map((roomId) => hub.whenIdle(roomId))),
        new Promise((resolve) => setTimeout(resolve, 8000)),
      ]);
    }
    const result = deleteAgentCascade(db, agent);
    const survivingRooms = new Set(listRooms(db, req.auth!.workspaceId).map((r) => r.id));
    for (const task of result.canceledTasks) {
      if (survivingRooms.has(task.roomId)) {
        hub.postSystemNote(task.roomId, `Tugas "${task.title}" dibatalkan karena agent @${agent.handle} dihapus.`);
      }
    }
    hub.announceAgentDeleted(id, result.privateRoomIds, req.auth!.workspaceId);
    return {
      ok: true,
      deleted: {
        privateRooms: result.privateRoomIds.length,
        privateRoomIds: result.privateRoomIds,
        canceledTasks: result.canceledTasks.length,
        canceledApprovals: result.canceledApprovals,
      },
    };
  });

  app.get('/api/agents/:id/card', { preHandler: authGuard }, async (req, reply) => {
    const agent = agentInWs(req, (req.params as { id: string }).id);
    if (!agent) return fail(reply, 404, 'agent tidak ditemukan');
    return { card: agent.card };
  });

  app.post('/api/agents/:id/test', { preHandler: ownerOnly }, async (req, reply) => {
    const agent = agentInWs(req, (req.params as { id: string }).id);
    if (!agent) return fail(reply, 404, 'agent tidak ditemukan');
    const policyError = brainConfigPolicyError(db, agent.userId, agent.brainType, agent.brainConfig ?? {});
    if (policyError && agent.brainType !== 'gemini-cli') {
      return fail(reply, agent.brainType === 'cli' ? 403 : 400, policyError);
    }
    const brain = createBrain(agent, { db, vault, muse, geminiCli, geminiAccounts });
    const caps = brain.capabilities();
    const quota = await brain.quota();
    if (agent.brainType === 'cli' && !String(agent.brainConfig.command ?? '')) {
      return fail(reply, 400, 'brain cli butuh brainConfig.command');
    }
    return { ok: true, brainType: agent.brainType, capabilities: caps, quota };
  });

  app.post('/api/agents/:id/token', { preHandler: ownerOnly }, async (req, reply) => {
    const agent = agentInWs(req, (req.params as { id: string }).id);
    if (!agent) return fail(reply, 404, 'agent tidak ditemukan');
    const token = issueToken(db, agent.id, ['agent']);
    return reply.code(201).send({ token, agentId: agent.id });
  });

  app.post('/api/agents/:id/quota', { preHandler: ownerOnly }, async (req, reply) => {
    const parsed = quotaSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'payload kuota tidak valid');
    const agent = agentInWs(req, (req.params as { id: string }).id);
    if (!agent) return fail(reply, 404, 'agent tidak ditemukan');
    const snapshot = recordQuota(db, agent.id, parsed.data.remaining, parsed.data.resetAt ?? null, parsed.data.source);
    return { quota: snapshot };
  });

  app.post('/api/secrets', { preHandler: ownerOnly }, async (req, reply) => {
    const parsed = secretSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'payload secret tidak valid');
    const agentId = parsed.data.agentId ?? null;
    if (isInternalSecretName(parsed.data.name)) {
      return fail(reply, 400, 'nama secret internal engine tidak dapat diatur lewat API');
    }
    if (agentId !== null && !agentInWs(req, agentId)) return fail(reply, 404, 'agent tidak ditemukan');
    if (agentId === null && !req.auth!.isEngineOwner) {
      return fail(reply, 403, 'secret global hanya untuk owner engine');
    }
    vault.setSecret(db, agentId, parsed.data.name, parsed.data.value);
    return reply.code(201).send({ ok: true });
  });

  // ---- Muse session accounts (per-user: each user manages their own) ----
  // User sessions only: agent API tokens must never manage Muse accounts.
  // Foreign account ids resolve to 404 (no leak). Responses never carry
  // cookies or secrets; sessions stay in the Chromium profile + vault.
  const museFail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof MuseBrainError && err.code === 'account_missing') {
      return fail(reply, 404, 'akun Muse tidak ditemukan');
    }
    return fail(reply, 400, err instanceof Error ? err.message : String(err));
  };

  const manualLoginAvailable = (req: FastifyRequest): boolean => {
    const address = app.server.address();
    const forwarded = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'cf-connecting-ip'].some((header) => req.headers[header] !== undefined);
    return Boolean(req.auth?.isEngineOwner && muse.manualLoginEnabled() && address && typeof address !== 'string' &&
      isMuseLoopback(address.address) && isMuseLoopback(req.raw.socket.remoteAddress) &&
      isMuseLoopback(req.hostname) && isMuseLocalOrigin(req.headers.origin) && !forwarded);
  };
  // Browsers may omit Origin on a same-origin GET. POST keeps the same
  // local-owner checks as connect without relaxing the origin requirement.
  app.route({
    method: ['GET', 'POST'], url: '/api/muse-accounts/config', preHandler: sessionOnly,
    handler: async req => ({
      manualLoginAvailable: manualLoginAvailable(req),
      hasDefaultVpn: muse.hasDefaultVpn(req.auth!.userId),
      ...muse.proxyConfig(req.auth!.userId),
    }),
  });

  // ---- Profil proxy Muse (per pengguna; password write-only) ----

  app.get('/api/proxy-profiles', { preHandler: sessionOnly }, async (req) => ({
    profiles: muse.listProxyProfiles(req.auth!.userId),
  }));

  app.post('/api/proxy-profiles', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = createProxyProfileSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    try {
      return reply.code(201).send({ profile: muse.createProxyProfile(req.auth!.userId, parsed.data) });
    } catch (err) {
      return museFail(reply, err);
    }
  });

  app.patch('/api/proxy-profiles/:id', { preHandler: sessionOnly }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!muse.getProxyProfile(id, req.auth!.userId)) return fail(reply, 404, 'profil proxy tidak ditemukan');
    const parsed = updateProxyProfileSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    try {
      return { profile: muse.updateProxyProfile(id, req.auth!.userId, parsed.data) };
    } catch (err) {
      return museFail(reply, err);
    }
  });

  app.delete('/api/proxy-profiles/:id', { preHandler: sessionOnly }, async (req, reply) => {
    try {
      const deleted = muse.deleteProxyProfile((req.params as { id: string }).id, req.auth!.userId);
      if (!deleted) return fail(reply, 404, 'profil proxy tidak ditemukan');
      return { ok: true };
    } catch (err) {
      return museFail(reply, err);
    }
  });

  app.post('/api/proxy-profiles/:id/test', { preHandler: sessionOnly }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!muse.getProxyProfile(id, req.auth!.userId)) return fail(reply, 404, 'profil proxy tidak ditemukan');
    try {
      return await muse.testProxyProfile(id, req.auth!.userId);
    } catch (err) {
      return museFail(reply, err);
    }
  });

  // Proxy teresolusi untuk login native di aplikasi pemilik akun.
  // Aplikasi pemilik mengambilnya langsung dengan token sesinya agar
  // password tidak melewati JS web; respons tidak boleh di-cache.
  app.get('/api/muse-accounts/:id/proxy-for-native', { preHandler: sessionOnly }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!muse.getAccount(id, req.auth!.userId)) return fail(reply, 404, 'akun Muse tidak ditemukan');
    try {
      const { mode, proxy, serverManaged } = muse.nativeProxy(id, req.auth!.userId);
      reply.header('Cache-Control', 'no-store');
      return {
        mode,
        serverManaged,
        proxy: proxy
          ? {
              protocol: proxy.protocol,
              host: proxy.host,
              port: proxy.port,
              username: proxy.username ?? '',
              password: proxy.password ?? '',
            }
          : null,
      };
    } catch (err) {
      return museFail(reply, err);
    }
  });

  app.post('/api/muse-accounts/vpn', { preHandler: sessionOnly }, async (req, reply) => {
    if (!manualLoginAvailable(req)) return fail(reply, 403, 'Profil VPN hanya dapat diatur pemilik engine desktop lokal.');
    const parsed = museDefaultVpnSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'File profil VPN tidak valid.');
    try {
      const userId = req.auth!.userId;
      muse.setDefaultVpn(userId, parsed.data.config);
      return { accounts: muse.listAccounts(userId), hasDefaultVpn: muse.hasDefaultVpn(userId) };
    } catch (err) {
      return museFail(reply, err);
    }
  });

  app.get('/api/muse-accounts', { preHandler: sessionOnly }, async (req) => ({
    accounts: muse.listAccounts(req.auth!.userId),
  }));

  // Audit leak-guard semua akun pengguna (berurutan di engine):
  // bukti egress 3 lapis + cek sesi per akun.
  app.post('/api/muse-accounts/audit-all', { preHandler: sessionOnly }, async (req, reply) => {
    try {
      return await muse.auditAll(req.auth!.userId);
    } catch (err) {
      return museFail(reply, err);
    }
  });

  app.post('/api/muse-accounts', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = createMuseAccountSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    const userId = req.auth!.userId;
    const account = muse.createAccount(parsed.data.label, userId, parsed.data.mode === 'manual');
    return reply.code(201).send({ account });
  });

  app.post('/api/muse-accounts/:id/connect', { preHandler: sessionOnly }, async (req, reply) => {
    try {
      const id = (req.params as { id: string }).id;
      const user = req.auth!;
      const existing = muse.getAccount(id, user.userId);
      if (!existing) return fail(reply, 404, 'akun Muse tidak ditemukan');
      if (existing.manualOnly) {
        // Slot manual: hanya browser lokal pemilik engine (gerbang lama).
        if (!manualLoginAvailable(req)) {
          return fail(reply, 403, 'Login Muse hanya tersedia pada engine desktop lokal yang diaktifkan pemilik.');
        }
        return { account: await muse.openManualProfile(id, user.userId) };
      }
      // Akun otak agent: di engine lokal buka browser slot (sesi diadopsi
      // lewat /adopt-manual); di web publik siapkan sesi engine, user
      // login di muse.ai lalu menempel cookie.
      if (manualLoginAvailable(req)) {
        return { account: await muse.openManualProfile(id, user.userId) };
      }
      return { account: await muse.startConnect(id, user.userId) };
    } catch (err) {
      return museFail(reply, err);
    }
  });

  app.post('/api/muse-accounts/:id/remote-login/start', { preHandler: sessionOnly }, async (req, reply) => {
    try {
      const id = (req.params as { id: string }).id;
      const existing = muse.getAccount(id, req.auth!.userId);
      if (!existing) return fail(reply, 404, 'akun Muse tidak ditemukan');
      if (existing.manualOnly) {
        return fail(reply, 410, 'Login jarak jauh hanya untuk akun mode otak agent. Slot manual memakai browser lokal pemilik engine.');
      }
      remoteLogin.start(id, req.auth!.userId);
      return { ok: true };
    } catch (err) {
      if (err instanceof RemoteLoginBusyError) return fail(reply, 429, err.message);
      return museFail(reply, err);
    }
  });

  app.post('/api/muse-accounts/:id/adopt-manual', { preHandler: sessionOnly }, async (req, reply) => {
    try {
      const id = (req.params as { id: string }).id;
      const user = req.auth!;
      const existing = muse.getAccount(id, user.userId);
      if (!existing) return fail(reply, 404, 'akun Muse tidak ditemukan');
      if (existing.manualOnly) {
        return fail(reply, 410, 'Akun slot manual tidak bisa diadopsi menjadi otak agent. Buat akun mode otak agent dari form Tambah Agent.');
      }
      if (!manualLoginAvailable(req)) {
        return fail(reply, 403, 'Adopsi sesi hanya tersedia pada engine desktop lokal yang diaktifkan pemilik.');
      }
      return { account: await muse.adoptManualSession(id, user.userId) };
    } catch (err) {
      return museFail(reply, err);
    }
  });

  app.post('/api/muse-accounts/:id/cookies', { preHandler: sessionOnly }, async (req, reply) => {
    try {
      const id = (req.params as { id: string }).id;
      const existing = muse.getAccount(id, req.auth!.userId);
      if (!existing) return fail(reply, 404, 'akun Muse tidak ditemukan');
      if (existing.manualOnly) {
        return fail(reply, 410, 'Impor cookie tidak tersedia untuk akun slot manual. Gunakan akun mode otak agent.');
      }
      const parsed = importMuseCookiesSchema.safeParse(req.body);
      if (!parsed.success) return zodFail(reply, parsed.error.issues);
      return { account: await muse.importCookies(id, parsed.data.cookies, req.auth!.userId) };
    } catch (err) {
      return museFail(reply, err);
    }
  });

  // Impor sesi dari aplikasi pemilik akun: cookie hasil login lokal di
  // perangkat user. Server hanya menyimpan cookie terenkripsi; status
  // 'expired' pada respons berarti cookie ditolak muse.ai dan
  // aplikasi menawarkan sinkron profil.
  app.post('/api/muse-accounts/:id/session-import', { preHandler: sessionOnly }, async (req, reply) => {
    try {
      const id = (req.params as { id: string }).id;
      const existing = muse.getAccount(id, req.auth!.userId);
      if (!existing) return fail(reply, 404, 'akun Muse tidak ditemukan');
      if (existing.manualOnly) {
        return fail(reply, 410, 'Impor sesi tidak tersedia untuk akun slot manual. Gunakan akun mode otak agent.');
      }
      const parsed = importMuseSessionSchema.safeParse(req.body);
      if (!parsed.success) return zodFail(reply, parsed.error.issues);
      return { account: await muse.importSessionCookies(id, parsed.data.cookies, req.auth!.userId) };
    } catch (err) {
      return museFail(reply, err);
    }
  });

  // Sinkron profil Chromium (tar.gz mentah) dari aplikasi pemilik akun:
  // cadangan bila cookie saja tidak diterima muse.ai.
  app.post('/api/muse-accounts/:id/profile-sync', {
    preHandler: sessionOnly,
    bodyLimit: 80 * 1024 * 1024,
  }, async (req, reply) => {
    try {
      const id = (req.params as { id: string }).id;
      const existing = muse.getAccount(id, req.auth!.userId);
      if (!existing) return fail(reply, 404, 'akun Muse tidak ditemukan');
      if (existing.manualOnly) {
        return fail(reply, 410, 'Sinkron profil tidak tersedia untuk akun slot manual. Gunakan akun mode otak agent.');
      }
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return fail(reply, 400, 'Arsip profil kosong. Kirim tar.gz profil Chromium sebagai body mentah.');
      }
      return { account: await muse.syncProfile(id, req.body, req.auth!.userId) };
    } catch (err) {
      return museFail(reply, err);
    }
  });

  app.post('/api/muse-accounts/:id/test', { preHandler: sessionOnly }, async (req, reply) => {
    try {
      const id = (req.params as { id: string }).id;
      const existing = muse.getAccount(id, req.auth!.userId);
      if (!existing) return fail(reply, 404, 'akun Muse tidak ditemukan');
      if (existing.manualOnly) {
        return fail(reply, 410, 'Tes otomatis tidak tersedia untuk akun slot manual. Gunakan akun mode otak agent.');
      }
      return { account: await muse.verify(id, req.auth!.userId) };
    } catch (err) {
      return museFail(reply, err);
    }
  });

  app.delete('/api/muse-accounts/:id', { preHandler: sessionOnly }, async (req, reply) => {
    try {
      const deleted = await muse.deleteAccount((req.params as { id: string }).id, req.auth!.userId);
      if (!deleted) return fail(reply, 404, 'akun Muse tidak ditemukan');
      return { ok: true };
    } catch (err) {
      return museFail(reply, err);
    }
  });

  app.patch('/api/muse-accounts/:id/network', { preHandler: sessionOnly }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const user = req.auth!.userId;
    const account = muse.getAccount(id, user);
    if (!account) return fail(reply, 404, 'akun Muse tidak ditemukan');
    const parsed = museNetworkSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'Pengaturan jaringan tidak valid.');
    // VPN WireGuard tetap khusus pemilik engine desktop lokal (kunci
    // hanya di engine lokal): memasang VPN dan melepas slot VPN ke
    // langsung digerbang seperti sebelumnya. Beralih ke proxy tidak
    // butuh kunci lokal, jadi berlaku di semua engine.
    const vpnGated = parsed.data.mode === 'vpn'
      || (account.network.mode === 'vpn' && parsed.data.mode === 'direct');
    if (vpnGated && !manualLoginAvailable(req)) {
      return fail(reply, 403, 'Jaringan VPN Muse hanya dapat diatur pemilik engine desktop lokal.');
    }
    if (parsed.data.mode === 'proxy' && parsed.data.proxyProfileId && !muse.getProxyProfile(parsed.data.proxyProfileId, user)) {
      return fail(reply, 404, 'profil proxy tidak ditemukan');
    }
    try {
      return { account: muse.updateNetwork(id, user, parsed.data) };
    } catch (err) {
      return museFail(reply, err);
    }
  });

  app.post('/api/muse-accounts/:id/network/test', { preHandler: sessionOnly }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const user = req.auth!.userId;
    const account = muse.getAccount(id, user);
    if (!account) return fail(reply, 404, 'akun Muse tidak ditemukan');
    if (account.network.mode === 'vpn' && !manualLoginAvailable(req)) {
      return fail(reply, 403, 'Tes jaringan VPN hanya tersedia di engine desktop lokal.');
    }
    try {
      return await muse.testNetwork(id, user);
    } catch (err) {
      return museFail(reply, err);
    }
  });

  // Measured usage estimates only. Remaining quota is NOT invented:
  // muse.ai exposes no verified usage/limit endpoint (unauthenticated
  // probes return an identical 401 for real and nonsense paths), so the
  // card shows measured usage + the brain's quota status instead.
  app.get('/api/muse-accounts/:id/usage', { preHandler: sessionOnly }, async (req, reply) => {
    try {
      const id = (req.params as { id: string }).id;
      const account = muse.getAccount(id, req.auth!.userId);
      if (!account) return fail(reply, 404, 'akun Muse tidak ditemukan');
      return {
        usage: muse.usageSummary(id, req.auth!.userId),
        status: account.status,
        remaining: null,
        remainingNote: 'Sisa: tidak disediakan Muse',
      };
    } catch (err) {
      return museFail(reply, err);
    }
  });

  // ---- Gemini CLI accounts (per-user, several accounts allowed) ----
  // Each account owns a session HOME under the engine; the CLI's OAuth
  // credential stays in the CLI's own files there and responses only
  // report presence, never contents. Management is sessionOnly + scoped
  // to the calling user, exactly like Muse accounts.
  app.get('/api/gemini-cli/accounts', { preHandler: sessionOnly }, async (req) => ({
    accounts: await geminiAccounts.listAccounts(req.auth!.userId),
  }));

  app.post('/api/gemini-cli/accounts', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = createGeminiCliAccountSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    const account = await geminiAccounts.createAccount(parsed.data.label, req.auth!.userId);
    return reply.code(201).send({ account });
  });

  app.get('/api/gemini-cli/accounts/:id/status', { preHandler: sessionOnly }, async (req, reply) => {
    const status = await geminiAccounts.statusOf((req.params as { id: string }).id, req.auth!.userId);
    if (!status) return fail(reply, 404, 'akun Gemini CLI tidak ditemukan');
    return { status };
  });

  app.post('/api/gemini-cli/accounts/:id/test', { preHandler: sessionOnly }, async (req, reply) => {
    const out = await geminiAccounts.testAccount((req.params as { id: string }).id, req.auth!.userId);
    if (!out) return fail(reply, 404, 'akun Gemini CLI tidak ditemukan');
    return out;
  });

  app.delete('/api/gemini-cli/accounts/:id', { preHandler: sessionOnly }, async (req, reply) => {
    const deleted = geminiAccounts.deleteAccount((req.params as { id: string }).id, req.auth!.userId);
    if (!deleted) return fail(reply, 404, 'akun Gemini CLI tidak ditemukan');
    return { ok: true };
  });

  // ---- Perangkat & Remote (per-user: perangkat milik user pemanggil) ----
  // Device agent menghubung keluar lewat WS /ws/device (relay); endpoint
  // di sini hanya untuk sesi user pemilik. Token perangkat tidak pernah
  // dikembalikan selain sekali saat pairing berhasil.
  app.post('/api/devices/pairing', { preHandler: sessionOnly }, async (req) => {
    const { code, expiresAt } = devices.store.createPairing(req.auth!.userId);
    return { code, expiresAt };
  });

  app.post('/api/devices/pair', async (req, reply) => {
    if (requestLimited(`device-pair:${req.ip}`, 20, 15 * 60 * 1000)) {
      return fail(reply, 429, 'terlalu banyak percobaan pairing, coba lagi nanti');
    }
    const parsed = pairDeviceSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    const claimed = devices.store.claimPairing(parsed.data.code, parsed.data.name, parsed.data.platform);
    if (!claimed) return fail(reply, 400, 'kode pairing tidak valid atau sudah kedaluwarsa');
    return reply.code(201).send({ device: claimed.device, token: claimed.token });
  });

  app.get('/api/devices', { preHandler: sessionOnly }, async (req) => ({
    devices: devices.store
      .listDevices(req.auth!.userId)
      .map((d) => rowToDevice(d, devices.isOnline(d.id))),
  }));

  app.patch('/api/devices/:id', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = updateDeviceSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    const updated = devices.store.updateDevice(req.auth!.userId, (req.params as { id: string }).id, parsed.data);
    if (!updated) return fail(reply, 404, 'perangkat tidak ditemukan');
    return { device: rowToDevice(updated, devices.isOnline(updated.id)) };
  });

  app.delete('/api/devices/:id', { preHandler: sessionOnly }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!devices.store.revokeDevice(req.auth!.userId, id)) {
      return fail(reply, 404, 'perangkat tidak ditemukan');
    }
    devices.disconnectDevice(id);
    return { ok: true };
  });

  app.post('/api/devices/:id/exec', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = deviceExecSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    const device = devices.store.getOwnedDevice(req.auth!.userId, (req.params as { id: string }).id);
    if (!device) return fail(reply, 404, 'perangkat tidak ditemukan');
    const result = devices.requestExec({
      userId: req.auth!.userId,
      device,
      command: parsed.data.command,
      cwd: parsed.data.cwd,
      timeoutMs: parsed.data.timeoutMs,
    });
    if ('error' in result) return fail(reply, 409, result.error);
    return reply.code(201).send({ exec: result.exec });
  });

  app.get('/api/devices/:id/exec', { preHandler: sessionOnly }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!devices.store.getOwnedDevice(req.auth!.userId, id)) {
      return fail(reply, 404, 'perangkat tidak ditemukan');
    }
    return { execs: devices.store.listExecs(req.auth!.userId, id) };
  });

  app.get('/api/devices/:id/exec/:requestId', { preHandler: sessionOnly }, async (req, reply) => {
    const { id, requestId } = req.params as { id: string; requestId: string };
    const exec = devices.store.getExec(req.auth!.userId, id, requestId);
    if (!exec) return fail(reply, 404, 'exec tidak ditemukan');
    return { exec };
  });

  app.post('/api/devices/:id/exec/:requestId/approve', { preHandler: sessionOnly }, async (req, reply) => {
    const { id, requestId } = req.params as { id: string; requestId: string };
    const result = devices.approveExec(req.auth!.userId, id, requestId);
    if ('error' in result) {
      return fail(reply, result.error === 'exec tidak ditemukan' ? 404 : 409, result.error);
    }
    return { exec: result.exec };
  });

  app.post('/api/devices/:id/exec/:requestId/reject', { preHandler: sessionOnly }, async (req, reply) => {
    const { id, requestId } = req.params as { id: string; requestId: string };
    const exec = devices.rejectExec(req.auth!.userId, id, requestId);
    if (!exec) return fail(reply, 404, 'exec tidak ditemukan atau tidak menunggu persetujuan');
    return { exec };
  });

  app.post('/api/devices/:id/exec/:requestId/cancel', { preHandler: sessionOnly }, async (req, reply) => {
    const { id, requestId } = req.params as { id: string; requestId: string };
    const exec = devices.cancelExec(req.auth!.userId, id, requestId);
    if (!exec) return fail(reply, 404, 'exec tidak ditemukan atau sudah selesai');
    return { exec };
  });

  // ---- rooms ----
  app.get('/api/rooms', { preHandler: authGuard }, async (req) => ({
    rooms: listRooms(db, req.auth!.workspaceId).map((r) => ({ ...r, members: listMembers(db, r.id) })),
  }));

  app.post('/api/rooms', { preHandler: authGuard }, async (req, reply) => {
    const parsed = createRoomSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    // B01: penanda pribadi hanya sah bila agen ada di workspace ini,
    // bukan manusia, dan menjadi satu-satunya anggota non-manusia awal.
    let privateAgentId: string | null = null;
    if (parsed.data.privateAgentId) {
      const target = agentInWs(req, parsed.data.privateAgentId);
      const nonHumanMembers = parsed.data.memberIds.filter((id) => {
        const a = agentInWs(req, id);
        return a && a.kind !== 'human';
      });
      if (!target || target.kind === 'human' || nonHumanMembers.length !== 1 || nonHumanMembers[0] !== target.id) {
        return fail(reply, 400, 'ruang pribadi harus berisi tepat satu agent tujuan');
      }
      privateAgentId = target.id;
    }
    const room = createRoom(db, {
      workspaceId: req.auth!.workspaceId,
      name: parsed.data.name,
      topic: parsed.data.topic,
      mode: parsed.data.mode,
      groupMode: parsed.data.groupMode,
      hopLimit: parsed.data.hopLimit,
      createdBy: req.auth!.agentId,
      privateAgentId,
    });
    addMember(db, room.id, req.auth!.agentId, 'lead', false);
    for (const id of parsed.data.memberIds) {
      if (agentInWs(req, id)) addMember(db, room.id, id, 'member', true);
    }
    // Ruang bersama milik workspace: semua agen manusia member
    // workspace ikut jadi peserta agar bisa langsung chat.
    if (!privateAgentId) {
      const humans = db
        .prepare("SELECT id FROM agents WHERE workspace_id = ? AND kind = 'human'")
        .all(req.auth!.workspaceId) as Array<{ id: string }>;
      for (const h of humans) {
        if (h.id !== req.auth!.agentId) addMember(db, room.id, h.id, 'member', false);
      }
    }
    hub.announceRoomCreated(room.id, req.auth!.workspaceId);
    return reply.code(201).send({ room, members: listMembers(db, room.id) });
  });

  app.get('/api/rooms/:id', { preHandler: authGuard }, async (req, reply) => {
    const room = roomInWs(req, (req.params as { id: string }).id);
    if (!room) return fail(reply, 404, 'room tidak ditemukan');
    return { room, members: listMembers(db, room.id) };
  });

  // Room settings (session only): the agent-turn brake for chat stretches.
  app.patch('/api/rooms/:id', { preHandler: sessionOnly }, async (req, reply) => {
    const room = roomInWs(req, (req.params as { id: string }).id);
    if (!room) return fail(reply, 404, 'room tidak ditemukan');
    const parsed = updateRoomSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    const updated = updateRoomHopLimit(db, room.id, parsed.data.hopLimit);
    return { room: updated, members: listMembers(db, room.id) };
  });

  app.post('/api/rooms/:id/members', { preHandler: authGuard }, async (req, reply) => {
    const parsed = addMemberSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'payload member tidak valid');
    const roomId = (req.params as { id: string }).id;
    if (!roomInWs(req, roomId)) return fail(reply, 404, 'room tidak ditemukan');
    if (!agentInWs(req, parsed.data.agentId)) return fail(reply, 404, 'agent tidak ditemukan');
    const member = addMember(db, roomId, parsed.data.agentId, parsed.data.role, parsed.data.autoReply);
    return reply.code(201).send({ member });
  });

  app.delete('/api/rooms/:id/members/:agentId', { preHandler: sessionOnly }, async (req, reply) => {
    const { id, agentId } = req.params as { id: string; agentId: string };
    const room = roomInWs(req, id);
    if (!room) return fail(reply, 404, 'room tidak ditemukan');
    if (!getMember(db, id, agentId)) return fail(reply, 404, 'member tidak ditemukan');
    // Pemilik ruang (manusia pembuatnya) tidak bisa dikeluarkan dari
    // ruangnya sendiri. Riwayat pesan agent yang dikeluarkan tetap ada:
    // yang dihapus hanya keanggotaannya.
    if (agentId === room.createdBy) {
      return fail(reply, 400, 'Pemilik ruang tidak bisa dikeluarkan dari ruangnya sendiri.');
    }
    if (!removeMember(db, id, agentId)) return fail(reply, 404, 'member tidak ditemukan');
    return { ok: true };
  });

  app.get('/api/rooms/:id/messages', { preHandler: authGuard }, async (req, reply) => {
    const roomId = (req.params as { id: string }).id;
    if (!roomInWs(req, roomId)) return fail(reply, 404, 'room tidak ditemukan');
    const q = req.query as { after_seq?: string; before_seq?: string; latest?: string; limit?: string; seen?: string };
    // B05: tiga arah halaman saling eksklusif; tanpa parameter = perilaku lama.
    const modes = [q.after_seq !== undefined, q.before_seq !== undefined, q.latest !== undefined].filter(Boolean).length;
    if (modes > 1) return fail(reply, 400, 'after_seq, before_seq, dan latest saling eksklusif');
    const limitRaw = q.limit === undefined ? 100 : Number(q.limit);
    if (!Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > 500) return fail(reply, 400, 'limit harus bilangan bulat 1-500');
    let mode: 'after' | 'latest' | 'before' = 'after';
    let cursor: number | undefined;
    if (q.latest !== undefined) {
      mode = 'latest';
    } else if (q.before_seq !== undefined) {
      cursor = Number(q.before_seq);
      if (!Number.isInteger(cursor) || cursor < 1) return fail(reply, 400, 'before_seq harus bilangan bulat >= 1');
      mode = 'before';
    } else {
      cursor = q.after_seq === undefined ? 0 : Number(q.after_seq);
      if (!Number.isInteger(cursor) || cursor < 0) return fail(reply, 400, 'after_seq harus bilangan bulat >= 0');
    }
    const { messages, page } = listMessagesPage(db, roomId, { mode, cursor, limit: limitRaw });
    // seen_seq hanya maju bila klien menandai ruang ini aktif (seen=1)
    // dan halaman bergerak maju (after/latest), bukan saat memuat riwayat lama.
    if (q.seen === '1' && mode !== 'before' && messages.length > 0) {
      updateSeenSeq(db, roomId, req.auth!.agentId, messages[messages.length - 1].seq);
    }
    return { messages, page };
  });

  app.post('/api/rooms/:id/stop', { preHandler: authGuard }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!roomInWs(req, id)) return fail(reply, 404, 'room tidak ditemukan');
    hub.stopRoom(id);
    return { ok: true };
  });

  app.post('/api/rooms/:id/messages', { preHandler: authGuard }, async (req, reply) => {
    const parsed = postMessageSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    const roomId = (req.params as { id: string }).id;
    if (!roomInWs(req, roomId)) return fail(reply, 404, 'room tidak ditemukan');
    if (req.auth!.workspaceRole !== 'owner' && !ensureRoomAccess(db, roomId, req.auth!.agentId)) {
      return fail(reply, 403, 'Ruang pribadi agent lain — kamu bukan pesertanya.');
    }
    if (parsed.data.taskId && !taskInWs(req, parsed.data.taskId)) {
      return fail(reply, 404, 'tugas tidak ditemukan');
    }
    const message = await hub.postMessage(roomId, req.auth!.agentId, {
      kind: parsed.data.kind,
      parts: parsed.data.parts as Part[] | undefined,
      text: parsed.data.text,
      replyTo: parsed.data.replyTo ?? null,
      taskId: parsed.data.taskId ?? null,
      audience: parsed.data.audience ?? null,
      meta: parsed.data.meta,
      clientMessageId: parsed.data.clientMessageId,
    });
    return reply.code(201).send({ message });
  });

  // ---- tasks ----
  app.get('/api/tasks', { preHandler: authGuard }, async (req) => {
    const q = req.query as { roomId?: string; ownerAgent?: string; verifierAgent?: string; status?: string };
    let tasks = listTasks(db, req.auth!.workspaceId, q.roomId);
    if (q.ownerAgent) tasks = tasks.filter((t) => t.ownerAgent === q.ownerAgent);
    if (q.verifierAgent) tasks = tasks.filter((t) => t.verifierAgent === q.verifierAgent);
    if (q.status) tasks = tasks.filter((t) => t.status === q.status);
    return { tasks };
  });

  app.post('/api/tasks', { preHandler: authGuard }, async (req, reply) => {
    const parsed = createTaskSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    if (!roomInWs(req, parsed.data.roomId)) return fail(reply, 404, 'room tidak ditemukan');
    for (const agentId of [parsed.data.ownerAgent, parsed.data.verifierAgent]) {
      if (agentId && !agentInWs(req, agentId)) return fail(reply, 404, 'agent tidak ditemukan');
    }
    if (parsed.data.ownerAgent && parsed.data.ownerAgent === parsed.data.verifierAgent) {
      return fail(reply, 400, 'verifier harus berbeda dari owner');
    }
    const task = createTask(db, { ...parsed.data, workspaceId: req.auth!.workspaceId });
    // B09: pembuatan lewat REST mengumumkan event yang sama seperti tool.
    hub.announceTask(task, `Tugas dibuat: ${task.title}`, req.auth!.agentId);
    return reply.code(201).send({ task });
  });

  app.get('/api/tasks/:id', { preHandler: authGuard }, async (req, reply) => {
    const task = taskInWs(req, (req.params as { id: string }).id);
    if (!task) return fail(reply, 404, 'tugas tidak ditemukan');
    return { task, evidence: listEvidence(db, task.id), verifications: listVerifications(db, task.id) };
  });

  app.post('/api/tasks/:id/start', { preHandler: authGuard }, async (req, reply) => {
    if (!taskInWs(req, (req.params as { id: string }).id)) return fail(reply, 404, 'tugas tidak ditemukan');
    const task = hub.transitionTask((req.params as { id: string }).id, 'start', req.auth!.agentId);
    return { task };
  });

  app.post('/api/tasks/:id/evidence', { preHandler: authGuard }, async (req, reply) => {
    const parsed = evidenceSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'payload evidence tidak valid');
    const existing = taskInWs(req, (req.params as { id: string }).id);
    if (!existing) return fail(reply, 404, 'tugas tidak ditemukan');
    const evidence = addEvidence(db, (req.params as { id: string }).id, req.auth!.agentId, parsed.data.kind, parsed.data.payload);
    hub.announceTask(getTask(db, existing.id)!, `Bukti ditambahkan pada tugas: ${existing.title}`, req.auth!.agentId);
    return reply.code(201).send({ evidence });
  });

  app.post('/api/tasks/:id/submit', { preHandler: authGuard }, async (req, reply) => {
    if (!taskInWs(req, (req.params as { id: string }).id)) return fail(reply, 404, 'tugas tidak ditemukan');
    const task = hub.transitionTask((req.params as { id: string }).id, 'submit', req.auth!.agentId);
    return { task };
  });

  app.post('/api/tasks/:id/verify', { preHandler: authGuard }, async (req, reply) => {
    const parsed = verifySchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'payload verify tidak valid');
    if (!taskInWs(req, (req.params as { id: string }).id)) return fail(reply, 404, 'tugas tidak ditemukan');
    const task = hub.transitionTask((req.params as { id: string }).id, 'verify', req.auth!.agentId, {
      decision: parsed.data.decision,
      note: parsed.data.note,
    });
    return { task };
  });

  app.post('/api/tasks/:id/cancel', { preHandler: authGuard }, async (req, reply) => {
    if (!taskInWs(req, (req.params as { id: string }).id)) return fail(reply, 404, 'tugas tidak ditemukan');
    const task = hub.transitionTask((req.params as { id: string }).id, 'cancel', req.auth!.agentId);
    return { task };
  });

  // ---- handoffs ----
  app.get('/api/handoffs', { preHandler: authGuard }, async (req) => {
    const q = req.query as { roomId?: string };
    return { handoffs: listHandoffs(db, req.auth!.workspaceId, q.roomId) };
  });

  app.post('/api/handoffs', { preHandler: authGuard }, async (req, reply) => {
    const parsed = createHandoffSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    const body = req.body as { roomId?: string };
    if (!body.roomId) return fail(reply, 400, 'roomId wajib diisi');
    if (!roomInWs(req, body.roomId)) return fail(reply, 404, 'room tidak ditemukan');
    const fromAgent = parsed.data.fromAgent ?? req.auth!.agentId;
    if (!agentInWs(req, fromAgent) || !agentInWs(req, parsed.data.toAgent)) {
      return fail(reply, 404, 'agent tidak ditemukan');
    }
    if (parsed.data.taskId && !taskInWs(req, parsed.data.taskId)) {
      return fail(reply, 404, 'tugas tidak ditemukan');
    }
    const res = await hub.createHandoff({ roomId: body.roomId, ...parsed.data, fromAgent });
    if (res.approval) return reply.code(202).send({ approval: res.approval });
    return reply.code(201).send({ handoff: res.handoff });
  });

  // B12: jeda/lanjutkan agen di satu ruang (router menghormatinya).
  app.post('/api/rooms/:id/members/:agentId/pause', { preHandler: authGuard }, async (req, reply) => {
    const { id, agentId } = req.params as { id: string; agentId: string };
    if (!roomInWs(req, id)) return fail(reply, 404, 'room tidak ditemukan');
    const paused = (req.body as { paused?: unknown } | null)?.paused;
    if (typeof paused !== 'boolean') return fail(reply, 400, 'paused wajib boolean');
    const member = setMemberPaused(db, id, agentId, paused);
    if (!member) return fail(reply, 404, 'anggota tidak ditemukan');
    hub.announceMemberPaused(id, agentId, paused);
    return { member };
  });

  // ---- memory & knowledge ----
  function scopeInWs(req: FastifyRequest, scope: string): boolean {
    if (scope === '/global') return true;
    if (scope.startsWith('/room/')) return !!roomInWs(req, scope.slice('/room/'.length));
    if (scope.startsWith('/agent/')) return !!agentInWs(req, scope.slice('/agent/'.length));
    if (scope.startsWith('/user/')) return !!agentInWs(req, scope.slice('/user/'.length));
    return false;
  }

  app.get('/api/memory/search', { preHandler: authGuard }, async (req, reply) => {
    const q = req.query as { q?: string; scope?: string; category?: string; limit?: string };
    if (q.category !== undefined && q.category !== 'all' && !isMemoryCategory(q.category)) {
      return fail(reply, 400, 'category harus global, room, agent, atau user');
    }
    const scopes = q.scope ? [q.scope] : undefined;
    try {
      const { items, hint } = searchMemoryStrict(db, {
        workspaceId: req.auth!.workspaceId,
        q: q.q ?? '',
        scopes,
        category: q.category && q.category !== 'all' ? (q.category as MemoryCategory) : undefined,
        limit: Number(q.limit ?? 10) || 10,
      });
      return { results: items.map((r) => ({ ...r.item, score: Number(r.score.toFixed(3)) })), hint };
    } catch (err) {
      if (err instanceof MemorySearchError) {
        return fail(reply, 503, 'pencarian memori tidak tersedia, coba lagi sebentar lagi');
      }
      throw err;
    }
  });

  app.get('/api/memory', { preHandler: authGuard }, async (req) => {
    const q = req.query as { scope?: string; limit?: string };
    return { items: listContextItems(db, req.auth!.workspaceId, q.scope, Number(q.limit ?? 50) || 50) };
  });

  app.post('/api/memory', { preHandler: authGuard }, async (req, reply) => {
    const parsed = memoryWriteSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(reply, parsed.error.issues);
    if (!scopeInWs(req, parsed.data.scope)) return fail(reply, 404, 'scope tidak ditemukan');
    if (parsed.data.supersedesId) {
      const prev = getContextItem(db, parsed.data.supersedesId);
      if (!prev || prev.workspaceId !== req.auth!.workspaceId) return fail(reply, 404, 'memori tidak ditemukan');
    }
    const actor = getAgent(db, req.auth!.agentId);
    const item = writeContextItem(db, {
      ...parsed.data,
      workspaceId: req.auth!.workspaceId,
      evidenceRank: actor?.kind === 'human' ? 'human' : parsed.data.evidenceRank,
    });
    return reply.code(201).send({ item });
  });

  app.get('/api/knowledge', { preHandler: authGuard }, async (req) => {
    const q = req.query as { status?: string };
    return { knowledge: listKnowledge(db, req.auth!.workspaceId, q.status) };
  });

  app.post('/api/knowledge', { preHandler: authGuard }, async (req, reply) => {
    const parsed = knowledgeProposeSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'payload knowledge tidak valid');
    if (parsed.data.revisionOf) {
      const prev = getKnowledge(db, parsed.data.revisionOf);
      if (!prev || prev.workspaceId !== req.auth!.workspaceId) return fail(reply, 404, 'knowledge tidak ditemukan');
    }
    const entry = proposeKnowledge(db, {
      ...parsed.data,
      workspaceId: req.auth!.workspaceId,
      proposedBy: req.auth!.agentId,
    });
    return reply.code(201).send({ knowledge: entry });
  });

  app.post('/api/knowledge/:id/review', { preHandler: ownerOnly }, async (req, reply) => {
    const parsed = approvalDecideSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'payload review tidak valid');
    const existing = getKnowledge(db, (req.params as { id: string }).id);
    if (!existing || existing.workspaceId !== req.auth!.workspaceId) {
      return fail(reply, 404, 'knowledge tidak ditemukan atau sudah direview');
    }
    const entry = reviewKnowledge(db, (req.params as { id: string }).id, parsed.data.decision, req.auth!.agentId);
    if (!entry) return fail(reply, 404, 'knowledge tidak ditemukan atau sudah direview');
    return { knowledge: entry };
  });

  // ---- approvals ----
  app.get('/api/approvals', { preHandler: authGuard }, async (req) => {
    const q = req.query as { status?: string };
    return { approvals: listApprovals(db, req.auth!.workspaceId, q.status) };
  });

  app.post('/api/approvals/:id/decide', { preHandler: ownerOnly }, async (req, reply) => {
    const parsed = approvalDecideSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'payload decide tidak valid');
    const id = (req.params as { id: string }).id;
    const existing = getApproval(db, id);
    if (!existing || existing.workspaceId !== req.auth!.workspaceId) {
      return fail(reply, 404, 'approval tidak ditemukan atau sudah diputuskan');
    }
    const approval = decideApproval(db, id, parsed.data.decision, req.auth!.agentId);
    if (!approval) return fail(reply, 404, 'approval tidak ditemukan atau sudah diputuskan');
    // B04: satu event keputusan untuk kedua hasil (termasuk kedaluwarsa).
    hub.announceApprovalDecided(approval);
    if (approval.status === 'expired') {
      return reply.code(410).send({ approval, error: 'persetujuan sudah kedaluwarsa' });
    }
    if (parsed.data.decision === 'approve') {
      await hub.executeApproval(approval);
    }
    return { approval: getApproval(db, id) };
  });

  // ---- usage ----
  // Today's per-agent token usage (Asia/Jakarta): provider-measured counts
  // with chars/4 estimates in separate fields. Since B11 Muse executions
  // are recorded per agent too; Muse account aggregates are never merged
  // into agent stats (they stay in the account view). The budget ledger
  // (usage_ledger) is accounting only and no longer feeds this display.
  app.get('/api/usage/summary', { preHandler: authGuard }, async (req) => {
    const attribution = museAttribution(db);
    return {
      usage: agentUsageToday(db, req.auth!.workspaceId),
      museAttributedFrom: attribution.attributedFrom,
      museAttributionPartial:
        attribution.partialFirstDay && attribution.attributedFrom === jakartaToday(),
    };
  });

  // F03: per-day per-agent usage history, 7 or 30 Jakarta days.
  app.get('/api/usage/history', { preHandler: authGuard }, async (req, reply) => {
    const q = req.query as { days?: string; agentId?: string };
    const days = q.days === undefined ? 7 : Number(q.days);
    if (days !== 7 && days !== 30) return fail(reply, 400, 'days harus 7 atau 30');
    return usageHistory(db, req.auth!.workspaceId, days, q.agentId || undefined);
  });
}
