// Tasks & handoffs. Evidence gate: submit requires ≥1 evidence; the
// verifier must differ from the owner (no self-verification). Handoff
// roll-up happens exactly once; stored ≠ delivered ≠ completed.
import {
  nowIso,
  uuidv7,
  type Handoff,
  type Task,
  type TaskContract,
  type TaskEvidence,
  type TaskVerification,
} from '@astamesh/core';
import { defaultWorkspaceId, rowToEvidence, rowToHandoff, rowToTask, rowToVerification, tx, type Db } from './db.js';

export const MAX_HANDOFFS_PER_TASK = 3;

export class DomainError extends Error {
  constructor(
    message: string,
    readonly statusCode: number = 400,
  ) {
    super(message);
  }
}

export async function createTask(
  db: Db,
  input: {
    workspaceId?: string;
    roomId: string;
    title: string;
    contract?: Partial<TaskContract>;
    ownerAgent?: string | null;
    verifierAgent?: string | null;
  },
): Promise<Task> {
  const id = uuidv7();
  const contract: TaskContract = {
    dependsOn: input.contract?.dependsOn ?? [],
    inputs: input.contract?.inputs,
    expectedOutputs: input.contract?.expectedOutputs ?? [],
    acceptanceCriteria: input.contract?.acceptanceCriteria ?? [],
    requiredCommands: input.contract?.requiredCommands ?? [],
  };
  const now = nowIso();
  const workspaceId =
    input.workspaceId ??
    ((await db.get('SELECT workspace_id FROM rooms WHERE id = ?', [input.roomId])) as { workspace_id: string } | undefined)
      ?.workspace_id ??
    (await defaultWorkspaceId(db));
  (await db.run(`INSERT INTO tasks (id, workspace_id, room_id, title, contract, status, owner_agent, verifier_agent, execution_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'submitted', ?, ?, NULL, ?, ?)`, [id, workspaceId, input.roomId, input.title, JSON.stringify(contract), input.ownerAgent ?? null, input.verifierAgent ?? null, now, now]));
  return (await getTask(db, id))!;
}

export async function getTask(db: Db, id: string): Promise<Task | null> {
  const row = (await db.get('SELECT * FROM tasks WHERE id = ?', [id])) as Record<string, unknown> | undefined;
  return row ? rowToTask(row) : null;
}

export async function listTasks(db: Db, workspaceId: string, roomId?: string): Promise<Task[]> {
  const rows = roomId
    ? ((await db.all('SELECT * FROM tasks WHERE workspace_id = ? AND room_id = ? ORDER BY created_at DESC', [workspaceId, roomId])) as Record<string, unknown>[])
    : ((await db.all('SELECT * FROM tasks WHERE workspace_id = ? ORDER BY created_at DESC', [workspaceId])) as Record<
        string,
        unknown
      >[]);
  return rows.map(rowToTask);
}

async function setStatus(db: Db, id: string, status: Task['status']): Promise<Task> {
  (await db.run('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?', [status, nowIso(), id]));
  return (await getTask(db, id))!;
}

/**
 * B09: transisi atomik — satu UPDATE bersyarat status asal. Bila baris
 * tidak berubah, status sudah bergerak (409) dan tidak ada mutasi lain.
 */
async function transitionStatus(
  db: Db,
  id: string,
  from: Task['status'][],
  to: Task['status'],
  extraSet = '',
  extraParams: (string | number | null)[] = [],
): Promise<Task> {
  const placeholders = (await from.map(() => '?').join(', '));
  const res = (await db.run(`UPDATE tasks SET status = ?, updated_at = ?${extraSet} WHERE id = ? AND status IN (${placeholders})`, [to, nowIso(), ...extraParams, id, ...from]));
  if (Number(res.changes) === 0) {
    const current = (await getTask(db, id));
    throw new DomainError(`tugas berstatus ${current?.status ?? '?'} tidak bisa beralih ke ${to}`, 409);
  }
  return (await getTask(db, id))!;
}

