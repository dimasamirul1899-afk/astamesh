// Approvals: bound to a hash of action+params, executed exactly once.
import { createHash } from 'node:crypto';
import { nowIso, uuidv7, type Approval, type ApprovalAction } from '@astamesh/core';
import { rowToApproval, type Db } from './db.js';

// Volatile routing context (which message triggered the request) is not part
// of the approved action itself — excluding it keeps standing approvals stable.
const VOLATILE_PARAM_KEYS = new Set(['triggerMessageId', 'messageId']);

export function hashAction(action: ApprovalAction): string {
  const params = { ...action.params };
  for (const k of VOLATILE_PARAM_KEYS) delete params[k];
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

export function requestApproval(
  db: Db,
  input: { roomId?: string | null; requestedBy: string; action: ApprovalAction; expiresAt?: string | null },
): Approval {
  const hash = hashAction(input.action);
  const existing = db
    .prepare("SELECT * FROM approvals WHERE action_hash = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1")
    .get(hash) as Record<string, unknown> | undefined;
  if (existing) {
    // Same action already pending: refresh volatile context (latest trigger).
    db.prepare('UPDATE approvals SET action = ? WHERE id = ?').run(JSON.stringify(input.action), String(existing.id));
    return getApproval(db, String(existing.id))!;
  }
  const id = uuidv7();
  db.prepare(
    `INSERT INTO approvals (id, room_id, requested_by, action_hash, action, status, decided_by, created_at, expires_at, executed_at)
     VALUES (?, ?, ?, ?, ?, 'pending', NULL, ?, ?, NULL)`,
  ).run(id, input.roomId ?? null, input.requestedBy, hash, JSON.stringify(input.action), nowIso(), input.expiresAt ?? null);
  return getApproval(db, id)!;
}

export function getApproval(db: Db, id: string): Approval | null {
  const row = db.prepare('SELECT * FROM approvals WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? rowToApproval(row) : null;
}

export function listApprovals(db: Db, status?: string): Approval[] {
  const rows = status
    ? (db.prepare('SELECT * FROM approvals WHERE status = ? ORDER BY created_at DESC').all(status) as Record<
        string,
        unknown
      >[])
    : (db.prepare('SELECT * FROM approvals ORDER BY created_at DESC').all() as Record<string, unknown>[]);
  return rows.map(rowToApproval);
}

export function decideApproval(
  db: Db,
  id: string,
  decision: 'approve' | 'reject',
  decidedBy: string,
): Approval | null {
  const res = db
    .prepare("UPDATE approvals SET status = ?, decided_by = ? WHERE id = ? AND status = 'pending'")
    .run(decision === 'approve' ? 'approved' : 'rejected', decidedBy, id);
  if (Number(res.changes) === 0) return null;
  return getApproval(db, id);
}

/** Mark executed exactly once; returns true only for the first caller. */
export function markExecuted(db: Db, id: string): boolean {
  const res = db
    .prepare("UPDATE approvals SET executed_at = ? WHERE id = ? AND status = 'approved' AND executed_at IS NULL")
    .run(nowIso(), id);
  return Number(res.changes) > 0;
}

/**
 * Standing approval lookup (used for CLI brains: an approved approval for
 * the exact agent+command hash permits runs until the command changes).
 */
export function hasStandingApproval(db: Db, action: ApprovalAction): boolean {
  const row = db
    .prepare("SELECT id FROM approvals WHERE action_hash = ? AND status = 'approved' LIMIT 1")
    .get(hashAction(action)) as { id: string } | undefined;
  return !!row;
}
