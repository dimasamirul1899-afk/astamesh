// Per-agent daily token usage for every brain type.
//
// Measured provider counts and chars/4 estimates are stored in separate
// columns so the UI can label estimates honestly. Since B11 every
// attributable execution — Muse-session included — is recorded here by
// the hub with the executing agent's ID and the execution date.
// muse_usage_daily remains the account-level view (attempts and usage
// that cannot be attributed to an agent) and is NEVER copied into
// agent stats: two agents sharing one Muse account must not each
// inherit the account total.
import { nowIso, type TokenUsage } from '@astamesh/core';
import { getMeta, setMeta, type Db } from './db.js';

export interface SplitUsage {
  tokensIn: number;
  tokensOut: number;
  estTokensIn: number;
  estTokensOut: number;
}

export function jakartaToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(now);
}

/** Add (or subtract) whole days to a YYYY-MM-DD Jakarta calendar date. */
export function jakartaDateAdd(date: string, deltaDays: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const t = Date.UTC(y, m - 1, d) + deltaDays * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** Inclusive Jakarta date range ending today, `days` long. */
export function jakartaRange(days: number, now = new Date()): { from: string; to: string } {
  const to = jakartaToday(now);
  return { from: jakartaDateAdd(to, -(days - 1)), to };
}

/**
 * Normalize a brain's TokenUsage into measured vs estimated parts.
 * Legacy brains that set `estimated: true` with plain tokensIn/tokensOut
 * have those counts treated as estimates. A run with no counts at all
 * falls back to the supplied chars/4 estimates.
 */
export function splitUsage(
  usage: TokenUsage | undefined,
  fallbackIn: number,
  fallbackOut: number,
): SplitUsage {
  if (!usage) {
    return { tokensIn: 0, tokensOut: 0, estTokensIn: fallbackIn, estTokensOut: fallbackOut };
  }
  const hasSplit = usage.estTokensIn !== undefined || usage.estTokensOut !== undefined;
  let split: SplitUsage;
  if (hasSplit) {
    split = {
      tokensIn: usage.tokensIn ?? 0,
      tokensOut: usage.tokensOut ?? 0,
      estTokensIn: usage.estTokensIn ?? 0,
      estTokensOut: usage.estTokensOut ?? 0,
    };
  } else if (usage.estimated) {
    split = {
      tokensIn: 0,
      tokensOut: 0,
      estTokensIn: usage.tokensIn ?? 0,
      estTokensOut: usage.tokensOut ?? 0,
    };
  } else {
    split = {
      tokensIn: usage.tokensIn ?? 0,
      tokensOut: usage.tokensOut ?? 0,
      estTokensIn: 0,
      estTokensOut: 0,
    };
  }
  if (split.tokensIn + split.tokensOut + split.estTokensIn + split.estTokensOut === 0) {
    split.estTokensIn = fallbackIn;
    split.estTokensOut = fallbackOut;
  }
  return split;
}

export async function recordAgentUsage(db: Db, agentId: string, split: SplitUsage, now = new Date()): Promise<void> {
  try {
    (await db.run(`INSERT INTO agent_usage_daily (agent_id, date, tokens_in, tokens_out, est_tokens_in, est_tokens_out, runs, last_active_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)
       ON CONFLICT(agent_id, date) DO UPDATE SET
         tokens_in = agent_usage_daily.tokens_in + excluded.tokens_in,
         tokens_out = agent_usage_daily.tokens_out + excluded.tokens_out,
         est_tokens_in = agent_usage_daily.est_tokens_in + excluded.est_tokens_in,
         est_tokens_out = agent_usage_daily.est_tokens_out + excluded.est_tokens_out,
         runs = agent_usage_daily.runs + 1,
         last_active_at = excluded.last_active_at`, [agentId, jakartaToday(now), split.tokensIn, split.tokensOut, split.estTokensIn, split.estTokensOut, nowIso()]));
  } catch {
    // Usage accounting must never break a room run.
  }
}

export interface AgentUsageTodayRow {
  agentId: string;
  tokensIn: number;
  tokensOut: number;
  estTokensIn: number;
  estTokensOut: number;
  /** True when today's numbers include any estimated part. */
  estimated: boolean;
  runs: number;
}

/**
 * Today's attributable usage per agent in a workspace, from
 * agent_usage_daily only. Muse account aggregates are deliberately
 * NOT merged in (B11): they live in the account view
 * (muse_usage_daily via the account endpoints).
 */
export async function agentUsageToday(db: Db, workspaceId: string, now = new Date()): Promise<AgentUsageTodayRow[]> {
  const today = jakartaToday(now);
  const rows = (await db.all(`SELECT u.agent_id AS agent_id, u.tokens_in AS ti, u.tokens_out AS to_,
              u.est_tokens_in AS eti, u.est_tokens_out AS eto, u.runs AS runs
       FROM agent_usage_daily u
       JOIN agents a ON a.id = u.agent_id
       WHERE a.workspace_id = ? AND u.date = ?`, [workspaceId, today])) as Record<string, unknown>[];
  return rows.map((r) => {
    const estTokensIn = Number(r.eti);
    const estTokensOut = Number(r.eto);
    return {
      agentId: String(r.agent_id),
      tokensIn: Number(r.ti),
      tokensOut: Number(r.to_),
      estTokensIn,
      estTokensOut,
      estimated: estTokensIn + estTokensOut > 0,
      runs: Number(r.runs),
    };
  });
}

// ---------- Muse attribution transition (B11/F03) ----------

export const MUSE_ATTRIBUTED_FROM_KEY = 'muse_attributed_from';
export const MUSE_ATTRIBUTED_FROM_AT_KEY = 'muse_attributed_from_at';

export interface MuseAttribution {
  /** First Jakarta date with per-agent Muse attribution, or null. */
  attributedFrom: string | null;
  /** ISO timestamp the attribution recording started. */
  attributedFromAt: string | null;
  /** True when attribution started mid-day on attributedFrom. */
  partialFirstDay: boolean;
}

export async function museAttribution(db: Db): Promise<MuseAttribution> {
  const attributedFrom = (await getMeta(db, MUSE_ATTRIBUTED_FROM_KEY));
  const attributedFromAt = (await getMeta(db, MUSE_ATTRIBUTED_FROM_AT_KEY));
  let partialFirstDay = false;
  if (attributedFrom && attributedFromAt) {
    const at = new Date(attributedFromAt);
    const time = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Jakarta',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(at);
    partialFirstDay = jakartaToday(at) === attributedFrom && time !== '00:00:00';
  }
  return { attributedFrom, attributedFromAt, partialFirstDay };
}

/**
 * Stamp the attribution start once (idempotent). Called from the DB
 * migration so the transition date survives restarts; historical
 * account aggregates are never backfilled into agents.
 */
export async function ensureMuseAttribution(db: Db, now = new Date()): Promise<void> {
  if ((await getMeta(db, MUSE_ATTRIBUTED_FROM_KEY))) return;
  (await setMeta(db, MUSE_ATTRIBUTED_FROM_KEY, jakartaToday(now)));
  (await setMeta(db, MUSE_ATTRIBUTED_FROM_AT_KEY, now.toISOString()));
}

// ---------- usage history (F03) ----------

export interface UsageHistoryRow {
  date: string;
  agentId: string;
  tokensIn: number;
  tokensOut: number;
  estTokensIn: number;
  estTokensOut: number;
  runs: number;
}

export interface UsageHistory {
  timeZone: 'Asia/Jakarta';
  from: string;
  to: string;
  museAttributedFrom: string | null;
  /** True when museAttributedFrom falls inside the range and began mid-day. */
  museAttributionPartial: boolean;
  rows: UsageHistoryRow[];
}

/**
 * Per-day per-agent usage for the last `days` Jakarta days (today
 * included). One query: agent_usage_daily JOIN agents scoped to the
 * workspace, the date range, and optionally one agent. Deleted agents
 * simply have no joined rows (scope is registered agents only).
 */
export async function usageHistory(
  db: Db,
  workspaceId: string,
  days: number,
  agentId?: string,
  now = new Date(),
): Promise<UsageHistory> {
  const { from, to } = jakartaRange(days, now);
  const rows = (await db.all(`SELECT u.date AS date, u.agent_id AS agent_id, u.tokens_in AS ti, u.tokens_out AS to_,
              u.est_tokens_in AS eti, u.est_tokens_out AS eto, u.runs AS runs
       FROM agent_usage_daily u
       JOIN agents a ON a.id = u.agent_id
       WHERE a.workspace_id = ? AND u.date BETWEEN ? AND ?${agentId ? ' AND u.agent_id = ?' : ''}
       ORDER BY u.date, u.agent_id`, [...(agentId ? [workspaceId, from, to, agentId] : [workspaceId, from, to])])) as Record<string, unknown>[];
  const attribution = (await museAttribution(db));
  return {
    timeZone: 'Asia/Jakarta',
    from,
    to,
    museAttributedFrom: attribution.attributedFrom,
    museAttributionPartial:
      attribution.partialFirstDay &&
      attribution.attributedFrom !== null &&
      attribution.attributedFrom >= from &&
      attribution.attributedFrom <= to,
    rows: rows.map((r) => ({
      date: String(r.date),
      agentId: String(r.agent_id),
      tokensIn: Number(r.ti),
      tokensOut: Number(r.to_),
      estTokensIn: Number(r.eti),
      estTokensOut: Number(r.eto),
      runs: Number(r.runs),
    })),
  };
}
