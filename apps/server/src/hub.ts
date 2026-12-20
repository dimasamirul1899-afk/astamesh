// Hub: the authoritative center. No agent talks to another agent directly;
// every message enters the log, the router decides who speaks, brakes keep
// chains bounded, and replies re-enter as new messages.
import {
  messageText,
  selectSpeakers,
  uuidv7,
  type Agent,
  type Approval,
  type ClientEvent,
  type Handoff,
  type Message,
  type MessageKind,
  type Part,
  type Room,
  type RoomMember,
  type Task,
  type TokenUsage,
} from '@astamesh/core';
import { tx, type Db } from './db.js';
import type { EventBus } from './event-bus.js';
import type { Vault } from './vault.js';
import { createBrain } from './brains/index.js';
import { brainConfigPolicyError } from './brain-policy.js';
import type { MuseSessionManager } from './muse-accounts.js';
import type { GeminiCliService } from './gemini-cli.js';
import type { GeminiAccountsManager } from './gemini-accounts.js';
import type { AstacService } from './astac-link.js';
import { estimateTokens, release, reserve, settle } from './budget.js';
import { recordAgentUsage, splitUsage } from './agent-usage.js';
import { buildBrainMemory, isPrivateRoom, writeContextItem } from './memory.js';
import {
  markExecuted,
  requestApproval,
} from './approvals.js';
import {
  cancelTask,
  completeHandoff,
  countHandoffsForTask,
  getTask,
  createHandoffRow,
  DomainError,
  failHandoff,
  getHandoff,
  getHandoffByMessage,
  listEvidence,
  MAX_HANDOFFS_PER_TASK,
  setHandoffStatus,
  startTask,
  submitTask,
  verifyTask,
} from './tasks.js';
import {
  getAgent,
  getMessage,
  getMessageByClientId,
  getRoom,
  insertMessage,
  insertMessageTx,
  getMember,
  getMembersByIds,
  listMembersWithAgents,
  recordRouting,
  roomHistory,
  routingInputs,
  setAgentStatus,
  updateAdmission,
  USER_AGENT_ID,
} from './store.js';
import { ToolGateway, type ToolHost } from './tools.js';
import { agentRunSemaphoreFromEnv, RunSemaphore, SemaphoreBusyError } from './run-semaphore.js';
import { resolveAttachmentsForBrain, saveAttachment, filePart, MAX_ATTACHMENT_BYTES } from './attachments.js';
import type { GenerateResult, MediaKind, MediaService } from './media.js';
import type { PushNotifier } from './push.js';

/** Default per-room brake: max consecutive agent turns in one chat stretch. */
export const DEFAULT_HOP_LIMIT = 3;
export const STRETCH_MAX_RUNS = 50;
export const CIRCUIT_BREAKER_ERRORS = 5;
export const MAX_SPEAKERS = 4;
/** Two passes in a row end the stretch immediately. */
export const PASS_BRAKE = 2;

interface RoutingPreload {
  members: RoomMember[];
  memberAgents: Map<string, Agent>;
  replyToSenderId?: string | null;
}

interface RoomRuntime {
  consecutiveErrors: number;
  consecutivePasses: number;
  /** Stretch ended by the pass brake; agent messages in it are not routed. */
  passEndedStretchId: string | null;
  /** Stretch for which the hop-cap note was already posted (avoid repeats). */
  hopCapStretchId: string | null;
  paused: boolean;
  stretchRuns: number;
  stretchId: string | null;
  stopRequested: boolean;
  activeController: AbortController | null;
  activeAgentId: string | null;
  /** F02: handoff intent queue menunggu rantai ruang selesai. */
  queuedHandoffs: Message[];
  processing: boolean;
}

export interface PostMessageInput {
  kind?: MessageKind;
  parts?: Part[];
  text?: string;
  replyTo?: string | null;
  taskId?: string | null;
  audience?: string[] | null;
  meta?: Record<string, unknown>;
  clientMessageId?: string;
}

export class Hub implements ToolHost {
  readonly tools: ToolGateway;
  private media: MediaService | null = null;
  private push: PushNotifier | null = null;
  private attachmentsRoot: string | null = null;

  /** Dipasang app.ts setelah konstruksi (MediaService butuh poster ke Hub). */
  attachMedia(media: MediaService): void {
    this.media = media;
  }

  /** Notifikasi push (v0.24.0): dipasang app.ts; kegagalan push tidak pernah menggagalkan run. */
  attachPush(push: PushNotifier): void {
    this.push = push;
  }

  setAttachmentsRoot(root: string): void {
    this.attachmentsRoot = root;
    this.tools.setAttachmentsRoot(root);
  }

  async generateMedia(agent: Agent, room: Room, kind: MediaKind, prompt: string): Promise<GenerateResult> {
    if (!this.media) throw new Error('layanan media tidak tersedia di engine ini');
    return this.media.generate({ workspaceId: room.workspaceId, roomId: room.id, senderId: agent.id, kind, prompt });
  }
  private queues = new Map<string, Promise<void>>();
  /** Batas run agent simultan lintas ruang (antrean terbatas). */
  private readonly runGate: RunSemaphore;
  private runtime = new Map<string, RoomRuntime>();
  /** Agents whose runs were canceled for deletion — suppress error noise. */
  private canceledAgents = new Set<string>();

  constructor(
    private db: Db,
    private vault: Vault,
    private emit: (ev: ClientEvent, workspaceId?: string) => void,
    private muse: MuseSessionManager | null = null,
    private geminiCli: GeminiCliService | null = null,
    private geminiAccounts: GeminiAccountsManager | null = null,
    private astac: AstacService | null = null,
    private bus: EventBus | null = null,
    runGate?: RunSemaphore,
  ) {
    this.runGate = runGate ?? agentRunSemaphoreFromEnv();
    this.tools = new ToolGateway(db, emit, this);
    // Kontrol dari instance lain: hentikan rantai ruang / batalkan run
    // agent yang sedang berjalan di instance ini.
    this.bus?.subscribe((env) => {
      if (env.kind !== 'control' || env.origin === this.bus?.instanceId) return;
      if (env.action === 'stop-room' && env.roomId) this.applyRemoteStop(env.roomId);
      if (env.action === 'cancel-agent' && env.agentId) this.cancelAgentRuns(env.agentId, false);
    });
  }

  private applyRemoteStop(roomId: string): void {
    const r = this.runtime.get(roomId);
    if (!r) return;
    r.stopRequested = true;
    r.activeController?.abort();
    r.stretchRuns = 0;
  }

  // Cache ruang 2 detik: satu run membaca ruang berkali-kali lewat
  // sub-jalur (routing, tool, handoff). Perubahan pengaturan ruang
  // berlaku paling lambat 2 detik kemudian.
  private roomCache = new Map<string, { room: Room; at: number }>();

  private async room(roomId: string): Promise<Room | null> {
    const hit = this.roomCache.get(roomId);
    if (hit && Date.now() - hit.at < 2000) return hit.room;
    const room = await getRoom(this.db, roomId);
    if (room) this.roomCache.set(roomId, { room, at: Date.now() });
    else this.roomCache.delete(roomId);
    return room;
  }

  private async rt(roomId: string): Promise<RoomRuntime> {
    let r = this.runtime.get(roomId);
    if (!r) {
      r = { consecutiveErrors: 0, consecutivePasses: 0, passEndedStretchId: null, hopCapStretchId: null, paused: false, stretchRuns: 0, stretchId: null, stopRequested: false, activeController: null, activeAgentId: null, queuedHandoffs: [], processing: false };
      this.runtime.set(roomId, r);
    }
    return r;
  }

