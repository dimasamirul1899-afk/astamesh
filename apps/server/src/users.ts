// SaaS tenancy: users, workspaces, memberships, sessions, human agents,
// and per-workspace seed content (mock trio + "Ruang Uji").
import { createHash, randomBytes } from 'node:crypto';
import {
  nowIso,
  uuidv7,
  type Agent,
  type AuthSessionInfo,
  type User,
  type Workspace,
  type WorkspaceInfo,
  type WorkspaceMemberInfo,
  type WorkspaceMembership,
  type WorkspaceRole,
} from '@astamesh/core';
import {
  rowToAgent,
  rowToUser,
  rowToWorkspace,
  rowToWorkspaceMember,
  tx,
  type Db,
} from './db.js';
import { hashPassword, verifyPassword } from './passwords.js';
import { addMember, createAgent, createRoom, getAgentByHandle, getMember } from './store.js';

export { hashPassword, verifyPassword };

// ---------- users ----------

export function getUserByEmail(db: Db, email: string): (User & { passwordHash: string }) | null {
  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email.trim().toLowerCase()) as
    | Record<string, unknown>
    | undefined;
  if (!row) return null;
  return { ...rowToUser(row), passwordHash: String(row.password_hash) };
}

export function getUserById(db: Db, id: string): User | null {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? rowToUser(row) : null;
}

export function createUser(db: Db, input: { email: string; password: string; displayName: string }): User {
  const user: User = {
    id: uuidv7(),
    email: input.email.trim().toLowerCase(),
    displayName: input.displayName.trim(),
    emailVerified: false,
    createdAt: nowIso(),
  };
  db.prepare(
    'INSERT INTO users (id, email, password_hash, display_name, email_verified_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)',
  ).run(user.id, user.email, hashPassword(input.password), user.displayName, user.createdAt);
  return user;
}

export function setEmailVerified(db: Db, userId: string): void {
  db.prepare('UPDATE users SET email_verified_at = ? WHERE id = ? AND email_verified_at IS NULL').run(
    nowIso(),
    userId,
  );
}

export function updateUserDisplayName(db: Db, userId: string, displayName: string): void {
  const name = displayName.trim();
  tx(db, () => {
    db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(name, userId);
    db.prepare("UPDATE agents SET display_name = ? WHERE user_id = ? AND kind = 'human'").run(name, userId);
  });
}

export function setUserPassword(db: Db, userId: string, newPassword: string): void {
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), userId);
}

// ---------- workspaces & memberships ----------

export function createWorkspace(db: Db, input: { name: string; ownerUserId: string }): Workspace {
  const ws: Workspace = {
    id: uuidv7(),
    name: input.name.trim(),
    ownerUserId: input.ownerUserId,
    createdAt: nowIso(),
  };
  tx(db, () => {
    db.prepare('INSERT INTO workspaces (id, name, owner_user_id, created_at) VALUES (?, ?, ?, ?)').run(
      ws.id,
      ws.name,
      ws.ownerUserId,
      ws.createdAt,
    );
    db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)").run(
      ws.id,
      ws.ownerUserId,
      ws.createdAt,
    );
  });
  return ws;
}

export function getWorkspace(db: Db, id: string): Workspace | null {
  const row = db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? rowToWorkspace(row) : null;
}

export function renameWorkspace(db: Db, id: string, name: string): void {
  db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(name.trim(), id);
}

export function getMembership(db: Db, workspaceId: string, userId: string): WorkspaceMembership | null {
  const row = db
    .prepare('SELECT * FROM workspace_members WHERE workspace_id = ? AND user_id = ?')
    .get(workspaceId, userId) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    workspaceId: String(row.workspace_id),
    userId: String(row.user_id),
    role: String(row.role) as WorkspaceRole,
    joinedAt: String(row.joined_at),
  };
}

export function listWorkspacesForUser(db: Db, userId: string): WorkspaceInfo[] {
  const rows = db
    .prepare(
      `SELECT w.id, w.name, w.owner_user_id, w.created_at, m.role
       FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
       WHERE m.user_id = ?
       ORDER BY m.joined_at ASC`,
    )
    .all(userId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    role: String(r.role) as WorkspaceRole,
    ownerUserId: String(r.owner_user_id),
    createdAt: String(r.created_at),
  }));
}

export function listWorkspaceMembers(db: Db, workspaceId: string): WorkspaceMemberInfo[] {
  const rows = db
    .prepare(
      `SELECT m.user_id, u.email, u.display_name, m.role, m.joined_at,
              a.id AS agent_id, a.handle
       FROM workspace_members m
       JOIN users u ON u.id = m.user_id
       LEFT JOIN agents a ON a.user_id = m.user_id AND a.workspace_id = m.workspace_id AND a.kind = 'human'
       WHERE m.workspace_id = ?
       ORDER BY m.joined_at ASC`,
    )
    .all(workspaceId) as Record<string, unknown>[];
  return rows.map(rowToWorkspaceMember);
}

