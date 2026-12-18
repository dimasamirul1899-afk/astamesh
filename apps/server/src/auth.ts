// Authentication: user sessions (email login) + agent API tokens.
// Both are stored hash-only; plaintext is shown exactly once.
import { createHash, randomBytes } from 'node:crypto';
import { nowIso, uuidv7, type WorkspaceRole } from '@astamesh/core';
import { emitAuthInvalidation } from './auth-invalidation.js';
import { bootstrapOwnerId, type Db } from './db.js';

/**
 * Engine owner = bootstrap owner ATAU email di env
 * ASTAMESH_ENGINE_OWNER_EMAILS (dipisah koma). Env dipakai saat pemilik
 * engine mendaftar akun kedua (mis. akun uji) dan tetap butuh akses
 * brain Sesi Muse / Gemini CLI yang khusus owner engine.
 */
export async function isEngineOwnerUser(db: Db, user: { id: string; email: string }): Promise<boolean> {
  if (user.id === (await bootstrapOwnerId(db))) return true;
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

export async function issueToken(db: Db, agentId: string, scopes: string[]): Promise<string> {
  const token = `am_${randomBytes(24).toString('base64url')}`;
  const agent = (await getAgent(db, agentId));
  (await db.run('INSERT INTO api_tokens (id, workspace_id, agent_id, token_hash, scopes, created_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, NULL)', [uuidv7(), agent?.workspaceId ?? null, agentId, hashToken(token), JSON.stringify(scopes), nowIso()]));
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
  /** Kedaluwarsa sesi (ISO) untuk auth sesi; null untuk token API. Cache
   * auth WS memakai ini agar sesi kedaluwarsa tidak lolos dari cache. */
  sessionExpiresAt: string | null;
  /** ID baris api_tokens untuk auth token API; null untuk sesi. */
  tokenId: string | null;
}

export async function authenticate(db: Db, token: string | undefined): Promise<AuthContext | null> {
  if (!token) return null;

  // 1) User session token (email login). Jalur cepat satu JOIN:
  // authenticate berjalan per permintaan HTTP dan per pesan WS,
  // jadi 5-6 query berurutan menjadi antrean pool di bawah beban.
  const fast = (await db.get(
    `SELECT s.id AS session_id, s.active_workspace_id, s.expires_at,
            u.id AS user_id, u.email, u.display_name,
            wm.role AS role, a.id AS agent_id
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN workspace_members wm ON wm.workspace_id = s.active_workspace_id AND wm.user_id = u.id
       LEFT JOIN agents a ON a.workspace_id = s.active_workspace_id AND a.user_id = u.id AND a.kind = 'human'
      WHERE s.token_hash = ?`,
    [hashToken(token)],
  )) as Record<string, unknown> | undefined;
  if (fast) {
    if (new Date(String(fast.expires_at)).getTime() <= Date.now()) {
      const expiredSessionId = String(fast.session_id);
      (await db.run('DELETE FROM sessions WHERE id = ?', [expiredSessionId]));
      emitAuthInvalidation((a) => a.sessionId === expiredSessionId);
      return null;
    }
    if (fast.role && fast.agent_id && fast.active_workspace_id) {
      const role = String(fast.role) as WorkspaceRole;
      return {
        userId: String(fast.user_id),
        email: String(fast.email),
        displayName: String(fast.display_name),
        sessionId: String(fast.session_id),
        workspaceId: String(fast.active_workspace_id),
        workspaceRole: role,
        agentId: String(fast.agent_id),
        scopes: ['*'],
        isOwner: role === 'owner',
        isEngineOwner: (await isEngineOwnerUser(db, { id: String(fast.user_id), email: String(fast.email) })),
        viaApiToken: false,
        sessionExpiresAt: String(fast.expires_at),
        tokenId: null,
      };
    }
    // Keadaan tak lengkap (workspace aktif kosong / agen manusia belum
    // ada): jatuh ke jalur lama yang memastikan agen manusia.
  }
  const session = (await getSessionByToken(db, token));
  if (session) {
    const user = (await getUserById(db, session.userId));
    if (!user) return null;
    const info = (await sessionInfo(db, user, session.activeWorkspaceId));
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
      isEngineOwner: (await isEngineOwnerUser(db, user)),
      viaApiToken: false,
      sessionExpiresAt: session.expiresAt,
      tokenId: null,
    };
  }

  // 2) Agent API token (external agents / legacy login tokens).
  const row = (await db.get('SELECT id, agent_id, scopes FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL', [hashToken(token)])) as { id: string; agent_id: string; scopes: string } | undefined;
  if (!row) return null;
  const agent = (await getAgent(db, row.agent_id));
  if (!agent) return null;
  let scopes: string[] = [];
  try {
    scopes = JSON.parse(row.scopes) as string[];
  } catch {
    scopes = [];
  }
  const user = agent.userId ? (await getUserById(db, agent.userId)) : null;
  const membership = user ? (await getMembership(db, agent.workspaceId, user.id)) : null;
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
    isEngineOwner: user !== null && (await isEngineOwnerUser(db, user)),
    viaApiToken: true,
    sessionExpiresAt: null,
    tokenId: String(row.id),
  };
}

export async function revokeToken(db: Db, tokenId: string): Promise<boolean> {
  const res = (await db.run('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', [nowIso(), tokenId]));
  if (Number(res.changes) > 0) emitAuthInvalidation((a) => a.tokenId === tokenId);
  return Number(res.changes) > 0;
}

export async function revokeAgentTokens(db: Db, agentId: string): Promise<void> {
  (await db.run('UPDATE api_tokens SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL', [nowIso(), agentId]));
  emitAuthInvalidation((a) => a.viaApiToken && a.agentId === agentId);
}

// ---------- login/register rate limit (in-memory) ----------

const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX_FAILURES = 10;
const failures = new Map<string, { count: number; resetAt: number }>();

export async function rateLimitExceeded(key: string): Promise<boolean> {
  const entry = failures.get(key);
  if (!entry) return false;
  if (Date.now() > entry.resetAt) {
    failures.delete(key);
    return false;
  }
  return entry.count >= RATE_MAX_FAILURES;
}

export async function recordAuthFailure(key: string): Promise<void> {
  const now = Date.now();
  const entry = failures.get(key);
  if (!entry || now > entry.resetAt) {
    failures.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return;
  }
  entry.count += 1;
}

export async function clearAuthFailures(key: string): Promise<void> {
  failures.delete(key);
}

// ---------- generic request limiter (forgot-password, token attempts) ----------

const requestCounts = new Map<string, { count: number; resetAt: number }>();

/**
 * Count one request against `key`; returns true when the caller is over the
 * limit (and should be rejected with 429).
 */
function retryAfterFrom(map: Map<string, { resetAt: number }>, key: string): number {
  const entry = map.get(key);
  if (!entry) return 1;
  return Math.max(1, Math.ceil((entry.resetAt - Date.now()) / 1000));
}

/** Detik tersisa lockout kegagalan auth (header Retry-After). */
export async function rateLimitRetryAfterSeconds(key: string): Promise<number> {
  return retryAfterFrom(failures, key);
}

/** Detik tersisa jendela requestLimited (header Retry-After). */
export async function requestRetryAfterSeconds(key: string): Promise<number> {
  return retryAfterFrom(requestCounts, key);
}

export async function requestLimited(key: string, max: number, windowMs: number): Promise<boolean> {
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