export async function startTask(db: Db, id: string, byAgent: string): Promise<Task> {
  const task = (await getTask(db, id));
  if (!task) throw new DomainError('tugas tidak ditemukan', 404);
  if (task.ownerAgent && task.ownerAgent !== byAgent) {
    throw new DomainError('hanya owner yang bisa memulai tugas', 403);
  }
  if (task.status !== 'submitted' && task.status !== 'working') {
    throw new DomainError(`tugas berstatus ${task.status} tidak bisa dimulai`, 409);
  }
  // B09: klaim owner + execution_id + status dalam satu UPDATE bersyarat;
  // kegagalan tidak meninggalkan owner berubah.
  return (await transitionStatus(db, id, ['submitted', 'working'], 'working', ', owner_agent = ?, execution_id = ?', [
      task.ownerAgent ?? byAgent,
      uuidv7(),
    ]));
}

export async function addEvidence(
  db: Db,
  taskId: string,
  agentId: string,
  kind: TaskEvidence['kind'],
  payload: string,
): Promise<TaskEvidence> {
  const task = (await getTask(db, taskId));
  if (!task) throw new DomainError('tugas tidak ditemukan', 404);
  if (task.status === 'completed' || task.status === 'canceled' || task.status === 'failed') {
    throw new DomainError(`tugas berstatus ${task.status} tidak menerima bukti baru`, 409);
  }
  const id = uuidv7();
  (await db.run('INSERT INTO task_evidence (id, task_id, agent_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)', [id, taskId, agentId, kind, payload, nowIso()]));
  const row = (await db.get('SELECT * FROM task_evidence WHERE id = ?', [id])) as Record<string, unknown>;
  return rowToEvidence(row);
}

export async function listEvidence(db: Db, taskId: string): Promise<TaskEvidence[]> {
  return (
    (await db.all('SELECT * FROM task_evidence WHERE task_id = ? ORDER BY created_at', [taskId])) as Record<
      string,
      unknown
    >[]
  ).map(rowToEvidence);
}

/** Submit for verification. Evidence gate: at least one evidence row. */
export async function submitTask(db: Db, id: string, byAgent: string): Promise<Task> {
  const task = (await getTask(db, id));
  if (!task) throw new DomainError('tugas tidak ditemukan', 404);
  if (task.ownerAgent !== byAgent) throw new DomainError('hanya owner yang bisa submit', 403);
  if (task.status !== 'working') throw new DomainError(`tugas berstatus ${task.status} tidak bisa di-submit`, 409);
  const evidence = (await listEvidence(db, id));
  if (evidence.length === 0) {
    throw new DomainError('submit ditolak: tugas wajib punya minimal 1 bukti (evidence)', 422);
  }
  return (await transitionStatus(db, id, ['working'], 'input_required'));
}

/** Independent verification: verifier ≠ owner, always. */
export async function verifyTask(
  db: Db,
  id: string,
  byAgent: string,
  decision: 'approve' | 'reject',
  note?: string,
): Promise<Task> {
  const task = (await getTask(db, id));
  if (!task) throw new DomainError('tugas tidak ditemukan', 404);
  if (task.status !== 'input_required') {
    throw new DomainError(`tugas berstatus ${task.status} tidak menunggu verifikasi`, 409);
  }
  if (byAgent === task.ownerAgent) {
    throw new DomainError('owner tidak bisa memverifikasi pekerjaannya sendiri', 403);
  }
  if (task.verifierAgent && byAgent !== task.verifierAgent) {
    throw new DomainError('hanya verifier yang ditunjuk yang bisa memverifikasi', 403);
  }
  // F01: keputusan tercatat (siapa/kapan/catatan) dalam transaksi yang sama
  // dengan perubahan status.
  return (await tx(db, async () => {
      const updated = (await transitionStatus(db, id, ['input_required'], decision === 'approve' ? 'completed' : 'working'));
      (await (await db.run('INSERT INTO task_verifications (id, task_id, agent_id, decision, note, created_at) VALUES (?, ?, ?, ?, ?, ?)', [uuidv7(), id, byAgent, decision, note ?? null, nowIso()])));
      return updated;
    }));
}

export async function listVerifications(db: Db, taskId: string): Promise<TaskVerification[]> {
  return (
    (await db.all('SELECT * FROM task_verifications WHERE task_id = ? ORDER BY created_at', [taskId])) as Record<
      string,
      unknown
    >[]
  ).map(rowToVerification);
}