/** Add a user to a workspace (membership + human agent). Returns the human agent. */
export function addWorkspaceMember(db: Db, workspaceId: string, user: User, role: WorkspaceRole): Agent {
  tx(db, () => {
    db.prepare(
      'INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?) ON CONFLICT(workspace_id, user_id) DO NOTHING',
    ).run(workspaceId, user.id, role, nowIso());
  });
  return ensureHumanAgent(db, user, workspaceId, role);
}

// ---------- human agents ----------

function sanitizeHandleBase(localPart: string): string {
  const cleaned = localPart
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .slice(0, 30);
  return cleaned || 'user';
}

function hueFromId(id: string): number {
  const digest = createHash('sha256').update(id).digest();
  return digest[0] % 360;
}

/** Every user has a kind='human' agent in each workspace they belong to. */
export function ensureHumanAgent(db: Db, user: User, workspaceId: string, role: WorkspaceRole): Agent {
  const existing = db
    .prepare("SELECT * FROM agents WHERE user_id = ? AND workspace_id = ? AND kind = 'human' LIMIT 1")
    .get(user.id, workspaceId) as Record<string, unknown> | undefined;
  if (existing) {
    return rowToAgent(existing);
  }
  const base = sanitizeHandleBase(user.email.split('@')[0] ?? 'user');
  let handle = base;
  let n = 2;
  while (getAgentByHandle(db, workspaceId, handle)) {
    handle = `${base}-${n++}`;
  }
  return createAgent(db, {
    workspaceId,
    userId: user.id,
    handle,
    displayName: user.displayName,
    avatarHue: hueFromId(user.id),
    kind: 'human',
    brainType: 'mock',
    permissionLevel: role === 'owner' ? 5 : 3,
    card: {
      name: user.displayName,
      handle,
      version: '1.0.0',
      brainType: 'mock',
      skills: [],
      tags: [],
      capabilities: { streaming: true, tools: true, handoff: true, memory: true },
      security: { schemes: ['bearer'] },
    },
  });
}

// ---------- sessions ----------

export interface SessionRow {
  id: string;
  userId: string;
  activeWorkspaceId: string | null;
  expiresAt: string;
}

const SESSION_DAYS = 30;

