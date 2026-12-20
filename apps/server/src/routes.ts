import type { MarketplaceService } from './marketplace.js';
import { registerMarketplaceRoutes, commerceInternalGuard } from './marketplace-routes.js';
import type { WalletService } from './wallet.js';
import { registerWalletRoutes } from './wallet-routes.js';
import { registerFriendsRoutes } from './friends-routes.js';
import { registerScheduleRoutes } from './schedule-routes.js';
import { registerPushRoutes } from './push-routes.js';
import type { PushService } from './push.js';
import type { Scheduler } from './schedules.js';
import { dmAccess, dmPeerInfo, dmSerializeBatch, listRoomsForBootstrap } from './friends.js';
import { isMuseLocalOrigin, isMuseLoopback } from './muse-manual-browser.js';
import { registerScreenShareRoutes } from './screen-share.js';
import { registerDownloadRoutes } from './downloads.js';
// REST API (DESIGN §7 + SaaS tenancy). Bearer auth on everything except
// health/login/register/card. Every tenant query is scoped to the
// session's active workspace; cross-workspace access returns 404.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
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
  museOtpConfirmSchema,
  museOtpStartSchema,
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
  rateLimitRetryAfterSeconds,
  recordAuthFailure,
  requestLimited,
  requestRetryAfterSeconds,
  type AuthContext,
} from './auth.js';
import { consumeEmailToken, countRecentEmailTokens, createEmailToken, emailTokenRetryAfterSeconds } from './email-tokens.js';
import type { Mailer } from './mailer.js';
import type { Turnstile } from './turnstile.js';
import { MOBILE_AUTH_DEEP_LINK, type GoogleAuthService } from './google-auth.js';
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
  deleteRoomCascade,
  hideDmForUser,
  roomDeleteInfo,
  unhideDmForUser,
  getAgent,
  getAgentByHandle,
  getAgentInWorkspace,
  ensureRoomAccess,
  getMember,
  getRoom,
  getRoomInWorkspace,
  listAgents,
  listAgentsBootstrap,
  listMembers,
  listMembersForRooms,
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
import { MuseOtpError } from './muse-otp-login.js';
import { ASTAC_FREE_CAPABILITIES, ASTAC_FREE_SOURCE, type AstacService } from './astac-link.js';
import type { RateLimiters } from './rate-limit.js';
import { isLoopbackIp, secretMatches } from './astac-bot.js';
import { RemoteLoginBusyError, type RemoteLoginManager } from './muse-remote-login.js';
import { rowToDevice, type DeviceHub } from './devices.js';
import type { GeminiCliService } from './gemini-cli.js';
import type { GeminiAccountsManager } from './gemini-accounts.js';
import type { Vault } from './vault.js';
import { safeEqual } from './vault.js';
import { registerAttachmentRoutes, validateFileParts } from './attachments.js';
import {
  deleteMediaKey,
  getMediaConfig,
  setMediaConfig,
  setMediaKey,
  type MediaKind,
  type MediaService,
} from './media.js';
import { PIPER_VOICES } from './tts.js';
import { CONNECTOR_KINDS } from './connectors/registry.js';
import type { ConnectorKind } from './connectors/types.js';

export interface ConnectorRouteService {
  list(workspaceId: string, userId: string): Promise<unknown[]>;
  kinds(): unknown[];
  create(input: { workspaceId: string; userId: string; kind: ConnectorKind; label: string; credentials: Record<string, string> }): Promise<unknown>;
  validate(kind: ConnectorKind, credentials: Record<string, string>): Promise<unknown>;
  get(id: string, workspaceId: string, userId: string): Promise<unknown | null>;
  delete(id: string, workspaceId: string, userId: string): Promise<boolean>;
  test(id: string, workspaceId: string, userId: string): Promise<unknown>;
  whatsappStart(id: string, workspaceId: string, userId: string): Promise<unknown>;
  whatsappLogout(id: string, workspaceId: string, userId: string): Promise<unknown>;
  whatsappStatus(id: string, workspaceId: string, userId: string): Promise<unknown>;
  whatsappSendTest(id: string, workspaceId: string, userId: string, input: { to: string; text: string }): Promise<unknown>;
  sendTest(id: string, workspaceId: string, userId: string, input: { chatId: string; text: string }): Promise<unknown>;
}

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
  attachmentsDir: string;
  media: MediaService;
  astac: AstacService;
  marketplace: MarketplaceService;
  wallet: WalletService;
  rateLimiters: RateLimiters;
  connectorService: ConnectorRouteService;
  scheduler: Scheduler;
  push: PushService;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext;
  }
}

async function fail(reply: FastifyReply, status: number, message: string, retryAfterSeconds?: number): Promise<FastifyReply> {
  // Respons 429 membawa Retry-After agar klien tahu kapan mencoba lagi.
  if (status === 429 && retryAfterSeconds !== undefined) {
    reply.header('Retry-After', String(Math.max(1, Math.ceil(retryAfterSeconds))));
  }
  return (await reply.code(status).send({ error: message }));
}

