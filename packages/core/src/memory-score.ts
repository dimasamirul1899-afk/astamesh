// Composite memory retrieval score (Generative Agents):
// score = 0.5·recency + 3·relevance + 2·importance, each term in [0,1].

export interface MemoryScoreInput {
  createdAt: string;
  lastAccessedAt?: string | null;
  importance: number; // 1..10
  /** Text relevance in [0,1] (from FTS rank or keyword overlap). */
  relevance: number;
  now?: number; // epoch ms, injectable for tests
}

const DECAY_PER_HOUR = 0.995;

export function recencyScore(createdAt: string, lastAccessedAt: string | null | undefined, now: number): number {
  const base = lastAccessedAt ? Date.parse(lastAccessedAt) : Date.parse(createdAt);
  if (Number.isNaN(base)) return 0;
  const hours = Math.max(0, (now - base) / 3_600_000);
  return Math.pow(DECAY_PER_HOUR, hours);
}

export function scoreMemoryItem(input: MemoryScoreInput): number {
  const now = input.now ?? Date.now();
  const recency = recencyScore(input.createdAt, input.lastAccessedAt, now);
  const relevance = Math.min(1, Math.max(0, input.relevance));
  const importance = Math.min(10, Math.max(1, input.importance)) / 10;
  return 0.5 * recency + 3 * relevance + 2 * importance;
}

/** Convert an FTS5 bm25 rank (more negative = better) to relevance [0,1]. */
export function bm25ToRelevance(bm25: number): number {
  return 1 / (1 + Math.exp(bm25));
}

/** Keyword-overlap relevance fallback when FTS is unavailable. */
export function keywordRelevance(query: string, text: string, keywords: string[] = []): number {
  const terms = query.toLowerCase().split(/\W+/).filter((t) => t.length > 2);
  if (terms.length === 0) return 0;
  const hay = `${text} ${keywords.join(' ')}`.toLowerCase();
  const hits = terms.filter((t) => hay.includes(t)).length;
  return hits / terms.length;
}
