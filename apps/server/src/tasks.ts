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

export function createTask(
  db: Db,
  input: {
    workspaceId?: string;
    roomId: string;
    title: string;
    contract?: Partial<TaskContract>;
    ownerAgent?: string | null;
    verifierAgent?: string | null;
  },
): Task {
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
    (db.prepare('SELECT workspace_id FROM rooms WHERE id = ?').get(input.roomId) as { workspace_id: string } | undefined)
      ?.workspace_id ??
    defaultWorkspaceId(db);
  db.prepare(
    `INSERT INTO tasks (id, workspace_id, room_id, title, contract, status, owner_agent, verifier_agent, execution_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'submitted', ?, ?, NULL, ?, ?)`,
  ).run(
    id,
    workspaceId,
    input.roomId,
    input.title,
    JSON.stringify(contract),
    input.ownerAgent ?? null,
    input.verifierAgent ?? null,
    now,
    now,
  );
  return getTask(db, id)!;
}

export function getTask(db: Db, id: string): Task | null {
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? rowToTask(row) : null;
}

export function listTasks(db: Db, workspaceId: string, roomId?: string): Task[] {
  const rows = roomId
    ? (db
        .prepare('SELECT * FROM tasks WHERE workspace_id = ? AND room_id = ? ORDER BY created_at DESC')
        .all(workspaceId, roomId) as Record<string, unknown>[])
    : (db.prepare('SELECT * FROM tasks WHERE workspace_id = ? ORDER BY created_at DESC').all(workspaceId) as Record<
        string,
        unknown
      >[]);
  return rows.map(rowToTask);
}

function setStatus(db: Db, id: string, status: Task['status']): Task {
  db.prepare('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?').run(status, nowIso(), id);
  return getTask(db, id)!;
}

/**
 * B09: transisi atomik — satu UPDATE bersyarat status asal. Bila baris
 * tidak berubah, status sudah bergerak (409) dan tidak ada mutasi lain.
 */
function transitionStatus(
  db: Db,
  id: string,
  from: Task['status'][],
  to: Task['status'],
  extraSet = '',
  extraParams: (string | number | null)[] = [],
): Task {
  const placeholders = from.map(() => '?').join(', ');
  const res = db
    .prepare(`UPDATE tasks SET status = ?, updated_at = ?${extraSet} WHERE id = ? AND status IN (${placeholders})`)
    .run(to, nowIso(), ...extraParams, id, ...from);
  if (Number(res.changes) === 0) {
    const current = getTask(db, id);
    throw new DomainError(`tugas berstatus ${current?.status ?? '?'} tidak bisa beralih ke ${to}`, 409);
  }
  return getTask(db, id)!;
}

export function startTask(db: Db, id: string, byAgent: string): Task {
  const task = getTask(db, id);
  if (!task) throw new DomainError('tugas tidak ditemukan', 404);
  if (task.ownerAgent && task.ownerAgent !== byAgent) {
    throw new DomainError('hanya owner yang bisa memulai tugas', 403);
  }
  if (task.status !== 'submitted' && task.status !== 'working') {
    throw new DomainError(`tugas berstatus ${task.status} tidak bisa dimulai`, 409);
  }
  // B09: klaim owner + execution_id + status dalam satu UPDATE bersyarat;
  // kegagalan tidak meninggalkan owner berubah.
  return transitionStatus(db, id, ['submitted', 'working'], 'working', ', owner_agent = ?, execution_id = ?', [
    task.ownerAgent ?? byAgent,
    uuidv7(),
  ]);
}

