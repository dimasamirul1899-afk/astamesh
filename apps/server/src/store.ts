// Store: CRUD over SQLite. All writes that must be atomic use tx().
import {
  nowIso,
  uuidv7,
  type Agent,
  type AgentCard,
  type BrainType,
  type Message,
  type MessageKind,
  type Part,
  type Room,
  type RoomMember,
} from '@astamesh/core';
import {
  bootstrapOwnerId,
  defaultWorkspaceId,
  rowToAgent,
  rowToMember,
  rowToMessage,
  rowToRoom,
  tx,
  type Db,
} from './db.js';

export const USER_AGENT_ID = 'user';

/** The bootstrap owner's human agent in the ASTA workspace (created by migration). */
export function ensureUserAgent(db: Db): Agent {
  const existing = getAgent(db, USER_AGENT_ID);
  if (existing) return existing;
  return createAgent(db, {
    id: USER_AGENT_ID,
    workspaceId: defaultWorkspaceId(db),
    userId: bootstrapOwnerId(db),
    handle: 'owner',
    displayName: 'Owner',
    avatarHue: 210,
    kind: 'human',
    brainType: 'mock',
    brainConfig: {},
    permissionLevel: 5,
  });
}

export interface CreateAgentInput {
  id?: string;
  workspaceId?: string;
  userId?: string | null;
  handle: string;
  displayName: string;
  avatarHue?: number;
  kind?: Agent['kind'];
  brainType: BrainType;
  brainConfig?: Record<string, unknown>;
  /** System-provisioned origin marker (e.g. 'astac-free'); user routes never set this. */
  source?: string | null;
  card?: Partial<AgentCard>;
  permissionLevel?: number;
}

export function buildCard(input: CreateAgentInput): AgentCard {
  return {
    name: input.displayName,
    handle: input.handle,
    version: '1.0.0',
    brainType: input.brainType,
    skills: [],
    tags: [],
    capabilities: { streaming: true, tools: true, handoff: true, memory: true },
    security: { schemes: ['bearer'] },
    ...input.card,
  };
}

export function createAgent(db: Db, input: CreateAgentInput): Agent {
  const id = input.id ?? uuidv7();
  const card = buildCard(input);
  db.prepare(
    `INSERT INTO agents (id, workspace_id, user_id, handle, display_name, avatar_hue, kind, brain_type, brain_config, source, card, status, permission_level, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'online', ?, ?)`,
  ).run(
    id,
    input.workspaceId ?? defaultWorkspaceId(db),
    input.userId ?? null,
    input.handle,
    input.displayName,
    input.avatarHue ?? Math.floor(Math.random() * 360),
    input.kind ?? 'api',
    input.brainType,
    JSON.stringify(input.brainConfig ?? {}),
    input.source ?? null,
    JSON.stringify(card),
    input.permissionLevel ?? 3,
    nowIso(),
  );
  return getAgent(db, id)!;
}

export function getAgent(db: Db, id: string): Agent | null {
  const row = db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? rowToAgent(row) : null;
}

/** Agent lookup scoped to a workspace; cross-workspace ids resolve to null. */
export function getAgentInWorkspace(db: Db, workspaceId: string, id: string): Agent | null {
  const row = db.prepare('SELECT * FROM agents WHERE id = ? AND workspace_id = ?').get(id, workspaceId) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToAgent(row) : null;
}

export function getAgentByHandle(db: Db, workspaceId: string, handle: string): Agent | null {
  const row = db.prepare('SELECT * FROM agents WHERE workspace_id = ? AND handle = ?').get(workspaceId, handle) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToAgent(row) : null;
}

export function listAgents(db: Db, workspaceId: string): Agent[] {
  return (
    db.prepare('SELECT * FROM agents WHERE workspace_id = ? ORDER BY created_at').all(workspaceId) as Record<
      string,
      unknown
    >[]
  ).map(rowToAgent);
}

