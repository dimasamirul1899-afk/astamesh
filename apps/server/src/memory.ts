// Three-layer memory: context items (FTS5 + composite score), knowledge
// (propose → owner review). Supersede, never overwrite.
import {
  bm25ToRelevance,
  nowIso,
  scoreMemoryItem,
  uuidv7,
  type ContextItem,
  type KnowledgeEntry,
} from '@astamesh/core';
import { defaultWorkspaceId, rowToContextItem, rowToKnowledge, tx, type Db } from './db.js';

export interface WriteMemoryInput {
  workspaceId?: string;
  scope: string;
  kind?: ContextItem['kind'];
  text: string;
  subject?: string | null;
  predicate?: string | null;
  object?: string | null;
  evidenceRank?: ContextItem['evidenceRank'];
  importance?: number;
  keywords?: string[];
  sourceMessageId?: string | null;
  supersedesId?: string | null;
}

export async function writeContextItem(db: Db, input: WriteMemoryInput): Promise<ContextItem> {
  return (await tx(db, async () => {
      const id = uuidv7();
      const keywords = input.keywords ?? [];
      (await (await db.run(`INSERT INTO context_items (id, workspace_id, scope, kind, subject, predicate, object, text, evidence_rank, importance, keywords, source_message_id, supersedes_id, superseded_by_id, feedback, created_at, last_accessed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL)`, [id, input.workspaceId ?? (await defaultWorkspaceId(db)), input.scope, input.kind ?? 'observation', input.subject ?? null, input.predicate ?? null, input.object ?? null, input.text, input.evidenceRank ?? 'agent', Math.min(10, Math.max(1, input.importance ?? 5)), JSON.stringify(keywords), input.sourceMessageId ?? null, input.supersedesId ?? null, nowIso()])));
      // PG: search_vector ter-generate dari text+keywords, tanpa tabel FTS.
      if (db.dialect === 'sqlite') {
        (await db.run('INSERT INTO context_fts (id, text, keywords) VALUES (?, ?, ?)', [id, input.text, keywords.join(' ')]));
      }
      if (input.supersedesId) {
        (await (await db.run('UPDATE context_items SET superseded_by_id = ? WHERE id = ?', [id, input.supersedesId])));
      }
      return (await getContextItem(db, id))!;
    }));
}

export async function getContextItem(db: Db, id: string): Promise<ContextItem | null> {
  const row = (await db.get('SELECT * FROM context_items WHERE id = ?', [id])) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToContextItem(row) : null;
}

