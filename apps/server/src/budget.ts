// Budget: worst-case reserve before a run, settle to actual after.
// Quota snapshots feed the pre-send guard (run rejected before burn).
import { nowIso, uuidv7, type QuotaSnapshot } from '@astamesh/core';
import type { Db } from './db.js';

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function reserve(
  db: Db,
  agentId: string,
  roomId: string | null,
  taskId: string | null,
  estIn: number,
  estOut: number,
): string {
  const id = uuidv7();
  db.prepare(
    `INSERT INTO usage_ledger (id, agent_id, room_id, task_id, kind, tokens_in, tokens_out, cost_est, ref_id, created_at)
     VALUES (?, ?, ?, ?, 'reserve', ?, ?, 0, NULL, ?)`,
  ).run(id, agentId, roomId, taskId, estIn, estOut, nowIso());
  return id;
}

export function settle(
  db: Db,
  reserveId: string,
  agentId: string,
  roomId: string | null,
  taskId: string | null,
  actualIn: number,
  actualOut: number,
): void {
  db.prepare(
    `INSERT INTO usage_ledger (id, agent_id, room_id, task_id, kind, tokens_in, tokens_out, cost_est, ref_id, created_at)
     VALUES (?, ?, ?, ?, 'settle', ?, ?, 0, ?, ?)`,
  ).run(uuidv7(), agentId, roomId, taskId, actualIn, actualOut, reserveId, nowIso());
}

export function release(db: Db, reserveId: string, agentId: string, roomId: string | null): void {
  db.prepare(
    `INSERT INTO usage_ledger (id, agent_id, room_id, task_id, kind, tokens_in, tokens_out, cost_est, ref_id, created_at)
     VALUES (?, ?, ?, NULL, 'release', 0, 0, 0, ?, ?)`,
  ).run(uuidv7(), agentId, roomId, reserveId, nowIso());
}

export function recordQuota(
  db: Db,
  agentId: string,
  remaining: number | null,
  resetAt: string | null,
  source: string,
): QuotaSnapshot {
  const takenAt = nowIso();
  db.prepare(
    'INSERT INTO quota_snapshots (id, agent_id, remaining, reset_at, source, taken_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(uuidv7(), agentId, remaining, resetAt, source, takenAt);
  return { agentId, remaining, resetAt, source, takenAt };
}

export function latestQuota(db: Db, agentId: string): QuotaSnapshot | null {
  const row = db
    .prepare('SELECT * FROM quota_snapshots WHERE agent_id = ? ORDER BY taken_at DESC LIMIT 1')
    .get(agentId) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    agentId: String(row.agent_id),
    remaining: row.remaining === null ? null : Number(row.remaining),
    resetAt: row.reset_at === null ? null : String(row.reset_at),
    source: String(row.source),
    takenAt: String(row.taken_at),
  };
}

/** Pre-send guard: true when the latest snapshot says the quota is exhausted. */
export function quotaExhausted(db: Db, agentId: string): boolean {
  const q = latestQuota(db, agentId);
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

export function usageSummary(db: Db): UsageSummaryRow[] {
  const rows = db
    .prepare(
      `SELECT agent_id, COALESCE(SUM(tokens_in),0) AS ti, COALESCE(SUM(tokens_out),0) AS to_, COUNT(*) AS runs
       FROM usage_ledger WHERE kind = 'settle' GROUP BY agent_id`,
    )
    .all() as Record<string, unknown>[];
  return rows.map((r) => ({
    agentId: String(r.agent_id),
    tokensIn: Number(r.ti),
    tokensOut: Number(r.to_),
    runs: Number(r.runs),
  }));
}