export function updateAgent(
  db: Db,
  id: string,
  patch: Partial<{
    displayName: string;
    handle: string;
    avatarHue: number;
    brainType: BrainType;
    brainConfig: Record<string, unknown>;
    card: AgentCard;
    status: Agent['status'];
    permissionLevel: number;
    userId: string | null;
  }>,
): Agent | null {
  const current = getAgent(db, id);
  if (!current) return null;
  const next: Agent = {
    ...current,
    displayName: patch.displayName ?? current.displayName,
    handle: patch.handle ?? current.handle,
    avatarHue: patch.avatarHue ?? current.avatarHue,
    brainType: patch.brainType ?? current.brainType,
    brainConfig: patch.brainConfig ?? current.brainConfig,
    card: patch.card ?? current.card,
    status: patch.status ?? current.status,
    permissionLevel: patch.permissionLevel ?? current.permissionLevel,
    userId: patch.userId !== undefined ? patch.userId : current.userId,
  };
  db.prepare(
    `UPDATE agents SET display_name = ?, handle = ?, avatar_hue = ?, brain_type = ?, brain_config = ?, card = ?, status = ?, permission_level = ?, user_id = ? WHERE id = ?`,
  ).run(
    next.displayName,
    next.handle,
    next.avatarHue,
    next.brainType,
    JSON.stringify(next.brainConfig),
    JSON.stringify(next.card),
    next.status,
    next.permissionLevel,
    next.userId,
    id,
  );
  return next;
}

export function renameRoom(db: Db, id: string, name: string): void {
  db.prepare('UPDATE rooms SET name = ? WHERE id = ?').run(name, id);
}

export function setAgentStatus(db: Db, id: string, status: Agent['status']): void {
  db.prepare('UPDATE agents SET status = ? WHERE id = ?').run(status, id);
}

export interface AgentDeletionResult {
  privateRoomIds: string[];
  /** Active tasks canceled by the deletion (notes are posted by the caller). */
  canceledTasks: { id: string; title: string; roomId: string }[];
  canceledApprovals: number;
}

/**
 * Delete an agent and everything that belongs to it alone:
 * - the agent row, its room memberships, API tokens, and vault secrets
 *   (brain API key included);
 * - its explicitly marked private rooms (private_agent_id = this agent,
 *   still sole non-human member) with their messages and room-scoped
 *   memory; unmarked rooms are never cascade-deleted (B01);
 * - agent-scoped memory (`/agent/<id>`);
 * - active tasks it owns/verifies → canceled; pending approvals it
 *   requested (or that sit in its private rooms) → rejected; open
 *   handoffs to/from it → failed.
 * Shared-room messages, workspace/room memory, completed tasks, and the
 * brain accounts (Muse/Gemini CLI) it used are left untouched.
 */
export interface AgentDeletionPreview {
  /** Ruang bertanda pribadi milik agen ini yang benar-benar akan terhapus. */
  privateRooms: { id: string; name: string }[];
  /** Ruang tak bertanda tempat agen ini satu-satunya agen — tetap dipertahankan. */
  keptSoleRooms: { id: string; name: string }[];
}

/**
 * B01: ruang hanya boleh ikut terhapus bila bertanda private_agent_id =
 * agen ini DAN agen ini masih satu-satunya anggota non-manusia saat
 * transaksi berjalan. Ruang lama (penanda NULL) tidak pernah terhapus
 * otomatis — ruang tim yang menyusut jadi satu agen tetap aman.
 */
export function agentDeletionPreview(db: Db, agent: Agent): AgentDeletionPreview {
  const sole = (marked: boolean) =>
    db
      .prepare(
        `SELECT r.id AS id, r.name AS name FROM rooms r
         JOIN room_members m ON m.room_id = r.id AND m.agent_id = ?
         WHERE r.workspace_id = ?
           AND r.private_agent_id ${marked ? '= ?' : 'IS NULL'}
           AND (SELECT COUNT(*) FROM room_members m2 JOIN agents a2 ON a2.id = m2.agent_id
                WHERE m2.room_id = r.id AND a2.kind <> 'human') = 1`,
      )
      .all(...(marked ? [agent.id, agent.workspaceId, agent.id] : [agent.id, agent.workspaceId])) as {
      id: string;
      name: string;
    }[];
  return { privateRooms: sole(true), keptSoleRooms: sole(false) };
}