async function zodFail(reply: FastifyReply, issues: { path: (string | number)[]; message: string }[]): Promise<FastifyReply> {
  return (await fail(reply, 400, issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')));
}

export async function registerRoutes(app: FastifyInstance, deps: RouteDeps): Promise<void> {
  const { db, vault, hub, mailer, turnstile, googleAuth, muse, remoteLogin, geminiCli, geminiAccounts, devices, astac, rateLimiters, connectorService } = deps;

  /** Batas laju permintaan auth per IP (di atas lockout kegagalan). */
  const authRateGuard = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!rateLimiters.auth.allow(req.ip)) {
      return (await fail(reply, 429, 'terlalu banyak percobaan. Coba lagi sebentar lagi.', rateLimiters.auth.retryAfterSeconds(req.ip)));
    }
  };

  app.setErrorHandler(async (err: Error, _req, reply) => {
    if (err instanceof DomainError) return (await fail(reply, err.statusCode, err.message));
    app.log.error(err);
    return (await fail(reply, 500, String(err.message ?? err)));
  });

  const authGuard = async (req: FastifyRequest, reply: FastifyReply) => {
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    const auth = (await authenticate(db, token));
    if (!auth) return (await fail(reply, 401, 'token tidak valid'));
    req.auth = auth;
  };
  /** Workspace owner only (session owner or owner's human-agent token). */
  const ownerOnly = async (req: FastifyRequest, reply: FastifyReply) => {
    await authGuard(req, reply);
    if (reply.sent) return;
    if (req.auth?.workspaceRole !== 'owner' || !req.auth?.isOwner) {
      return (await fail(reply, 403, 'hanya owner workspace'));
    }
  };
  /** User session only (agent API tokens cannot manage accounts/workspaces). */
  const sessionOnly = async (req: FastifyRequest, reply: FastifyReply) => {
    await authGuard(req, reply);
    if (reply.sent) return;
    if (!req.auth?.sessionId) return (await fail(reply, 403, 'endpoint ini butuh sesi pengguna'));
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
    if (!req.auth?.isEngineOwner) return (await fail(reply, 403, 'hanya owner engine'));
  };

  /**
   * Internal bot↔mesh (kontrak ASTAC): hanya loopback + header
   * x-asta-secret yang cocok dengan berkas rahasia bersama. Tanpa
   * berkas rahasia endpoint gagal tertutup (503).
   */
  const internalOnly = async (req: FastifyRequest, reply: FastifyReply) => {
    const secret = astac.bot.secret();
    if (!secret) return (await fail(reply, 503, 'link_unavailable'));
    const presented = req.headers['x-asta-secret'];
    if (!isLoopbackIp(req.ip) || !secretMatches(secret, typeof presented === 'string' ? presented : undefined)) {
      return (await fail(reply, 401, 'unauthorized'));
    }
  };

  registerMarketplaceRoutes(app, { marketplace: deps.marketplace, sessionOnly, ownerOnly, internalGuard: commerceInternalGuard(() => astac.bot.secret()), hub });
  registerWalletRoutes(app, { wallet: deps.wallet, sessionOnly, internalGuard: commerceInternalGuard(() => astac.bot.secret()) });
  registerFriendsRoutes(app, { db, sessionOnly, hub, rateLimiters, push: deps.push });
  registerScheduleRoutes(app, { db, sessionOnly, scheduler: deps.scheduler, rateLimiters });
  registerPushRoutes(app, { push: deps.push, sessionOnly });
  (await registerScreenShareRoutes(app, sessionOnly, req => ({ userId: req.auth!.userId, workspaceId: req.auth!.workspaceId })));
  (await registerDownloadRoutes(app, deps.downloadsDir));

  // ---- connectors: creator-scoped, secret-safe API ----
  const connectorOwner = (req: FastifyRequest) => ({ workspaceId: req.auth!.workspaceId, userId: req.auth!.userId });
  const connectorBody = (req: FastifyRequest) => (req.body ?? {}) as Record<string, unknown>;
  const connectorString = (body: Record<string, unknown>, key: string) => typeof body[key] === 'string' ? body[key] as string : undefined;
  const connectorInput = (req: FastifyRequest) => {
    const body = connectorBody(req);
    const kind = connectorString(body, 'kind');
    const label = connectorString(body, 'label');
    const credentials = body.credentials;
    if (!kind || !Object.hasOwn(CONNECTOR_KINDS, kind) || !label || !credentials || typeof credentials !== 'object' || Array.isArray(credentials)) return null;
    const clean: Record<string, string> = {};
    for (const [key, value] of Object.entries(credentials)) if (typeof value === 'string') clean[key] = value;
    return { kind: kind as ConnectorKind, label, credentials: clean };
  };
  const ownedConnector = async (req: FastifyRequest) => connectorService.get((req.params as { id: string }).id, req.auth!.workspaceId, req.auth!.userId);

  app.get('/api/connectors', { preHandler: sessionOnly }, async (req) => ({ connectors: await connectorService.list(req.auth!.workspaceId, req.auth!.userId) }));
  app.get('/api/connectors/kinds', { preHandler: sessionOnly }, async () => ({ kinds: connectorService.kinds() }));
  app.post('/api/connectors/validate', { preHandler: sessionOnly }, async (req, reply) => {
    const input = connectorInput(req);
    if (!input) return (await fail(reply, 400, 'payload connector tidak valid'));
    try {
      return (await reply.send(await connectorService.validate(input.kind, input.credentials)));
    } catch (error) {
      return (await fail(reply, 400, error instanceof Error ? error.message.replace(/token|key|secret/gi, 'credential') : 'payload connector tidak valid'));
    }
  });
  app.post('/api/connectors', { preHandler: sessionOnly }, async (req, reply) => {
    const input = connectorInput(req);
    if (!input) return (await fail(reply, 400, 'payload connector tidak valid'));
    try {
      return (await reply.code(201).send(await connectorService.create({ ...input, ...connectorOwner(req) })));
    } catch (error) {
      return (await fail(reply, 400, error instanceof Error ? error.message.replace(/token|key|secret/gi, 'credential') : 'payload connector tidak valid'));
    }
  });
  app.delete('/api/connectors/:id', { preHandler: sessionOnly }, async (req, reply) => {
    if (!(await ownedConnector(req))) return (await fail(reply, 404, 'connector tidak ditemukan'));
    if (!(await connectorService.delete((req.params as { id: string }).id, ...Object.values(connectorOwner(req)) as [string, string]))) return (await fail(reply, 404, 'connector tidak ditemukan'));
    return (await reply.code(204).send());
  });
  app.post('/api/connectors/:id/test', { preHandler: sessionOnly }, async (req, reply) => {
    if (!(await ownedConnector(req))) return (await fail(reply, 404, 'connector tidak ditemukan'));
    return (await reply.send(await connectorService.test((req.params as { id: string }).id, ...Object.values(connectorOwner(req)) as [string, string])));
  });
  app.post('/api/connectors/:id/whatsapp/start', { preHandler: sessionOnly }, async (req, reply) => {
    const owned = await ownedConnector(req) as { kind?: string } | null; if (!owned) return (await fail(reply, 404, 'connector tidak ditemukan')); if (owned.kind !== 'whatsapp') return (await fail(reply, 400, 'aksi WhatsApp hanya tersedia untuk connector WhatsApp'));
    return (await reply.send(await connectorService.whatsappStart((req.params as { id: string }).id, ...Object.values(connectorOwner(req)) as [string, string])));
  });
  app.post('/api/connectors/:id/whatsapp/logout', { preHandler: sessionOnly }, async (req, reply) => {
    const owned = await ownedConnector(req) as { kind?: string } | null; if (!owned) return (await fail(reply, 404, 'connector tidak ditemukan')); if (owned.kind !== 'whatsapp') return (await fail(reply, 400, 'aksi WhatsApp hanya tersedia untuk connector WhatsApp'));
    return (await reply.send(await connectorService.whatsappLogout((req.params as { id: string }).id, ...Object.values(connectorOwner(req)) as [string, string])));
  });
  app.get('/api/connectors/:id/whatsapp/status', { preHandler: sessionOnly }, async (req, reply) => {
    const owned = await ownedConnector(req) as { kind?: string } | null; if (!owned) return (await fail(reply, 404, 'connector tidak ditemukan')); if (owned.kind !== 'whatsapp') return (await fail(reply, 400, 'aksi WhatsApp hanya tersedia untuk connector WhatsApp'));
    return (await reply.send(await connectorService.whatsappStatus((req.params as { id: string }).id, ...Object.values(connectorOwner(req)) as [string, string])));
  });
  app.post('/api/connectors/:id/whatsapp/send-test', { preHandler: sessionOnly }, async (req, reply) => {
    const owned = await ownedConnector(req) as { kind?: string } | null; if (!owned) return (await fail(reply, 404, 'connector tidak ditemukan')); if (owned.kind !== 'whatsapp') return (await fail(reply, 400, 'aksi WhatsApp hanya tersedia untuk connector WhatsApp'));
    const body = connectorBody(req); const to = connectorString(body, 'to') ?? ''; const text = connectorString(body, 'text');
    if (!text) return (await fail(reply, 400, 'pesan wajib diisi'));
    return (await reply.send(await connectorService.whatsappSendTest((req.params as { id: string }).id, ...Object.values(connectorOwner(req)) as [string, string], { to, text })));
  });
  app.post('/api/connectors/:id/send-test', { preHandler: sessionOnly }, async (req, reply) => {
    const owned = await ownedConnector(req) as { kind?: string } | null; if (!owned) return (await fail(reply, 404, 'connector tidak ditemukan')); if (owned.kind !== 'telegram_bot') return (await fail(reply, 400, 'send-test hanya tersedia untuk Telegram'));
    const body = connectorBody(req); const chatId = connectorString(body, 'chatId'); const text = connectorString(body, 'text');
    if (!chatId || !text) return (await fail(reply, 400, 'chatId dan pesan wajib diisi'));
    return (await reply.send(await connectorService.sendTest((req.params as { id: string }).id, ...Object.values(connectorOwner(req)) as [string, string], { chatId, text })));
  });

  // Workspace-scoped lookups: foreign ids resolve to null → 404 (no leak).
  const roomInWs = async (req: FastifyRequest, id: string): Promise<Room | null> =>
    (await getRoomInWorkspace(db, req.auth!.workspaceId, id));

  // Akses chat: ruang workspace seperti biasa; ruang DM (workspace_id
  // NULL) boleh dibaca pasangan DM-nya lintas workspace. Jalur non-chat
  // (tugas, member, pengaturan) tetap memakai roomInWs sehingga DM
  // tidak bisa diberi agen/tugas lewat API ruang.
  const roomForChat = async (req: FastifyRequest, id: string): Promise<Room | null> => {
    const room = await getRoom(db, id);
    if (!room) return null;
    if (room.kind === 'dm') {
      return (await dmAccess(db, room, req.auth!.userId)) ? room : null;
    }
    return room.workspaceId === req.auth!.workspaceId ? room : null;
  };

  /** Serialisasi ruang untuk API: dmPairKey tidak keluar; DM membawa lawan bicara + izin kirim. */
  const serializeRoom = async (req: FastifyRequest, room: Room) => {
    const { dmPairKey: _omit, privateAgentId: _omitPrivate, ...rest } = room;
    if (room.kind !== 'dm') {
      const canDelete = req.auth!.workspaceRole === 'owner' || room.createdBy === req.auth!.agentId;
      return { ...rest, kind: 'room' as const, canDelete };
    }
    const access = await dmAccess(db, room, req.auth!.userId);
    return {
      ...rest,
      kind: 'dm' as const,
      dmPeer: await dmPeerInfo(db, room, req.auth!.userId),
      dmCanSend: access?.canSend ?? false,
    };
  };

  (await registerAttachmentRoutes(app, { db, root: deps.attachmentsDir, authGuard, roomInWs: roomForChat, fail }));

  // ---- media (v0.18.1): konfigurasi provider BYO key + generate manusia ----
  app.get('/api/media/config', { preHandler: authGuard }, async (req) => {
    const cfg = await getMediaConfig(db, vault, req.auth!.workspaceId);
    return { config: cfg, localVoices: PIPER_VOICES.map((v) => ({ id: v.id, label: v.label, lang: v.lang })) };
  });

  app.put('/api/media/config', { preHandler: ownerOnly }, async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const provider = body.provider === 'openai' ? 'openai' : body.provider === 'cloudflare' ? 'cloudflare' : body.provider === 'fal' ? 'fal' : null;
    if (!provider) return fail(reply, 400, 'provider harus fal, openai, atau cloudflare');
    await setMediaConfig(db, req.auth!.workspaceId, {
      provider,
      baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl : null,
      imageModel: typeof body.imageModel === 'string' ? body.imageModel : undefined,
      ttsModel: typeof body.ttsModel === 'string' ? body.ttsModel : undefined,
      videoModel: typeof body.videoModel === 'string' ? body.videoModel : undefined,
      cfAccountId: typeof body.cfAccountId === 'string' ? body.cfAccountId : null,
      ttsSource: body.ttsSource === 'local' ? 'local' : 'provider',
      ttsVoice: typeof body.ttsVoice === 'string' ? body.ttsVoice : undefined,
    });
    return { config: await getMediaConfig(db, vault, req.auth!.workspaceId) };
  });

  app.post('/api/media/config/key', { preHandler: ownerOnly }, async (req, reply) => {
    const apiKey = String(((req.body ?? {}) as Record<string, unknown>).apiKey ?? '').trim();
    if (!apiKey) return fail(reply, 400, 'apiKey kosong');
    await setMediaKey(db, vault, req.auth!.workspaceId, apiKey);
    return { ok: true, hasKey: true };
  });

  app.delete('/api/media/config/key', { preHandler: ownerOnly }, async (req) => {
    await deleteMediaKey(db, vault, req.auth!.workspaceId);
    return { ok: true, hasKey: false };
  });

  app.post('/api/rooms/:id/media/generate', { preHandler: authGuard }, async (req, reply) => {
    const roomId = (req.params as { id: string }).id;
    if (!(await roomInWs(req, roomId))) return fail(reply, 404, 'room tidak ditemukan');
    if (req.auth!.workspaceRole !== 'owner' && !(await ensureRoomAccess(db, roomId, req.auth!.agentId))) {
      return fail(reply, 403, 'Ruang pribadi agent lain — kamu bukan pesertanya.');
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const kind = body.kind === 'voice' ? 'voice' : body.kind === 'video' ? 'video' : body.kind === 'image' ? 'image' : null;
    if (!kind) return fail(reply, 400, 'kind harus image, voice, atau video');
    const prompt = String(body.prompt ?? '').trim();
    if (!prompt) return fail(reply, 400, 'prompt kosong');
    try {
      const gen = await deps.media.generate({
        workspaceId: req.auth!.workspaceId,
        roomId,
        senderId: req.auth!.agentId,
        kind: kind as MediaKind,
        prompt,
      });
      return reply.code(gen.status === 'done' ? 201 : 202).send({
        status: gen.status,
        jobId: gen.jobId ?? null,
        attachment: gen.attachment
          ? { id: gen.attachment.id, name: gen.attachment.name, mimeType: gen.attachment.mimeType, size: gen.attachment.size }
          : null,
      });
    } catch (err) {
      return fail(reply, 502, String((err as Error)?.message ?? err).slice(0, 300));
    }
  });
  const agentInWs = async (req: FastifyRequest, id: string): Promise<Agent | null> =>
    (await getAgentInWorkspace(db, req.auth!.workspaceId, id));
  const taskInWs = async (req: FastifyRequest, id: string): Promise<Task | null> => {
    const task = (await getTask(db, id));
    return task && task.workspaceId === req.auth!.workspaceId ? task : null;
  };

  async function authPayload(user: User, activeWorkspaceId: string | null, token?: string) {
    const info = (await sessionInfo(db, user, activeWorkspaceId));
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

  async function startSession(reply: FastifyReply, user: User, status = 200) {
    const info = (await sessionInfo(db, user, null));
    if (!info) return (await fail(reply, 500, 'pengguna tidak punya workspace'));
    const { token } = (await createSession(db, user.id, info.activeWorkspaceId));
    return (await reply.code(status).send((await authPayload(user, info.activeWorkspaceId, token))));
  }

  // ---- public ----
  app.get('/api/health', async () => ({ ok: true, service: 'astamesh', version: '0.24.0' }));

  /** Public auth configuration for the SPA (site key only, never the secret). */
  app.get('/api/auth/config', async () => ({
        turnstileSiteKey: turnstile.siteKey,
        googleLogin: googleAuth.enabled,
      }));

  // ---- login Google (OAuth 2.0 + PKCE, env-gated) ----
  app.get('/api/auth/google/start', async (req, reply) => {
        if (!googleAuth.enabled) return (await fail(reply, 404, 'login Google tidak aktif'));
        const query = (req.query ?? {}) as { flow?: string; nonce?: string };
        const flow = query.flow === 'mobile' ? 'mobile' : 'web';
        const nonce = typeof query.nonce === 'string' ? query.nonce : '';
        if (flow === 'mobile' && !/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) {
          return (await fail(reply, 400, 'nonce aplikasi tidak sah'));
        }
        return reply.redirect((await googleAuth.startAuthorization({ flow, nonce })), 302);
      });

  app.get('/api/auth/google/callback', async (req, reply) => {
        const query = (req.query ?? {}) as { code?: string; state?: string; error?: string };
        // State dikonsumsi lebih dulu agar alur mobile gagal pun kembali ke
        // aplikasi (deep link error), bukan membuka web app di browser.
        const pending = (await googleAuth.consumeState(query.state));
        const isMobile = pending?.flow === 'mobile';
        const failRedirect = () => isMobile
          ? reply.redirect(`${MOBILE_AUTH_DEEP_LINK}?error=google`, 302)
          : reply.redirect(`${googleAuth.publicUrl}/?auth_error=google`, 302);
        if (!googleAuth.enabled) return (await fail(reply, 404, 'login Google tidak aktif'));
        if (query.error || !query.code) return failRedirect();
        if (!pending) return failRedirect();
        const profile = await googleAuth.exchangeCode(query.code, pending.codeVerifier);
        if (!profile) return failRedirect();

        let user = (await getUserByGoogleSub(db, profile.sub));
        if (!user) {
          const byEmail = (await getUserByEmail(db, profile.email));
          if (byEmail) {
            (await linkGoogleSub(db, byEmail.id, profile.sub));
            (await setEmailVerified(db, byEmail.id));
            const { passwordHash: _pw, ...rest } = byEmail;
            user = { ...rest, emailVerified: true };
          } else {
            user = (await createGoogleUser(db, {
                      email: profile.email,
                      displayName: profile.name,
                      googleSub: profile.sub,
                    }));
            const workspace = (await createWorkspace(db, { name: `Workspace ${user.displayName}`, ownerUserId: user.id }));
            const human = (await ensureHumanAgent(db, user, workspace.id, 'owner'));
            (await seedWorkspace(db, workspace.id, human.id));
          }
        }
        const info = (await sessionInfo(db, user, null));
        if (!info) return failRedirect();
        if (isMobile) {
          // Aplikasi native: jangan taruh token sesi di URL. Terbitkan kode
          // tukar sekali pakai (≤2 menit, terikat nonce aplikasi) dan
          // kembalikan pengguna ke aplikasi lewat deep link.
          const code = googleAuth.issueMobileCode(pending, user.id, info.activeWorkspaceId);
          if (!code) return failRedirect();
          return reply.redirect(`${MOBILE_AUTH_DEEP_LINK}?code=${encodeURIComponent(code)}`, 302);
        }
        const { token } = (await createSession(db, user.id, info.activeWorkspaceId));
        // Token di fragment: tidak terkirim ke server/log, dibaca SPA lalu dibersihkan.
        return reply.redirect(`${googleAuth.publicUrl}/#token=${encodeURIComponent(token)}`, 302);
      });

  /** Tukar kode deep link aplikasi native → sesi. Kode sekali pakai dan
   *  hanya sah bersama nonce yang dibuat aplikasi saat memulai login. */
  app.post('/api/auth/google/mobile/exchange', { preHandler: authRateGuard }, async (req, reply) => {
        if (!googleAuth.enabled) return (await fail(reply, 404, 'login Google tidak aktif'));
        const body = (req.body ?? {}) as { code?: unknown; nonce?: unknown };
        const code = typeof body.code === 'string' ? body.code : '';
        const nonce = typeof body.nonce === 'string' ? body.nonce : '';
        const exchanged = googleAuth.consumeMobileCode(code, nonce);
        if (!exchanged) return (await fail(reply, 401, 'Kode login aplikasi tidak sah atau kedaluwarsa. Coba masuk lagi.'));
        const user = (await getUserById(db, exchanged.userId));
        if (!user) return (await fail(reply, 401, 'Kode login aplikasi tidak sah atau kedaluwarsa. Coba masuk lagi.'));
        return (await startSession(reply, user));
      });

  const TURNSTILE_FAIL = 'Verifikasi keamanan gagal. Coba lagi.';
  const checkTurnstile = async (
    req: FastifyRequest,
    reply: FastifyReply,
    token: string | undefined,
  ): Promise<boolean> => {
    if (await turnstile.verify(token, req.ip)) return true;
    (await fail(reply, 400, TURNSTILE_FAIL));
    return false;
  };

  app.post('/api/auth/register', { preHandler: authRateGuard }, async (req, reply) => {
    const body = (req.body ?? {}) as { email?: unknown };
    const rateKey = `${req.ip}:${typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''}`;
    if ((await rateLimitExceeded(rateKey))) {
      return (await fail(reply, 429, 'terlalu banyak percobaan. Coba lagi dalam 15 menit.', await rateLimitRetryAfterSeconds(rateKey)));
    }
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    if (!(await checkTurnstile(req, reply, parsed.data.turnstileToken))) return reply;
    const { name, email, password } = parsed.data;
    if ((await getUserByEmail(db, email))) {
      (await recordAuthFailure(rateKey));
      return (await fail(reply, 409, 'Email sudah terdaftar. Silakan masuk.'));
    }
    const user = (await createUser(db, { email, password, displayName: name }));
    const workspace = (await createWorkspace(db, { name: `Workspace ${name}`, ownerUserId: user.id }));
    const human = (await ensureHumanAgent(db, user, workspace.id, 'owner'));
    (await seedWorkspace(db, workspace.id, human.id));
    const verifyToken = (await createEmailToken(db, user.id, 'verify'));
    await mailer.sendVerificationEmail(user, verifyToken);
    (await clearAuthFailures(rateKey));
    return (await startSession(reply, user, 201));
  });

  app.post('/api/auth/login', { preHandler: authRateGuard }, async (req, reply) => {
    const body = (req.body ?? {}) as { email?: unknown; passphrase?: unknown };

    // Legacy clients: { passphrase } → bootstrap owner session.
    if (typeof body.passphrase === 'string') {
      const rateKey = `${req.ip}:legacy`;
      if ((await rateLimitExceeded(rateKey))) {
        return (await fail(reply, 429, 'terlalu banyak percobaan. Coba lagi dalam 15 menit.', await rateLimitRetryAfterSeconds(rateKey)));
      }
      if (!safeEqual(body.passphrase, deps.passphrase)) {
        (await recordAuthFailure(rateKey));
        return (await fail(reply, 401, 'passphrase salah'));
      }
      const ownerId = (await bootstrapOwnerId(db));
      const owner = ownerId ? (await getUserById(db, ownerId)) : null;
      if (!owner) return (await fail(reply, 500, 'owner bootstrap tidak ditemukan'));
      (await clearAuthFailures(rateKey));
      return (await startSession(reply, owner));
    }

    const rateKey = `${req.ip}:${typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''}`;
    if ((await rateLimitExceeded(rateKey))) {
      return (await fail(reply, 429, 'terlalu banyak percobaan. Coba lagi dalam 15 menit.', await rateLimitRetryAfterSeconds(rateKey)));
    }
    const parsed = emailLoginSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    if (!(await checkTurnstile(req, reply, parsed.data.turnstileToken))) return reply;
    const found = (await getUserByEmail(db, parsed.data.email));
    if (!found || !verifyPassword(parsed.data.password, found.passwordHash)) {
      (await recordAuthFailure(rateKey));
      return (await fail(reply, 401, 'Email atau kata sandi salah.'));
    }
    (await clearAuthFailures(rateKey));
    const { passwordHash: _pw, ...user } = found;
    return (await startSession(reply, user));
  });

  app.post('/api/auth/logout', { preHandler: authGuard }, async (req) => {
    if (req.auth!.sessionId) (await deleteSession(db, req.auth!.sessionId));
    return { ok: true };
  });

  app.get('/api/auth/me', { preHandler: sessionOnly }, async (req, reply) => {
        const user = (await getUserById(db, req.auth!.userId));
        if (!user) return (await fail(reply, 401, 'token tidak valid'));
        return (await authPayload(user, req.auth!.workspaceId));
      });

  app.patch('/api/auth/me', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = updateProfileSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    (await updateUserDisplayName(db, req.auth!.userId, parsed.data.displayName));
    const user = (await getUserById(db, req.auth!.userId))!;
    return (await authPayload(user, req.auth!.workspaceId));
  });

  app.post('/api/auth/switch-workspace', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = switchWorkspaceSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    if (!(await getMembership(db, parsed.data.workspaceId, req.auth!.userId))) {
      return (await fail(reply, 404, 'Workspace tidak ditemukan'));
    }
    (await setSessionWorkspace(db, req.auth!.sessionId!, parsed.data.workspaceId));
    const user = (await getUserById(db, req.auth!.userId))!;
    return (await authPayload(user, parsed.data.workspaceId));
  });

  app.post('/api/auth/change-password', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    const found = (await getUserByEmail(db, req.auth!.email));
    if (!found || !verifyPassword(parsed.data.currentPassword, found.passwordHash)) {
      return (await fail(reply, 401, 'Kata sandi saat ini salah.'));
    }
    (await setUserPassword(db, req.auth!.userId, parsed.data.newPassword));
    (await deleteOtherSessions(db, req.auth!.userId, req.auth!.sessionId!));
    return { ok: true };
  });

  // ---- email verification & password reset ----

  const tokenFail = async (reply: FastifyReply, purpose: 'verify' | 'reset', reason: 'invalid' | 'expired' | 'used') => {
    const label = purpose === 'verify' ? 'verifikasi' : 'reset kata sandi';
    if (reason === 'expired') {
      return (await fail(
              reply,
              400,
              purpose === 'verify'
                ? 'Tautan verifikasi sudah kedaluwarsa. Minta tautan baru dari banner di aplikasi.'
                : 'Tautan reset sudah kedaluwarsa. Minta tautan baru lewat "Lupa kata sandi?".',
            ));
    }
    if (reason === 'used') return (await fail(reply, 400, `Tautan ${label} sudah dipakai.`));
    return (await fail(reply, 400, `Tautan ${label} tidak valid.`));
  };

  app.post('/api/auth/verify', async (req, reply) => {
    if ((await requestLimited(`email-token:${req.ip}`, 10, 15 * 60 * 1000))) {
      return (await fail(reply, 429, 'terlalu banyak percobaan. Coba lagi dalam 15 menit.', await requestRetryAfterSeconds(`email-token:${req.ip}`)));
    }
    const parsed = verifyEmailSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    const result = (await consumeEmailToken(db, parsed.data.token, 'verify'));
    if (!result.ok) return (await tokenFail(reply, 'verify', result.reason));
    (await setEmailVerified(db, result.userId));
    return { ok: true };
  });

  app.post('/api/auth/resend-verification', { preHandler: sessionOnly }, async (req, reply) => {
    const user = (await getUserById(db, req.auth!.userId));
    if (!user) return (await fail(reply, 401, 'token tidak valid'));
    if (user.emailVerified) return { ok: true, alreadyVerified: true };
    // Maks 3 email verifikasi per jam (token yang diterbitkan dalam 1 jam).
    if ((await countRecentEmailTokens(db, user.id, 'verify', 60 * 60 * 1000)) >= 3) {
      return (await fail(reply, 429, 'Terlalu banyak permintaan kirim ulang. Coba lagi dalam 1 jam.', await emailTokenRetryAfterSeconds(db, user.id, 'verify', 60 * 60 * 1000)));
    }
    const token = (await createEmailToken(db, user.id, 'verify'));
    await mailer.sendVerificationEmail(user, token);
    return { ok: true, alreadyVerified: false };
  });

  app.post('/api/auth/forgot', async (req, reply) => {
    // Selalu 200 { ok: true } — jangan bocorkan apakah email terdaftar.
    const parsed = forgotPasswordSchema.safeParse(req.body);
    if (!parsed.success) return { ok: true };
    const rateKey = `forgot:${req.ip}:${parsed.data.email}`;
    if ((await requestLimited(rateKey, 10, 15 * 60 * 1000))) {
      return (await fail(reply, 429, 'terlalu banyak percobaan. Coba lagi dalam 15 menit.', await requestRetryAfterSeconds(rateKey)));
    }
    if (!(await turnstile.verify(parsed.data.turnstileToken, req.ip))) {
      return (await fail(reply, 400, TURNSTILE_FAIL));
    }
    const found = (await getUserByEmail(db, parsed.data.email));
    if (found) {
      const { passwordHash: _pw, ...user } = found;
      const token = (await createEmailToken(db, user.id, 'reset'));
      await mailer.sendResetEmail(user, token);
    }
    return { ok: true };
  });

  app.post('/api/auth/reset', async (req, reply) => {
    if ((await requestLimited(`email-token:${req.ip}`, 10, 15 * 60 * 1000))) {
      return (await fail(reply, 429, 'terlalu banyak percobaan. Coba lagi dalam 15 menit.', await requestRetryAfterSeconds(`email-token:${req.ip}`)));
    }
    const parsed = resetPasswordSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    const result = (await consumeEmailToken(db, parsed.data.token, 'reset'));
    if (!result.ok) return (await tokenFail(reply, 'reset', result.reason));
    (await setUserPassword(db, result.userId, parsed.data.newPassword));
    (await deleteAllSessions(db, result.userId));
    return { ok: true };
  });

  // ---- workspaces ----
  app.post('/api/workspaces', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = createWorkspaceSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    const user = (await getUserById(db, req.auth!.userId))!;
    const workspace = (await createWorkspace(db, { name: parsed.data.name, ownerUserId: user.id }));
    const human = (await ensureHumanAgent(db, user, workspace.id, 'owner'));
    (await seedWorkspace(db, workspace.id, human.id));
    (await setSessionWorkspace(db, req.auth!.sessionId!, workspace.id));
    return (await reply.code(201).send({ workspace, ...(await authPayload(user, workspace.id)) }));
  });

  app.patch('/api/workspaces/:id', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = renameWorkspaceSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    const id = (req.params as { id: string }).id;
    const membership = (await getMembership(db, id, req.auth!.userId));
    if (!membership) return (await fail(reply, 404, 'Workspace tidak ditemukan'));
    if (membership.role !== 'owner') return (await fail(reply, 403, 'hanya owner workspace'));
    (await renameWorkspace(db, id, parsed.data.name));
    return { workspace: (await getWorkspace(db, id)) };
  });

  app.get('/api/workspaces/:id/members', { preHandler: sessionOnly }, async (req, reply) => {
        const id = (req.params as { id: string }).id;
        if (!(await getMembership(db, id, req.auth!.userId))) return (await fail(reply, 404, 'Workspace tidak ditemukan'));
        return { members: (await listWorkspaceMembers(db, id)) };
      });

  app.post('/api/workspaces/:id/members', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = inviteMemberSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    const id = (req.params as { id: string }).id;
    const membership = (await getMembership(db, id, req.auth!.userId));
    if (!membership) return (await fail(reply, 404, 'Workspace tidak ditemukan'));
    if (membership.role !== 'owner') return (await fail(reply, 403, 'hanya owner workspace'));
    const found = (await getUserByEmail(db, parsed.data.email));
    if (!found) return (await fail(reply, 404, 'Pengguna dengan email itu belum terdaftar.'));
    if ((await getMembership(db, id, found.id))) {
      return (await fail(reply, 409, 'Pengguna sudah menjadi member workspace ini.'));
    }
    const { passwordHash: _pw, ...invitee } = found;
    const agent = (await addWorkspaceMember(db, id, invitee, 'member'));
    return (await reply.code(201).send({
          member: {
            userId: invitee.id,
            email: invitee.email,
            displayName: invitee.displayName,
            role: 'member',
            agentId: agent.id,
            handle: agent.handle,
          },
        }));
  });

  app.get('/.well-known/agent-card.json', async () => ({
        name: 'AstaMesh Engine',
        description: 'Multi-agent workspace engine',
        version: '0.24.0',
        capabilities: { streaming: true, tools: true, handoff: true, memory: true },
        security: { schemes: ['bearer'] },
      }));

  // ---- tautan Telegram + agent gratis ASTAC ----
  app.post('/api/link/telegram/issue', { preHandler: sessionOnly }, async (req) => {
    const issued = (await astac.issueCode(req.auth!.userId));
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
    if (!code || !telegramId) return (await fail(reply, 400, 'invalid_code'));
    const result = (await astac.verifyCode({
          code,
          telegramId,
          telegramUsername: typeof body.telegram_username === 'string' ? body.telegram_username : null,
        }));
    if (!result.ok) return (await fail(reply, 400, result.error));
    return { mesh_user_id: result.meshUserId, mesh_name: result.meshName };
  });

  app.post('/api/internal/free-agent/provision', { preHandler: internalOnly }, async (req, reply) => {
    const body = (req.body ?? {}) as { mesh_user_id?: unknown; telegram_id?: unknown };
    const meshUserId = typeof body.mesh_user_id === 'string' ? body.mesh_user_id : '';
    const telegramId = body.telegram_id === undefined || body.telegram_id === null ? '' : String(body.telegram_id);
    if (!meshUserId || !telegramId) return (await fail(reply, 400, 'invalid_request'));
    const result = (await astac.provision({ meshUserId, telegramId }));
    if (!result.ok) return (await fail(reply, result.status, result.error));
    // Provision terjadi di luar sesi UI pengguna — siarkan agar daftar
    // agent & ruang di klien yang sedang terbuka langsung segar.
    (await hub.announceAgentCreated(result.agentId, result.workspaceId));
    if (result.roomId) (await hub.announceRoomCreated(result.roomId, result.workspaceId));
    return { agent_id: result.agentId, agent_name: result.agentName };
  });

  app.post('/api/internal/free-agent/disable', { preHandler: internalOnly }, async (req, reply) => {
    const body = (req.body ?? {}) as { mesh_user_id?: unknown };
    const meshUserId = typeof body.mesh_user_id === 'string' ? body.mesh_user_id : '';
    if (!meshUserId) return (await fail(reply, 400, 'invalid_request'));
    const link = (await astac.getLink(meshUserId));
    (await astac.disable(meshUserId));
    if (link?.agentId) {
      const agent = (await getAgent(db, link.agentId));
      if (agent) (await hub.announceAgentUpdated(agent.id, agent.workspaceId));
    }
    return { ok: true };
  });

  // ---- agents ----
  /**
   * Agent serialization for API responses: the API key itself never leaves
   * the vault — clients only learn whether one is stored (hasApiKey), and
   * a stray brainConfig.apiKey from legacy data is stripped defensively.
   */
  const serializeAgent = async (agent: Agent) => {
    const secretName =
      typeof agent.brainConfig.apiKeySecret === 'string' ? agent.brainConfig.apiKeySecret : 'api_key';
    const { apiKey: _stripped, ...brainConfig } = agent.brainConfig as Record<string, unknown>;
    const meter = (await astac.meterForAgent(agent));
    return {
      ...agent,
      brainConfig,
      hasApiKey: (await vault.hasSecret(db, agent.id, secretName)),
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

  app.get('/api/agents', { preHandler: authGuard }, async (req) => {
        // Bootstrap batch: satu JOIN untuk agent + secret + tautan
        // ASTAC (bukan hasSecret/getLink per agent).
        const rows = await listAgentsBootstrap(db, req.auth!.workspaceId);
        return {
          agents: rows.map(({ agent, secretNames, linkRow }) => {
            const secretName =
              typeof agent.brainConfig.apiKeySecret === 'string' ? agent.brainConfig.apiKeySecret : 'api_key';
            const { apiKey: _stripped, ...brainConfig } = agent.brainConfig as Record<string, unknown>;
            const meter = astac.meterFromLinkRow(agent, linkRow);
            return {
              ...agent,
              brainConfig,
              hasApiKey: secretNames.includes(secretName),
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
          }),
        };
      });

  app.post('/api/agents', { preHandler: ownerOnly }, async (req, reply) => {
    const parsed = createAgentSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    if (parsed.data.kind === 'human') {
      return (await fail(reply, 400, 'agent manusia dibuat otomatis dari akun pengguna'));
    }
    if (parsed.data.brainType === 'muse-session') {
      // Every user may use brain Sesi Muse with their OWN Muse account;
      // the account must belong to the creating user.
      const accountId = String(parsed.data.brainConfig.accountId ?? '');
      if (!accountId || !(await muse.getAccount(accountId, req.auth!.userId))) {
        return (await fail(reply, 400, 'brain Sesi Muse butuh brainConfig.accountId akun Muse milikmu sendiri'));
      }
      if ((await muse.isManualOnlyAccount(accountId, req.auth!.userId))) {
        return (await fail(reply, 400, 'Akun slot manual tidak bisa menjadi otak agent. Gunakan akun mode otak agent — login dari form Tambah Agent.'));
      }
    }
    if (parsed.data.brainType === 'gemini-cli') {
      // Every user may use brain Gemini CLI with their OWN Gemini CLI
      // account; the account must belong to the creating user.
      const accountId = String(parsed.data.brainConfig.accountId ?? '');
      if (!accountId || !(await geminiAccounts.getAccount(accountId, req.auth!.userId))) {
        return (await fail(reply, 400, 'brain Gemini CLI butuh brainConfig.accountId akun Gemini CLI milikmu sendiri'));
      }
    }
    // Kebijakan kemampuan host: CLI host hanya pemilik engine, override
    // Gemini tenant ditolak, secret internal tidak dapat dipilih.
    const policyError = (await brainConfigPolicyError(
          db, req.auth!.userId, parsed.data.brainType, parsed.data.brainConfig ?? {},
        ));
    if (policyError) return (await fail(reply, parsed.data.brainType === 'cli' ? 403 : 400, policyError));
    try {
      const agent = (await createAgent(db, { ...parsed.data, workspaceId: req.auth!.workspaceId, userId: req.auth!.userId }));
      (await hub.announceAgentCreated(agent.id, req.auth!.workspaceId));
      return (await reply.code(201).send({ agent: (await serializeAgent(agent)) }));
    } catch (err) {
      return (await fail(reply, 409, `gagal membuat agent: ${String(err)}`));
    }
  });

  app.get('/api/agents/:id', { preHandler: authGuard }, async (req, reply) => {
        const agent = (await agentInWs(req, (req.params as { id: string }).id));
        if (!agent) return (await fail(reply, 404, 'agent tidak ditemukan'));
        return { agent: (await serializeAgent(agent)), quota: (await latestQuota(db, agent.id)) };
      });

  app.patch('/api/agents/:id', { preHandler: ownerOnly }, async (req, reply) => {
    // Accept handles typed with a leading @ (the UI shows @handle).
    const rawBody = (req.body ?? {}) as Record<string, unknown>;
    if (typeof rawBody.handle === 'string') {
      rawBody.handle = rawBody.handle.trim().replace(/^@/, '').toLowerCase();
    }
    const parsed = updateAgentSchema.safeParse(rawBody);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    const id = (req.params as { id: string }).id;
    const current = (await agentInWs(req, id));
    if (!current) return (await fail(reply, 404, 'agent tidak ditemukan'));

    // ASTA Free terkunci: nama, handle, otak, dan izin tidak dapat diubah
    // pengguna — hanya persona (card) dan rupa yang boleh disesuaikan.
    if (current.source === ASTAC_FREE_SOURCE) {
      if (parsed.data.displayName !== undefined && parsed.data.displayName !== current.displayName) {
        return (await fail(reply, 400, 'nama ASTA Free terkunci'));
      }
      if (parsed.data.handle !== undefined && parsed.data.handle !== current.handle) {
        return (await fail(reply, 400, 'handle ASTA Free terkunci'));
      }
      if (parsed.data.permissionLevel !== undefined && parsed.data.permissionLevel !== current.permissionLevel) {
        return (await fail(reply, 400, 'izin ASTA Free terkunci (level 3 dengan tools web/file/kode)'));
      }
      if (typeof parsed.data.apiKey === 'string' && parsed.data.apiKey.length > 0) {
        return (await fail(reply, 400, 'ASTA Free memakai kunci operator; API key pribadi tidak dapat dipasang'));
      }
    }

    // The brain type is fixed at creation; switching brains means
    // deleting the agent and creating a new one.
    if (parsed.data.brainType !== undefined && parsed.data.brainType !== current.brainType) {
      return (await fail(reply, 400, 'jenis otak tidak bisa diganti lewat edit — hapus agent ini dan buat baru untuk mengganti otak'));
    }
    const nextBrain = current.brainType;

    // Handle: editable with format + workspace-uniqueness validation.
    // Human agents keep their account handle.
    let nextHandle = current.handle;
    if (parsed.data.handle !== undefined && parsed.data.handle !== current.handle) {
      if (current.kind === 'human') {
        return (await fail(reply, 400, 'handle agent manusia mengikuti akun pengguna dan tidak bisa diganti'));
      }
      const clash = (await getAgentByHandle(db, req.auth!.workspaceId, parsed.data.handle));
      if (clash && clash.id !== id) {
        return (await fail(reply, 409, `handle @${parsed.data.handle} sudah dipakai agent lain di workspace ini`));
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
        return (await fail(reply, 400, 'otak ASTA Free terkunci (DeepSeek Flash operator)'));
      }
    }
    if (parsed.data.brainConfig !== undefined) {
      const configError = validateBrainConfig(nextBrain, nextConfig);
      if (configError) return (await fail(reply, 400, configError));
      const policyError = (await brainConfigPolicyError(db, req.auth!.userId, nextBrain, nextConfig));
      if (policyError) return (await fail(reply, nextBrain === 'cli' ? 403 : 400, policyError));
    }

    if (nextBrain === 'muse-session') {
      // Enforce account ownership when the patch sets the account; a
      // rename-only patch on an existing muse-session agent must not break.
      if (parsed.data.brainConfig !== undefined) {
        const accountId = String(nextConfig.accountId ?? '');
        if (!accountId || !(await muse.getAccount(accountId, req.auth!.userId))) {
          return (await fail(reply, 400, 'brain Sesi Muse butuh brainConfig.accountId akun Muse milikmu sendiri'));
        }
        if ((await muse.isManualOnlyAccount(accountId, req.auth!.userId))) {
          return (await fail(reply, 400, 'Akun slot manual tidak bisa menjadi otak agent. Gunakan akun mode otak agent — login dari form Tambah Agent.'));
        }
      }
    }
    if (nextBrain === 'gemini-cli') {
      // Same rule as muse-session: enforce account ownership when the
      // patch sets the account; rename-only patches pass.
      if (parsed.data.brainConfig !== undefined) {
        const accountId = String(nextConfig.accountId ?? '');
        if (!accountId || !(await geminiAccounts.getAccount(accountId, req.auth!.userId))) {
          return (await fail(reply, 400, 'brain Gemini CLI butuh brainConfig.accountId akun Gemini CLI milikmu sendiri'));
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
    if (current.source === ASTAC_FREE_SOURCE) {
      card.capabilities = { ...card.capabilities, ...ASTAC_FREE_CAPABILITIES };
    }
    const brainTouched = parsed.data.brainConfig !== undefined;
    let agent: Agent | null;
    try {
      agent = (await updateAgent(db, id, {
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
            }));
    } catch (err) {
      // UNIQUE(workspace_id, handle) backstop for racing renames.
      return (await fail(reply, 409, `gagal mengubah agent: ${String(err)}`));
    }
    if (!agent) return (await fail(reply, 404, 'agent tidak ditemukan'));

    // Private rooms follow the handle: "Ruang @lama" → "Ruang @baru" where
    // this agent is the only non-human member.
    if (nextHandle !== current.handle) {
      const oldRoomName = `Ruang @${current.handle}`;
      for (const room of (await listRooms(db, req.auth!.workspaceId))) {
        if (room.name !== oldRoomName) continue;
        const roomMembers = (await listMembers(db, room.id));
        const nonHuman = [];
        for (const m of roomMembers) {
          if ((await getAgent(db, m.agentId))?.kind !== 'human') nonHuman.push(m);
        }
        if (nonHuman.length === 1 && nonHuman[0].agentId === id) {
          (await renameRoom(db, room.id, `Ruang @${nextHandle}`));
        }
      }
    }

    // Write-only API key: a non-empty value replaces the stored secret;
    // absent/empty keeps it. The value is never echoed back.
    if (typeof parsed.data.apiKey === 'string' && parsed.data.apiKey.length > 0) {
      const secretName =
        typeof nextConfig.apiKeySecret === 'string' ? nextConfig.apiKeySecret : 'api_key';
      (await vault.setSecret(db, id, secretName, parsed.data.apiKey));
    }
    (await hub.announceAgentUpdated(agent.id, req.auth!.workspaceId));
    return { agent: (await serializeAgent(agent)) };
  });

  app.get('/api/agents/:id/delete-preview', { preHandler: ownerOnly }, async (req, reply) => {
        const agent = (await agentInWs(req, (req.params as { id: string }).id));
        if (!agent) return (await fail(reply, 404, 'agent tidak ditemukan'));
        return { preview: (await agentDeletionPreview(db, agent)) };
      });

  app.delete('/api/agents/:id', { preHandler: ownerOnly }, async (req, reply) => {
        const id = (req.params as { id: string }).id;
        const agent = (await agentInWs(req, id));
        if (!agent) return (await fail(reply, 404, 'agent tidak ditemukan'));
        if (agent.kind === 'human') return (await fail(reply, 400, 'agent manusia tidak bisa dihapus'));
        // Cancel any in-flight run first so no orphan process keeps working
        // for the deleted agent; bounded wait, deletion proceeds regardless.
        const affectedRooms = hub.cancelAgentRuns(id);
        if (affectedRooms.length > 0) {
          await Promise.race([
            Promise.all(affectedRooms.map(async (roomId) => (await hub.whenIdle(roomId)))),
            new Promise((resolve) => setTimeout(resolve, 8000)),
          ]);
        }
        const result = (await deleteAgentCascade(db, agent));
        const survivingRooms = new Set((await listRooms(db, req.auth!.workspaceId)).map((r) => r.id));
        for (const task of result.canceledTasks) {
          if (survivingRooms.has(task.roomId)) {
            (await hub.postSystemNote(task.roomId, `Tugas "${task.title}" dibatalkan karena agent @${agent.handle} dihapus.`));
          }
        }
        (await hub.announceAgentDeleted(id, result.privateRoomIds, req.auth!.workspaceId));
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
        const agent = (await agentInWs(req, (req.params as { id: string }).id));
        if (!agent) return (await fail(reply, 404, 'agent tidak ditemukan'));
        return { card: agent.card };
      });

  app.post('/api/agents/:id/test', { preHandler: ownerOnly }, async (req, reply) => {
    const agent = (await agentInWs(req, (req.params as { id: string }).id));
    if (!agent) return (await fail(reply, 404, 'agent tidak ditemukan'));
    const policyError = (await brainConfigPolicyError(db, agent.userId, agent.brainType, agent.brainConfig ?? {}));
    if (policyError && agent.brainType !== 'gemini-cli') {
      return (await fail(reply, agent.brainType === 'cli' ? 403 : 400, policyError));
    }
    const brain = (await createBrain(agent, { db, vault, muse, geminiCli, geminiAccounts }));
    const caps = brain.capabilities();
    const quota = await brain.quota();
    if (agent.brainType === 'cli' && !String(agent.brainConfig.command ?? '')) {
      return (await fail(reply, 400, 'brain cli butuh brainConfig.command'));
    }
    return { ok: true, brainType: agent.brainType, capabilities: caps, quota };
  });

  app.post('/api/agents/:id/token', { preHandler: ownerOnly }, async (req, reply) => {
    const agent = (await agentInWs(req, (req.params as { id: string }).id));
    if (!agent) return (await fail(reply, 404, 'agent tidak ditemukan'));
    const token = (await issueToken(db, agent.id, ['agent']));
    return (await reply.code(201).send({ token, agentId: agent.id }));
  });

  app.post('/api/agents/:id/quota', { preHandler: ownerOnly }, async (req, reply) => {
    const parsed = quotaSchema.safeParse(req.body);
    if (!parsed.success) return (await fail(reply, 400, 'payload kuota tidak valid'));
    const agent = (await agentInWs(req, (req.params as { id: string }).id));
    if (!agent) return (await fail(reply, 404, 'agent tidak ditemukan'));
    const snapshot = (await recordQuota(db, agent.id, parsed.data.remaining, parsed.data.resetAt ?? null, parsed.data.source));
    return { quota: snapshot };
  });

  app.post('/api/secrets', { preHandler: ownerOnly }, async (req, reply) => {
    const parsed = secretSchema.safeParse(req.body);
    if (!parsed.success) return (await fail(reply, 400, 'payload secret tidak valid'));
    const agentId = parsed.data.agentId ?? null;
    if (isInternalSecretName(parsed.data.name)) {
      return (await fail(reply, 400, 'nama secret internal engine tidak dapat diatur lewat API'));
    }
    if (agentId !== null && !(await agentInWs(req, agentId))) return (await fail(reply, 404, 'agent tidak ditemukan'));
    if (agentId === null && !req.auth!.isEngineOwner) {
      return (await fail(reply, 403, 'secret global hanya untuk owner engine'));
    }
    (await vault.setSecret(db, agentId, parsed.data.name, parsed.data.value));
    return (await reply.code(201).send({ ok: true }));
  });

  // ---- Muse session accounts (per-user: each user manages their own) ----
  // User sessions only: agent API tokens must never manage Muse accounts.
  // Foreign account ids resolve to 404 (no leak). Responses never carry
  // cookies or secrets; sessions stay in the Chromium profile + vault.
  const museFail = async (reply: FastifyReply, err: unknown) => {
    if (err instanceof MuseBrainError && err.code === 'account_missing') {
      return (await fail(reply, 404, 'akun Muse tidak ditemukan'));
    }
    return (await fail(reply, 400, err instanceof Error ? err.message : String(err)));
  };

  // Kegagalan login OTP: kode mesin (code) ikut dikirim agar UI bisa
  // membedakan kode salah / kedaluwarsa / beda identitas / profil
  // belum lengkap tanpa menebak dari teks pesan.
  const otpFail = async (reply: FastifyReply, err: unknown) => {
    if (err instanceof MuseOtpError) {
      const status = err.code === 'otp_expired' ? 410
        : err.code === 'otp_rate_limited' ? 429
        : err.code === 'identity_mismatch' || err.code === 'profile_incomplete' ? 409
        : err.code === 'network' || err.code === 'bootstrap_failed' || err.code === 'csrf_failed' ? 502
        : 400;
      // 429 dari upstream Muse: jendelanya tidak diketahui, beri
      // Retry-After konservatif agar klien tidak membanjiri retry.
      if (status === 429) reply.header('Retry-After', '60');
      return (await reply.code(status).send({
        error: err.message,
        code: err.code,
        ...(err.attemptsLeft !== undefined ? { attemptsLeft: err.attemptsLeft } : {}),
        ...(err.upstream ? { upstreamType: err.upstream.type, upstreamStatus: err.upstream.status } : {}),
      }));
    }
    return (await museFail(reply, err));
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
          hasDefaultVpn: (await muse.hasDefaultVpn(req.auth!.userId)),
          ...(await muse.proxyConfig(req.auth!.userId)),
        }),
      });

  // ---- Profil proxy Muse (per pengguna; password write-only) ----

  app.get('/api/proxy-profiles', { preHandler: sessionOnly }, async (req) => ({
        profiles: (await muse.listProxyProfiles(req.auth!.userId)),
      }));

  app.post('/api/proxy-profiles', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = createProxyProfileSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    try {
      return (await reply.code(201).send({ profile: (await muse.createProxyProfile(req.auth!.userId, parsed.data)) }));
    } catch (err) {
      return (await museFail(reply, err));
    }
  });

  app.patch('/api/proxy-profiles/:id', { preHandler: sessionOnly }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!(await muse.getProxyProfile(id, req.auth!.userId))) return (await fail(reply, 404, 'profil proxy tidak ditemukan'));
    const parsed = updateProxyProfileSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    try {
      return { profile: (await muse.updateProxyProfile(id, req.auth!.userId, parsed.data)) };
    } catch (err) {
      return (await museFail(reply, err));
    }
  });

  app.delete('/api/proxy-profiles/:id', { preHandler: sessionOnly }, async (req, reply) => {
        try {
          const deleted = (await muse.deleteProxyProfile((req.params as { id: string }).id, req.auth!.userId));
          if (!deleted) return (await fail(reply, 404, 'profil proxy tidak ditemukan'));
          return { ok: true };
        } catch (err) {
          return (await museFail(reply, err));
        }
      });

  app.post('/api/proxy-profiles/:id/test', { preHandler: sessionOnly }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!(await muse.getProxyProfile(id, req.auth!.userId))) return (await fail(reply, 404, 'profil proxy tidak ditemukan'));
    try {
      return await muse.testProxyProfile(id, req.auth!.userId);
    } catch (err) {
      return (await museFail(reply, err));
    }
  });

  // Proxy teresolusi untuk login native di aplikasi pemilik akun.
  // Aplikasi pemilik mengambilnya langsung dengan token sesinya agar
  // password tidak melewati JS web; respons tidak boleh di-cache.
  app.get('/api/muse-accounts/:id/proxy-for-native', { preHandler: sessionOnly }, async (req, reply) => {
        const id = (req.params as { id: string }).id;
        if (!(await muse.getAccount(id, req.auth!.userId))) return (await fail(reply, 404, 'akun Muse tidak ditemukan'));
        try {
          const { mode, proxy, serverManaged } = (await muse.nativeProxy(id, req.auth!.userId));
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
          return (await museFail(reply, err));
        }
      });

  app.post('/api/muse-accounts/vpn', { preHandler: sessionOnly }, async (req, reply) => {
    if (!manualLoginAvailable(req)) return (await fail(reply, 403, 'Profil VPN hanya dapat diatur pemilik engine desktop lokal.'));
    const parsed = museDefaultVpnSchema.safeParse(req.body);
    if (!parsed.success) return (await fail(reply, 400, 'File profil VPN tidak valid.'));
    try {
      const userId = req.auth!.userId;
      (await muse.setDefaultVpn(userId, parsed.data.config));
      return { accounts: (await muse.listAccounts(userId)), hasDefaultVpn: (await muse.hasDefaultVpn(userId)) };
    } catch (err) {
      return (await museFail(reply, err));
    }
  });

  app.get('/api/muse-accounts', { preHandler: sessionOnly }, async (req) => ({
        accounts: (await muse.listAccounts(req.auth!.userId)),
      }));

  // Audit leak-guard semua akun pengguna (berurutan di engine):
  // bukti egress 3 lapis + cek sesi per akun.
  app.post('/api/muse-accounts/audit-all', { preHandler: sessionOnly }, async (req, reply) => {
    try {
      return await muse.auditAll(req.auth!.userId);
    } catch (err) {
      return (await museFail(reply, err));
    }
  });

  app.post('/api/muse-accounts', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = createMuseAccountSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    const userId = req.auth!.userId;
    const account = (await muse.createAccount(parsed.data.label, userId, parsed.data.mode === 'manual'));
    return (await reply.code(201).send({ account }));
  });

  // Login Muse OTP native (jalur utama): kode dikirim ke email akun
  // Muse pemilik; kode hanya diteruskan ke muse.ai, tidak pernah
  // disimpan engine. Login browser tetap tersedia sebagai fallback.
  app.post('/api/muse-accounts/otp/start', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = museOtpStartSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    try {
      const started = await muse.startOtpLogin(req.auth!.userId, parsed.data.email, {
        accountId: parsed.data.accountId,
        label: parsed.data.label,
      });
      return { ok: true, pendingId: started.pendingId, expiresInSec: started.expiresInSec, sentAt: started.sentAt, account: started.account };
    } catch (err) {
      return (await otpFail(reply, err));
    }
  });

  app.post('/api/muse-accounts/otp/confirm', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = museOtpConfirmSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    try {
      return { account: await muse.confirmOtpLogin(req.auth!.userId, parsed.data.pendingId, parsed.data.code) };
    } catch (err) {
      return (await otpFail(reply, err));
    }
  });

  // Heartbeat manual: probe sesi + kuota sekarang juga.
  app.post('/api/muse-accounts/:id/heartbeat', { preHandler: sessionOnly }, async (req, reply) => {
    try {
      const id = (req.params as { id: string }).id;
      const existing = (await muse.getAccount(id, req.auth!.userId));
      if (!existing) return (await fail(reply, 404, 'akun Muse tidak ditemukan'));
      return { account: await muse.heartbeatAccount(id, req.auth!.userId) };
    } catch (err) {
      return (await museFail(reply, err));
    }
  });

  app.post('/api/muse-accounts/:id/connect', { preHandler: sessionOnly }, async (req, reply) => {
    try {
      const id = (req.params as { id: string }).id;
      const user = req.auth!;
      const existing = (await muse.getAccount(id, user.userId));
      if (!existing) return (await fail(reply, 404, 'akun Muse tidak ditemukan'));
      if (existing.manualOnly) {
        // Slot manual: hanya browser lokal pemilik engine (gerbang lama).
        if (!manualLoginAvailable(req)) {
          return (await fail(reply, 403, 'Login Muse hanya tersedia pada engine desktop lokal yang diaktifkan pemilik.'));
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
      return (await museFail(reply, err));
    }
  });

  app.post('/api/muse-accounts/:id/remote-login/start', { preHandler: sessionOnly }, async (req, reply) => {
    try {
      const id = (req.params as { id: string }).id;
      const existing = (await muse.getAccount(id, req.auth!.userId));
      if (!existing) return (await fail(reply, 404, 'akun Muse tidak ditemukan'));
      if (existing.manualOnly) {
        return (await fail(reply, 410, 'Login jarak jauh hanya untuk akun mode otak agent. Slot manual memakai browser lokal pemilik engine.'));
      }
      (await remoteLogin.start(id, req.auth!.userId));
      return { ok: true };
    } catch (err) {
      if (err instanceof RemoteLoginBusyError) return (await fail(reply, 429, err.message, 30));
      return (await museFail(reply, err));
    }
  });

  app.post('/api/muse-accounts/:id/adopt-manual', { preHandler: sessionOnly }, async (req, reply) => {
    try {
      const id = (req.params as { id: string }).id;
      const user = req.auth!;
      const existing = (await muse.getAccount(id, user.userId));
      if (!existing) return (await fail(reply, 404, 'akun Muse tidak ditemukan'));
      if (existing.manualOnly) {
        return (await fail(reply, 410, 'Akun slot manual tidak bisa diadopsi menjadi otak agent. Buat akun mode otak agent dari form Tambah Agent.'));
      }
      if (!manualLoginAvailable(req)) {
        return (await fail(reply, 403, 'Adopsi sesi hanya tersedia pada engine desktop lokal yang diaktifkan pemilik.'));
      }
      return { account: await muse.adoptManualSession(id, user.userId) };
    } catch (err) {
      return (await museFail(reply, err));
    }
  });

  app.post('/api/muse-accounts/:id/cookies', { preHandler: sessionOnly }, async (req, reply) => {
    try {
      const id = (req.params as { id: string }).id;
      const existing = (await muse.getAccount(id, req.auth!.userId));
      if (!existing) return (await fail(reply, 404, 'akun Muse tidak ditemukan'));
      if (existing.manualOnly) {
        return (await fail(reply, 410, 'Impor cookie tidak tersedia untuk akun slot manual. Gunakan akun mode otak agent.'));
      }
      const parsed = importMuseCookiesSchema.safeParse(req.body);
      if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
      return { account: await muse.importCookies(id, parsed.data.cookies, req.auth!.userId) };
    } catch (err) {
      return (await museFail(reply, err));
    }
  });

  // Impor sesi dari aplikasi pemilik akun: cookie hasil login lokal di
  // perangkat user. Server hanya menyimpan cookie terenkripsi; status
  // 'expired' pada respons berarti cookie ditolak muse.ai dan
  // aplikasi menawarkan sinkron profil.
  app.post('/api/muse-accounts/:id/session-import', { preHandler: sessionOnly }, async (req, reply) => {
    try {
      const id = (req.params as { id: string }).id;
      const existing = (await muse.getAccount(id, req.auth!.userId));
      if (!existing) return (await fail(reply, 404, 'akun Muse tidak ditemukan'));
      if (existing.manualOnly) {
        return (await fail(reply, 410, 'Impor sesi tidak tersedia untuk akun slot manual. Gunakan akun mode otak agent.'));
      }
      const parsed = importMuseSessionSchema.safeParse(req.body);
      if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
      return { account: await muse.importSessionCookies(id, parsed.data.cookies, req.auth!.userId) };
    } catch (err) {
      return (await museFail(reply, err));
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
      const existing = (await muse.getAccount(id, req.auth!.userId));
      if (!existing) return (await fail(reply, 404, 'akun Muse tidak ditemukan'));
      if (existing.manualOnly) {
        return (await fail(reply, 410, 'Sinkron profil tidak tersedia untuk akun slot manual. Gunakan akun mode otak agent.'));
      }
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return (await fail(reply, 400, 'Arsip profil kosong. Kirim tar.gz profil Chromium sebagai body mentah.'));
      }
      return { account: await muse.syncProfile(id, req.body, req.auth!.userId) };
    } catch (err) {
      return (await museFail(reply, err));
    }
  });

  app.post('/api/muse-accounts/:id/test', { preHandler: sessionOnly }, async (req, reply) => {
    try {
      const id = (req.params as { id: string }).id;
      const existing = (await muse.getAccount(id, req.auth!.userId));
      if (!existing) return (await fail(reply, 404, 'akun Muse tidak ditemukan'));
      if (existing.manualOnly) {
        return (await fail(reply, 410, 'Tes otomatis tidak tersedia untuk akun slot manual. Gunakan akun mode otak agent.'));
      }
      // Verifikasi berjalan di latar belakang (status 'verifying');
      // request tidak menahan koneksi sampai 150 dtk (524 Cloudflare).
      return { account: await muse.startVerification(id, req.auth!.userId) };
    } catch (err) {
      return (await museFail(reply, err));
    }
  });

  app.delete('/api/muse-accounts/:id', { preHandler: sessionOnly }, async (req, reply) => {
        try {
          const deleted = await muse.deleteAccount((req.params as { id: string }).id, req.auth!.userId);
          if (!deleted) return (await fail(reply, 404, 'akun Muse tidak ditemukan'));
          return { ok: true };
        } catch (err) {
          return (await museFail(reply, err));
        }
      });

  app.patch('/api/muse-accounts/:id/network', { preHandler: sessionOnly }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const user = req.auth!.userId;
    const account = (await muse.getAccount(id, user));
    if (!account) return (await fail(reply, 404, 'akun Muse tidak ditemukan'));
    const parsed = museNetworkSchema.safeParse(req.body);
    if (!parsed.success) return (await fail(reply, 400, 'Pengaturan jaringan tidak valid.'));
    // VPN WireGuard tetap khusus pemilik engine desktop lokal (kunci
    // hanya di engine lokal): memasang VPN dan melepas slot VPN ke
    // langsung digerbang seperti sebelumnya. Beralih ke proxy tidak
    // butuh kunci lokal, jadi berlaku di semua engine.
    const vpnGated = parsed.data.mode === 'vpn'
      || (account.network.mode === 'vpn' && parsed.data.mode === 'direct');
    if (vpnGated && !manualLoginAvailable(req)) {
      return (await fail(reply, 403, 'Jaringan VPN Muse hanya dapat diatur pemilik engine desktop lokal.'));
    }
    if (parsed.data.mode === 'proxy' && parsed.data.proxyProfileId && !(await muse.getProxyProfile(parsed.data.proxyProfileId, user))) {
      return (await fail(reply, 404, 'profil proxy tidak ditemukan'));
    }
    try {
      return { account: (await muse.updateNetwork(id, user, parsed.data)) };
    } catch (err) {
      return (await museFail(reply, err));
    }
  });

  app.post('/api/muse-accounts/:id/network/test', { preHandler: sessionOnly }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const user = req.auth!.userId;
    const account = (await muse.getAccount(id, user));
    if (!account) return (await fail(reply, 404, 'akun Muse tidak ditemukan'));
    if (account.network.mode === 'vpn' && !manualLoginAvailable(req)) {
      return (await fail(reply, 403, 'Tes jaringan VPN hanya tersedia di engine desktop lokal.'));
    }
    try {
      return await muse.testNetwork(id, user);
    } catch (err) {
      return (await museFail(reply, err));
    }
  });

  // Usage terukur + kuota nyata bila endpoint kuota Muse menjawab
  // untuk sesi sendiri. Sisa tidak pernah dikarang: tanpa jawaban
  // kuota, remaining null + catatan jujur.
  app.get('/api/muse-accounts/:id/usage', { preHandler: sessionOnly }, async (req, reply) => {
        try {
          const id = (req.params as { id: string }).id;
          const account = (await muse.getAccount(id, req.auth!.userId));
          if (!account) return (await fail(reply, 404, 'akun Muse tidak ditemukan'));
          const quota = account.status === 'connected'
            ? await muse.refreshQuota(id).catch(() => account.quota)
            : account.quota;
          const remaining = quota?.remainingTokens ?? null;
          return {
            usage: (await muse.usageSummary(id, req.auth!.userId)),
            status: account.status,
            quota,
            remaining,
            remainingNote: quota
              ? `Sisa kuota nyata dari Muse (dicek ${new Date(quota.checkedAt).toLocaleString('id-ID')})`
              : 'Sisa: tidak disediakan Muse',
          };
        } catch (err) {
          return (await museFail(reply, err));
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
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    const account = await geminiAccounts.createAccount(parsed.data.label, req.auth!.userId);
    return (await reply.code(201).send({ account }));
  });

  app.get('/api/gemini-cli/accounts/:id/status', { preHandler: sessionOnly }, async (req, reply) => {
        const status = await geminiAccounts.statusOf((req.params as { id: string }).id, req.auth!.userId);
        if (!status) return (await fail(reply, 404, 'akun Gemini CLI tidak ditemukan'));
        return { status };
      });

  app.post('/api/gemini-cli/accounts/:id/test', { preHandler: sessionOnly }, async (req, reply) => {
    const out = await geminiAccounts.testAccount((req.params as { id: string }).id, req.auth!.userId);
    if (!out) return (await fail(reply, 404, 'akun Gemini CLI tidak ditemukan'));
    return out;
  });

  app.delete('/api/gemini-cli/accounts/:id', { preHandler: sessionOnly }, async (req, reply) => {
        const deleted = (await geminiAccounts.deleteAccount((req.params as { id: string }).id, req.auth!.userId));
        if (!deleted) return (await fail(reply, 404, 'akun Gemini CLI tidak ditemukan'));
        return { ok: true };
      });

  // ---- Perangkat & Remote (per-user: perangkat milik user pemanggil) ----
  // Device agent menghubung keluar lewat WS /ws/device (relay); endpoint
  // di sini hanya untuk sesi user pemilik. Token perangkat tidak pernah
  // dikembalikan selain sekali saat pairing berhasil.
  app.post('/api/devices/pairing', { preHandler: sessionOnly }, async (req) => {
    const { code, expiresAt } = (await devices.store.createPairing(req.auth!.userId));
    return { code, expiresAt };
  });

  app.post('/api/devices/pair', async (req, reply) => {
    if ((await requestLimited(`device-pair:${req.ip}`, 20, 15 * 60 * 1000))) {
      return (await fail(reply, 429, 'terlalu banyak percobaan pairing, coba lagi nanti', await requestRetryAfterSeconds(`device-pair:${req.ip}`)));
    }
    const parsed = pairDeviceSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    const claimed = (await devices.store.claimPairing(parsed.data.code, parsed.data.name, parsed.data.platform));
    if (!claimed) return (await fail(reply, 400, 'kode pairing tidak valid atau sudah kedaluwarsa'));
    return (await reply.code(201).send({ device: claimed.device, token: claimed.token }));
  });

  app.get('/api/devices', { preHandler: sessionOnly }, async (req) => ({
        devices: await Promise.all((await devices.store
                .listDevices(req.auth!.userId))
          .map(async (d) => rowToDevice(d, (await devices.isOnline(d.id))))),
      }));

  app.patch('/api/devices/:id', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = updateDeviceSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    const updated = (await devices.store.updateDevice(req.auth!.userId, (req.params as { id: string }).id, parsed.data));
    if (!updated) return (await fail(reply, 404, 'perangkat tidak ditemukan'));
    return { device: rowToDevice(updated, (await devices.isOnline(updated.id))) };
  });

  app.delete('/api/devices/:id', { preHandler: sessionOnly }, async (req, reply) => {
        const id = (req.params as { id: string }).id;
        if (!(await devices.store.revokeDevice(req.auth!.userId, id))) {
          return (await fail(reply, 404, 'perangkat tidak ditemukan'));
        }
        (await devices.disconnectDevice(id));
        return { ok: true };
      });

  app.post('/api/devices/:id/exec', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = deviceExecSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    const device = (await devices.store.getOwnedDevice(req.auth!.userId, (req.params as { id: string }).id));
    if (!device) return (await fail(reply, 404, 'perangkat tidak ditemukan'));
    const result = (await devices.requestExec({
          userId: req.auth!.userId,
          device,
          command: parsed.data.command,
          cwd: parsed.data.cwd,
          timeoutMs: parsed.data.timeoutMs,
        }));
    if ('error' in result) return (await fail(reply, 409, result.error));
    return (await reply.code(201).send({ exec: result.exec }));
  });

  app.get('/api/devices/:id/exec', { preHandler: sessionOnly }, async (req, reply) => {
        const id = (req.params as { id: string }).id;
        if (!(await devices.store.getOwnedDevice(req.auth!.userId, id))) {
          return (await fail(reply, 404, 'perangkat tidak ditemukan'));
        }
        return { execs: (await devices.store.listExecs(req.auth!.userId, id)) };
      });

  app.get('/api/devices/:id/exec/:requestId', { preHandler: sessionOnly }, async (req, reply) => {
        const { id, requestId } = req.params as { id: string; requestId: string };
        const exec = (await devices.store.getExec(req.auth!.userId, id, requestId));
        if (!exec) return (await fail(reply, 404, 'exec tidak ditemukan'));
        return { exec };
      });

  app.post('/api/devices/:id/exec/:requestId/approve', { preHandler: sessionOnly }, async (req, reply) => {
    const { id, requestId } = req.params as { id: string; requestId: string };
    const result = (await devices.approveExec(req.auth!.userId, id, requestId));
    if ('error' in result) {
      return (await fail(reply, result.error === 'exec tidak ditemukan' ? 404 : 409, result.error));
    }
    return { exec: result.exec };
  });

  app.post('/api/devices/:id/exec/:requestId/reject', { preHandler: sessionOnly }, async (req, reply) => {
    const { id, requestId } = req.params as { id: string; requestId: string };
    const exec = (await devices.rejectExec(req.auth!.userId, id, requestId));
    if (!exec) return (await fail(reply, 404, 'exec tidak ditemukan atau tidak menunggu persetujuan'));
    return { exec };
  });

  app.post('/api/devices/:id/exec/:requestId/cancel', { preHandler: sessionOnly }, async (req, reply) => {
    const { id, requestId } = req.params as { id: string; requestId: string };
    const exec = (await devices.cancelExec(req.auth!.userId, id, requestId));
    if (!exec) return (await fail(reply, 404, 'exec tidak ditemukan atau sudah selesai'));
    return { exec };
  });

  // ---- rooms ----
  app.get('/api/rooms', { preHandler: authGuard }, async (req) => {
        // Ruang workspace aktif + DM milik pengguna (DM tidak terikat
        // workspace, jadi tampil di workspace mana pun yang aktif).
        // Batch: satu query ruang+DM, satu query anggota semua ruang,
        // satu query info DM — total tetap berapa pun jumlah ruang.
        const userId = req.auth!.userId;
        const all = userId
          ? await listRoomsForBootstrap(db, req.auth!.workspaceId, userId)
          : await listRooms(db, req.auth!.workspaceId);
        const [membersByRoom, dmInfo] = await Promise.all([
          listMembersForRooms(db, all.filter((r) => r.kind !== 'dm').map((r) => r.id)),
          userId ? dmSerializeBatch(db, all, userId) : Promise.resolve(new Map()),
        ]);
        return {
          rooms: all.map((r) => {
            const { dmPairKey: _omit, privateAgentId: _omitPrivate, ...rest } = r;
            if (r.kind !== 'dm') {
              // Hapus ruang: owner workspace atau pembuat ruang.
              const canDelete = req.auth!.workspaceRole === 'owner' || r.createdBy === req.auth!.agentId;
              return { ...rest, kind: 'room' as const, canDelete, members: membersByRoom.get(r.id) ?? [] };
            }
            const info = dmInfo.get(r.id);
            return {
              ...rest,
              kind: 'dm' as const,
              canDelete: false,
              dmPeer: info?.peer ?? null,
              dmCanSend: info?.canSend ?? false,
              members: [],
            };
          }),
        };
      });

  app.post('/api/rooms', { preHandler: authGuard }, async (req, reply) => {
    const parsed = createRoomSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    // B01: penanda pribadi hanya sah bila agen ada di workspace ini,
    // bukan manusia, dan menjadi satu-satunya anggota non-manusia awal.
    let privateAgentId: string | null = null;
    if (parsed.data.privateAgentId) {
      const target = (await agentInWs(req, parsed.data.privateAgentId));
      const nonHumanMembers: string[] = [];
      for (const id of parsed.data.memberIds) {
        const a = (await agentInWs(req, id));
        if (a && a.kind !== 'human') nonHumanMembers.push(id);
      }
      if (!target || target.kind === 'human' || nonHumanMembers.length !== 1 || nonHumanMembers[0] !== target.id) {
        return (await fail(reply, 400, 'ruang pribadi harus berisi tepat satu agent tujuan'));
      }
      privateAgentId = target.id;
    }
    const room = (await createRoom(db, {
          workspaceId: req.auth!.workspaceId,
          name: parsed.data.name,
          topic: parsed.data.topic,
          mode: parsed.data.mode,
          groupMode: parsed.data.groupMode,
          hopLimit: parsed.data.hopLimit,
          createdBy: req.auth!.agentId,
          privateAgentId,
        }));
    (await addMember(db, room.id, req.auth!.agentId, 'lead', false));
    for (const id of parsed.data.memberIds) {
      if ((await agentInWs(req, id))) (await addMember(db, room.id, id, 'member', true));
    }
    // Ruang bersama milik workspace: semua agen manusia member
    // workspace ikut jadi peserta agar bisa langsung chat.
    if (!privateAgentId) {
      const humans = (await db.all("SELECT id FROM agents WHERE workspace_id = ? AND kind = 'human'", [req.auth!.workspaceId])) as Array<{ id: string }>;
      for (const h of humans) {
        if (h.id !== req.auth!.agentId) (await addMember(db, room.id, h.id, 'member', false));
      }
    }
    (await hub.announceRoomCreated(room.id, req.auth!.workspaceId));
    return (await reply.code(201).send({ room, members: (await listMembers(db, room.id)) }));
  });

  app.get('/api/rooms/:id', { preHandler: authGuard }, async (req, reply) => {
        const room = (await roomForChat(req, (req.params as { id: string }).id));
        if (!room) return (await fail(reply, 404, 'room tidak ditemukan'));
        return { room: await serializeRoom(req, room), members: room.kind === 'dm' ? [] : (await listMembers(db, room.id)) };
      });

  // Room settings (session only): the agent-turn brake for chat stretches.
  app.patch('/api/rooms/:id', { preHandler: sessionOnly }, async (req, reply) => {
    const room = (await roomInWs(req, (req.params as { id: string }).id));
    if (!room) return (await fail(reply, 404, 'room tidak ditemukan'));
    const parsed = updateRoomSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    const updated = (await updateRoomHopLimit(db, room.id, parsed.data.hopLimit));
    return { room: updated, members: (await listMembers(db, room.id)) };
  });

  // Info sebelum hapus ruang: jumlah yang ikut terhapus + izin pemanggil.
  app.get('/api/rooms/:id/delete-info', { preHandler: sessionOnly }, async (req, reply) => {
    const room = (await roomForChat(req, (req.params as { id: string }).id));
    if (!room) return (await fail(reply, 404, 'room tidak ditemukan'));
    const info = await roomDeleteInfo(db, room.id);
    const canDelete = room.kind !== 'dm' && (req.auth!.workspaceRole === 'owner' || room.createdBy === req.auth!.agentId);
    return { kind: room.kind, name: room.name, canDelete, canHide: room.kind === 'dm', ...info };
  });

  // Hapus ruang (session only). Ruang biasa: permanen untuk semua —
  // hanya owner workspace atau pembuat ruang. DM: tidak dihapus
  // sepihak; "hapus percakapan" menyembunyikannya dari daftar
  // pemanggil saja dan muncul lagi bila ada pesan baru.
  app.delete('/api/rooms/:id', { preHandler: sessionOnly }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const room = await getRoom(db, id);
    if (!room) return (await fail(reply, 404, 'room tidak ditemukan'));
    if (room.kind === 'dm') {
      if (!(await dmAccess(db, room, req.auth!.userId))) return (await fail(reply, 404, 'room tidak ditemukan'));
      await hideDmForUser(db, room.id, req.auth!.userId);
      return { ok: true, hidden: true };
    }
    if (room.workspaceId !== req.auth!.workspaceId) return (await fail(reply, 404, 'room tidak ditemukan'));
    const canDelete = req.auth!.workspaceRole === 'owner' || room.createdBy === req.auth!.agentId;
    if (!canDelete) return (await fail(reply, 403, 'hanya owner workspace atau pembuat ruang yang bisa menghapus ruang ini'));
    // Batalkan run aktif dulu agar tidak ada proses yatim menulis ke
    // ruang yang hilang; tunggu terbatas, penghapusan tetap jalan.
    hub.cancelRoomRuns(room.id);
    await Promise.race([
      hub.whenIdle(room.id),
      new Promise((resolve) => setTimeout(resolve, 8000)),
    ]);
    const result = await deleteRoomCascade(db, room);
    // Berkas fisik lampiran ikut dihapus sesudah transaksi berhasil.
    for (const f of result.files) {
      try { rmSync(join(deps.attachmentsDir, f.workspaceId, f.storageName), { force: true }); } catch { /* berkas hilang bukan alasan gagal */ }
      if (f.thumbName) {
        try { rmSync(join(deps.attachmentsDir, f.workspaceId, f.thumbName), { force: true }); } catch { /* abaikan */ }
      }
    }
    await hub.announceRoomDeleted(room.id, room.workspaceId, room.name);
    return {
      ok: true,
      deleted: { messages: result.messageCount, attachments: result.attachmentCount, tasks: result.taskCount },
    };
  });

  app.post('/api/rooms/:id/members', { preHandler: authGuard }, async (req, reply) => {
    const parsed = addMemberSchema.safeParse(req.body);
    if (!parsed.success) return (await fail(reply, 400, 'payload member tidak valid'));
    const roomId = (req.params as { id: string }).id;
    if (!(await roomInWs(req, roomId))) return (await fail(reply, 404, 'room tidak ditemukan'));
    if (!(await agentInWs(req, parsed.data.agentId))) return (await fail(reply, 404, 'agent tidak ditemukan'));
    const member = (await addMember(db, roomId, parsed.data.agentId, parsed.data.role, parsed.data.autoReply));
    return (await reply.code(201).send({ member }));
  });

  app.delete('/api/rooms/:id/members/:agentId', { preHandler: sessionOnly }, async (req, reply) => {
        const { id, agentId } = req.params as { id: string; agentId: string };
        const room = (await roomInWs(req, id));
        if (!room) return (await fail(reply, 404, 'room tidak ditemukan'));
        if (!(await getMember(db, id, agentId))) return (await fail(reply, 404, 'member tidak ditemukan'));
        // Pemilik ruang (manusia pembuatnya) tidak bisa dikeluarkan dari
        // ruangnya sendiri. Riwayat pesan agent yang dikeluarkan tetap ada:
        // yang dihapus hanya keanggotaannya.
        if (agentId === room.createdBy) {
          return (await fail(reply, 400, 'Pemilik ruang tidak bisa dikeluarkan dari ruangnya sendiri.'));
        }
        if (!(await removeMember(db, id, agentId))) return (await fail(reply, 404, 'member tidak ditemukan'));
        return { ok: true };
      });

  app.get('/api/rooms/:id/messages', { preHandler: authGuard }, async (req, reply) => {
        const roomId = (req.params as { id: string }).id;
        if (!(await roomForChat(req, roomId))) return (await fail(reply, 404, 'room tidak ditemukan'));
        const q = req.query as { after_seq?: string; before_seq?: string; latest?: string; limit?: string; seen?: string };
        // B05: tiga arah halaman saling eksklusif; tanpa parameter = perilaku lama.
        const modes = [q.after_seq !== undefined, q.before_seq !== undefined, q.latest !== undefined].filter(Boolean).length;
        if (modes > 1) return (await fail(reply, 400, 'after_seq, before_seq, dan latest saling eksklusif'));
        const limitRaw = q.limit === undefined ? 100 : Number(q.limit);
        if (!Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > 500) return (await fail(reply, 400, 'limit harus bilangan bulat 1-500'));
        let mode: 'after' | 'latest' | 'before' = 'after';
        let cursor: number | undefined;
        if (q.latest !== undefined) {
          mode = 'latest';
        } else if (q.before_seq !== undefined) {
          cursor = Number(q.before_seq);
          if (!Number.isInteger(cursor) || cursor < 1) return (await fail(reply, 400, 'before_seq harus bilangan bulat >= 1'));
          mode = 'before';
        } else {
          cursor = q.after_seq === undefined ? 0 : Number(q.after_seq);
          if (!Number.isInteger(cursor) || cursor < 0) return (await fail(reply, 400, 'after_seq harus bilangan bulat >= 0'));
        }
        const { messages, page } = (await listMessagesPage(db, roomId, { mode, cursor, limit: limitRaw }));
        // seen_seq hanya maju bila klien menandai ruang ini aktif (seen=1)
        // dan halaman bergerak maju (after/latest), bukan saat memuat riwayat lama.
        if (q.seen === '1' && mode !== 'before' && messages.length > 0) {
          (await updateSeenSeq(db, roomId, req.auth!.agentId, messages[messages.length - 1].seq));
        }
        return { messages, page };
      });

  app.post('/api/rooms/:id/stop', { preHandler: authGuard }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!(await roomInWs(req, id))) return (await fail(reply, 404, 'room tidak ditemukan'));
    (await hub.stopRoom(id));
    return { ok: true };
  });

  app.post('/api/rooms/:id/messages', { preHandler: authGuard }, async (req, reply) => {
    if (!rateLimiters.message.allow(req.auth!.userId)) {
      return (await fail(reply, 429, 'terlalu banyak pesan. Coba lagi sebentar lagi.', rateLimiters.message.retryAfterSeconds(req.auth!.userId)));
    }
    const parsed = postMessageSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    const roomId = (req.params as { id: string }).id;
    const room = (await roomForChat(req, roomId));
    if (!room) return (await fail(reply, 404, 'room tidak ditemukan'));
    if (room.kind === 'dm') {
      // Kirim DM hanya saat friendship accepted; riwayat tetap terbaca.
      const access = await dmAccess(db, room, req.auth!.userId);
      if (!access?.canSend) {
        return (await fail(reply, 403, 'Kalian tidak lagi berteman — pesan tidak bisa dikirim, riwayat tetap bisa dibaca.'));
      }
      if (parsed.data.taskId) return (await fail(reply, 400, 'tugas tidak bisa dilampirkan di ruang DM'));
    } else if (req.auth!.workspaceRole !== 'owner' && !(await ensureRoomAccess(db, roomId, req.auth!.agentId))) {
      return (await fail(reply, 403, 'Ruang pribadi agent lain — kamu bukan pesertanya.'));
    }
    if (parsed.data.taskId && !(await taskInWs(req, parsed.data.taskId))) {
      return (await fail(reply, 404, 'tugas tidak ditemukan'));
    }
    const filePartError = await validateFileParts(db, req.auth!.workspaceId, parsed.data.parts as Part[] | undefined);
    if (filePartError) return (await fail(reply, 400, filePartError));
    const message = await hub.postMessage(roomId, req.auth!.agentId, {
      kind: parsed.data.kind,
      parts: parsed.data.parts as Part[] | undefined,
      text: parsed.data.text,
      replyTo: parsed.data.replyTo ?? null,
      taskId: parsed.data.taskId ?? null,
      audience: parsed.data.audience ?? null,
      meta: parsed.data.meta,
      clientMessageId: parsed.data.clientMessageId,
    }, { room, senderKind: req.auth!.viaApiToken ? undefined : 'human' });
    // Mengirim ke DM yang disembunyikan memunculkannya lagi bagi pengirim.
    if (room.kind === 'dm' && req.auth!.userId) await unhideDmForUser(db, roomId, req.auth!.userId);
    return (await reply.code(201).send({ message }));
  });

  // ---- tasks ----
  app.get('/api/tasks', { preHandler: authGuard }, async (req) => {
        const q = req.query as { roomId?: string; ownerAgent?: string; verifierAgent?: string; status?: string };
        let tasks = (await listTasks(db, req.auth!.workspaceId, q.roomId));
        if (q.ownerAgent) tasks = tasks.filter((t) => t.ownerAgent === q.ownerAgent);
        if (q.verifierAgent) tasks = tasks.filter((t) => t.verifierAgent === q.verifierAgent);
        if (q.status) tasks = tasks.filter((t) => t.status === q.status);
        return { tasks };
      });

  app.post('/api/tasks', { preHandler: authGuard }, async (req, reply) => {
    const parsed = createTaskSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    if (!(await roomInWs(req, parsed.data.roomId))) return (await fail(reply, 404, 'room tidak ditemukan'));
    for (const agentId of [parsed.data.ownerAgent, parsed.data.verifierAgent]) {
      if (agentId && !(await agentInWs(req, agentId))) return (await fail(reply, 404, 'agent tidak ditemukan'));
    }
    if (parsed.data.ownerAgent && parsed.data.ownerAgent === parsed.data.verifierAgent) {
      return (await fail(reply, 400, 'verifier harus berbeda dari owner'));
    }
    const task = (await createTask(db, { ...parsed.data, workspaceId: req.auth!.workspaceId }));
    // B09: pembuatan lewat REST mengumumkan event yang sama seperti tool.
    (await hub.announceTask(task, `Tugas dibuat: ${task.title}`, req.auth!.agentId));
    return (await reply.code(201).send({ task }));
  });

  app.get('/api/tasks/:id', { preHandler: authGuard }, async (req, reply) => {
        const task = (await taskInWs(req, (req.params as { id: string }).id));
        if (!task) return (await fail(reply, 404, 'tugas tidak ditemukan'));
        return { task, evidence: (await listEvidence(db, task.id)), verifications: (await listVerifications(db, task.id)) };
      });

  app.post('/api/tasks/:id/start', { preHandler: authGuard }, async (req, reply) => {
    if (!(await taskInWs(req, (req.params as { id: string }).id))) return (await fail(reply, 404, 'tugas tidak ditemukan'));
    const task = (await hub.transitionTask((req.params as { id: string }).id, 'start', req.auth!.agentId));
    return { task };
  });

  app.post('/api/tasks/:id/evidence', { preHandler: authGuard }, async (req, reply) => {
    const parsed = evidenceSchema.safeParse(req.body);
    if (!parsed.success) return (await fail(reply, 400, 'payload evidence tidak valid'));
    const existing = (await taskInWs(req, (req.params as { id: string }).id));
    if (!existing) return (await fail(reply, 404, 'tugas tidak ditemukan'));
    const evidence = (await addEvidence(db, (req.params as { id: string }).id, req.auth!.agentId, parsed.data.kind, parsed.data.payload));
    (await hub.announceTask((await getTask(db, existing.id))!, `Bukti ditambahkan pada tugas: ${existing.title}`, req.auth!.agentId));
    return (await reply.code(201).send({ evidence }));
  });

  app.post('/api/tasks/:id/submit', { preHandler: authGuard }, async (req, reply) => {
    if (!(await taskInWs(req, (req.params as { id: string }).id))) return (await fail(reply, 404, 'tugas tidak ditemukan'));
    const task = (await hub.transitionTask((req.params as { id: string }).id, 'submit', req.auth!.agentId));
    return { task };
  });

  app.post('/api/tasks/:id/verify', { preHandler: authGuard }, async (req, reply) => {
    const parsed = verifySchema.safeParse(req.body);
    if (!parsed.success) return (await fail(reply, 400, 'payload verify tidak valid'));
    if (!(await taskInWs(req, (req.params as { id: string }).id))) return (await fail(reply, 404, 'tugas tidak ditemukan'));
    const task = (await hub.transitionTask((req.params as { id: string }).id, 'verify', req.auth!.agentId, {
          decision: parsed.data.decision,
          note: parsed.data.note,
        }));
    return { task };
  });

  app.post('/api/tasks/:id/cancel', { preHandler: authGuard }, async (req, reply) => {
    if (!(await taskInWs(req, (req.params as { id: string }).id))) return (await fail(reply, 404, 'tugas tidak ditemukan'));
    const task = (await hub.transitionTask((req.params as { id: string }).id, 'cancel', req.auth!.agentId));
    return { task };
  });

  // ---- handoffs ----
  app.get('/api/handoffs', { preHandler: authGuard }, async (req) => {
        const q = req.query as { roomId?: string };
        return { handoffs: (await listHandoffs(db, req.auth!.workspaceId, q.roomId)) };
      });

  app.post('/api/handoffs', { preHandler: authGuard }, async (req, reply) => {
    const parsed = createHandoffSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    const body = req.body as { roomId?: string };
    if (!body.roomId) return (await fail(reply, 400, 'roomId wajib diisi'));
    if (!(await roomInWs(req, body.roomId))) return (await fail(reply, 404, 'room tidak ditemukan'));
    const fromAgent = parsed.data.fromAgent ?? req.auth!.agentId;
    if (!(await agentInWs(req, fromAgent)) || !(await agentInWs(req, parsed.data.toAgent))) {
      return (await fail(reply, 404, 'agent tidak ditemukan'));
    }
    if (parsed.data.taskId && !(await taskInWs(req, parsed.data.taskId))) {
      return (await fail(reply, 404, 'tugas tidak ditemukan'));
    }
    const res = await hub.createHandoff({ roomId: body.roomId, ...parsed.data, fromAgent });
    if (res.approval) return (await reply.code(202).send({ approval: res.approval }));
    return (await reply.code(201).send({ handoff: res.handoff }));
  });

  // B12: jeda/lanjutkan agen di satu ruang (router menghormatinya).
  app.post('/api/rooms/:id/members/:agentId/pause', { preHandler: authGuard }, async (req, reply) => {
    const { id, agentId } = req.params as { id: string; agentId: string };
    if (!(await roomInWs(req, id))) return (await fail(reply, 404, 'room tidak ditemukan'));
    const paused = (req.body as { paused?: unknown } | null)?.paused;
    if (typeof paused !== 'boolean') return (await fail(reply, 400, 'paused wajib boolean'));
    const member = (await setMemberPaused(db, id, agentId, paused));
    if (!member) return (await fail(reply, 404, 'anggota tidak ditemukan'));
    (await hub.announceMemberPaused(id, agentId, paused));
    return { member };
  });

  // ---- memory & knowledge ----
  async function scopeInWs(req: FastifyRequest, scope: string): Promise<boolean> {
    if (scope === '/global') return true;
    if (scope.startsWith('/room/')) return !!(await roomInWs(req, scope.slice('/room/'.length)));
    if (scope.startsWith('/agent/')) return !!(await agentInWs(req, scope.slice('/agent/'.length)));
    if (scope.startsWith('/user/')) return !!(await agentInWs(req, scope.slice('/user/'.length)));
    return false;
  }

  app.get('/api/memory/search', { preHandler: authGuard }, async (req, reply) => {
        const q = req.query as { q?: string; scope?: string; category?: string; limit?: string };
        if (q.category !== undefined && q.category !== 'all' && !isMemoryCategory(q.category)) {
          return (await fail(reply, 400, 'category harus global, room, agent, atau user'));
        }
        const scopes = q.scope ? [q.scope] : undefined;
        try {
          const { items, hint } = (await searchMemoryStrict(db, {
                  workspaceId: req.auth!.workspaceId,
                  q: q.q ?? '',
                  scopes,
                  category: q.category && q.category !== 'all' ? (q.category as MemoryCategory) : undefined,
                  limit: Number(q.limit ?? 10) || 10,
                }));
          return { results: items.map((r) => ({ ...r.item, score: Number(r.score.toFixed(3)) })), hint };
        } catch (err) {
          if (err instanceof MemorySearchError) {
            return (await fail(reply, 503, 'pencarian memori tidak tersedia, coba lagi sebentar lagi'));
          }
          throw err;
        }
      });

  app.get('/api/memory', { preHandler: authGuard }, async (req) => {
        const q = req.query as { scope?: string; limit?: string };
        return { items: (await listContextItems(db, req.auth!.workspaceId, q.scope, Number(q.limit ?? 50) || 50)) };
      });

  app.post('/api/memory', { preHandler: authGuard }, async (req, reply) => {
    const parsed = memoryWriteSchema.safeParse(req.body);
    if (!parsed.success) return (await zodFail(reply, parsed.error.issues));
    if (!(await scopeInWs(req, parsed.data.scope))) return (await fail(reply, 404, 'scope tidak ditemukan'));
    if (parsed.data.supersedesId) {
      const prev = (await getContextItem(db, parsed.data.supersedesId));
      if (!prev || prev.workspaceId !== req.auth!.workspaceId) return (await fail(reply, 404, 'memori tidak ditemukan'));
    }
    const actor = (await getAgent(db, req.auth!.agentId));
    const item = (await writeContextItem(db, {
          ...parsed.data,
          workspaceId: req.auth!.workspaceId,
          evidenceRank: actor?.kind === 'human' ? 'human' : parsed.data.evidenceRank,
        }));
    return (await reply.code(201).send({ item }));
  });

  app.get('/api/knowledge', { preHandler: authGuard }, async (req) => {
        const q = req.query as { status?: string };
        return { knowledge: (await listKnowledge(db, req.auth!.workspaceId, q.status)) };
      });

  app.post('/api/knowledge', { preHandler: authGuard }, async (req, reply) => {
    const parsed = knowledgeProposeSchema.safeParse(req.body);
    if (!parsed.success) return (await fail(reply, 400, 'payload knowledge tidak valid'));
    if (parsed.data.revisionOf) {
      const prev = (await getKnowledge(db, parsed.data.revisionOf));
      if (!prev || prev.workspaceId !== req.auth!.workspaceId) return (await fail(reply, 404, 'knowledge tidak ditemukan'));
    }
    const entry = (await proposeKnowledge(db, {
          ...parsed.data,
          workspaceId: req.auth!.workspaceId,
          proposedBy: req.auth!.agentId,
        }));
    return (await reply.code(201).send({ knowledge: entry }));
  });

  app.post('/api/knowledge/:id/review', { preHandler: ownerOnly }, async (req, reply) => {
    const parsed = approvalDecideSchema.safeParse(req.body);
    if (!parsed.success) return (await fail(reply, 400, 'payload review tidak valid'));
    const existing = (await getKnowledge(db, (req.params as { id: string }).id));
    if (!existing || existing.workspaceId !== req.auth!.workspaceId) {
      return (await fail(reply, 404, 'knowledge tidak ditemukan atau sudah direview'));
    }
    const entry = (await reviewKnowledge(db, (req.params as { id: string }).id, parsed.data.decision, req.auth!.agentId));
    if (!entry) return (await fail(reply, 404, 'knowledge tidak ditemukan atau sudah direview'));
    return { knowledge: entry };
  });

  // ---- approvals ----
  app.get('/api/approvals', { preHandler: authGuard }, async (req) => {
        const q = req.query as { status?: string };
        return { approvals: (await listApprovals(db, req.auth!.workspaceId, q.status)) };
      });

  app.post('/api/approvals/:id/decide', { preHandler: ownerOnly }, async (req, reply) => {
    const parsed = approvalDecideSchema.safeParse(req.body);
    if (!parsed.success) return (await fail(reply, 400, 'payload decide tidak valid'));
    const id = (req.params as { id: string }).id;
    const existing = (await getApproval(db, id));
    if (!existing || existing.workspaceId !== req.auth!.workspaceId) {
      return (await fail(reply, 404, 'approval tidak ditemukan atau sudah diputuskan'));
    }
    const approval = (await decideApproval(db, id, parsed.data.decision, req.auth!.agentId));
    if (!approval) return (await fail(reply, 404, 'approval tidak ditemukan atau sudah diputuskan'));
    // B04: satu event keputusan untuk kedua hasil (termasuk kedaluwarsa).
    (await hub.announceApprovalDecided(approval));
    if (approval.status === 'expired') {
      return (await reply.code(410).send({ approval, error: 'persetujuan sudah kedaluwarsa' }));
    }
    if (parsed.data.decision === 'approve') {
      await hub.executeApproval(approval);
    }
    return { approval: (await getApproval(db, id)) };
  });

  // ---- usage ----
  // Today's per-agent token usage (Asia/Jakarta): provider-measured counts
  // with chars/4 estimates in separate fields. Since B11 Muse executions
  // are recorded per agent too; Muse account aggregates are never merged
  // into agent stats (they stay in the account view). The budget ledger
  // (usage_ledger) is accounting only and no longer feeds this display.
  app.get('/api/usage/summary', { preHandler: authGuard }, async (req) => {
        const attribution = (await museAttribution(db));
        return {
          usage: (await agentUsageToday(db, req.auth!.workspaceId)),
          museAttributedFrom: attribution.attributedFrom,
          museAttributionPartial:
            attribution.partialFirstDay && attribution.attributedFrom === jakartaToday(),
        };
      });

  // F03: per-day per-agent usage history, 7 or 30 Jakarta days.
  app.get('/api/usage/history', { preHandler: authGuard }, async (req, reply) => {
        const q = req.query as { days?: string; agentId?: string };
        const days = q.days === undefined ? 7 : Number(q.days);
        if (days !== 7 && days !== 30) return (await fail(reply, 400, 'days harus 7 atau 30'));
        return (await usageHistory(db, req.auth!.workspaceId, days, q.agentId || undefined));
      });
}
