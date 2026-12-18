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

/**
 * Workspace untuk baris ledger: pemanggil yang sudah memuat agent
 * meneruskan workspaceId agar tidak ada SELECT ulang per run.
 */
async function ledgerWorkspaceId(db: Db, agentId: string, workspaceId?: string): Promise<string> {
  return workspaceId ?? (await agentWorkspaceId(db, agentId));
}

export async function reserve(
  db: Db,
  agentId: string,
  roomId: string | null,
  taskId: string | null,
  estIn: number,
  estOut: number,
  workspaceId?: string,
): Promise<string> {
  const id = uuidv7();
  (await db.run(`INSERT INTO usage_ledger (id, workspace_id, agent_id, room_id, task_id, kind, tokens_in, tokens_out, cost_est, ref_id, created_at)
     VALUES (?, ?, ?, ?, ?, 'reserve', ?, ?, 0, NULL, ?)`, [id, (await ledgerWorkspaceId(db, agentId, workspaceId)), agentId, roomId, taskId, estIn, estOut, nowIso()]));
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
  workspaceId?: string,
): Promise<void> {
  (await db.run(`INSERT INTO usage_ledger (id, workspace_id, agent_id, room_id, task_id, kind, tokens_in, tokens_out, cost_est, ref_id, created_at)
     VALUES (?, ?, ?, ?, ?, 'settle', ?, ?, 0, ?, ?)`, [uuidv7(), (await ledgerWorkspaceId(db, agentId, workspaceId)), agentId, roomId, taskId, actualIn, actualOut, reserveId, nowIso()]));
}

export async function release(db: Db, reserveId: string, agentId: string, roomId: string | null, workspaceId?: string): Promise<void> {
  (await db.run(`INSERT INTO usage_ledger (id, workspace_id, agent_id, room_id, task_id, kind, tokens_in, tokens_out, cost_est, ref_id, created_at)
     VALUES (?, ?, ?, ?, NULL, 'release', 0, 0, 0, ?, ?)`, [uuidv7(), (await ledgerWorkspaceId(db, agentId, workspaceId)), agentId, roomId, reserveId, nowIso()]));
}

export async function recordQuota(
  db: Db,
  agentId: string,
  remaining: number | null,
  resetAt: string | null,
  source: string,
  workspaceId?: string,
): Promise<QuotaSnapshot> {
  const takenAt = nowIso();
  workspaceId = (await ledgerWorkspaceId(db, agentId, workspaceId));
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

/**
 * quotaExhausted untuk banyak agent dalam satu query (snapshot
 * terakhir per agent): jalur routing memeriksa seluruh antrean
 * kandidat tanpa satu SELECT per kandidat.
 */
export async function quotaExhaustedMany(db: Db, agentIds: string[]): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  const unique = [...new Set(agentIds)];
  if (unique.length === 0) return out;
  for (const id of unique) out.set(id, false);
  const rows = (await db.all(
    `SELECT q.agent_id, q.remaining, q.reset_at FROM quota_snapshots q
      WHERE q.agent_id IN (${unique.map(() => '?').join(', ')})
        AND q.taken_at = (SELECT MAX(taken_at) FROM quota_snapshots WHERE agent_id = q.agent_id)`,
    unique,
  )) as Record<string, unknown>[];
  const seen = new Set<string>();
  for (const row of rows) {
    const agentId = String(row.agent_id);
    if (seen.has(agentId)) continue;
    seen.add(agentId);
    const remaining = row.remaining === null ? null : Number(row.remaining);
    if (remaining === null) continue;
    const resetAt = row.reset_at === null ? null : String(row.reset_at);
    if (resetAt && Date.parse(resetAt) <= Date.now()) continue;
    out.set(agentId, remaining <= 0);
  }
  return out;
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