export function deleteAgentCascade(db: Db, agent: Agent): AgentDeletionResult {
  return tx(db, () => {
    const ws = agent.workspaceId;
    const now = nowIso();
    const privateRoomIds = agentDeletionPreview(db, agent).privateRooms.map((r) => r.id);

    const deleteMemoryScope = (scope: string) => {
      db.prepare(
        'DELETE FROM context_fts WHERE id IN (SELECT id FROM context_items WHERE workspace_id = ? AND scope = ?)',
      ).run(ws, scope);
      db.prepare('DELETE FROM context_items WHERE workspace_id = ? AND scope = ?').run(ws, scope);
    };

    const canceledTasks = db
      .prepare(
        `SELECT id, title, room_id AS roomId FROM tasks
         WHERE workspace_id = ? AND (owner_agent = ? OR verifier_agent = ?)
           AND status IN ('submitted', 'working', 'input_required')`,
      )
      .all(ws, agent.id, agent.id) as { id: string; title: string; roomId: string }[];
    for (const t of canceledTasks) {
      db.prepare("UPDATE tasks SET status = 'canceled', updated_at = ? WHERE id = ?").run(now, t.id);
    }

    const roomClause = privateRoomIds.length > 0 ? ` OR room_id IN (${privateRoomIds.map(() => '?').join(',')})` : '';
    const approvals = db
      .prepare(
        `UPDATE approvals SET status = 'rejected', decided_by = 'system'
         WHERE workspace_id = ? AND status = 'pending' AND (requested_by = ?${roomClause})`,
      )
      .run(ws, agent.id, ...privateRoomIds);

    db.prepare(
      "UPDATE handoffs SET status = 'failed', completed_at = ? WHERE (from_agent = ? OR to_agent = ?) AND status IN ('stored', 'delivered', 'acknowledged')",
    ).run(now, agent.id, agent.id);

    for (const roomId of privateRoomIds) {
      deleteMemoryScope(`/room/${roomId}`);
      // Rows that reference the room/messages by foreign key must go first:
      // the private room's tasks (already canceled above when active) and
      // per-message routing/admission records are part of the room being
      // deleted, so they are removed with it.
      db.prepare('DELETE FROM task_evidence WHERE task_id IN (SELECT id FROM tasks WHERE room_id = ?)').run(roomId);
      db.prepare('DELETE FROM tasks WHERE room_id = ?').run(roomId);
      db.prepare('DELETE FROM routing_decisions WHERE message_id IN (SELECT id FROM messages WHERE room_id = ?)').run(roomId);
      db.prepare('DELETE FROM admissions WHERE message_id IN (SELECT id FROM messages WHERE room_id = ?)').run(roomId);
      db.prepare('DELETE FROM handoffs WHERE message_id IN (SELECT id FROM messages WHERE room_id = ?)').run(roomId);
      db.prepare('DELETE FROM messages WHERE room_id = ?').run(roomId);
      db.prepare('DELETE FROM room_members WHERE room_id = ?').run(roomId);
      db.prepare('DELETE FROM rooms WHERE id = ?').run(roomId);
    }
    deleteMemoryScope(`/agent/${agent.id}`);

    db.prepare('DELETE FROM secrets WHERE agent_id = ?').run(agent.id);
    db.prepare('DELETE FROM api_tokens WHERE agent_id = ?').run(agent.id);
    db.prepare('DELETE FROM room_members WHERE agent_id = ?').run(agent.id);
    db.prepare('DELETE FROM agents WHERE id = ?').run(agent.id);
    return { privateRoomIds, canceledTasks, canceledApprovals: Number(approvals.changes) };
  });
}

// ---------- rooms ----------