function ftsTerms(q: string): string[] {
  return q
    .toLowerCase()
    .split(/\W+/)
    .filter((t) => t.length > 1)
    .map((t) => t.replace(/"/g, ''));
}

function ftsQuery(q: string): string {
  return ftsTerms(q)
    .map((t) => `"${t}"`)
    .join(' OR ');
}

/** tsquery 'simple' setara: term di-OR, tanpa stemming. */
function pgTsQuery(q: string): string {
  return ftsTerms(q)
    .map((t) => `'${t.replace(/'/g, '')}'`)
    .join(' | ');
}

/** ts_rank PG (0..1, besar=baik) → relevansi 0..1 setara bm25ToRelevance. */
function pgRankToRelevance(rank: number): number {
  return 1 / (1 + Math.exp(-(rank * 12 - 3)));
}

/** Kueri FTS per dialek: FTS5+bm25 (SQLite) atau tsvector+ts_rank (PG). */
async function ftsRows(db: Db, q: string, clause: string, params: string[]): Promise<Record<string, unknown>[]> {
  if (db.dialect === 'postgres') {
    const match = pgTsQuery(q);
    if (!match) return [];
    return (await db.all(`SELECT c.*, ts_rank(c.search_vector, to_tsquery('simple', ?)) AS rank
         FROM context_items c
         WHERE c.search_vector @@ to_tsquery('simple', ?) AND c.superseded_by_id IS NULL ${clause}
         ORDER BY rank DESC LIMIT 100`, [match, match, ...params])) as Record<string, unknown>[];
  }
  const match = ftsQuery(q);
  if (!match) return [];
  return (await db.all(`SELECT c.*, bm25(context_fts) AS rank
       FROM context_fts f JOIN context_items c ON c.id = f.id
       WHERE context_fts MATCH ? AND c.superseded_by_id IS NULL ${clause}
       ORDER BY rank LIMIT 100`, [match, ...params])) as Record<string, unknown>[];
}

function hasFtsTerms(db: Db, q: string): boolean {
  return (db.dialect === 'postgres' ? pgTsQuery(q) : ftsQuery(q)) !== '';
}

export interface ScoredItem {
  item: ContextItem;
  score: number;
  relevance: number;
}

export type MemoryCategory = 'global' | 'room' | 'agent' | 'user';

/** Fixed SQL condition per category — applied before any LIMIT (B10). */
const CATEGORY_CLAUSE: Record<MemoryCategory, string> = {
  global: "c.scope = '/global'",
  room: "c.scope LIKE '/room/%'",
  agent: "c.scope LIKE '/agent/%'",
  user: "c.scope LIKE '/user/%'",
};

export function isMemoryCategory(v: string): v is MemoryCategory {
  return v === 'global' || v === 'room' || v === 'agent' || v === 'user';
}

/** Controlled failure of the FTS engine, distinct from "no results". */
export class MemorySearchError extends Error {
  constructor(cause: unknown) {
    super('pencarian memori tidak tersedia');
    this.name = 'MemorySearchError';
    this.cause = cause;
  }
}

interface MemoryQueryOpts {
  workspaceId?: string;
  q?: string;
  scopes?: string[];
  category?: MemoryCategory;
  limit?: number;
  touch?: boolean;
}

async function memoryClauses(opts: MemoryQueryOpts): Promise<{ clause: string; params: string[] }> {
  const workspaceId = opts.workspaceId ?? '';
  const scopes = opts.scopes ?? [];
  let clause = 'AND c.workspace_id = ?';
  const params: string[] = [workspaceId];
  if (scopes.length > 0) {
    clause += ` AND c.scope IN (${(await scopes.map(() => '?').join(','))})`;
    params.push(...scopes);
  }
  if (opts.category) clause += ` AND ${CATEGORY_CLAUSE[opts.category]}`;
  return { clause, params };
}

async function scoreRows(db: Db, rows: Record<string, unknown>[], q: string, limit: number, touch: boolean): Promise<ScoredItem[]> {
  const now = Date.now();
  const scored = rows.map((r) => {
    const item = rowToContextItem(r);
    const relevance = q
      ? db.dialect === 'postgres'
        ? pgRankToRelevance(Number(r.rank ?? 0))
        : bm25ToRelevance(Number(r.rank ?? 0))
      : 0.3;
    const score = scoreMemoryItem({
      createdAt: item.createdAt,
      lastAccessedAt: item.lastAccessedAt,
      importance: item.importance,
      relevance,
      now,
    });
    return { item, score, relevance };
  });
  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, limit);
  if (touch && top.length > 0) {
    // Satu UPDATE untuk seluruh item teratas (bukan satu per item).
    const ids = top.map((t) => t.item.id);
    (await db.run(`UPDATE context_items SET last_accessed_at = ? WHERE id IN (${ids.map(() => '?').join(', ')})`, [nowIso(), ...ids]));
  }
  return top;
}

async function recentRows(db: Db, clause: string, params: string[]): Promise<Record<string, unknown>[]> {
  return (await db.all(`SELECT c.*, 0 AS rank FROM context_items c
       WHERE c.superseded_by_id IS NULL ${clause}
       ORDER BY c.created_at DESC LIMIT 100`, [...params])) as Record<string, unknown>[];
}

/**
 * FTS + fallback recent dalam satu query: baris FTS bila ada yang
 * cocok, selain itu 100 item terbaru (rank 0, sama seperti jalur dua
 * query sebelumnya). CTE matched dirujuk NOT EXISTS agar fallback
 * hanya berjalan saat FTS kosong.
 */
async function ftsOrRecentRows(db: Db, q: string, clause: string, params: string[]): Promise<Record<string, unknown>[]> {
  if (db.dialect === 'postgres') {
    const match = pgTsQuery(q);
    return (await db.all(`WITH matched AS (
         SELECT c.*, ts_rank(c.search_vector, to_tsquery('simple', ?)) AS rank
         FROM context_items c
         WHERE c.search_vector @@ to_tsquery('simple', ?) AND c.superseded_by_id IS NULL ${clause}
         ORDER BY rank DESC LIMIT 100
       ), recent AS (
         SELECT c.*, 0 AS rank FROM context_items c
         WHERE c.superseded_by_id IS NULL ${clause}
           AND NOT EXISTS (SELECT 1 FROM matched)
         ORDER BY c.created_at DESC LIMIT 100
       )
       SELECT * FROM matched UNION ALL SELECT * FROM recent`, [match, match, ...params, ...params])) as Record<string, unknown>[];
  }
  const match = ftsQuery(q);
  return (await db.all(`WITH matched AS (
       SELECT c.*, bm25(context_fts) AS rank
       FROM context_fts JOIN context_items c ON c.id = context_fts.id
       WHERE context_fts MATCH ? AND c.superseded_by_id IS NULL ${clause}
       ORDER BY rank LIMIT 100
     ), recent AS (
       SELECT c.*, 0 AS rank FROM context_items c
       WHERE c.superseded_by_id IS NULL ${clause}
         AND NOT EXISTS (SELECT 1 FROM matched)
       ORDER BY c.created_at DESC LIMIT 100
     )
     SELECT * FROM matched UNION ALL SELECT * FROM recent`, [match, ...params, ...params])) as Record<string, unknown>[];
}

/**
 * Agent-context retrieval: FTS matches first, recent notes as the
 * fallback so an agent run always has context. Interactive UI search
 * must use searchMemoryStrict instead (B10).
 */
export async function searchMemory(db: Db, opts: MemoryQueryOpts): Promise<ScoredItem[]> {
  const limit = opts.limit ?? 10;
  const workspaceId = opts.workspaceId ?? (await defaultWorkspaceId(db));
  const { clause, params } = (await memoryClauses({ ...opts, workspaceId }));
  const q = (opts.q ?? '').trim();
  let rows: Record<string, unknown>[] = [];

  if (q && hasFtsTerms(db, q)) {
    try {
      rows = await ftsOrRecentRows(db, q, clause, params);
    } catch {
      rows = (await recentRows(db, clause, params));
    }
  } else {
    rows = (await recentRows(db, clause, params));
  }
  return (await scoreRows(db, rows, q, limit, opts.touch !== false));
}

export interface StrictSearchResult {
  items: ScoredItem[];
  /** 'no-terms' when the input has no searchable terms. */
  hint: 'no-terms' | null;
}

/**
 * Interactive search (B10): a meaningful query with no match returns
 * an empty list — never recent notes. An empty query still returns
 * recommendations. FTS failures throw MemorySearchError so the UI
 * can show an error state distinct from empty results.
 */
export async function searchMemoryStrict(db: Db, opts: MemoryQueryOpts): Promise<StrictSearchResult> {
  const limit = opts.limit ?? 10;
  const workspaceId = opts.workspaceId ?? (await defaultWorkspaceId(db));
  const { clause, params } = (await memoryClauses({ ...opts, workspaceId }));
  const q = (opts.q ?? '').trim();
  if (!q) {
    return { items: (await scoreRows(db, (await recentRows(db, clause, params)), '', limit, opts.touch !== false)), hint: null };
  }
  if (!hasFtsTerms(db, q)) return { items: [], hint: 'no-terms' };
  let rows: Record<string, unknown>[];
  try {
    rows = await ftsRows(db, q, clause, params);
  } catch (err) {
    throw new MemorySearchError(err);
  }
  return { items: (await scoreRows(db, rows, q, limit, opts.touch !== false)), hint: null };
}

// ---------- private-room isolation ----------
//
// A private room is a room whose non-human membership is exactly one
// agent (the "Ruang @handle" 1:1 rooms). Memory written inside a
// private room must never surface in another room's agent context, and
// shared-room context (agent/global scopes) must not enter a private
// room. Approved Knowledge is workspace-wide by design and is the one
// exception: it appears in both.

/** True when the room's only non-human member is a single agent. */
export async function isPrivateRoom(db: Db, roomId: string): Promise<boolean> {
  const row = (await db.get(`SELECT COUNT(*) AS n FROM room_members m
       JOIN agents a ON a.id = m.agent_id
       WHERE m.room_id = ? AND a.kind <> 'human'`, [roomId])) as { n: number } | undefined;
  return Number(row?.n ?? 0) === 1;
}

/**
 * Memory scopes an agent may read while running in a room. Private
 * rooms are sealed to their own room scope; shared rooms also see the
 * agent's own notes and workspace-global notes.
 */
export async function memoryScopesFor(db: Db, agentId: string, roomId: string, isPrivate?: boolean): Promise<string[]> {
  // Pemanggil yang sudah memuat anggota ruang meneruskan hasil
  // isPrivateRoom agar tidak ada query COUNT ulang per run.
  const privateRoom = isPrivate ?? (await isPrivateRoom(db, roomId));
  if (privateRoom) return [`/room/${roomId}`];
  return [`/room/${roomId}`, `/agent/${agentId}`, '/global'];
}

/** Approved Knowledge rendered as context items (workspace-wide). */
export async function knowledgeContextItems(db: Db, workspaceId: string, limit = 5): Promise<ContextItem[]> {
  return (await listKnowledge(db, workspaceId, 'approved', limit))
    .map((k) => ({
      id: k.id,
      workspaceId: k.workspaceId,
      scope: '/knowledge',
      kind: 'fact' as const,
      subject: null,
      predicate: null,
      object: null,
      text: `${k.title}: ${k.body}`.slice(0, 600),
      evidenceRank: 'human' as const,
      importance: 8,
      keywords: [],
      sourceMessageId: null,
      supersedesId: null,
      supersededById: null,
      feedback: null,
      createdAt: k.createdAt,
      lastAccessedAt: null,
    }));
}

/**
 * The memory an agent sees for one run: scope-isolated context items
 * plus approved Knowledge (which is shared with every room, private
 * ones included).
 */
export async function buildBrainMemory(
  db: Db,
  opts: { workspaceId: string; agentId: string; roomId: string; q?: string; limit?: number; isPrivate?: boolean },
): Promise<ContextItem[]> {
  const items = (await searchMemory(db, {
      workspaceId: opts.workspaceId,
      q: opts.q ?? '',
      scopes: (await memoryScopesFor(db, opts.agentId, opts.roomId, opts.isPrivate)),
      limit: opts.limit ?? 5,
    })).map((s) => s.item);
  return [...items, ...(await knowledgeContextItems(db, opts.workspaceId))];
}

export async function listContextItems(db: Db, workspaceId: string, scope?: string, limit = 50): Promise<ContextItem[]> {
  const rows = scope
    ? ((await db.all('SELECT * FROM context_items WHERE workspace_id = ? AND scope = ? ORDER BY created_at DESC LIMIT ?', [workspaceId, scope, limit])) as Record<string, unknown>[])
    : ((await db.all('SELECT * FROM context_items WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?', [workspaceId, limit])) as Record<string, unknown>[]);
  return rows.map(rowToContextItem);
}

// ---------- knowledge (propose → owner review) ----------

export async function proposeKnowledge(
  db: Db,
  input: { workspaceId?: string; title: string; body: string; proposedBy: string; revisionOf?: string | null },
): Promise<KnowledgeEntry> {
  const id = uuidv7();
  (await db.run(`INSERT INTO knowledge (id, workspace_id, title, body, status, proposed_by, reviewed_by, revision_of, created_at)
     VALUES (?, ?, ?, ?, 'proposed', ?, NULL, ?, ?)`, [id, input.workspaceId ?? (await defaultWorkspaceId(db)), input.title, input.body, input.proposedBy, input.revisionOf ?? null, nowIso()]));
  return (await getKnowledge(db, id))!;
}

export async function getKnowledge(db: Db, id: string): Promise<KnowledgeEntry | null> {
  const row = (await db.get('SELECT * FROM knowledge WHERE id = ?', [id])) as Record<string, unknown> | undefined;
  return row ? rowToKnowledge(row) : null;
}

export async function listKnowledge(db: Db, workspaceId: string, status?: string, limit?: number): Promise<KnowledgeEntry[]> {
  // LIMIT di SQL untuk jalur konteks brain: baris yang ditransfer
  // terbatas, bukan seluruh knowledge approved dipotong di JS.
  const limitSql = limit !== undefined ? ' LIMIT ?' : '';
  const rows = status
    ? ((await db.all(`SELECT * FROM knowledge WHERE workspace_id = ? AND status = ? ORDER BY created_at DESC${limitSql}`, limit !== undefined ? [workspaceId, status, limit] : [workspaceId, status])) as Record<string, unknown>[])
    : ((await db.all(`SELECT * FROM knowledge WHERE workspace_id = ? ORDER BY created_at DESC${limitSql}`, limit !== undefined ? [workspaceId, limit] : [workspaceId])) as Record<
        string,
        unknown
      >[]);
  return rows.map(rowToKnowledge);
}

export async function reviewKnowledge(
  db: Db,
  id: string,
  decision: 'approve' | 'reject',
  reviewedBy: string,
): Promise<KnowledgeEntry | null> {
  const res = (await db.run("UPDATE knowledge SET status = ?, reviewed_by = ? WHERE id = ? AND status = 'proposed'", [decision === 'approve' ? 'approved' : 'rejected', reviewedBy, id]));
  if (Number(res.changes) === 0) return null;
  return (await getKnowledge(db, id));
}
