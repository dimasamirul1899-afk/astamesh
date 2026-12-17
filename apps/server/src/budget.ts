// Budget: worst-case reserve before a run, settle to actual after.
// Quota snapshots feed the pre-send guard (run rejected before burn).
import { nowIso, uuidv7, type QuotaSnapshot } from '@astamesh/core';
import { defaultWorkspaceId, type Db } from './db.js';

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

async function agentWorkspaceId(db: Db, agentId: string): Promise<string> {
  const row = (await db.get('SELECT workspace_id FROM agents WHERE id = ?', [agentId])) as
    | { workspace_id: string }
    | undefined;
  return row?.workspace_id ?? (await defaultWorkspaceId(db));
}

export async function reserve(
  db: Db,
  agentId: string,
  roomId: string | null,
  taskId: string | null,
  estIn: number,
  estOut: number,
): Promise<string> {
  const id = uuidv7();
  (await db.run(`INSERT INTO usage_ledger (id, workspace_id, agent_id, room_id, task_id, kind, tokens_in, tokens_out, cost_est, ref_id, created_at)
     VALUES (?, ?, ?, ?, ?, 'reserve', ?, ?, 0, NULL, ?)`, [id, (await agentWorkspaceId(db, agentId)), agentId, roomId, taskId, estIn, estOut, nowIso()]));
  return id;
}

export async function settle(
  db: Db,
  reserveId: string,
  agentId: string,
  roomId: string | null,
  taskId: string | null,
  actualIn: number,
  actualOut: number,
): Promise<void> {
  (await db.run(`INSERT INTO usage_ledger (id, workspace_id, agent_id, room_id, task_id, kind, tokens_in, tokens_out, cost_est, ref_id, created_at)
     VALUES (?, ?, ?, ?, ?, 'settle', ?, ?, 0, ?, ?)`, [uuidv7(), (await agentWorkspaceId(db, agentId)), agentId, roomId, taskId, actualIn, actualOut, reserveId, nowIso()]));
}

export async function release(db: Db, reserveId: string, agentId: string, roomId: string | null): Promise<void> {
  (await db.run(`INSERT INTO usage_ledger (id, workspace_id, agent_id, room_id, task_id, kind, tokens_in, tokens_out, cost_est, ref_id, created_at)
     VALUES (?, ?, ?, ?, NULL, 'release', 0, 0, 0, ?, ?)`, [uuidv7(), (await agentWorkspaceId(db, agentId)), agentId, roomId, reserveId, nowIso()]));
}

export async function recordQuota(
  db: Db,
  agentId: string,
  remaining: number | null,
  resetAt: string | null,
  source: string,
): Promise<QuotaSnapshot> {
  const takenAt = nowIso();
  const workspaceId = (await agentWorkspaceId(db, agentId));
  (await db.run('INSERT INTO quota_snapshots (id, workspace_id, agent_id, remaining, reset_at, source, taken_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [uuidv7(), workspaceId, agentId, remaining, resetAt, source, takenAt]));
  return { workspaceId, agentId, remaining, resetAt, source, takenAt };
}

export async function latestQuota(db: Db, agentId: string): Promise<QuotaSnapshot | null> {
  const row = (await db.get('SELECT * FROM quota_snapshots WHERE agent_id = ? ORDER BY taken_at DESC LIMIT 1', [agentId])) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    workspaceId: String(row.workspace_id ?? ''),
    agentId: String(row.agent_id),
    remaining: row.remaining === null ? null : Number(row.remaining),
    resetAt: row.reset_at === null ? null : String(row.reset_at),
    source: String(row.source),
    takenAt: String(row.taken_at),
  };
}

/** Pre-send guard: true when the latest snapshot says the quota is exhausted. */
export async function quotaExhausted(db: Db, agentId: string): Promise<boolean> {
  const q = (await latestQuota(db, agentId));
  if (!q || q.remaining === null) return false;
  if (q.resetAt && Date.parse(q.resetAt) <= Date.now()) return false;
  return q.remaining <= 0;
}

export interface UsageSummaryRow {
  agentId: string;
  tokensIn: number;
  tokensOut: number;
  runs: number;
}

export async function usageSummary(db: Db, workspaceId: string): Promise<UsageSummaryRow[]> {
  const rows = (await db.all(`SELECT agent_id, COALESCE(SUM(tokens_in),0) AS ti, COALESCE(SUM(tokens_out),0) AS to_, COUNT(*) AS runs
       FROM usage_ledger WHERE workspace_id = ? AND kind = 'settle' GROUP BY agent_id`, [workspaceId])) as Record<string, unknown>[];
  return rows.map((r) => ({
    agentId: String(r.agent_id),
    tokensIn: Number(r.ti),
    tokensOut: Number(r.to_),
    runs: Number(r.runs),
  }));
}