export function createRoom(
  db: Db,
  input: {
    workspaceId?: string;
    name: string;
    topic?: string;
    mode?: Room['mode'];
    groupMode?: Room['groupMode'];
    hopLimit?: number;
    createdBy: string;
    /** Penanda ruang pribadi eksplisit (B01); pemanggil memvalidasi agen. */
    privateAgentId?: string | null;
  },
): Room {
  const id = uuidv7();
  db.prepare(
    'INSERT INTO rooms (id, workspace_id, name, topic, mode, group_mode, hop_limit, created_by, created_at, private_agent_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    id,
    input.workspaceId ?? defaultWorkspaceId(db),
    input.name,
    input.topic ?? '',
    input.mode ?? 'open',
    input.groupMode ?? 'relay',
    input.hopLimit ?? 3,
    input.createdBy,
    nowIso(),
    input.privateAgentId ?? null,
  );
  return getRoom(db, id)!;
}

export function updateRoomHopLimit(db: Db, id: string, hopLimit: number): Room | null {
  db.prepare('UPDATE rooms SET hop_limit = ? WHERE id = ?').run(hopLimit, id);
  return getRoom(db, id);
}

export function getRoom(db: Db, id: string): Room | null {
  const row = db.prepare('SELECT * FROM rooms WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? rowToRoom(row) : null;
}

/** Room lookup scoped to a workspace; cross-workspace ids resolve to null. */
export function getRoomInWorkspace(db: Db, workspaceId: string, id: string): Room | null {
  const row = db.prepare('SELECT * FROM rooms WHERE id = ? AND workspace_id = ?').get(id, workspaceId) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToRoom(row) : null;
}

export function listRooms(db: Db, workspaceId: string): Room[] {
  return (
    db.prepare('SELECT * FROM rooms WHERE workspace_id = ? ORDER BY created_at').all(workspaceId) as Record<
      string,
      unknown
    >[]
  ).map(rowToRoom);
}

export function addMember(
  db: Db,
  roomId: string,
  agentId: string,
  role: RoomMember['role'] = 'member',
  autoReply = true,
): RoomMember {
  db.prepare(
    `INSERT INTO room_members (room_id, agent_id, role, auto_reply, joined_at, seen_seq)
     VALUES (?, ?, ?, ?, ?, 0)
     ON CONFLICT(room_id, agent_id) DO UPDATE SET role = excluded.role, auto_reply = excluded.auto_reply`,
  ).run(roomId, agentId, role, autoReply ? 1 : 0, nowIso());
  // B01: menambah agen non-manusia lain ke ruang bertanda pribadi melepas
  // penanda secara permanen — ruang itu tidak lagi milik satu agen.
  db.prepare(
    `UPDATE rooms SET private_agent_id = NULL
     WHERE id = ? AND private_agent_id IS NOT NULL AND private_agent_id <> ?
       AND EXISTS (SELECT 1 FROM agents WHERE id = ? AND kind <> 'human')`,
  ).run(roomId, agentId, agentId);
  return getMember(db, roomId, agentId)!;
}

/**
 * Gabungkan agen manusia ke semua ruang bersama (bukan ruang pribadi
 * agent) di workspace. Dipakai saat member baru diundang agar ia bisa
 * langsung chat di ruang yang sudah ada.
 */
export function joinSharedRooms(db: Db, workspaceId: string, agentId: string): void {
  const rooms = db
    .prepare('SELECT id FROM rooms WHERE workspace_id = ? AND private_agent_id IS NULL')
    .all(workspaceId) as Array<{ id: string }>;
  for (const room of rooms) addMember(db, room.id, agentId);
}

/**
 * Akses ruang untuk member workspace: peserta lama lolos; member
 * workspace yang belum jadi peserta ruang bersama digabungkan
 * otomatis (ruang bersama milik workspace, bukan milik satu orang).
 * Ruang pribadi agent tetap tertutup bagi yang bukan pesertanya.
 */
export function ensureRoomAccess(db: Db, roomId: string, agentId: string): boolean {
  if (getMember(db, roomId, agentId)) return true;
  const row = db.prepare('SELECT private_agent_id FROM rooms WHERE id = ?').get(roomId) as
    | { private_agent_id: string | null }
    | undefined;
  if (!row || row.private_agent_id) return false;
  addMember(db, roomId, agentId);
  return true;
}

export function getMember(db: Db, roomId: string, agentId: string): RoomMember | null {
  const row = db.prepare('SELECT * FROM room_members WHERE room_id = ? AND agent_id = ?').get(roomId, agentId) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToMember(row) : null;
}

export function listMembers(db: Db, roomId: string): RoomMember[] {
  return (
    db.prepare('SELECT * FROM room_members WHERE room_id = ? ORDER BY joined_at').all(roomId) as Record<
      string,
      unknown
    >[]
  ).map(rowToMember);
}

export function removeMember(db: Db, roomId: string, agentId: string): boolean {
  const res = db.prepare('DELETE FROM room_members WHERE room_id = ? AND agent_id = ?').run(roomId, agentId);
  return Number(res.changes) > 0;
}

/** B12: jeda/lanjutkan agen di satu ruang. */
export function setMemberPaused(db: Db, roomId: string, agentId: string, paused: boolean): RoomMember | null {
  const res = db
    .prepare('UPDATE room_members SET paused = ? WHERE room_id = ? AND agent_id = ?')
    .run(paused ? 1 : 0, roomId, agentId);
  return Number(res.changes) > 0 ? getMember(db, roomId, agentId) : null;
}

export function updateSeenSeq(db: Db, roomId: string, agentId: string, seq: number): void {
  db.prepare('UPDATE room_members SET seen_seq = MAX(seen_seq, ?) WHERE room_id = ? AND agent_id = ?').run(
    seq,
    roomId,
    agentId,
  );
}

// ---------- messages ----------

export interface InsertMessageInput {
  roomId: string;
  senderId: string;
  kind: MessageKind;
  parts: Part[];
  replyTo?: string | null;
  taskId?: string | null;
  hop?: number;
  stretchId?: string | null;
  audience?: string[] | null;
  causationId?: string | null;
  meta?: Record<string, unknown>;
  /** B08: ID idempotensi dari klien pengirim. */
  clientMessageId?: string | null;
}

/** Penulisan pesan tanpa transaksi sendiri — untuk digabung dalam tx pemanggil (B03). */
export function insertMessageTx(db: Db, input: InsertMessageInput): Message {
    const id = uuidv7();
    const row = db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM messages WHERE room_id = ?').get(input.roomId) as {
      m: number;
    };
    const seq = Number(row.m) + 1;
    db.prepare(
      `INSERT INTO messages (id, room_id, seq, sender_id, kind, parts, reply_to, task_id, hop, stretch_id, audience, causation_id, meta, created_at, client_message_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.roomId,
      seq,
      input.senderId,
      input.kind,
      JSON.stringify(input.parts),
      input.replyTo ?? null,
      input.taskId ?? null,
      input.hop ?? 0,
      input.stretchId ?? id,
      input.audience === undefined || input.audience === null ? null : JSON.stringify(input.audience),
      input.causationId ?? null,
      JSON.stringify(input.meta ?? {}),
      nowIso(),
      input.clientMessageId ?? null,
    );
    return getMessage(db, id)!;
}

export function insertMessage(db: Db, input: InsertMessageInput): Message {
  return tx(db, () => insertMessageTx(db, input));
}

export function getMessage(db: Db, id: string): Message | null {
  const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? rowToMessage(row) : null;
}

/** B08: pesan yang sudah tersimpan untuk ID idempotensi klien ini. */
export function getMessageByClientId(db: Db, roomId: string, senderId: string, clientMessageId: string): Message | null {
  const row = db
    .prepare('SELECT * FROM messages WHERE room_id = ? AND sender_id = ? AND client_message_id = ?')
    .get(roomId, senderId, clientMessageId) as Record<string, unknown> | undefined;
  return row ? rowToMessage(row) : null;
}

export function listMessages(db: Db, roomId: string, afterSeq = 0, limit = 100): Message[] {
  return (
    db
      .prepare('SELECT * FROM messages WHERE room_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?')
      .all(roomId, afterSeq, limit) as Record<string, unknown>[]
  ).map(rowToMessage);
}

export interface MessagePage {
  messages: Message[];
  page: { oldestSeq: number | null; newestSeq: number | null; hasMore: boolean };
}

/**
 * B05: halaman pesan tiga arah. 'after' = sesudah kursor (perilaku lama),
 * 'latest' = halaman terbaru, 'before' = halaman sebelum kursor. Hasil
 * selalu urutan naik; hasMore menunjuk arah yang diminta.
 */
export function listMessagesPage(
  db: Db,
  roomId: string,
  opts: { mode: 'after' | 'latest' | 'before'; cursor?: number; limit: number },
): MessagePage {
  const limit = Math.max(1, Math.min(500, Math.floor(opts.limit)));
  let rows: Record<string, unknown>[];
  let hasMore: boolean;
  if (opts.mode === 'after') {
    rows = db
      .prepare('SELECT * FROM messages WHERE room_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?')
      .all(roomId, opts.cursor ?? 0, limit + 1) as Record<string, unknown>[];
    hasMore = rows.length > limit;
    rows = rows.slice(0, limit);
  } else {
    const before = opts.mode === 'before' ? (opts.cursor ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
    rows = db
      .prepare('SELECT * FROM messages WHERE room_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?')
      .all(roomId, before, limit + 1) as Record<string, unknown>[];
    hasMore = rows.length > limit;
    rows = rows.slice(0, limit).reverse();
  }
  const messages = rows.map(rowToMessage);
  return {
    messages,
    page: {
      oldestSeq: messages.length ? messages[0].seq : null,
      newestSeq: messages.length ? messages[messages.length - 1].seq : null,
      hasMore,
    },
  };
}

export function roomHistory(db: Db, roomId: string, limit = 30): Message[] {
  const rows = db
    .prepare('SELECT * FROM messages WHERE room_id = ? ORDER BY seq DESC LIMIT ?')
    .all(roomId, limit) as Record<string, unknown>[];
  return rows.map(rowToMessage).reverse();
}

/** Distinct agent senders in the same stretch (causation chain root). */
export function threadParticipants(db: Db, stretchId: string | null): string[] {
  if (!stretchId) return [];
  const rows = db
    .prepare('SELECT DISTINCT sender_id FROM messages WHERE stretch_id = ?')
    .all(stretchId) as { sender_id: string }[];
  return rows.map((r) => r.sender_id);
}

export function activeHandoffTargets(db: Db, roomId: string): string[] {
  const rows = db
    .prepare(
      `SELECT DISTINCT h.to_agent AS t FROM handoffs h
       JOIN messages m ON m.id = h.message_id
       WHERE m.room_id = ? AND h.status IN ('stored','delivered','acknowledged')`,
    )
    .all(roomId) as { t: string }[];
  return rows.map((r) => r.t);
}

export function recordRouting(
  db: Db,
  messageId: string,
  candidates: { agentId: string; reason: string }[],
  chosen: string[],
  policyVersion: string,
  admissions: { agentId: string; decision: string; reason: string }[],
): void {
  tx(db, () => {
    db.prepare(
      `INSERT INTO routing_decisions (message_id, candidates, judge_output, chosen, policy_version, created_at)
       VALUES (?, ?, NULL, ?, ?, ?)
       ON CONFLICT(message_id) DO UPDATE SET candidates = excluded.candidates, chosen = excluded.chosen, policy_version = excluded.policy_version`,
    ).run(messageId, JSON.stringify(candidates), JSON.stringify(chosen), policyVersion, nowIso());
    for (const a of admissions) {
      db.prepare(
        `INSERT INTO admissions (message_id, agent_id, decision, reason) VALUES (?, ?, ?, ?)
         ON CONFLICT(message_id, agent_id) DO UPDATE SET decision = excluded.decision, reason = excluded.reason`,
      ).run(messageId, a.agentId, a.decision, a.reason);
    }
  });
}

export function updateAdmission(db: Db, messageId: string, agentId: string, decision: string, reason: string): void {
  db.prepare(
    `INSERT INTO admissions (message_id, agent_id, decision, reason) VALUES (?, ?, ?, ?)
     ON CONFLICT(message_id, agent_id) DO UPDATE SET decision = excluded.decision, reason = excluded.reason`,
  ).run(messageId, agentId, decision, reason);
}
