// Authentication: user sessions (email login) + agent API tokens.
// Both are stored hash-only; plaintext is shown exactly once.
import { createHash, randomBytes } from 'node:crypto';
import { nowIso, uuidv7, type WorkspaceRole } from '@astamesh/core';
import { bootstrapOwnerId, type Db } from './db.js';

/**
 * Engine owner = bootstrap owner ATAU email di env
 * ASTAMESH_ENGINE_OWNER_EMAILS (dipisah koma). Env dipakai saat pemilik
 * engine mendaftar akun kedua (mis. akun uji) dan tetap butuh akses
 * brain Sesi Muse / Gemini CLI yang khusus owner engine.
 */
export function isEngineOwnerUser(db: Db, user: { id: string; email: string }): boolean {
  if (user.id === bootstrapOwnerId(db)) return true;
  const allow = (process.env.ASTAMESH_ENGINE_OWNER_EMAILS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return allow.includes(user.email.toLowerCase());
}
import { getAgent } from './store.js';
import { ensureHumanAgent, getMembership, getSessionByToken, getUserById, sessionInfo } from './users.js';

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function issueToken(db: Db, agentId: string, scopes: string[]): string {
  const token = `am_${randomBytes(24).toString('base64url')}`;
  const agent = getAgent(db, agentId);
  db.prepare(
    'INSERT INTO api_tokens (id, workspace_id, agent_id, token_hash, scopes, created_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, NULL)',
  ).run(uuidv7(), agent?.workspaceId ?? null, agentId, hashToken(token), JSON.stringify(scopes), nowIso());
  return token;
}

export interface AuthContext {
  userId: string;
  email: string;
  displayName: string;
  sessionId: string | null;
  workspaceId: string;
  workspaceRole: WorkspaceRole;
  agentId: string;
  scopes: string[];
  /** Workspace owner acting through their human agent (or owner session). */
  isOwner: boolean;
  /** The engine's bootstrap owner (global secrets, legacy passphrase login). */
  isEngineOwner: boolean;
  viaApiToken: boolean;
}

export function authenticate(db: Db, token: string | undefined): AuthContext | null {
  if (!token) return null;

  // 1) User session token (email login).
  const session = getSessionByToken(db, token);
  if (session) {
    const user = getUserById(db, session.userId);
    if (!user) return null;
    const info = sessionInfo(db, user, session.activeWorkspaceId);
    if (!info) return null;
    return {
      userId: user.id,
      email: user.email,
      displayName: user.displayName,
      sessionId: session.id,
      workspaceId: info.activeWorkspaceId,
      workspaceRole: info.role,
      agentId: info.agentId,
      scopes: ['*'],
      isOwner: info.role === 'owner',
      isEngineOwner: isEngineOwnerUser(db, user),
      viaApiToken: false,
    };
  }

  // 2) Agent API token (external agents / legacy login tokens).
  const row = db
    .prepare('SELECT agent_id, scopes FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL')
    .get(hashToken(token)) as { agent_id: string; scopes: string } | undefined;
  if (!row) return null;
  const agent = getAgent(db, row.agent_id);
  if (!agent) return null;
  let scopes: string[] = [];
  try {
    scopes = JSON.parse(row.scopes) as string[];
  } catch {
    scopes = [];
  }
  const user = agent.userId ? getUserById(db, agent.userId) : null;
  const membership = user ? getMembership(db, agent.workspaceId, user.id) : null;
  const role: WorkspaceRole = membership?.role ?? 'member';
  return {
    userId: user?.id ?? '',
    email: user?.email ?? '',
    displayName: user?.displayName ?? agent.displayName,
    sessionId: null,
    workspaceId: agent.workspaceId,
    workspaceRole: role,
    agentId: agent.id,
    scopes,
    isOwner: agent.kind === 'human' && role === 'owner',
    isEngineOwner: user !== null && isEngineOwnerUser(db, user),
    viaApiToken: true,
  };
}

export function revokeToken(db: Db, tokenId: string): boolean {
  const res = db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(nowIso(), tokenId);
  return Number(res.changes) > 0;
}

export function revokeAgentTokens(db: Db, agentId: string): void {
  db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL').run(nowIso(), agentId);
}

// ---------- login/register rate limit (in-memory) ----------

const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX_FAILURES = 10;
const failures = new Map<string, { count: number; resetAt: number }>();

export function rateLimitExceeded(key: string): boolean {
  const entry = failures.get(key);
  if (!entry) return false;
  if (Date.now() > entry.resetAt) {
    failures.delete(key);
    return false;
  }
  return entry.count >= RATE_MAX_FAILURES;
}

export function recordAuthFailure(key: string): void {
  const now = Date.now();
  const entry = failures.get(key);
  if (!entry || now > entry.resetAt) {
    failures.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return;
  }
  entry.count += 1;
}

export function clearAuthFailures(key: string): void {
  failures.delete(key);
}

// ---------- generic request limiter (forgot-password, token attempts) ----------

const requestCounts = new Map<string, { count: number; resetAt: number }>();

/**
 * Count one request against `key`; returns true when the caller is over the
 * limit (and should be rejected with 429).
 */
export function requestLimited(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const entry = requestCounts.get(key);
  if (!entry || now > entry.resetAt) {
    requestCounts.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  entry.count += 1;
  return entry.count > max;
}

/** Resolve the human agent for a session user in a workspace (creates if missing). */
export { ensureHumanAgent };