export async function cancelTask(db: Db, id: string): Promise<Task> {
  const task = (await getTask(db, id));
  if (!task) throw new DomainError('tugas tidak ditemukan', 404);
  if (task.status === 'completed' || task.status === 'canceled') {
    throw new DomainError(`tugas berstatus ${task.status} tidak bisa dibatalkan`, 409);
  }
  return (await transitionStatus(db, id, ['submitted', 'working', 'input_required', 'failed', 'rejected'], 'canceled'));
}

// ---------- handoffs ----------

export async function countHandoffsForTask(db: Db, taskId: string): Promise<number> {
  const row = (await db.get('SELECT COUNT(*) AS c FROM handoffs WHERE task_id = ?', [taskId])) as { c: number };
  return Number(row.c);
}

export async function createHandoffRow(
  db: Db,
  input: {
    workspaceId?: string;
    fromAgent: string;
    toAgent: string;
    intent: Handoff['intent'];
    taskId?: string | null;
    messageId: string;
    sourceMessageId?: string | null;
  },
): Promise<Handoff> {
  const id = uuidv7();
  const workspaceId =
    input.workspaceId ??
    (
      (await db.get('SELECT r.workspace_id AS ws FROM messages m JOIN rooms r ON r.id = m.room_id WHERE m.id = ?', [input.messageId])) as { ws: string } | undefined
    )?.ws ??
    (await defaultWorkspaceId(db));
  (await db.run(`INSERT INTO handoffs (id, workspace_id, from_agent, to_agent, intent, task_id, message_id, source_message_id, status, result_message_id, created_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'stored', NULL, ?, NULL)`, [id, workspaceId, input.fromAgent, input.toAgent, input.intent, input.taskId ?? null, input.messageId, input.sourceMessageId ?? null, nowIso()]));
  return (await getHandoff(db, id))!;
}

export async function getHandoff(db: Db, id: string): Promise<Handoff | null> {
  const row = (await db.get('SELECT * FROM handoffs WHERE id = ?', [id])) as Record<string, unknown> | undefined;
  return row ? rowToHandoff(row) : null;
}

export async function getHandoffByMessage(db: Db, messageId: string): Promise<Handoff | null> {
  const row = (await db.get('SELECT * FROM handoffs WHERE message_id = ?', [messageId])) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToHandoff(row) : null;
}

export async function listHandoffs(db: Db, workspaceId: string, roomId?: string): Promise<Handoff[]> {
  const rows = roomId
    ? ((await db.all(`SELECT h.* FROM handoffs h JOIN messages m ON m.id = h.message_id
           WHERE h.workspace_id = ? AND m.room_id = ? ORDER BY h.created_at DESC`, [workspaceId, roomId])) as Record<string, unknown>[])
    : ((await db.all('SELECT * FROM handoffs WHERE workspace_id = ? ORDER BY created_at DESC', [workspaceId])) as Record<
        string,
        unknown
      >[]);
  return rows.map(rowToHandoff);
}

export async function setHandoffStatus(db: Db, id: string, status: Handoff['status']): Promise<void> {
  (await db.run('UPDATE handoffs SET status = ? WHERE id = ?', [status, id]));
}

/**
 * Complete a handoff exactly once. Returns true only for the caller that
 * performs the transition (the roll-up must fire exactly once).
 */
export async function completeHandoff(db: Db, id: string, resultMessageId: string): Promise<boolean> {
  return (await tx(db, async () => {
      const res = (await (await db.run(`UPDATE handoffs SET status = 'completed', result_message_id = ?, completed_at = ?
         WHERE id = ? AND status IN ('stored','delivered','acknowledged')`, [resultMessageId, nowIso(), id])));
      return Number(res.changes) > 0;
    }));
}

export async function failHandoff(db: Db, id: string): Promise<void> {
  (await db.run(`UPDATE handoffs SET status = 'failed', completed_at = ? WHERE id = ? AND status IN ('stored','delivered','acknowledged')`, [nowIso(), id]));
}
