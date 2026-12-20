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
import { emitAuthInvalidation } from './auth-invalidation.js';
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
export async function ensureUserAgent(db: Db): Promise<Agent> {
  const existing = (await getAgent(db, USER_AGENT_ID));
  if (existing) return existing;
  return (await createAgent(db, {
      id: USER_AGENT_ID,
      workspaceId: (await defaultWorkspaceId(db)),
      userId: (await bootstrapOwnerId(db)),
      handle: 'owner',
      displayName: 'Owner',
      avatarHue: 210,
      kind: 'human',
      brainType: 'mock',
      brainConfig: {},
      permissionLevel: 5,
    }));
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

export async function createAgent(db: Db, input: CreateAgentInput): Promise<Agent> {
  const id = input.id ?? uuidv7();
  const card = buildCard(input);
  (await db.run(`INSERT INTO agents (id, workspace_id, user_id, handle, display_name, avatar_hue, kind, brain_type, brain_config, source, card, status, permission_level, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'online', ?, ?)`, [id, input.workspaceId ?? (await defaultWorkspaceId(db)), input.userId ?? null, input.handle, input.displayName, input.avatarHue ?? Math.floor(Math.random() * 360), input.kind ?? 'api', input.brainType, JSON.stringify(input.brainConfig ?? {}), input.source ?? null, JSON.stringify(card), input.permissionLevel ?? 3, nowIso()]));
  return (await getAgent(db, id))!;
}

export async function getAgent(db: Db, id: string): Promise<Agent | null> {
  const row = (await db.get('SELECT * FROM agents WHERE id = ?', [id])) as Record<string, unknown> | undefined;
  return row ? rowToAgent(row) : null;
}

/** Ambil banyak agen dalam satu query (jalur panas routing/run). */
export async function listAgentsByIds(db: Db, ids: string[]): Promise<Map<string, Agent>> {
  const out = new Map<string, Agent>();
  const unique = [...new Set(ids)];
  if (unique.length === 0) return out;
  const rows = (await db.all(
    `SELECT * FROM agents WHERE id IN (${unique.map(() => '?').join(', ')})`,
    unique,
  )) as Record<string, unknown>[];
  for (const row of rows) {
    const agent = rowToAgent(row);
    out.set(agent.id, agent);
  }
  return out;
}

/** Agent lookup scoped to a workspace; cross-workspace ids resolve to null. */
export async function getAgentInWorkspace(db: Db, workspaceId: string, id: string): Promise<Agent | null> {
  const row = (await db.get('SELECT * FROM agents WHERE id = ? AND workspace_id = ?', [id, workspaceId])) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToAgent(row) : null;
}

export async function getAgentByHandle(db: Db, workspaceId: string, handle: string): Promise<Agent | null> {
  const row = (await db.get('SELECT * FROM agents WHERE workspace_id = ? AND handle = ?', [workspaceId, handle])) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToAgent(row) : null;
}

export async function listAgents(db: Db, workspaceId: string): Promise<Agent[]> {
  return (
    (await db.all('SELECT * FROM agents WHERE workspace_id = ? ORDER BY created_at', [workspaceId])) as Record<
      string,
      unknown
    >[]
  ).map(rowToAgent);
}

export interface AgentBootstrapRow {
  agent: Agent;
  /** Nama secret yang tersimpan untuk agent ini (hasApiKey). */
  secretNames: string[];
  /** Baris astac_links pemilik agent (kunci kolom asli), bila ada. */
  linkRow: Record<string, unknown> | null;
}

/**
 * Daftar agent workspace + keberadaan secret + tautan ASTAC dalam
 * satu query JOIN (bootstrap GET /api/agents: menggantikan
 * hasSecret + getLink per agent). Baris berlipat per secret
 * dikelompokkan kembali per agent; urutan created_at dipertahankan.
 */
export async function listAgentsBootstrap(db: Db, workspaceId: string): Promise<AgentBootstrapRow[]> {
  const rows = (await db.all(
    `SELECT a.*, s.name AS secret_name,
       l.user_id AS link_user_id, l.telegram_id AS link_telegram_id,
       l.telegram_username AS link_telegram_username, l.status AS link_status,
       l.agent_id AS link_agent_id, l.last_balance AS link_last_balance,
       l.last_today_tokens AS link_last_today_tokens, l.last_debit_astac AS link_last_debit_astac,
       l.last_debit_at AS link_last_debit_at, l.balance_checked_at AS link_balance_checked_at,
       l.linked_at AS link_linked_at, l.updated_at AS link_updated_at
     FROM agents a
     LEFT JOIN secrets s ON s.agent_id = a.id
     LEFT JOIN astac_links l ON l.user_id = a.user_id
     WHERE a.workspace_id = ? ORDER BY a.created_at`,
    [workspaceId],
  )) as Record<string, unknown>[];
  const byId = new Map<string, AgentBootstrapRow>();
  for (const row of rows) {
    const agent = rowToAgent(row);
    let entry = byId.get(agent.id);
    if (!entry) {
      entry = {
        agent,
        secretNames: [],
        linkRow: row.link_user_id
          ? {
              user_id: row.link_user_id,
              telegram_id: row.link_telegram_id,
              telegram_username: row.link_telegram_username,
              status: row.link_status,
              agent_id: row.link_agent_id,
              last_balance: row.link_last_balance,
              last_today_tokens: row.link_last_today_tokens,
              last_debit_astac: row.link_last_debit_astac,
              last_debit_at: row.link_last_debit_at,
              balance_checked_at: row.link_balance_checked_at,
              linked_at: row.link_linked_at,
              updated_at: row.link_updated_at,
            }
          : null,
      };
      byId.set(agent.id, entry);
    }
    if (row.secret_name) entry.secretNames.push(String(row.secret_name));
  }
  return [...byId.values()];
}

export async function updateAgent(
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
): Promise<Agent | null> {
  const current = (await getAgent(db, id));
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
  (await db.run(`UPDATE agents SET display_name = ?, handle = ?, avatar_hue = ?, brain_type = ?, brain_config = ?, card = ?, status = ?, permission_level = ?, user_id = ? WHERE id = ?`, [next.displayName, next.handle, next.avatarHue, next.brainType, JSON.stringify(next.brainConfig), JSON.stringify(next.card), next.status, next.permissionLevel, next.userId, id]));
  return next;
}

export async function renameRoom(db: Db, id: string, name: string): Promise<void> {
  (await db.run('UPDATE rooms SET name = ? WHERE id = ?', [name, id]));
}

export async function setAgentStatus(db: Db, id: string, status: Agent['status']): Promise<void> {
  (await db.run('UPDATE agents SET status = ? WHERE id = ?', [status, id]));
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
export async function agentDeletionPreview(db: Db, agent: Agent): Promise<AgentDeletionPreview> {
  const sole = async (marked: boolean) =>
    (await db.all(`SELECT r.id AS id, r.name AS name FROM rooms r
         JOIN room_members m ON m.room_id = r.id AND m.agent_id = ?
         WHERE r.workspace_id = ?
           AND r.private_agent_id ${marked ? '= ?' : 'IS NULL'}
           AND (SELECT COUNT(*) FROM room_members m2 JOIN agents a2 ON a2.id = m2.agent_id
                WHERE m2.room_id = r.id AND a2.kind <> 'human') = 1`, [...(marked ? [agent.id, agent.workspaceId, agent.id] : [agent.id, agent.workspaceId])])) as {
      id: string;
      name: string;
    }[];
  return { privateRooms: (await sole(true)), keptSoleRooms: (await sole(false)) };
}

export async function deleteAgentCascade(db: Db, agent: Agent): Promise<AgentDeletionResult> {
  const result = (await tx(db, async () => {
      const ws = agent.workspaceId;
      const now = nowIso();
      const privateRoomIds = (await agentDeletionPreview(db, agent)).privateRooms.map((r) => r.id);

      const deleteMemoryScope = async (scope: string) => {
        // PG: search_vector ikut terhapus bersama baris context_items.
        if (db.dialect === 'sqlite') {
          (await db.run('DELETE FROM context_fts WHERE id IN (SELECT id FROM context_items WHERE workspace_id = ? AND scope = ?)', [ws, scope]));
        }
        (await db.run('DELETE FROM context_items WHERE workspace_id = ? AND scope = ?', [ws, scope]));
      };

      // Alias dikutip: PostgreSQL melipat alias tanpa kutip ke huruf kecil
      // (roomid), SQLite mempertahankan kasus — tanpa kutip roomId hilang di PG.
      const canceledTasks = (await db.all(`SELECT id, title, room_id AS "roomId" FROM tasks
         WHERE workspace_id = ? AND (owner_agent = ? OR verifier_agent = ?)
           AND status IN ('submitted', 'working', 'input_required')`, [ws, agent.id, agent.id])) as { id: string; title: string; roomId: string }[];
      for (const t of canceledTasks) {
        (await (await db.run("UPDATE tasks SET status = 'canceled', updated_at = ? WHERE id = ?", [now, t.id])));
      }

      const roomClause = privateRoomIds.length > 0 ? ` OR room_id IN (${(await privateRoomIds.map(() => '?').join(','))})` : '';
      const approvals = (await (await db.run(`UPDATE approvals SET status = 'rejected', decided_by = 'system'
         WHERE workspace_id = ? AND status = 'pending' AND (requested_by = ?${roomClause})`, [ws, agent.id, ...privateRoomIds])));

      (await (await db.run("UPDATE handoffs SET status = 'failed', completed_at = ? WHERE (from_agent = ? OR to_agent = ?) AND status IN ('stored', 'delivered', 'acknowledged')", [now, agent.id, agent.id])));

      for (const roomId of privateRoomIds) {
        (await deleteMemoryScope(`/room/${roomId}`));
        // Rows that reference the room/messages by foreign key must go first:
        // the private room's tasks (already canceled above when active) and
        // per-message routing/admission records are part of the room being
        // deleted, so they are removed with it.
        (await (await db.run('DELETE FROM task_evidence WHERE task_id IN (SELECT id FROM tasks WHERE room_id = ?)', [roomId])));
        (await (await db.run('DELETE FROM tasks WHERE room_id = ?', [roomId])));
        (await (await db.run('DELETE FROM routing_decisions WHERE message_id IN (SELECT id FROM messages WHERE room_id = ?)', [roomId])));
        (await (await db.run('DELETE FROM admissions WHERE message_id IN (SELECT id FROM messages WHERE room_id = ?)', [roomId])));
        (await (await db.run('DELETE FROM handoffs WHERE message_id IN (SELECT id FROM messages WHERE room_id = ?)', [roomId])));
        (await (await db.run('DELETE FROM messages WHERE room_id = ?', [roomId])));
        (await (await db.run('DELETE FROM room_members WHERE room_id = ?', [roomId])));
        (await (await db.run('DELETE FROM rooms WHERE id = ?', [roomId])));
      }
      (await deleteMemoryScope(`/agent/${agent.id}`));

      (await (await db.run('DELETE FROM secrets WHERE agent_id = ?', [agent.id])));
      (await (await db.run('DELETE FROM api_tokens WHERE agent_id = ?', [agent.id])));
      // Jadwal agent ini ikut terhapus (v0.23.0); jadwal ke ruang pribadi
      // yang ikut terhapus juga dibersihkan lewat room_id.
      (await (await db.run('DELETE FROM schedule_runs WHERE schedule_id IN (SELECT id FROM agent_schedules WHERE agent_id = ?)', [agent.id])));
      (await (await db.run('DELETE FROM agent_schedules WHERE agent_id = ?', [agent.id])));
      for (const roomId of privateRoomIds) {
        (await (await db.run('DELETE FROM schedule_runs WHERE schedule_id IN (SELECT id FROM agent_schedules WHERE room_id = ?)', [roomId])));
        (await (await db.run('DELETE FROM agent_schedules WHERE room_id = ?', [roomId])));
      }
      (await (await db.run('DELETE FROM room_members WHERE agent_id = ?', [agent.id])));
      (await (await db.run('DELETE FROM agents WHERE id = ?', [agent.id])));
      return { privateRoomIds, canceledTasks, canceledApprovals: Number(approvals.changes) };
    }));
  // Token API agent yang dihapus tidak lagi sah: buang cache auth WS-nya.
  emitAuthInvalidation((a) => a.agentId === agent.id);
  return result;
}

// ---------- rooms ----------

export interface RoomDeletionResult {
  messageCount: number;
  attachmentCount: number;
  taskCount: number;
  /** Berkas fisik lampiran yang harus dihapus pemanggil sesudah transaksi. */
  files: { workspaceId: string; storageName: string; thumbName: string | null }[];
}

export interface RoomDeleteInfo {
  messageCount: number;
  attachmentCount: number;
  taskCount: number;
}

export async function roomDeleteInfo(db: Db, roomId: string): Promise<RoomDeleteInfo> {
  const row = (await db.get(
    `SELECT
       (SELECT COUNT(*) FROM messages WHERE room_id = ?) AS messages,
       (SELECT COUNT(*) FROM attachments WHERE room_id = ?) AS attachments,
       (SELECT COUNT(*) FROM tasks WHERE room_id = ?) AS tasks`,
    [roomId, roomId, roomId],
  )) as { messages: number | string; attachments: number | string; tasks: number | string } | undefined;
  return {
    messageCount: Number(row?.messages ?? 0),
    attachmentCount: Number(row?.attachments ?? 0),
    taskCount: Number(row?.tasks ?? 0),
  };
}

/**
 * Hapus ruang biasa secara permanen dalam satu transaksi: pesan,
 * lampiran (barisnya; berkas fisik dikembalikan ke pemanggil), tugas +
 * evidence/verifikasi/handoff terkait, routing/admission per pesan,
 * memori scope ruang, keanggotaan, lalu baris ruang. Persetujuan
 * pending di ruang ditolak (jejak audit tetap), job media yang belum
 * selesai digagalkan agar poller tidak menulis ke ruang yang hilang.
 * usage_ledger dipertahankan sebagai audit pemakaian.
 */
export async function deleteRoomCascade(db: Db, room: Room): Promise<RoomDeletionResult> {
  return tx(db, async () => {
    const roomId = room.id;
    const now = nowIso();
    const info = await roomDeleteInfo(db, roomId);
    const files = (await db.all(
      'SELECT workspace_id AS "workspaceId", storage_name AS "storageName", thumb_name AS "thumbName" FROM attachments WHERE room_id = ?',
      [roomId],
    )) as RoomDeletionResult['files'];

    if (db.dialect === 'sqlite') {
      await db.run('DELETE FROM context_fts WHERE id IN (SELECT id FROM context_items WHERE scope = ?)', [`/room/${roomId}`]);
    }
    await db.run('DELETE FROM context_items WHERE scope = ?', [`/room/${roomId}`]);

    await db.run("UPDATE approvals SET status = 'rejected', decided_by = 'system' WHERE room_id = ? AND status = 'pending'", [roomId]);
    await db.run("UPDATE media_jobs SET status = 'failed', error = 'ruang dihapus', updated_at = ? WHERE room_id = ? AND status = 'pending'", [now, roomId]);

    await db.run('DELETE FROM task_evidence WHERE task_id IN (SELECT id FROM tasks WHERE room_id = ?)', [roomId]);
    await db.run('DELETE FROM task_verifications WHERE task_id IN (SELECT id FROM tasks WHERE room_id = ?)', [roomId]);
    await db.run('DELETE FROM handoffs WHERE task_id IN (SELECT id FROM tasks WHERE room_id = ?) OR message_id IN (SELECT id FROM messages WHERE room_id = ?)', [roomId, roomId]);
    await db.run('DELETE FROM tasks WHERE room_id = ?', [roomId]);

    await db.run('DELETE FROM routing_decisions WHERE message_id IN (SELECT id FROM messages WHERE room_id = ?)', [roomId]);
    await db.run('DELETE FROM admissions WHERE message_id IN (SELECT id FROM messages WHERE room_id = ?)', [roomId]);
    // Jadwal agent ke ruang ini ikut terhapus (v0.23.0).
    await db.run('DELETE FROM schedule_runs WHERE schedule_id IN (SELECT id FROM agent_schedules WHERE room_id = ?)', [roomId]);
    await db.run('DELETE FROM agent_schedules WHERE room_id = ?', [roomId]);
    await db.run('DELETE FROM messages WHERE room_id = ?', [roomId]);
    await db.run('DELETE FROM attachments WHERE room_id = ?', [roomId]);
    await db.run('DELETE FROM room_members WHERE room_id = ?', [roomId]);
    await db.run('DELETE FROM dm_hidden WHERE room_id = ?', [roomId]);
    await db.run('DELETE FROM rooms WHERE id = ?', [roomId]);

    return { ...info, files };
  });
}

/** Sembunyikan DM dari daftar satu pengguna (pihak lain tidak terpengaruh). */
export async function hideDmForUser(db: Db, roomId: string, userId: string): Promise<void> {
  await db.run(
    'INSERT INTO dm_hidden (room_id, user_id, hidden_at) VALUES (?, ?, ?) ON CONFLICT (room_id, user_id) DO UPDATE SET hidden_at = excluded.hidden_at',
    [roomId, userId, nowIso()],
  );
}

/** DM dibuka/dikirim lagi oleh pengguna → tidak lagi tersembunyi baginya. */
export async function unhideDmForUser(db: Db, roomId: string, userId: string): Promise<void> {
  await db.run('DELETE FROM dm_hidden WHERE room_id = ? AND user_id = ?', [roomId, userId]);
}


export async function createRoom(
  db: Db,
  input: {
    /** null eksplisit = ruang tanpa workspace (DM); undefined = workspace bawaan. */
    workspaceId?: string | null;
    name: string;
    topic?: string;
    mode?: Room['mode'];
    groupMode?: Room['groupMode'];
    hopLimit?: number;
    createdBy: string;
    /** Penanda ruang pribadi eksplisit (B01); pemanggil memvalidasi agen. */
    privateAgentId?: string | null;
    /** v0.22.0: 'dm' untuk chat pribadi antar pengguna. */
    kind?: 'room' | 'dm';
    dmPairKey?: string | null;
  },
): Promise<Room> {
  const id = uuidv7();
  const workspaceId = input.workspaceId === undefined ? (await defaultWorkspaceId(db)) : input.workspaceId;
  (await db.run('INSERT INTO rooms (id, workspace_id, name, topic, mode, group_mode, hop_limit, created_by, created_at, private_agent_id, kind, dm_pair_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [id, workspaceId, input.name, input.topic ?? '', input.mode ?? 'open', input.groupMode ?? 'relay', input.hopLimit ?? 3, input.createdBy, nowIso(), input.privateAgentId ?? null, input.kind ?? 'room', input.dmPairKey ?? null]));
  return (await getRoom(db, id))!;
}

export async function updateRoomHopLimit(db: Db, id: string, hopLimit: number): Promise<Room | null> {
  (await db.run('UPDATE rooms SET hop_limit = ? WHERE id = ?', [hopLimit, id]));
  return (await getRoom(db, id));
}

export async function getRoom(db: Db, id: string): Promise<Room | null> {
  const row = (await db.get('SELECT * FROM rooms WHERE id = ?', [id])) as Record<string, unknown> | undefined;
  return row ? rowToRoom(row) : null;
}

/** Room lookup scoped to a workspace; cross-workspace ids resolve to null. */
export async function getRoomInWorkspace(db: Db, workspaceId: string, id: string): Promise<Room | null> {
  const row = (await db.get('SELECT * FROM rooms WHERE id = ? AND workspace_id = ?', [id, workspaceId])) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToRoom(row) : null;
}

export async function listRooms(db: Db, workspaceId: string): Promise<Room[]> {
  return (
    (await db.all('SELECT * FROM rooms WHERE workspace_id = ? ORDER BY created_at', [workspaceId])) as Record<
      string,
      unknown
    >[]
  ).map(rowToRoom);
}

export async function addMember(
  db: Db,
  roomId: string,
  agentId: string,
  role: RoomMember['role'] = 'member',
  autoReply = true,
): Promise<RoomMember> {
  (await db.run(`INSERT INTO room_members (room_id, agent_id, role, auto_reply, joined_at, seen_seq)
     VALUES (?, ?, ?, ?, ?, 0)
     ON CONFLICT(room_id, agent_id) DO UPDATE SET role = excluded.role, auto_reply = excluded.auto_reply`, [roomId, agentId, role, autoReply ? 1 : 0, nowIso()]));
  // B01: menambah agen non-manusia lain ke ruang bertanda pribadi melepas
  // penanda secara permanen — ruang itu tidak lagi milik satu agen.
  (await db.run(`UPDATE rooms SET private_agent_id = NULL
     WHERE id = ? AND private_agent_id IS NOT NULL AND private_agent_id <> ?
       AND EXISTS (SELECT 1 FROM agents WHERE id = ? AND kind <> 'human')`, [roomId, agentId, agentId]));
  return (await getMember(db, roomId, agentId))!;
}

/**
 * Gabungkan agen manusia ke semua ruang bersama (bukan ruang pribadi
 * agent) di workspace. Dipakai saat member baru diundang agar ia bisa
 * langsung chat di ruang yang sudah ada.
 */
export async function joinSharedRooms(db: Db, workspaceId: string, agentId: string): Promise<void> {
  const rooms = (await db.all('SELECT id FROM rooms WHERE workspace_id = ? AND private_agent_id IS NULL', [workspaceId])) as Array<{ id: string }>;
  for (const room of rooms) (await addMember(db, room.id, agentId));
}

/**
 * Akses ruang untuk member workspace: peserta lama lolos; member
 * workspace yang belum jadi peserta ruang bersama digabungkan
 * otomatis (ruang bersama milik workspace, bukan milik satu orang).
 * Ruang pribadi agent tetap tertutup bagi yang bukan pesertanya.
 */
export async function ensureRoomAccess(db: Db, roomId: string, agentId: string): Promise<boolean> {
  if ((await getMember(db, roomId, agentId))) return true;
  const row = (await db.get('SELECT private_agent_id, kind FROM rooms WHERE id = ?', [roomId])) as
    | { private_agent_id: string | null; kind: string | null }
    | undefined;
  // DM tidak pernah menggabungkan agen secara otomatis: akses DM diatur
  // pasangan pengguna (friends.ts), bukan keanggotaan agen.
  if (!row || row.private_agent_id || row.kind === 'dm') return false;
  (await addMember(db, roomId, agentId));
  return true;
}

export async function getMember(db: Db, roomId: string, agentId: string): Promise<RoomMember | null> {
  const row = (await db.get('SELECT * FROM room_members WHERE room_id = ? AND agent_id = ?', [roomId, agentId])) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToMember(row) : null;
}

/** Beberapa anggota sekaligus dalam satu query (revalidasi kandidat routing). */
export async function getMembersByIds(
  db: Db,
  roomId: string,
  agentIds: string[],
): Promise<Map<string, RoomMember>> {
  const out = new Map<string, RoomMember>();
  const unique = [...new Set(agentIds)];
  if (unique.length === 0) return out;
  const rows = (await db.all(
    `SELECT * FROM room_members WHERE room_id = ? AND agent_id IN (${unique.map(() => '?').join(', ')})`,
    [roomId, ...unique],
  )) as Record<string, unknown>[];
  for (const row of rows) {
    const member = rowToMember(row);
    out.set(member.agentId, member);
  }
  return out;
}

export async function listMembers(db: Db, roomId: string): Promise<RoomMember[]> {
  return (
    (await db.all('SELECT * FROM room_members WHERE room_id = ? ORDER BY joined_at', [roomId])) as Record<
      string,
      unknown
    >[]
  ).map(rowToMember);
}

/**
 * Anggota ruang + agennya dalam satu query JOIN (jalur panas routing:
 * menggantikan pasangan listMembers + listAgentsByIds). Member yang
 * agennya sudah tidak ada tetap muncul di members tetapi tidak di
 * memberAgents, sama seperti perilaku dua query sebelumnya.
 */
export async function listMembersWithAgents(
  db: Db,
  roomId: string,
): Promise<{ members: RoomMember[]; memberAgents: Map<string, Agent> }> {
  const rows = (await db.all(
    'SELECT m.*, a.* FROM room_members m LEFT JOIN agents a ON a.id = m.agent_id WHERE m.room_id = ? ORDER BY m.joined_at',
    [roomId],
  )) as Record<string, unknown>[];
  const members: RoomMember[] = [];
  const memberAgents = new Map<string, Agent>();
  for (const row of rows) {
    members.push(rowToMember(row));
    if (row.id) {
      const agent = rowToAgent(row);
      memberAgents.set(agent.id, agent);
    }
  }
  return { members, memberAgents };
}

/**
 * Anggota banyak ruang dalam satu query IN (bootstrap daftar ruang:
 * menggantikan listMembers per ruang). Urutan joined_at per ruang
 * dipertahankan.
 */
export async function listMembersForRooms(db: Db, roomIds: string[]): Promise<Map<string, RoomMember[]>> {
  const out = new Map<string, RoomMember[]>();
  const unique = [...new Set(roomIds)];
  if (unique.length === 0) return out;
  for (const id of unique) out.set(id, []);
  const rows = (await db.all(
    `SELECT * FROM room_members WHERE room_id IN (${unique.map(() => '?').join(', ')}) ORDER BY joined_at`,
    unique,
  )) as Record<string, unknown>[];
  for (const row of rows) {
    const member = rowToMember(row);
    out.get(member.roomId)?.push(member);
  }
  return out;
}

export async function removeMember(db: Db, roomId: string, agentId: string): Promise<boolean> {
  const res = (await db.run('DELETE FROM room_members WHERE room_id = ? AND agent_id = ?', [roomId, agentId]));
  return Number(res.changes) > 0;
}

/** B12: jeda/lanjutkan agen di satu ruang. */
export async function setMemberPaused(db: Db, roomId: string, agentId: string, paused: boolean): Promise<RoomMember | null> {
  const res = (await db.run('UPDATE room_members SET paused = ? WHERE room_id = ? AND agent_id = ?', [paused ? 1 : 0, roomId, agentId]));
  return Number(res.changes) > 0 ? (await getMember(db, roomId, agentId)) : null;
}

export async function updateSeenSeq(db: Db, roomId: string, agentId: string, seq: number): Promise<void> {
  (await db.run('UPDATE room_members SET seen_seq = CASE WHEN seen_seq > ? THEN seen_seq ELSE ? END WHERE room_id = ? AND agent_id = ?', [seq, seq, roomId, agentId]));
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
export async function insertMessageTx(db: Db, input: InsertMessageInput): Promise<Message> {
    const id = uuidv7();
    const createdAt = nowIso();
    const audienceJson = input.audience === undefined || input.audience === null ? null : JSON.stringify(input.audience);
    // Alokasi seq tanpa MAX scan terpisah:
    // - PG: penghitung rooms.next_seq dinaikkan atomik; kunci baris
    //   rooms menyerialkan penulis per ruang di dalam tx (pengganti
    //   advisory lock + MAX, dua statement total).
    // - SQLite: satu INSERT..SELECT menghitung MAX+1 dan menulis
    //   sekaligus (penulis tunggal + statement atomik), RETURNING
    //   mengembalikan seq teralokasi.
    let seq: number;
    if (db.dialect === 'postgres') {
      const alloc = (await db.get('UPDATE rooms SET next_seq = next_seq + 1 WHERE id = ? RETURNING next_seq AS seq', [input.roomId])) as
        | { seq: number }
        | undefined;
      if (!alloc) throw new Error('room tidak ditemukan');
      seq = Number(alloc.seq);
      (await db.run(`INSERT INTO messages (id, room_id, seq, sender_id, kind, parts, reply_to, task_id, hop, stretch_id, audience, causation_id, meta, created_at, client_message_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [id, input.roomId, seq, input.senderId, input.kind, JSON.stringify(input.parts), input.replyTo ?? null, input.taskId ?? null, input.hop ?? 0, input.stretchId ?? id, audienceJson, input.causationId ?? null, JSON.stringify(input.meta ?? {}), createdAt, input.clientMessageId ?? null]));
    } else {
      const inserted = (await db.get(`INSERT INTO messages (id, room_id, seq, sender_id, kind, parts, reply_to, task_id, hop, stretch_id, audience, causation_id, meta, created_at, client_message_id)
       SELECT ?, ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       FROM messages WHERE room_id = ?
       RETURNING seq`, [id, input.roomId, input.senderId, input.kind, JSON.stringify(input.parts), input.replyTo ?? null, input.taskId ?? null, input.hop ?? 0, input.stretchId ?? id, audienceJson, input.causationId ?? null, JSON.stringify(input.meta ?? {}), createdAt, input.clientMessageId ?? null, input.roomId])) as { seq: number } | undefined;
      if (!inserted) throw new Error('gagal mengalokasikan seq pesan');
      seq = Number(inserted.seq);
    }
    // Semua field diketahui: hindari baca ulang baris yang baru ditulis.
    return {
      id,
      roomId: input.roomId,
      seq,
      senderId: input.senderId,
      kind: input.kind,
      parts: input.parts,
      replyTo: input.replyTo ?? null,
      taskId: input.taskId ?? null,
      hop: input.hop ?? 0,
      stretchId: input.stretchId ?? id,
      audience: input.audience ?? null,
      causationId: input.causationId ?? null,
      meta: input.meta ?? {},
      createdAt,
    };
}

export async function insertMessage(db: Db, input: InsertMessageInput): Promise<Message> {
  return (await tx(db, async () => (await insertMessageTx(db, input))));
}

export async function getMessage(db: Db, id: string): Promise<Message | null> {
  const row = (await db.get('SELECT * FROM messages WHERE id = ?', [id])) as Record<string, unknown> | undefined;
  return row ? rowToMessage(row) : null;
}

/** B08: pesan yang sudah tersimpan untuk ID idempotensi klien ini. */
export async function getMessageByClientId(db: Db, roomId: string, senderId: string, clientMessageId: string): Promise<Message | null> {
  const row = (await db.get('SELECT * FROM messages WHERE room_id = ? AND sender_id = ? AND client_message_id = ?', [roomId, senderId, clientMessageId])) as Record<string, unknown> | undefined;
  return row ? rowToMessage(row) : null;
}

export async function listMessages(db: Db, roomId: string, afterSeq = 0, limit = 100): Promise<Message[]> {
  return (
    (await db.all('SELECT * FROM messages WHERE room_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?', [roomId, afterSeq, limit])) as Record<string, unknown>[]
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
export async function listMessagesPage(
  db: Db,
  roomId: string,
  opts: { mode: 'after' | 'latest' | 'before'; cursor?: number; limit: number },
): Promise<MessagePage> {
  const limit = Math.max(1, Math.min(500, Math.floor(opts.limit)));
  let rows: Record<string, unknown>[];
  let hasMore: boolean;
  if (opts.mode === 'after') {
    rows = (await db.all('SELECT * FROM messages WHERE room_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?', [roomId, opts.cursor ?? 0, limit + 1])) as Record<string, unknown>[];
    hasMore = rows.length > limit;
    rows = rows.slice(0, limit);
  } else {
    // Tanpa kursor: jangan pakai sentinel MAX_SAFE_INTEGER — kolom seq
    // PostgreSQL menolak nilai di luar rentang integer (bug login 18 Des 2026).
    const cursor = opts.mode === 'before' ? opts.cursor : undefined;
    rows = (cursor === undefined
      ? await db.all('SELECT * FROM messages WHERE room_id = ? ORDER BY seq DESC LIMIT ?', [roomId, limit + 1])
      : await db.all('SELECT * FROM messages WHERE room_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?', [roomId, cursor, limit + 1])) as Record<string, unknown>[];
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

export async function roomHistory(db: Db, roomId: string, limit = 30): Promise<Message[]> {
  const rows = (await db.all('SELECT * FROM messages WHERE room_id = ? ORDER BY seq DESC LIMIT ?', [roomId, limit])) as Record<string, unknown>[];
  return rows.map(rowToMessage).reverse();
}

/** Distinct agent senders in the same stretch (causation chain root). */
export async function threadParticipants(db: Db, stretchId: string | null): Promise<string[]> {
  if (!stretchId) return [];
  const rows = (await db.all('SELECT DISTINCT sender_id FROM messages WHERE stretch_id = ?', [stretchId])) as { sender_id: string }[];
  return rows.map((r) => r.sender_id);
}

export async function activeHandoffTargets(db: Db, roomId: string): Promise<string[]> {
  const rows = (await db.all(`SELECT DISTINCT h.to_agent AS t FROM handoffs h
       JOIN messages m ON m.id = h.message_id
       WHERE m.room_id = ? AND h.status IN ('stored','delivered','acknowledged')`, [roomId])) as { t: string }[];
  return rows.map((r) => r.t);
}

/**
 * Masukan routing per pesan dalam satu query UNION: peserta stretch
 * (threadParticipants) + target handoff aktif (activeHandoffTargets)
 * + status kuota agen anggota (quotaExhausted). Kuota per agen tidak
 * bergantung hasil routing, jadi dibaca untuk seluruh agen anggota
 * dalam query yang sama — menghemat satu query per siklus routing
 * dibanding quotaExhaustedMany terpisah. Semantik exhausted sama
 * persis: snapshot terbaru, remaining <= 0, reset_at belum lewat.
 */
export async function routingInputs(
  db: Db,
  roomId: string,
  stretchId: string | null,
  agentIds: string[] = [],
): Promise<{ participants: string[]; handoffTargets: string[]; quotaExhausted: Map<string, boolean> }> {
  const uniqueAgents = [...new Set(agentIds)];
  const quotaBranch =
    uniqueAgents.length > 0
      ? `
     UNION
     SELECT q.agent_id AS v, 'q' AS k, q.remaining AS n, q.reset_at AS t FROM quota_snapshots q
       WHERE q.agent_id IN (${uniqueAgents.map(() => '?').join(', ')})
         AND q.taken_at = (SELECT MAX(taken_at) FROM quota_snapshots WHERE agent_id = q.agent_id)`
      : '';
  // CAST eksplisit pada NULL cabang pertama: PG menolak UNION
  // text vs double precision bila NULL tanpa tipe (SQLite longgar,
  // PG tidak) — remaining quota_snapshots adalah double precision.
  const rows = (await db.all(
    `SELECT sender_id AS v, 'p' AS k, CAST(NULL AS DOUBLE PRECISION) AS n, CAST(NULL AS TEXT) AS t FROM messages WHERE stretch_id = ?
     UNION
     SELECT h.to_agent AS v, 't' AS k, CAST(NULL AS DOUBLE PRECISION) AS n, CAST(NULL AS TEXT) AS t FROM handoffs h
       JOIN messages m ON m.id = h.message_id
       WHERE m.room_id = ? AND h.status IN ('stored','delivered','acknowledged')${quotaBranch}`,
    [stretchId ?? '', roomId, ...uniqueAgents],
  )) as { v: string; k: string; n: unknown; t: unknown }[];
  const participants: string[] = [];
  const handoffTargets: string[] = [];
  const quotaExhausted = new Map<string, boolean>();
  for (const id of uniqueAgents) quotaExhausted.set(id, false);
  const quotaSeen = new Set<string>();
  for (const r of rows) {
    if (r.k === 'p') participants.push(String(r.v));
    else if (r.k === 't') handoffTargets.push(String(r.v));
    else if (r.k === 'q') {
      const agentId = String(r.v);
      if (quotaSeen.has(agentId)) continue;
      quotaSeen.add(agentId);
      const remaining = r.n === null ? null : Number(r.n);
      if (remaining === null) continue;
      const resetAt = r.t === null ? null : String(r.t);
      if (resetAt && Date.parse(resetAt) <= Date.now()) continue;
      quotaExhausted.set(agentId, remaining <= 0);
    }
  }
  return { participants, handoffTargets, quotaExhausted };
}

export async function recordRouting(
  db: Db,
  messageId: string,
  candidates: { agentId: string; reason: string }[],
  chosen: string[],
  policyVersion: string,
  admissions: { agentId: string; decision: string; reason: string }[],
): Promise<void> {
  const decisionParams = [messageId, JSON.stringify(candidates), JSON.stringify(chosen), policyVersion, nowIso()];
  const decisionSql = `INSERT INTO routing_decisions (message_id, candidates, judge_output, chosen, policy_version, created_at)
       VALUES (?, ?, NULL, ?, ?, ?)
       ON CONFLICT(message_id) DO UPDATE SET candidates = excluded.candidates, chosen = excluded.chosen, policy_version = excluded.policy_version`;
  if (admissions.length === 0) {
    (await db.run(decisionSql, decisionParams));
    return;
  }
  // Admissions ditulis multi-row dalam satu statement (bukan satu
  // INSERT per kandidat); di PG keputusan + admissions digabung satu
  // statement CTE. Keduanya atomik dalam transaksi pemanggil/tx ini.
  const valuesSql = admissions.map(() => '(?, ?, ?, ?)').join(', ');
  const admissionParams = admissions.flatMap((a) => [messageId, a.agentId, a.decision, a.reason]);
  const admissionsSql = `INSERT INTO admissions (message_id, agent_id, decision, reason) VALUES ${valuesSql}
         ON CONFLICT(message_id, agent_id) DO UPDATE SET decision = excluded.decision, reason = excluded.reason`;
  if (db.dialect === 'postgres') {
    (await db.run(`WITH d AS (${decisionSql} RETURNING message_id) ${admissionsSql}`, [...decisionParams, ...admissionParams]));
    return;
  }
  (await tx(db, async () => {
        (await db.run(decisionSql, decisionParams));
        (await db.run(admissionsSql, admissionParams));
      }));
}

export async function updateAdmission(db: Db, messageId: string, agentId: string, decision: string, reason: string): Promise<void> {
  (await db.run(`INSERT INTO admissions (message_id, agent_id, decision, reason) VALUES (?, ?, ?, ?)
     ON CONFLICT(message_id, agent_id) DO UPDATE SET decision = excluded.decision, reason = excluded.reason`, [messageId, agentId, decision, reason]));
}