export function createSession(db: Db, userId: string, activeWorkspaceId: string): { token: string; sessionId: string } {
  const token = `ams_${randomBytes(32).toString('base64url')}`;
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const id = uuidv7();
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  db.prepare(
    'INSERT INTO sessions (id, user_id, token_hash, active_workspace_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, userId, tokenHash, activeWorkspaceId, expires.toISOString(), now.toISOString());
  return { token, sessionId: id };
}

export function getSessionByToken(db: Db, token: string): SessionRow | null {
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const row = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(tokenHash) as
    | Record<string, unknown>
    | undefined;
  if (!row) return null;
  const expiresAt = String(row.expires_at);
  if (new Date(expiresAt).getTime() <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(String(row.id));
    return null;
  }
  return {
    id: String(row.id),
    userId: String(row.user_id),
    activeWorkspaceId: row.active_workspace_id === null ? null : String(row.active_workspace_id),
    expiresAt,
  };
}

export function deleteSession(db: Db, sessionId: string): void {
  db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
}

export function deleteOtherSessions(db: Db, userId: string, keepSessionId: string): void {
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(userId, keepSessionId);
}

/** Revoke every session of a user (password reset). */
export function deleteAllSessions(db: Db, userId: string): void {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

export function setSessionWorkspace(db: Db, sessionId: string, workspaceId: string): void {
  db.prepare('UPDATE sessions SET active_workspace_id = ? WHERE id = ?').run(workspaceId, sessionId);
}

/**
 * Resolve the session payload: workspaces, active workspace (validated
 * against membership, falling back to the first workspace), human agent.
 */
export function sessionInfo(db: Db, user: User, activeWorkspaceId: string | null): AuthSessionInfo | null {
  const workspaces = listWorkspacesForUser(db, user.id);
  if (workspaces.length === 0) return null;
  const active = workspaces.find((w) => w.id === activeWorkspaceId) ?? workspaces[0];
  const agent = ensureHumanAgent(db, user, active.id, active.role);
  return {
    user,
    workspaces,
    activeWorkspaceId: active.id,
    agentId: agent.id,
    role: active.role,
  };
}

// ---------- per-workspace seed (mock trio + Ruang Uji) ----------

const TRIO: {
  handle: string;
  displayName: string;
  hue: number;
  brainConfig: Record<string, unknown>;
  description: string;
}[] = [
  {
    handle: 'planner',
    displayName: 'Planner',
    hue: 210,
    description: 'Menyusun rencana dan membagi tugas ke agent lain.',
    brainConfig: {
      passAfterHop: 4,
      script: [
        {
          match: 'tutup',
          reply: 'Ditutup. Rencana, implementasi, dan review selesai — semua terverifikasi.',
        },
        {
          match: 'rencana',
          reply:
            'Rencana saya: 1) analisis kebutuhan, 2) bangun fitur, 3) review hasil. @builder silakan kerjakan langkah 2.',
          toolCalls: [
            {
              name: 'memory.write',
              args: {
                text: 'Rencana kerja dibuat: analisis, bangun, review.',
                kind: 'decision',
                importance: 7,
                keywords: ['rencana', 'kerja'],
              },
            },
          ],
          toolTrace: 'Planner mencatat rencana ke memori room',
        },
      ],
      defaultReply: 'Planner siap. Sebutkan kebutuhanmu, saya susun rencananya.',
    },
  },
  {
    handle: 'builder',
    displayName: 'Builder',
    hue: 150,
    description: 'Mengimplementasikan rencana menjadi hasil nyata.',
    brainConfig: {
      passAfterHop: 4,
      script: [
        {
          match: 'kerjakan',
          reply: 'Selesai dibangun: modul inti berjalan dan tes hijau. @reviewer mohon review hasilnya.',
          toolCalls: [
            {
              name: 'memory.write',
              args: {
                text: 'Builder menyelesaikan implementasi modul inti; tes hijau.',
                kind: 'observation',
                importance: 6,
                keywords: ['implementasi', 'tes'],
              },
            },
          ],
          toolTrace: 'Builder mencatat hasil implementasi',
        },
      ],
      defaultReply: 'Builder siap membangun.',
    },
  },
  {
    handle: 'reviewer',
    displayName: 'Reviewer',
    hue: 280,
    description: 'Memverifikasi pekerjaan agent lain secara independen.',
    brainConfig: {
      passAfterHop: 4,
      script: [
        {
          match: 'review',
          reply: 'Review selesai: implementasi sesuai rencana, tidak ada temuan kritis. @planner silakan tutup.',
          toolCalls: [{ name: 'memory.search', args: { q: 'rencana' } }],
          toolTrace: 'Reviewer memeriksa memori rencana',
        },
      ],
      defaultReply: 'Reviewer siap memeriksa.',
    },
  },
];

/**
 * Seed a workspace with the mock trio (Planner/Builder/Reviewer) and a
 * "Ruang Uji" room containing the human agent + trio. Idempotent.
 */
export function seedWorkspace(db: Db, workspaceId: string, humanAgentId: string): { agentIds: string[]; roomId: string } {
  const agentIds: string[] = [];
  for (const t of TRIO) {
    const existing = getAgentByHandle(db, workspaceId, t.handle);
    if (existing) {
      agentIds.push(existing.id);
      continue;
    }
    const agent = createAgent(db, {
      workspaceId,
      handle: t.handle,
      displayName: t.displayName,
      avatarHue: t.hue,
      kind: 'api',
      brainType: 'mock',
      brainConfig: t.brainConfig,
      permissionLevel: 3,
      card: {
        name: t.displayName,
        handle: t.handle,
        description: t.description,
        version: '1.0.0',
        brainType: 'mock',
        skills: [],
        tags: ['demo'],
        capabilities: { streaming: true, tools: true, handoff: true, memory: true },
        security: { schemes: ['bearer'] },
      },
    });
    agentIds.push(agent.id);
  }

  const existingRoom = db
    .prepare("SELECT id FROM rooms WHERE workspace_id = ? AND name = 'Ruang Uji' LIMIT 1")
    .get(workspaceId) as { id: string } | undefined;
  let roomId: string;
  if (existingRoom) {
    roomId = String(existingRoom.id);
  } else {
    const room = createRoom(db, {
      workspaceId,
      name: 'Ruang Uji',
      topic: 'Demo multi-agent: Planner → Builder → Reviewer',
      mode: 'open',
      groupMode: 'relay',
      createdBy: humanAgentId,
    });
    roomId = room.id;
  }
  if (!getMember(db, roomId, humanAgentId)) addMember(db, roomId, humanAgentId, 'lead', false);
  agentIds.forEach((id, i) => {
    if (!getMember(db, roomId, id)) addMember(db, roomId, id, i === 0 ? 'lead' : 'member', true);
  });
  return { agentIds, roomId };
}
