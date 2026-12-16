// F03 helpers: zero-fill, aggregation, and attribution markers for the
// agent usage history. Pure functions so they can be unit-tested.
import type { UsageHistory, UsageHistoryRow } from './types';

export interface DayTotals {
  date: string;
  measured: number;
  estimated: number;
  runs: number;
  /** Muse attribution not yet available for this day (pre-B11). */
  museUnavailable: boolean;
  /** Attribution started mid-day on this date. */
  partial: boolean;
}

export interface AgentTotals {
  agentId: string;
  measured: number;
  estimated: number;
  runs: number;
}

/** All YYYY-MM-DD dates from `from` to `to` inclusive. */
export function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  let cur = from;
  // Date-only arithmetic in UTC noon space avoids DST edges.
  while (cur <= to) {
    out.push(cur);
    const [y, m, d] = cur.split('-').map(Number);
    cur = new Date(Date.UTC(y, m - 1, d) + 86_400_000).toISOString().slice(0, 10);
  }
  return out;
}

export function rowMeasured(r: UsageHistoryRow): number {
  return r.tokensIn + r.tokensOut;
}

export function rowEstimated(r: UsageHistoryRow): number {
  return r.estTokensIn + r.estTokensOut;
}

/**
 * Zero-filled per-day totals across the full period. Days before
 * museAttributedFrom carry museUnavailable=true (their non-Muse data
 * is real; Muse attribution simply does not exist yet).
 */
export function dailyTotals(h: UsageHistory): DayTotals[] {
  const byDate = new Map<string, DayTotals>();
  for (const date of dateRange(h.from, h.to)) {
    byDate.set(date, {
      date,
      measured: 0,
      estimated: 0,
      runs: 0,
      museUnavailable: h.museAttributedFrom === null || date < h.museAttributedFrom,
      partial: h.museAttributionPartial && date === h.museAttributedFrom,
    });
  }
  for (const r of h.rows) {
    const day = byDate.get(r.date);
    if (!day) continue;
    day.measured += rowMeasured(r);
    day.estimated += rowEstimated(r);
    day.runs += r.runs;
  }
  return [...byDate.values()];
}

/** Per-agent totals over the period, busiest first. */
export function agentTotals(h: UsageHistory): AgentTotals[] {
  const byAgent = new Map<string, AgentTotals>();
  for (const r of h.rows) {
    const t = byAgent.get(r.agentId) ?? { agentId: r.agentId, measured: 0, estimated: 0, runs: 0 };
    t.measured += rowMeasured(r);
    t.estimated += rowEstimated(r);
    t.runs += r.runs;
    byAgent.set(r.agentId, t);
  }
  return [...byAgent.values()].sort((a, b) => b.measured + b.estimated - (a.measured + a.estimated));
}

/** Zero-filled rows for one agent (for the screen-reader table). */
export function agentDailyRows(h: UsageHistory, agentId: string): UsageHistoryRow[] {
  const byDate = new Map(h.rows.filter((r) => r.agentId === agentId).map((r) => [r.date, r]));
  return dateRange(h.from, h.to).map(
    (date) =>
      byDate.get(date) ?? { date, agentId, tokensIn: 0, tokensOut: 0, estTokensIn: 0, estTokensOut: 0, runs: 0 },
  );
}

/** True when any day in the period lacks Muse attribution. */
export function hasUnavailableDays(h: UsageHistory): boolean {
  return h.museAttributedFrom === null || h.from < h.museAttributedFrom;
}