  private async enqueue(roomId: string, fn: () => Promise<void>): Promise<void> {
    // Jangan await prev di sini: fn yang sedang berjalan dapat
    // mengantrekan pesan balasan ke ruang yang sama (deadlock).
    const prev = this.queues.get(roomId) ?? Promise.resolve();
    const next = prev.then(() => this.runWithRoomLock(roomId, fn), () => this.runWithRoomLock(roomId, fn)).catch(async (err) => {
      (await this.emit({ type: 'error', roomId, message: `hub: ${String(err)}` }));
    });
    this.queues.set(roomId, next);
  }

  /**
   * Satu ruang hanya diproses satu instance pada satu waktu (Redis).
   * Instance yang kalah menunggu di posisi antreannya sendiri sampai
   * kunci bebas; urutan pesan per ruang tetap terjaga.
   */
  private async runWithRoomLock(roomId: string, fn: () => Promise<void>): Promise<void> {
    if (!this.bus?.distributed) return fn();
    // Deadline akuisisi kunci: outage Redis menjadi error jujur yang
    // terukur, bukan polling selamanya yang membekukan ruang.
    const deadlineMs = Math.max(200, Math.floor(Number(process.env.ASTAMESH_ROOM_LOCK_DEADLINE_MS ?? 30_000)) || 30_000);
    const deadline = Date.now() + deadlineMs;
    let token: string | null = null;
    while (!token) {
      token = await this.bus.acquireRoomLock(roomId);
      if (!token) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new Error(`kunci ruang tidak didapat dalam ${Math.round(deadlineMs / 1000)} detik — pemrosesan ruang gagal, coba lagi`);
        }
        await new Promise((r) => setTimeout(r, Math.min(200, remaining)));
      }
    }
    try {
      await fn();
    } finally {
      await this.bus.releaseRoomLock(roomId, token);
    }
  }

  /** Resolves when all queued room processing has drained (tests/shutdown). */
  async whenIdle(roomId?: string): Promise<void> {
    for (;;) {
      const tails = roomId
        ? [this.queues.get(roomId)].filter((p): p is Promise<void> => !!p)
        : [...this.queues.values()];
      if (tails.length === 0) return;
      await Promise.all(tails);
      const after = roomId
        ? [this.queues.get(roomId)].filter((p): p is Promise<void> => !!p)
        : [...this.queues.values()];
      if (after.every((p, i) => p === tails[i])) return;
    }
  }

  // ---------- message intake ----------

  /** Stop the room's active agent chain: abort the running brain, skip queued speakers. */
  async stopRoom(roomId: string): Promise<void> {
    const r = (await this.rt(roomId));
    r.stopRequested = true;
    r.activeController?.abort();
    r.stretchRuns = 0;
    void this.bus?.publishControl('stop-room', { roomId });
    (await this.postSystem(roomId, 'Rantai agent dihentikan oleh pengguna.', 'system'));
    (await this.emit({ type: 'error', roomId, message: 'rantai agent dihentikan' }));
  }

  /**
   * Abort the agent's in-flight run ahead of deletion so no orphan
   * process keeps working for a deleted agent. Returns affected rooms;
   * callers await whenIdle(roomId) before deleting rows.
   */
  cancelAgentRuns(agentId: string, broadcast = true): string[] {
    this.canceledAgents.add(agentId);
    if (broadcast) void this.bus?.publishControl('cancel-agent', { agentId });
    const affected: string[] = [];
    for (const [roomId, r] of this.runtime) {
      if (r.activeAgentId === agentId) {
        r.stopRequested = true;
        r.activeController?.abort();
        affected.push(roomId);
      }
    }
    return affected;
  }

  /** Post a system note (e.g. task canceled because its agent was deleted). */
  async postSystemNote(roomId: string, text: string): Promise<void> {
    (await this.postSystem(roomId, text, 'system'));
  }

  async announceAgentDeleted(agentId: string, privateRoomIds: string[], workspaceId: string): Promise<void> {
    (await this.emit({ type: 'agent.deleted', agentId, privateRoomIds }, workspaceId));
  }

  /** Agent baru (termasuk provision ASTA Free dari bot) — klien memuat ulang state. */
  async announceAgentCreated(agentId: string, workspaceId: string): Promise<void> {
    (await this.emit({ type: 'agent.created', agentId }, workspaceId));
  }

  async announceAgentUpdated(agentId: string, workspaceId: string): Promise<void> {
    (await this.emit({ type: 'agent.updated', agentId }, workspaceId));
  }

  async announceRoomCreated(roomId: string, workspaceId: string): Promise<void> {
    (await this.emit({ type: 'room.created', roomId }, workspaceId));
  }

  /**
   * Batalkan run aktif ruang sebelum ruang dihapus: abort brain yang
   * berjalan, tandai stop agar antrean pembicara berikutnya dilewati,
   * siarkan stop ke instance lain. Pemanggil menunggu whenIdle
   * (berbatas) lalu menghapus baris; announceRoomDeleted sesudahnya.
   * Berbeda dari stopRoom: tidak menulis pesan sistem ke ruang yang
   * akan hilang.
   */
  cancelRoomRuns(roomId: string): void {
    this.applyRemoteStop(roomId);
    void this.bus?.publishControl('stop-room', { roomId });
  }

  /** Ruang terhapus: klien yang membukanya berpindah dengan pesan jujur. */
  async announceRoomDeleted(roomId: string, workspaceId: string, name: string): Promise<void> {
    this.roomCache.delete(roomId);
    this.runtime.delete(roomId);
    this.queues.delete(roomId);
    (await this.emit({ type: 'room.deleted', roomId, name }, workspaceId));
  }

  /** User dengan koneksi WS aktif (untuk presence Friends). */
  async onlineUserIds(): Promise<Set<string>> {
    return (await this.bus?.presenceUserIds()) ?? new Set<string>();
  }

  async postMessage(
    roomId: string,
    senderId: string,
    input: PostMessageInput,
    opts: { room?: Room; senderKind?: Agent['kind'] } = {},
  ): Promise<Message> {
    // Pemanggil yang sudah memuat room (rute HTTP/WS) meneruskannya
    // agar hub tidak membaca ulang; room yang diteruskan juga mengisi
    // cache ruang hub.
    const room = opts.room ?? (await this.room(roomId));
    if (!room) throw new Error('room tidak ditemukan');
    if (opts.room) this.roomCache.set(roomId, { room, at: Date.now() });
    // Jenis pengirim: sesi pengguna selalu agen manusia; pemanggil
    // yang tahu meneruskannya agar tidak ada getAgent per pesan.
    let senderKind = opts.senderKind;
    if (!senderKind) senderKind = (await getAgent(this.db, senderId))?.kind;
    // DM hanya antar manusia: agen (termasuk lewat tool) tidak pernah
    // menulis ke ruang DM.
    if (room.kind === 'dm' && senderKind !== 'human') {
      throw new DomainError('agent tidak ikut di ruang DM', 403);
    }
    const parts: Part[] =
      input.parts && input.parts.length > 0
        ? input.parts
        : [{ type: 'text', text: input.text ?? '' }];
    // B08: retry dengan clientMessageId yang sama mengembalikan pesan
    // semula tanpa routing ulang; isi berbeda dengan ID sama ditolak.
    if (input.clientMessageId) {
      const existing = (await getMessageByClientId(this.db, roomId, senderId, input.clientMessageId));
      if (existing) {
        const sameText = messageText(existing) === (await parts.map((p) => (p.type === 'text' ? p.text : '')).join(''));
        if (!sameText) throw new DomainError('clientMessageId sudah dipakai untuk isi berbeda', 409);
        return existing;
      }
    }
    let hop = 0;
    let stretchId: string | undefined;
    let causationId: string | null = null;
    if (input.replyTo !== undefined && input.replyTo !== null) {
      const parent = (await getMessage(this.db, input.replyTo));
      if (!parent || parent.roomId !== roomId) {
        throw new DomainError('pesan balasan tidak ditemukan di room ini', 404);
      }
      hop = parent.hop + 1;
      stretchId = parent.stretchId ?? parent.id;
      causationId = parent.id;
    }
    const msg = (await insertMessage(this.db, {
          roomId,
          senderId,
          kind: input.kind ?? 'chat',
          parts,
          replyTo: input.replyTo ?? null,
          taskId: input.taskId ?? null,
          hop,
          stretchId,
          audience: input.audience ?? null,
          causationId,
          meta: input.meta ?? {},
          clientMessageId: input.clientMessageId ?? null,
        }));
    (await this.emit({ type: 'message.created', roomId, message: msg }));

    // Push DM: lawan bicara diberi tahu ada pesan baru (tanpa isi
    // pesan). Pengirim tidak pernah menerima push untuk pesannya.
    if (room.kind === 'dm' && senderKind === 'human' && this.push) {
      void this.notifyDmPush(room, senderId, msg.id).catch(() => {});
    }

    if (senderKind === 'human') {
      const r = (await this.rt(roomId));
      r.stretchRuns = 0;
      r.stretchId = msg.stretchId;
      r.stopRequested = false;
      r.paused = false;
      r.consecutiveErrors = 0;
      r.consecutivePasses = 0;
      r.passEndedStretchId = null;
    }
    (await this.maybeProcess(msg));
    return msg;
  }

  async postAgentMessage(roomId: string, agentId: string, text: string): Promise<Message> {
    return (await this.postMessage(roomId, agentId, { kind: 'chat', text }));
  }

  private async notifyDmPush(room: Room, senderId: string, messageId: string): Promise<void> {
    if (!this.push || !room.dmPairKey) return;
    const pair = room.dmPairKey.split(':');
    if (pair.length !== 2) return;
    const sender = await getAgent(this.db, senderId);
    const fromUserId = sender?.userId ?? null;
    if (!fromUserId || !sender) return;
    const toUserId = pair.find((id) => id !== fromUserId);
    if (!toUserId) return;
    await this.push.notifyDm({
      roomId: room.id,
      fromUserId,
      fromName: sender.displayName,
      toUserId,
      messageId,
    });
  }

  /** Jadwal pemilik pesan pemicu (meta.schedule), bila run ini berasal dari jadwal. */
  private async scheduleOfTrigger(trigger: Message): Promise<{ id: string; name: string; userId: string } | null> {
    const meta = trigger.meta as { schedule?: { id?: unknown; name?: unknown } } | undefined;
    const scheduleId = typeof meta?.schedule?.id === 'string' ? meta.schedule.id : null;
    if (!scheduleId) return null;
    const row = (await this.db.get('SELECT user_id, name FROM agent_schedules WHERE id = ?', [scheduleId]).catch(() => undefined)) as
      | { user_id: string; name: string }
      | undefined;
    if (!row) return null;
    return { id: scheduleId, name: String(row.name), userId: String(row.user_id) };
  }

  private async maybeProcess(msg: Message, preload?: RoutingPreload): Promise<void> {
    if (msg.audience !== null && msg.audience.length === 0) return; // state-only
    if (['tool_trace', 'error', 'approval_request', 'approval_result', 'system'].includes(msg.kind)) return;
    // DM: routing agent tidak pernah berjalan (tidak ada agen peserta).
    const room = (await this.room(msg.roomId));
    if (room?.kind === 'dm') return;
    (await this.enqueue(msg.roomId, async () => (await this.processMessage(msg, preload))));
  }

  private async postSystem(roomId: string, text: string, kind: MessageKind = 'system', meta: Record<string, unknown> = {}): Promise<Message> {
    const msg = (await insertMessage(this.db, {
          roomId,
          senderId: 'system',
          kind,
          parts: [{ type: 'text', text }],
          audience: [],
          meta,
        }));
    (await this.emit({ type: 'message.created', roomId, message: msg }));
    return msg;
  }

  // ---------- routing + runs ----------

  private async processMessage(msg: Message, preload?: RoutingPreload): Promise<void> {
    const r = (await this.rt(msg.roomId));
    r.processing = true;
    try {
      await this.processMessageInner(msg, preload);
    } finally {
      r.processing = false;
      (await this.flushQueuedHandoffs(msg.roomId));
    }
  }

  /** F02: kirim handoff antrean berikutnya setelah rantai ruang selesai. */
  private async flushQueuedHandoffs(roomId: string): Promise<void> {
    const r = (await this.rt(roomId));
    if (r.processing || r.activeAgentId) return;
    const next = r.queuedHandoffs.shift();
    if (!next) return;
    const handoff = (await getHandoffByMessage(this.db, next.id));
    if (handoff && handoff.status === 'stored') {
      (await setHandoffStatus(this.db, handoff.id, 'delivered'));
      (await this.announceHandoff(handoff.id, roomId));
    }
    (await this.maybeProcess(next));
  }

  /** Event perubahan handoff untuk klien (daftar handoff langsung segar). */
  async announceHandoff(handoffId: string, roomId: string): Promise<void> {
    const handoff = (await getHandoff(this.db, handoffId));
    if (handoff) (await this.emit({ type: 'handoff.updated', roomId, handoff }));
  }

  /** B12: umumkan jeda/lanjut agen ke klien ruang. */
  async announceMemberPaused(roomId: string, agentId: string, paused: boolean): Promise<void> {
    (await this.emit({ type: 'member.paused', roomId, agentId, paused }));
  }

  private async processMessageInner(msg: Message, preload?: RoutingPreload): Promise<void> {
    const room = (await this.room(msg.roomId));
    if (!room) return;
    const r = (await this.rt(msg.roomId));

    // Pass brake: a stretch ended by two consecutive passes routes no
    // further agent messages until a human speaks again.
    if (r.passEndedStretchId && msg.stretchId === r.passEndedStretchId) {
      (await recordRouting(this.db, msg.id, [], [], 'pass-brake', []));
      (await this.emit({ type: 'routing.decided', roomId: msg.roomId, messageId: msg.id, candidates: [], chosen: [] }));
      return;
    }
    // Per-room agent-turn brake for chat stretches. Handoff messages are
    // substantive work bounded by MAX_HANDOFFS_PER_TASK, not by this cap;
    // ordinary chat replies inside a task thread are still chat.
    const hopLimit = room.hopLimit ?? DEFAULT_HOP_LIMIT;
    const isTaskTraffic = msg.kind === 'handoff';
    if (!isTaskTraffic && msg.hop >= hopLimit) {
      (await recordRouting(this.db, msg.id, [], [], 'hop-cap', []));
      (await this.emit({ type: 'routing.decided', roomId: msg.roomId, messageId: msg.id, candidates: [], chosen: [] }));
      if (r.hopCapStretchId !== msg.stretchId) {
        r.hopCapStretchId = msg.stretchId;
        (await this.postSystem(
                    msg.roomId,
                    `Rantai berhenti: batas ${hopLimit} giliran agent tercapai. Naikkan "Batas giliran agent" di pengaturan ruang bila perlu.`,
                  ));
      }
      return;
    }
    if (r.paused) return;
    if (r.stretchRuns >= STRETCH_MAX_RUNS) {
      const approval = (await requestApproval(this.db, {
              workspaceId: room.workspaceId,
              roomId: msg.roomId,
              requestedBy: 'system',
              action: {
                type: 'continue-stretch',
                summary: `Room "${room.name}" mencapai ${STRETCH_MAX_RUNS} run otonom. Lanjutkan?`,
                params: { roomId: msg.roomId, messageId: msg.id },
              },
            }));
      (await this.emit({ type: 'approval.requested', roomId: msg.roomId, approval }));
      (await this.postSystem(msg.roomId, 'Batas run otonom tercapai — menunggu persetujuan untuk melanjutkan.', 'approval_request', {
                approvalId: approval.id,
              }));
      return;
    }

    // Balasan agent meneruskan anggota yang sudah dimuat routing
    // pemicunya; kandidat terpilih tetap direvalidasi segar di bawah
    // agar anggota yang keluar di tengah run tidak ikut ter-routing.
    const { members, memberAgents } = preload ?? (await listMembersWithAgents(this.db, msg.roomId));
    const routerMembers = members
      .filter((m) => !m.paused) // B12: agen dijeda tidak dipilih router
      .map((m) => {
        const agent = memberAgents.get(m.agentId);
        if (!agent) return null;
        return {
          agentId: agent.id,
          handle: agent.handle,
          role: m.role,
          autoReply: m.autoReply,
          status: agent.status,
          isHuman: agent.kind === 'human',
          watchKinds: agent.card.watch?.kinds,
          watchSkills: agent.card.watch?.skills,
        };
      })
      .filter((m): m is NonNullable<typeof m> => m !== null);

    // Directed audience restricts who may be routed.
    const audience = msg.audience;
    const scopedMembers =
      audience && audience.length > 0
        ? routerMembers.filter((m) => audience.includes(m.agentId) || m.agentId === msg.senderId)
        : routerMembers;

    const [replyToSenderId, { participants, handoffTargets, quotaExhausted }] = await Promise.all([
      preload?.replyToSenderId !== undefined
        ? Promise.resolve(preload.replyToSenderId)
        : msg.replyTo ? getMessage(this.db, msg.replyTo).then((m) => m?.senderId ?? null) : Promise.resolve(null),
      routingInputs(
        this.db,
        msg.roomId,
        msg.stretchId,
        scopedMembers.filter((m) => !m.isHuman).map((m) => m.agentId),
      ),
    ]);
    const out = selectSpeakers({
      message: msg,
      members: scopedMembers,
      replyToSenderId,
      activeHandoffTargets: handoffTargets,
      threadParticipants: participants,
      groupMode: room.groupMode,
      maxSpeakers: MAX_SPEAKERS,
      defaultSpeakers: 1,
    });

    let chosen = out.chosen;
    let candidates = out.candidates;
    let admissions = out.admissions;
    let moderatorOverrode = false;
    if (room.mode === 'moderator') {
      const lead = scopedMembers.find((m) => m.role === 'lead' && !m.isHuman);
      const mentioned = out.candidates.some((c) => c.reason === 'mention');
      if (lead && !mentioned && msg.senderId !== lead.agentId) { chosen = [lead.agentId]; moderatorOverrode = true; }
    }

    if (preload) {
      // Anggota preload berasal dari routing pemicu (sebelum run
      // agent): buang kandidat yang sudah keluar/dijeda sejak itu.
      const queueIds = [...new Set([...chosen, ...candidates.map((c) => c.agentId)])];
      const freshMembers = await getMembersByIds(this.db, msg.roomId, queueIds);
      const departed = new Set<string>();
      for (const id of queueIds) {
        const m = freshMembers.get(id);
        if (!m || m.paused) departed.add(id);
      }
      if (departed.size > 0) {
        if (moderatorOverrode && chosen.some((id) => departed.has(id))) chosen = out.chosen;
        chosen = chosen.filter((id) => !departed.has(id));
        candidates = candidates.filter((c) => !departed.has(c.agentId));
        admissions = admissions.filter((a) => !departed.has(a.agentId));
      }
    }

    (await recordRouting(this.db, msg.id, candidates, chosen, out.policyVersion, admissions));
    (await this.emit({
            type: 'routing.decided',
            roomId: msg.roomId,
            messageId: msg.id,
            candidates,
            chosen,
          }));

    // Run chosen agents; on pass/error/quota, fall through to next candidates.
    const queue = [...chosen, ...candidates.map((c) => c.agentId).filter((id) => !chosen.includes(id))];
    // Kuota sudah terbaca bersama routingInputs (satu query UNION);
    // agen kandidat diambil dari memberAgents yang sudah dimuat.
    const exhausted = quotaExhausted;
    let runs = 0;
    for (const agentId of queue) {
      if (r.stopRequested) break;
      if (runs >= MAX_SPEAKERS) break;
      const agent = memberAgents.get(agentId) ?? (await getAgent(this.db, agentId));
      if (!agent || agent.kind === 'human') continue;
      if (exhausted.get(agentId)) {
        (await updateAdmission(this.db, msg.id, agentId, 'skip', 'quota_exhausted'));
        continue;
      }
      const outcome = await this.runAgent(room, agent, msg, { members, memberAgents });
      if (outcome === 'replied') {
        runs++;
        r.consecutiveErrors = 0;
        r.consecutivePasses = 0;
        r.stretchRuns++;
        // In relay/sequential the reply itself re-enters routing; only
        // parallel/review keep running more speakers for this trigger.
        if (room.groupMode === 'relay' && room.mode !== 'moderator') break;
      } else if (outcome === 'pass') {
        (await updateAdmission(this.db, msg.id, agentId, 'pass', 'agent_pass'));
        r.stretchRuns++;
        r.consecutivePasses++;
        // Two passes in a row end the stretch: no further agent is called
        // for this or any later message in the same stretch.
        if (r.consecutivePasses >= PASS_BRAKE) {
          r.passEndedStretchId = msg.stretchId ?? msg.id;
          break;
        }
      } else if (outcome === 'server_busy') {
        // Server penuh: kandidat berikutnya menghadapi antrean yang
        // sama — berhenti untuk pemicu ini tanpa hukuman error.
        (await updateAdmission(this.db, msg.id, agentId, 'skip', 'server_busy'));
        break;
      } else if (outcome === 'stopped') {
        // B06: Stop pengguna mengakhiri rantai tanpa hukuman error/pass.
        (await updateAdmission(this.db, msg.id, agentId, 'skip', 'stopped'));
        break;
      } else if (outcome === 'error') {
        (await updateAdmission(this.db, msg.id, agentId, 'skip', 'brain_error'));
        r.consecutiveErrors++;
        r.stretchRuns++;
        if (r.consecutiveErrors >= CIRCUIT_BREAKER_ERRORS) {
          r.paused = true;
          (await this.postSystem(
                        msg.roomId,
                        `Circuit breaker: ${CIRCUIT_BREAKER_ERRORS} error beruntun — room dijeda. Kirim pesan untuk melanjutkan.`,
                        'error',
                      ));
          (await this.emit({ type: 'error', roomId: msg.roomId, message: 'circuit breaker aktif: room dijeda' }));
          break;
        }
      } else {
        // skipped (approval gate etc.)
        (await updateAdmission(this.db, msg.id, agentId, 'skip', outcome));
      }
    }
  }

  private async runAgent(
    room: Room,
    agent: Agent,
    trigger: Message,
    passed?: { members: RoomMember[]; memberAgents: Map<string, Agent> },
  ): Promise<'replied' | 'pass' | 'error' | string> {
    // Baris handoff hanya lahir untuk pesan kind 'handoff'
    // (writeHandoff); pemicu chat tidak perlu query handoff.
    const handoff = trigger.kind === 'handoff' ? (await getHandoffByMessage(this.db, trigger.id)) : null;
    const isHandoffTarget = handoff && handoff.toAgent === agent.id;
    if (isHandoffTarget && (handoff.status === 'stored' || handoff.status === 'delivered')) {
      (await setHandoffStatus(this.db, handoff.id, 'acknowledged'));
    }

    // CLI brains are risky: require a standing approval for agent+command.
    // Kebijakan kemampuan host didahulukan: brain cli non-owner gagal
    // tertutup di factory, jadi persetujuan workspace tidak pernah
    // diminta (dan tidak dapat mengesampingkan batas pemilik engine).
    if (agent.brainType === 'cli' && !(await brainConfigPolicyError(this.db, agent.userId, agent.brainType, agent.brainConfig ?? {}))) {
      const action = {
        type: 'cli.run',
        summary: `Izinkan ${agent.displayName} menjalankan CLI: ${String(agent.brainConfig.command ?? '')} ${(await (Array.isArray(agent.brainConfig.args) ? agent.brainConfig.args.map(String) : []).join(' '))}`,
        params: {
          agentId: agent.id,
          triggerMessageId: trigger.id,
          command: String(agent.brainConfig.command ?? ''),
          args: Array.isArray(agent.brainConfig.args) ? agent.brainConfig.args.map(String) : [],
        },
      };
      // B04: izin CLI per permintaan — persetujuan lama tidak dipakai
      // ulang sebagai persetujuan baru untuk pemicu berikutnya.
      const approval = (await requestApproval(this.db, {
              workspaceId: room.workspaceId,
              roomId: room.id,
              requestedBy: agent.id,
              action,
            }));
      (await this.emit({ type: 'approval.requested', roomId: room.id, approval }));
      (await this.postSystem(room.id, `${agent.displayName} menunggu approval untuk menjalankan CLI.`, 'approval_request', {
                approvalId: approval.id,
              }));
      return 'approval_pending';
    }

    // Batas konkurensi global: slot diambil sebelum kerja berat
    // (history/memory/reserve/brain). Antrean penuh/timeout → penolakan
    // jujur ke user, bukan tumpukan tanpa batas; run berjalan tidak
    // dibatalkan.
    let releaseRun: () => void;
    try {
      releaseRun = await this.runGate.acquire();
    } catch (err) {
      if (err instanceof SemaphoreBusyError) {
        (await this.postSystem(
          room.id,
          `${agent.displayName} tidak dijalankan: server sibuk, coba lagi sebentar lagi.`,
          'error',
          { agentId: agent.id },
        ));
        return 'server_busy';
      }
      throw err;
    }
    try {
      // Stop pengguna yang tiba saat menunggu antrean: batalkan
      // sebelum kerja berat dimulai.
      if ((await this.rt(room.id)).stopRequested) return 'stopped';
      return await this.runAgentBody(room, agent, trigger, passed, handoff);
    } finally {
      releaseRun();
    }
  }

  private async runAgentBody(
    room: Room,
    agent: Agent,
    trigger: Message,
    passed: { members: RoomMember[]; memberAgents: Map<string, Agent> } | undefined,
    handoff: Handoff | null,
  ): Promise<'replied' | 'pass' | 'error' | string> {
    const isHandoffTarget = handoff && handoff.toAgent === agent.id;
    const history = (await roomHistory(this.db, room.id, 30));
    // Scope-isolated memory: private rooms see only their own room
    // scope; approved Knowledge is shared with every room. Status
    // pribadi diturunkan dari anggota yang sudah dimuat routing
    // (satu-satunya anggota non-manusia), sama seperti isPrivateRoom.
    const isPrivate = passed
      ? passed.members.filter((m) => {
          const a = passed.memberAgents.get(m.agentId);
          return a !== undefined && a.kind !== 'human';
        }).length === 1
      : undefined;
    const memory = (await buildBrainMemory(this.db, {
          workspaceId: room.workspaceId,
          agentId: agent.id,
          roomId: room.id,
          q: messageText(trigger),
          limit: 5,
          isPrivate,
        }));

    const estIn = estimateTokens((await history.map((m) => messageText(m)).join('\n')));
    const reserveId = (await reserve(this.db, agent.id, room.id, trigger.taskId, estIn, 1024, agent.workspaceId));

    (await setAgentStatus(this.db, agent.id, 'busy'));
    (await this.emit({ type: 'agent.status', agentId: agent.id, status: 'busy' }));

    const provisionalId = uuidv7();
    const brain = (await createBrain(agent, { db: this.db, vault: this.vault, muse: this.muse, geminiCli: this.geminiCli, geminiAccounts: this.geminiAccounts, astac: this.astac }));
    const controller = new AbortController();
    const rtRoom = (await this.rt(room.id));
    rtRoom.activeController = controller;
    rtRoom.activeAgentId = agent.id;
    let text = '';
    let usage: TokenUsage | undefined;
    const traces: string[] = [];
    // Media hasil generate brain (mis. gambar Muse): disimpan sebagai
    // lampiran pesan balasan saat run selesai 'replied'.
    const brainMedia: { name: string; mimeType: string; dataBase64: string }[] = [];
    let outcome: 'replied' | 'pass' | 'error' = 'error';
    let errorMessage = '';
    let stopped = false;
    // B06: satu event terminal per run, setelah hasil final tersimpan.
    const emitDone = async (doneOutcome: 'completed' | 'passed' | 'stopped' | 'failed', finalMessageId?: string) => {
      (await this.emit({ type: 'message.done', roomId: room.id, agentId: agent.id, messageId: provisionalId, outcome: doneOutcome, finalMessageId }));
    };

    try {
      // Anggota dari routing diteruskan agar tidak dimuat ulang;
      // fallback query hanya bila pemanggil tidak meneruskannya.
      const loaded = passed ?? (await listMembersWithAgents(this.db, room.id));
      const members = loaded.members
        .map((mm) => loaded.memberAgents.get(mm.agentId))
        .filter((a): a is Agent => !!a)
        .map((a) => ({ handle: a.handle, displayName: a.displayName, kind: a.kind, id: a.id }));
      const attachments = this.attachmentsRoot
        ? await resolveAttachmentsForBrain(this.db, this.attachmentsRoot, history)
        : [];
      const stream = (await brain.run({
              agent,
              room,
              members,
              trigger,
              history,
              attachments,
              memory,
              tools: this.tools.specsFor(agent),
              callTool: async (name, args) => {
                const r = await this.tools.execute(agent, room, name, args);
                // Berkas keluaran tool (file.write / code.run) menjadi
                // lampiran pesan balasan; data berkas tidak diteruskan
                // ke model (hanya metadata di result).
                if (r.files && r.files.length > 0) {
                  brainMedia.push(...r.files);
                  return { ...r, files: undefined };
                }
                return r;
              },
              signal: controller.signal,
            }));
      for await (const ev of stream) {
        if (rtRoom.stopRequested) {
          stopped = true;
          controller.abort();
          break;
        }
        if (ev.type === 'brain.delta') {
          text += ev.text;
          (await this.emit({
                        type: 'message.delta',
                        roomId: room.id,
                        messageId: provisionalId,
                        agentId: agent.id,
                        delta: ev.text,
                      }));
        } else if (ev.type === 'brain.tool_trace') {
          traces.push(ev.text);
        } else if (ev.type === 'brain.media') {
          brainMedia.push({ name: ev.name, mimeType: ev.mimeType, dataBase64: ev.dataBase64 });
        } else if (ev.type === 'brain.tool_call') {
          traces.push(`tool: ${ev.name}(${JSON.stringify(ev.args).slice(0, 200)})`);
        } else if (ev.type === 'brain.pass') {
          outcome = 'pass';
          if (ev.usage) usage = ev.usage;
        } else if (ev.type === 'brain.done') {
          usage = ev.usage;
          // A literal [PASS] reply is a pass, not a chat message: it must
          // not re-enter routing as a new trigger (that built the chains).
          // Balasan media-saja tetap balasan, bukan pass.
          const trimmed = text.trim();
          outcome = (trimmed && trimmed !== '[PASS]') || brainMedia.length > 0 ? 'replied' : 'pass';
        } else if (ev.type === 'brain.error') {
          outcome = 'error';
          errorMessage = ev.message;
        }
      }
    } catch (err) {
      outcome = 'error';
      errorMessage = String(err);
    }

    rtRoom.activeController = null;
    rtRoom.activeAgentId = null;
    (await setAgentStatus(this.db, agent.id, 'online'));
    (await this.emit({ type: 'agent.status', agentId: agent.id, status: 'online' }));

    if (outcome === 'error') {
      (await release(this.db, reserveId, agent.id, room.id, agent.workspaceId));
      // A run canceled for agent deletion ends quietly — the deletion
      // flow posts its own system notes.
      if (stopped || rtRoom.stopRequested) {
        // B06: Stop oleh pengguna bukan error — tidak menambah penghitung
        // error dan tidak memasang pesan sistem kegagalan.
        (await emitDone('stopped'));
        return 'stopped';
      }
      if (!this.canceledAgents.has(agent.id)) {
        (await this.postSystem(room.id, `${agent.displayName} gagal: ${errorMessage}`, 'error', { agentId: agent.id }));
      }
      if (isHandoffTarget) {
        (await failHandoff(this.db, handoff.id));
        (await this.announceHandoff(handoff.id, room.id));
      }
      (await emitDone('failed'));
      // Push: run terjadwal yang gagal memberi tahu pemilik jadwal.
      if (this.push) {
        void this.scheduleOfTrigger(trigger).then(async (sched) => {
          if (sched) {
            await this.push!.notifyScheduledRun({
              userId: sched.userId,
              scheduleId: sched.id,
              scheduleName: sched.name,
              agentName: agent.displayName,
              roomId: room.id,
              status: 'failed',
              detail: errorMessage,
              eventId: `${trigger.id}:${agent.id}:failed`,
            });
          }
        }).catch(() => {});
      }
      return 'error';
    }
    // Token accounting: measured provider counts replace the chars/4
    // estimate for the same run; estimates stay labeled in their own
    // columns. Every attributable execution — Muse included — is
    // recorded per agent here (B11); the Muse manager additionally
    // keeps account-level attempts in muse_usage_daily, which is never
    // copied into agent stats.
    const split = splitUsage(usage, estIn, estimateTokens(text));
    const recordUsage = async () => {
      (await recordAgentUsage(this.db, agent.id, split));
    };

    if (outcome === 'pass') {
      if (usage) {
        // The provider still burned tokens for this run: settle + record.
        (await settle(this.db, reserveId, agent.id, room.id, trigger.taskId, split.tokensIn + split.estTokensIn, split.tokensOut + split.estTokensOut, agent.workspaceId));
        (await recordUsage());
      } else {
        (await release(this.db, reserveId, agent.id, room.id, agent.workspaceId));
      }
      // Audit record, rendered compactly by clients; audience [] keeps it
      // out of routing so a pass never triggers the next agent by itself.
      const passMsg = (await insertMessage(this.db, {
              roomId: room.id,
              senderId: agent.id,
              kind: 'chat',
              parts: [{ type: 'text', text: '[PASS]' }],
              replyTo: trigger.id,
              taskId: trigger.taskId,
              hop: trigger.hop + 1,
              stretchId: trigger.stretchId ?? trigger.id,
              audience: [],
              causationId: trigger.id,
              meta: { pass: true },
            }));
      (await this.emit({ type: 'message.created', roomId: room.id, message: passMsg }));
      if (isHandoffTarget && handoff.intent === 'tell') {
        (await completeHandoff(this.db, handoff.id, trigger.id));
        (await this.announceHandoff(handoff.id, room.id));
      }
      (await emitDone('passed', passMsg.id));
      // Push: jadwal yang agent-nya pass tetap selesai — pemilik diberi
      // tahu agent selesai tanpa balasan (bukan kegagalan).
      if (this.push) {
        void this.scheduleOfTrigger(trigger).then(async (sched) => {
          if (sched) {
            await this.push!.notifyScheduledRun({
              userId: sched.userId,
              scheduleId: sched.id,
              scheduleName: sched.name,
              agentName: agent.displayName,
              roomId: room.id,
              status: 'completed',
              detail: 'agent selesai tanpa balasan',
              eventId: passMsg.id,
            });
          }
        }).catch(() => {});
      }
      return 'pass';
    }

    (await settle(
            this.db,
            reserveId,
            agent.id,
            room.id,
            trigger.taskId,
            split.tokensIn + split.estTokensIn,
            split.tokensOut + split.estTokensOut,
            agent.workspaceId,
          ));
    (await recordUsage());

    // Simpan media brain sebagai lampiran pesan balasan. Gagal simpan
    // (root lampiran tidak ada / berkas >25MB) dilaporkan jujur dalam
    // teks, bukan diam-diam hilang.
    const replyParts: Part[] = [];
    let replyText = text.trim();
    if (brainMedia.length > 0) {
      if (this.attachmentsRoot) {
        for (const m of brainMedia) {
          try {
            const data = Buffer.from(m.dataBase64, 'base64');
            if (data.length > MAX_ATTACHMENT_BYTES) throw new Error('berkas melebihi 25MB');
            const att = await saveAttachment(this.db, this.attachmentsRoot, {
              workspaceId: agent.workspaceId,
              roomId: room.id,
              uploaderId: agent.id,
              name: m.name,
              mimeType: m.mimeType,
              data,
              source: 'generated',
            });
            replyParts.push(filePart(att));
          } catch (err) {
            replyText += `${replyText ? '\n\n' : ''}Catatan: media dari brain (${m.name}) gagal disimpan sebagai lampiran: ${String(err instanceof Error ? err.message : err).slice(0, 160)}`;
          }
        }
      } else {
        replyText += `${replyText ? '\n\n' : ''}Catatan: brain menghasilkan ${brainMedia.length} media tetapi engine ini tidak memiliki penyimpanan lampiran.`;
      }
    }
    if (replyText) replyParts.unshift({ type: 'text', text: replyText });

    const reply = (await insertMessage(this.db, {
          roomId: room.id,
          senderId: agent.id,
          kind: 'chat',
          parts: replyParts,
          replyTo: trigger.id,
          taskId: trigger.taskId,
          hop: trigger.hop + 1,
          stretchId: trigger.stretchId ?? trigger.id,
          causationId: trigger.id,
          meta: isHandoffTarget ? { handoffId: handoff.id } : {},
        }));
    (await this.emit({ type: 'message.created', roomId: room.id, message: reply }));

    if (traces.length > 0) {
      const traceMsg = (await insertMessage(this.db, {
              roomId: room.id,
              senderId: agent.id,
              kind: 'tool_trace',
              parts: [{ type: 'text', text: (await traces.join('\n')) }],
              replyTo: reply.id,
              hop: reply.hop,
              stretchId: reply.stretchId,
              audience: [],
              causationId: reply.id,
            }));
      (await this.emit({ type: 'message.created', roomId: room.id, message: traceMsg }));
    }

    if (isHandoffTarget) {
      const first = (await completeHandoff(this.db, handoff.id, reply.id));
      if (first) (await this.announceHandoff(handoff.id, room.id));
      if (first && handoff.intent !== 'tell') {
        // Roll-up exactly once: directed result back to the requester.
        const rollup = (await insertMessage(this.db, {
                  roomId: room.id,
                  senderId: agent.id,
                  kind: 'handoff',
                  parts: [
                    { type: 'text', text: `Hasil handoff: ${text.trim().slice(0, 300)}` },
                    { type: 'data', data: { rollupOf: handoff.id, resultMessageId: reply.id } },
                  ],
                  replyTo: reply.id,
                  taskId: handoff.taskId,
                  hop: reply.hop + 1,
                  stretchId: reply.stretchId,
                  audience: [handoff.fromAgent],
                  causationId: reply.id,
                  meta: { rollup: true, handoffId: handoff.id },
                }));
        (await this.emit({ type: 'message.created', roomId: room.id, message: rollup }));
        (await this.maybeProcess(rollup));
      }
    }

    (await emitDone('completed', reply.id));
    // Push: balasan agent selesai → anggota workspace yang tidak sedang
    // membuka ruang ini. Run dari jadwal memakai jenis scheduled_run
    // ke pemilik jadwal (bukan dobel dengan agent_reply).
    if (this.push) {
      void this.scheduleOfTrigger(trigger).then(async (sched) => {
        if (sched) {
          await this.push!.notifyScheduledRun({
            userId: sched.userId,
            scheduleId: sched.id,
            scheduleName: sched.name,
            agentName: agent.displayName,
            roomId: room.id,
            status: 'completed',
            detail: replyText,
            eventId: reply.id,
          });
        } else {
          await this.push!.notifyAgentReply({
            roomId: room.id,
            workspaceId: room.workspaceId,
            agentName: agent.displayName,
            text: replyText,
            messageId: reply.id,
          });
        }
      }).catch(() => {});
    }
    (await this.maybeProcess(reply, passed ? { members: passed.members, memberAgents: passed.memberAgents, replyToSenderId: trigger.senderId } : undefined));
    return 'replied';
  }

  // ---------- handoffs ----------

  async createHandoff(input: {
    roomId: string;
    fromAgent: string;
    toAgent: string;
    intent: Handoff['intent'];
    taskId?: string | null;
    text: string;
    sourceMessageId?: string | null;
  }): Promise<{ handoff?: Handoff; approval?: Approval }> {
    const room = (await this.room(input.roomId));
    const target = (await getAgent(this.db, input.toAgent));
    if (!room || !target || target.workspaceId !== room.workspaceId) {
      throw new DomainError('agent tujuan tidak ditemukan', 404);
    }
    if (input.sourceMessageId) {
      const source = (await getMessage(this.db, input.sourceMessageId));
      if (!source || source.roomId !== input.roomId) {
        throw new DomainError('pesan sumber tidak ditemukan di ruang ini', 404);
      }
    }
    if (input.taskId && (await countHandoffsForTask(this.db, input.taskId)) >= MAX_HANDOFFS_PER_TASK) {
      const approval = (await requestApproval(this.db, {
              workspaceId: room.workspaceId,
              roomId: input.roomId,
              requestedBy: input.fromAgent,
              action: {
                type: 'handoff.create',
                summary: `Handoff tambahan untuk tugas (batas ${MAX_HANDOFFS_PER_TASK} tercapai)`,
                params: { ...input },
              },
            }));
      (await this.emit({ type: 'approval.requested', roomId: input.roomId, approval }));
      return { approval };
    }
    const handoff = (await tx(this.db, async () => (await this.writeHandoff(room.workspaceId, input))));
    (await this.emit({ type: 'message.created', roomId: input.roomId, message: handoff.message }));
    (await this.announceHandoff(handoff.handoff.id, input.roomId));
    // F02: intent queue menunggu rantai ruang selesai; ask/tell langsung.
    const r = (await this.rt(input.roomId));
    if (input.intent === 'queue' && (r.processing || r.activeAgentId)) {
      r.queuedHandoffs.push(handoff.message);
    } else {
      if (input.intent === 'queue') {
        (await setHandoffStatus(this.db, handoff.handoff.id, 'delivered'));
        (await this.announceHandoff(handoff.handoff.id, input.roomId));
      }
      (await this.maybeProcess(handoff.message));
    }
    return { handoff: (await getHandoff(this.db, handoff.handoff.id)) ?? handoff.handoff };
  }

  /**
   * Tulis pesan + baris handoff dalam transaksi pemanggil (atau transaksi
   * sendiri bila dipanggil dari jalur permintaan baru). Pemeriksaan batas
   * jumlah TIDAK dilakukan di sini — itu milik jalur permintaan (B03).
   */
  private async writeHandoff(
    workspaceId: string,
    input: { roomId: string; fromAgent: string; toAgent: string; intent: Handoff['intent']; taskId?: string | null; text: string; sourceMessageId?: string | null },
  ): Promise<{ handoff: Handoff; message: Message }> {
    const msg = (await insertMessageTx(this.db, {
          roomId: input.roomId,
          senderId: input.fromAgent,
          kind: 'handoff',
          parts: [
            { type: 'text', text: input.text },
            { type: 'data', data: { intent: input.intent, toAgent: input.toAgent, sourceMessageId: input.sourceMessageId ?? null } },
          ],
          replyTo: input.sourceMessageId ?? null,
          taskId: input.taskId ?? null,
          audience: [input.toAgent],
        }));
    const handoff = (await createHandoffRow(this.db, {
          workspaceId,
          fromAgent: input.fromAgent,
          toAgent: input.toAgent,
          intent: input.intent,
          taskId: input.taskId ?? null,
          messageId: msg.id,
          sourceMessageId: input.sourceMessageId ?? null,
        }));
    if (input.intent === 'tell') (await setHandoffStatus(this.db, handoff.id, 'delivered'));
    return { handoff: { ...handoff, status: input.intent === 'tell' ? 'delivered' : 'stored' }, message: msg };
  }

  // ---------- approvals execution ----------

  /**
   * B03: laksanakan persetujuan handoff tambahan tepat satu kali.
   * Keputusan, pesan, baris handoff, dan penanda eksekusi ditulis dalam
   * satu transaksi; jalur ini tidak memeriksa ulang batas jumlah (itu
   * milik permintaan baru) dan tidak menerima pembebasan batas dari luar.
   */
  private async executeHandoffApproval(approval: Approval): Promise<void> {
    const params = approval.action.params;
    const roomId = String(params.roomId ?? '');
    const fromAgent = String(params.fromAgent ?? '');
    const toAgent = String(params.toAgent ?? '');
    const taskId = typeof params.taskId === 'string' ? params.taskId : null;
    const room = (await this.room(roomId));
    const target = (await getAgent(this.db, toAgent));
    const sender = (await getAgent(this.db, fromAgent));
    const task = taskId ? (await getTask(this.db, taskId)) : null;
    const valid =
      room !== null &&
      room.workspaceId === approval.workspaceId &&
      approval.roomId === roomId &&
      target !== null &&
      target.workspaceId === approval.workspaceId &&
      sender !== null &&
      sender.workspaceId === approval.workspaceId &&
      (taskId === null || (task !== null && task.workspaceId === approval.workspaceId && task.roomId === roomId));
    if (!valid) {
      // Jangan tandai tereksekusi; beri alasan yang bisa dibaca pengguna.
      if (room && room.workspaceId === approval.workspaceId) {
        (await this.postSystem(roomId, 'Handoff tambahan tidak dijalankan: tujuan atau tugas sudah tidak valid.', 'approval_request', {
                    approvalId: approval.id,
                  }));
      }
      return;
    }
    const written = (await tx(this.db, async () => {
          if (!(await markExecuted(this.db, approval.id))) return null;
          return (await this.writeHandoff(approval.workspaceId, {
                      roomId,
                      fromAgent,
                      toAgent,
                      intent: (params.intent as Handoff['intent']) ?? 'ask',
                      taskId,
                      text: String(params.text ?? ''),
                    }));
        }));
    if (!written) return;
    (await this.emit({ type: 'message.created', roomId, message: written.message }));
    (await this.maybeProcess(written.message));
  }

  /** B04: satu event keputusan untuk approve maupun reject, setelah tersimpan. */
  async announceApprovalDecided(approval: Approval): Promise<void> {
    (await this.emit({ type: 'approval.decided', roomId: approval.roomId, approval }));
  }

  /**
   * F01/B09: satu-satunya jalur transisi tugas — dipakai REST dan tool
   * agen agar event task.updated dan pesan task_update selalu sama.
   */
  async transitionTask(
    taskId: string,
    action: 'start' | 'submit' | 'verify' | 'cancel',
    actorId: string,
    opts: { decision?: 'approve' | 'reject'; note?: string } = {},
  ): Promise<Task> {
    let task: Task;
    let text: string;
    if (action === 'start') {
      task = (await startTask(this.db, taskId, actorId));
      text = `Tugas dimulai: ${task.title}`;
    } else if (action === 'submit') {
      task = (await submitTask(this.db, taskId, actorId));
      text = `Tugas diajukan untuk verifikasi: ${task.title}`;
    } else if (action === 'verify') {
      task = (await verifyTask(this.db, taskId, actorId, opts.decision ?? 'approve', opts.note));
      text =
        opts.decision === 'reject'
          ? `Verifikasi ditolak, tugas kembali dikerjakan: ${task.title}${opts.note ? ` — ${opts.note}` : ''}`
          : `Tugas terverifikasi selesai: ${task.title}`;
    } else {
      task = (await cancelTask(this.db, taskId));
      text = `Tugas dibatalkan: ${task.title}`;
    }
    (await this.announceTask(task, text, actorId));
    if (action === 'submit') (await this.requestVerification(task));
    return task;
  }

  /** Event + pesan task_update untuk satu perubahan tugas. */
  async announceTask(task: Task, text: string, actorId: string): Promise<void> {
    (await this.emit({ type: 'task.updated', roomId: task.roomId, task }));
    const note = (await insertMessage(this.db, {
          roomId: task.roomId,
          senderId: actorId,
          kind: 'task_update',
          parts: [
            { type: 'text', text },
            { type: 'data', data: { taskId: task.id, status: task.status } },
          ],
          taskId: task.id,
          audience: [],
        }));
    (await this.emit({ type: 'message.created', roomId: task.roomId, message: note }));
  }

  /**
   * F01: minta verifier agen memeriksa bukti. Pesan ditujukan hanya ke
   * verifier agar routing memanggilnya; verifier menjawab lewat tool
   * task.verify (atau manusia lewat UI).
   */
  private async requestVerification(task: Task): Promise<void> {
    if (!task.verifierAgent) return;
    const verifier = (await getAgent(this.db, task.verifierAgent));
    if (!verifier || verifier.kind === 'human') return;
    const evidence = (await listEvidence(this.db, task.id));
    const criteria = task.contract.acceptanceCriteria.length
      ? (await task.contract.acceptanceCriteria.map((c) => `- ${c}`).join('\n'))
      : '- (tidak ada kriteria tertulis; nilai bukti terhadap judul tugas)';
    const evidenceText = evidence.length
      ? (await evidence.map((e) => `- [${e.kind}] ${e.payload.slice(0, 300)}`).join('\n'))
      : '- (belum ada bukti)';
    const msg = (await insertMessage(this.db, {
          roomId: task.roomId,
          senderId: 'system',
          kind: 'task_update',
          parts: [
            {
              type: 'text',
              text:
                `Permintaan verifikasi tugas "${task.title}" (ID ${task.id}).\n` +
                `Kriteria penerimaan:\n${criteria}\nBukti pengerjaan:\n${evidenceText}\n` +
                `Periksa bukti terhadap kriteria, lalu putuskan dengan tool task.verify (decision "approve" bila terpenuhi, "reject" bila belum, sertakan note singkat). Jangan hanya membalas chat.`,
            },
            { type: 'data', data: { taskId: task.id, status: task.status, verificationRequest: true } },
          ],
          taskId: task.id,
          audience: [task.verifierAgent],
        }));
    (await this.emit({ type: 'message.created', roomId: task.roomId, message: msg }));
    (await this.maybeProcess(msg));
  }

  /** Execute an approved action exactly once. Called after decide=approve. */
  async executeApproval(approval: Approval): Promise<void> {
    const { type, params } = approval.action;
    if (type === 'handoff.create') {
      (await this.executeHandoffApproval(approval));
      return;
    }
    if (!(await markExecuted(this.db, approval.id))) return;
    if (type === 'memory.write') {
      // Defense in depth: an approved write originating in a private
      // room stays in that room's scope, never global.
      const scope =
        approval.roomId && (await isPrivateRoom(this.db, approval.roomId))
          ? `/room/${approval.roomId}`
          : String(params.scope ?? '/global');
      const item = (await writeContextItem(this.db, {
              workspaceId: approval.workspaceId,
              scope,
              kind: (params.kind as never) ?? 'observation',
              text: String(params.text ?? ''),
              importance: typeof params.importance === 'number' ? params.importance : 5,
              keywords: Array.isArray(params.keywords) ? params.keywords.map(String) : [],
              supersedesId: typeof params.supersedesId === 'string' ? params.supersedesId : null,
              evidenceRank: 'agent',
            }));
      (await this.emit({ type: 'memory.written', item }));
      if (approval.roomId) {
        (await this.postSystem(approval.roomId, `Memori global ditulis (approval ${approval.id.slice(0, 8)}).`, 'memory_note', {
                    memoryId: item.id,
                  }));
      }
    } else if (type === 'continue-stretch') {
      const roomId = String(params.roomId);
      const r = (await this.rt(roomId));
      r.stretchRuns = 0;
      r.paused = false;
      const msg = (await getMessage(this.db, String(params.messageId)));
      if (msg) (await this.enqueue(roomId, async () => (await this.processMessage(msg))));
    } else if (type === 'cli.run') {
      // Standing approval granted: re-queue the trigger message so the agent
      // run that was skipped now executes.
      const roomId = approval.roomId;
      const triggerId = typeof params.triggerMessageId === 'string' ? params.triggerMessageId : null;
      if (roomId && triggerId) {
        const msg = (await getMessage(this.db, triggerId));
        if (msg) (await this.enqueue(roomId, async () => (await this.processMessage(msg))));
      }
    }
  }
}

export { USER_AGENT_ID };