export function addEvidence(
  db: Db,
  taskId: string,
  agentId: string,
  kind: TaskEvidence['kind'],
  payload: string,
): TaskEvidence {
  const task = getTask(db, taskId);
  if (!task) throw new DomainError('tugas tidak ditemukan', 404);
  if (task.status === 'completed' || task.status === 'canceled' || task.status === 'failed') {
    throw new DomainError(`tugas berstatus ${task.status} tidak menerima bukti baru`, 409);
  }
  const id = uuidv7();
  db.prepare(
    'INSERT INTO task_evidence (id, task_id, agent_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, taskId, agentId, kind, payload, nowIso());
  const row = db.prepare('SELECT * FROM task_evidence WHERE id = ?').get(id) as Record<string, unknown>;
  return rowToEvidence(row);
}

export function listEvidence(db: Db, taskId: string): TaskEvidence[] {
  return (
    db.prepare('SELECT * FROM task_evidence WHERE task_id = ? ORDER BY created_at').all(taskId) as Record<
      string,
      unknown
    >[]
  ).map(rowToEvidence);
}

/** Submit for verification. Evidence gate: at least one evidence row. */
export function submitTask(db: Db, id: string, byAgent: string): Task {
  const task = getTask(db, id);
  if (!task) throw new DomainError('tugas tidak ditemukan', 404);
  if (task.ownerAgent !== byAgent) throw new DomainError('hanya owner yang bisa submit', 403);
  if (task.status !== 'working') throw new DomainError(`tugas berstatus ${task.status} tidak bisa di-submit`, 409);
  const evidence = listEvidence(db, id);
  if (evidence.length === 0) {
    throw new DomainError('submit ditolak: tugas wajib punya minimal 1 bukti (evidence)', 422);
  }
  return transitionStatus(db, id, ['working'], 'input_required');
}

/** Independent verification: verifier ≠ owner, always. */
export function verifyTask(
  db: Db,
  id: string,
  byAgent: string,
  decision: 'approve' | 'reject',
  note?: string,
): Task {
  const task = getTask(db, id);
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
  return tx(db, () => {
    const updated = transitionStatus(db, id, ['input_required'], decision === 'approve' ? 'completed' : 'working');
    db.prepare(
      'INSERT INTO task_verifications (id, task_id, agent_id, decision, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(uuidv7(), id, byAgent, decision, note ?? null, nowIso());
    return updated;
  });
}

export function listVerifications(db: Db, taskId: string): TaskVerification[] {
  return (
    db.prepare('SELECT * FROM task_verifications WHERE task_id = ? ORDER BY created_at').all(taskId) as Record<
      string,
      unknown
    >[]
  ).map(rowToVerification);
}

export function cancelTask(db: Db, id: string): Task {
  const task = getTask(db, id);
  if (!task) throw new DomainError('tugas tidak ditemukan', 404);
  if (task.status === 'completed' || task.status === 'canceled') {
    throw new DomainError(`tugas berstatus ${task.status} tidak bisa dibatalkan`, 409);
  }
  return transitionStatus(db, id, ['submitted', 'working', 'input_required', 'failed', 'rejected'], 'canceled');
}

// ---------- handoffs ----------

export function countHandoffsForTask(db: Db, taskId: string): number {
  const row = db.prepare('SELECT COUNT(*) AS c FROM handoffs WHERE task_id = ?').get(taskId) as { c: number };
  return Number(row.c);
}

export function createHandoffRow(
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
): Handoff {
  const id = uuidv7();
  const workspaceId =
    input.workspaceId ??
    (
      db
        .prepare('SELECT r.workspace_id AS ws FROM messages m JOIN rooms r ON r.id = m.room_id WHERE m.id = ?')
        .get(input.messageId) as { ws: string } | undefined
    )?.ws ??
    defaultWorkspaceId(db);
  db.prepare(
    `INSERT INTO handoffs (id, workspace_id, from_agent, to_agent, intent, task_id, message_id, source_message_id, status, result_message_id, created_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'stored', NULL, ?, NULL)`,
  ).run(id, workspaceId, input.fromAgent, input.toAgent, input.intent, input.taskId ?? null, input.messageId, input.sourceMessageId ?? null, nowIso());
  return getHandoff(db, id)!;
}

export function getHandoff(db: Db, id: string): Handoff | null {
  const row = db.prepare('SELECT * FROM handoffs WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? rowToHandoff(row) : null;
}

export function getHandoffByMessage(db: Db, messageId: string): Handoff | null {
  const row = db.prepare('SELECT * FROM handoffs WHERE message_id = ?').get(messageId) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToHandoff(row) : null;
}

export function listHandoffs(db: Db, workspaceId: string, roomId?: string): Handoff[] {
  const rows = roomId
    ? (db
        .prepare(
          `SELECT h.* FROM handoffs h JOIN messages m ON m.id = h.message_id
           WHERE h.workspace_id = ? AND m.room_id = ? ORDER BY h.created_at DESC`,
        )
        .all(workspaceId, roomId) as Record<string, unknown>[])
    : (db.prepare('SELECT * FROM handoffs WHERE workspace_id = ? ORDER BY created_at DESC').all(workspaceId) as Record<
        string,
        unknown
      >[]);
  return rows.map(rowToHandoff);
}

export function setHandoffStatus(db: Db, id: string, status: Handoff['status']): void {
  db.prepare('UPDATE handoffs SET status = ? WHERE id = ?').run(status, id);
}

/**
 * Complete a handoff exactly once. Returns true only for the caller that
 * performs the transition (the roll-up must fire exactly once).
 */
export function completeHandoff(db: Db, id: string, resultMessageId: string): boolean {
  return tx(db, () => {
    const res = db
      .prepare(
        `UPDATE handoffs SET status = 'completed', result_message_id = ?, completed_at = ?
         WHERE id = ? AND status IN ('stored','delivered','acknowledged')`,
      )
      .run(resultMessageId, nowIso(), id);
    return Number(res.changes) > 0;
  });
}

export function failHandoff(db: Db, id: string): void {
  db.prepare(
    `UPDATE handoffs SET status = 'failed', completed_at = ? WHERE id = ? AND status IN ('stored','delivered','acknowledged')`,
  ).run(nowIso(), id);
}
