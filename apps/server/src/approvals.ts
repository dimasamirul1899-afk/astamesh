// Approvals: bound to a hash of action+params, executed exactly once.
import { createHash } from 'node:crypto';
import { nowIso, uuidv7, type Approval, type ApprovalAction } from '@astamesh/core';
import { defaultWorkspaceId, rowToApproval, type Db } from './db.js';

async function deriveWorkspaceId(db: Db, roomId: string | null | undefined, agentId: string): Promise<string> {
  if (roomId) {
    const row = (await db.get('SELECT workspace_id FROM rooms WHERE id = ?', [roomId])) as
      | { workspace_id: string }
      | undefined;
    if (row?.workspace_id) return row.workspace_id;
  }
  const agent = (await db.get('SELECT workspace_id FROM agents WHERE id = ?', [agentId])) as
    | { workspace_id: string }
    | undefined;
  return agent?.workspace_id ?? (await defaultWorkspaceId(db));
}

// Volatile routing context (which message triggered the request) is not part
// of the approved action itself — excluding it keeps standing approvals stable.
const VOLATILE_PARAM_KEYS = new Set(['triggerMessageId', 'messageId']);

export function hashAction(action: ApprovalAction): string {
  const params = { ...action.params };
  // B04: izin CLI bersifat per permintaan — pemicu berbeda berarti
  // persetujuan berbeda, jadi triggerMessageId ikut di-hash untuk cli.run.
  for (const k of VOLATILE_PARAM_KEYS) {
    if (action.type === 'cli.run' && k === 'triggerMessageId') continue;
    delete params[k];
  }
  const canonical = JSON.stringify({ type: action.type, params: sortKeys(params) });
  return createHash('sha256').update(canonical).digest('hex');
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      out[k] = sortKeys((value as Record<string, unknown>)[k]);
    }
    return out;
  }
  return value;
}

export async function requestApproval(
  db: Db,
  input: {
    workspaceId?: string;
    roomId?: string | null;
    requestedBy: string;
    action: ApprovalAction;
    expiresAt?: string | null;
  },
): Promise<Approval> {
  const workspaceId = input.workspaceId ?? (await deriveWorkspaceId(db, input.roomId, input.requestedBy));
  const hash = (await hashAction(input.action));
  const existing = (await db.get("SELECT * FROM approvals WHERE workspace_id = ? AND action_hash = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1", [workspaceId, hash])) as Record<string, unknown> | undefined;
  if (existing) {
    // Same action already pending: refresh volatile context (latest trigger).
    (await db.run('UPDATE approvals SET action = ? WHERE id = ?', [JSON.stringify(input.action), String(existing.id)]));
    return (await getApproval(db, String(existing.id)))!;
  }
  const id = uuidv7();
  (await db.run(`INSERT INTO approvals (id, workspace_id, room_id, requested_by, action_hash, action, status, decided_by, created_at, expires_at, executed_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?, NULL)`, [id, workspaceId, input.roomId ?? null, input.requestedBy, hash, JSON.stringify(input.action), nowIso(), input.expiresAt ?? null]));
  return (await getApproval(db, id))!;
}

export async function getApproval(db: Db, id: string): Promise<Approval | null> {
  const row = (await db.get('SELECT * FROM approvals WHERE id = ?', [id])) as Record<string, unknown> | undefined;
  return row ? rowToApproval(row) : null;
}

export async function listApprovals(db: Db, workspaceId: string, status?: string): Promise<Approval[]> {
  const rows = status
    ? ((await db.all('SELECT * FROM approvals WHERE workspace_id = ? AND status = ? ORDER BY created_at DESC', [workspaceId, status])) as Record<string, unknown>[])
    : ((await db.all('SELECT * FROM approvals WHERE workspace_id = ? ORDER BY created_at DESC', [workspaceId])) as Record<
        string,
        unknown
      >[]);
  return rows.map(rowToApproval);
}

export async function decideApproval(
  db: Db,
  id: string,
  decision: 'approve' | 'reject',
  decidedBy: string,
): Promise<Approval | null> {
  // B04: persetujuan yang melewati tenggat tidak bisa diputuskan lagi;
  // tandai kedaluwarsa agar UI menampilkan status yang jelas.
  const expired = (await db.run("UPDATE approvals SET status = 'expired' WHERE id = ? AND status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ?", [id, nowIso()]));
  if (Number(expired.changes) > 0) return (await getApproval(db, id));
  const res = (await db.run("UPDATE approvals SET status = ?, decided_by = ? WHERE id = ? AND status = 'pending'", [decision === 'approve' ? 'approved' : 'rejected', decidedBy, id]));
  if (Number(res.changes) === 0) return null;
  return (await getApproval(db, id));
}

/** Mark executed exactly once; returns true only for the first caller. */
export async function markExecuted(db: Db, id: string): Promise<boolean> {
  const res = (await db.run("UPDATE approvals SET executed_at = ? WHERE id = ? AND status = 'approved' AND executed_at IS NULL", [nowIso(), id]));
  return Number(res.changes) > 0;
}

/**
 * Standing approval lookup (used for CLI brains: an approved approval for
 * the exact agent+command hash permits runs until the command changes).
 */
export async function hasStandingApproval(db: Db, workspaceId: string, action: ApprovalAction): Promise<boolean> {
  const row = (await db.get("SELECT id FROM approvals WHERE workspace_id = ? AND action_hash = ? AND status = 'approved' AND (expires_at IS NULL OR expires_at > ?) LIMIT 1", [workspaceId, hashAction(action), nowIso()])) as { id: string } | undefined;
  return !!row;
}
