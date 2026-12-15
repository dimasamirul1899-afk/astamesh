// Per-agent daily token usage for API/CLI brains.
//
// Measured provider counts and chars/4 estimates are stored in separate
// columns so the UI can label estimates honestly. Muse-session agents are
// tracked per account in muse_usage_daily (see muse-accounts.ts) and merged
// into the summary here; the hub never records them into this table.
import { nowIso, type TokenUsage } from '@astamesh/core';
import type { Db } from './db.js';

export interface SplitUsage {
  tokensIn: number;
  tokensOut: number;
  estTokensIn: number;
  estTokensOut: number;
}

export function jakartaToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(now);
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

export function recordAgentUsage(db: Db, agentId: string, split: SplitUsage): void {
  try {
    db.prepare(
      `INSERT INTO agent_usage_daily (agent_id, date, tokens_in, tokens_out, est_tokens_in, est_tokens_out, runs, last_active_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)
       ON CONFLICT(agent_id, date) DO UPDATE SET
         tokens_in = tokens_in + excluded.tokens_in,
         tokens_out = tokens_out + excluded.tokens_out,
         est_tokens_in = est_tokens_in + excluded.est_tokens_in,
         est_tokens_out = est_tokens_out + excluded.est_tokens_out,
         runs = runs + 1,
         last_active_at = excluded.last_active_at`,
    ).run(
      agentId,
      jakartaToday(),
      split.tokensIn,
      split.tokensOut,
      split.estTokensIn,
      split.estTokensOut,
      nowIso(),
    );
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
 * Today's usage per agent in a workspace: agent_usage_daily for API/CLI
 * brains merged with muse_usage_daily (estimates) for muse-session agents.
 */
export function agentUsageToday(db: Db, workspaceId: string): AgentUsageTodayRow[] {
  const today = jakartaToday();
  const byAgent = new Map<string, AgentUsageTodayRow>();
  const blank = (agentId: string): AgentUsageTodayRow => ({
    agentId,
    tokensIn: 0,
    tokensOut: 0,
    estTokensIn: 0,
    estTokensOut: 0,
    estimated: false,
    runs: 0,
  });

  const apiRows = db
    .prepare(
      `SELECT u.agent_id AS agent_id, u.tokens_in AS ti, u.tokens_out AS to_,
              u.est_tokens_in AS eti, u.est_tokens_out AS eto, u.runs AS runs
       FROM agent_usage_daily u
       JOIN agents a ON a.id = u.agent_id
       WHERE a.workspace_id = ? AND u.date = ?`,
    )
    .all(workspaceId, today) as Record<string, unknown>[];
  for (const r of apiRows) {
    const row = blank(String(r.agent_id));
    row.tokensIn = Number(r.ti);
    row.tokensOut = Number(r.to_);
    row.estTokensIn = Number(r.eti);
    row.estTokensOut = Number(r.eto);
    row.runs = Number(r.runs);
    byAgent.set(row.agentId, row);
  }

  // Muse-session agents: usage lives per account in muse_usage_daily.
  const museAgents = db
    .prepare(
      `SELECT id, brain_config FROM agents
       WHERE workspace_id = ? AND brain_type = 'muse-session'`,
    )
    .all(workspaceId) as { id: string; brain_config: string }[];
  for (const a of museAgents) {
    let accountId = '';
    try {
      accountId = String((JSON.parse(a.brain_config) as { accountId?: string }).accountId ?? '');
    } catch {
      accountId = '';
    }
    if (!accountId) continue;
    const u = db
      .prepare(
        `SELECT COALESCE(tokens_in_est,0) AS ti, COALESCE(tokens_out_est,0) AS to_, COALESCE(messages,0) AS m
         FROM muse_usage_daily WHERE account_id = ? AND date = ?`,
      )
      .get(accountId, today) as { ti: number; to_: number; m: number } | undefined;
    if (!u) continue;
    const row = byAgent.get(a.id) ?? blank(a.id);
    row.estTokensIn += Number(u.ti);
    row.estTokensOut += Number(u.to_);
    row.runs += Number(u.m);
    byAgent.set(a.id, row);
  }

  for (const row of byAgent.values()) {
    row.estimated = row.estTokensIn + row.estTokensOut > 0;
  }
  return [...byAgent.values()];
}
