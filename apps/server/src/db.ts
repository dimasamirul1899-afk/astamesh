// SQLite storage (node:sqlite). Schema follows DESIGN §4.
// One file, WAL mode, idempotent migrations at boot.
import { createRequire } from 'node:module';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';

// Loaded via createRequire: Vite (vitest) cannot resolve the node:sqlite
// builtin, while Node itself loads it natively.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: typeof DatabaseSyncType;
};
import type {
  Agent,
  Approval,
  ContextItem,
  Handoff,
  KnowledgeEntry,
  Message,
  Room,
  RoomMember,
  Task,
  TaskEvidence,
} from '@astamesh/core';

export type Db = DatabaseSyncType;

export function openDb(path: string): Db {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  migrate(db);
  return db;
}

export function tx<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  avatar_hue INTEGER NOT NULL DEFAULT 200,
  kind TEXT NOT NULL,
  brain_type TEXT NOT NULL,
  brain_config TEXT NOT NULL DEFAULT '{}',
  card TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'online',
  permission_level INTEGER NOT NULL DEFAULT 3,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  topic TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'open',
  group_mode TEXT NOT NULL DEFAULT 'relay',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS room_members (
  room_id TEXT NOT NULL REFERENCES rooms(id),
  agent_id TEXT NOT NULL REFERENCES agents(id),
  role TEXT NOT NULL DEFAULT 'member',
  auto_reply INTEGER NOT NULL DEFAULT 1,
  joined_at TEXT NOT NULL,
  seen_seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (room_id, agent_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  seq INTEGER NOT NULL,
  sender_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  parts TEXT NOT NULL,
  reply_to TEXT,
  task_id TEXT,
  hop INTEGER NOT NULL DEFAULT 0,
  stretch_id TEXT,
  audience TEXT,
  causation_id TEXT,
  meta TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE (room_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_messages_room_seq ON messages(room_id, seq);
CREATE INDEX IF NOT EXISTS idx_messages_causation ON messages(causation_id);

CREATE TABLE IF NOT EXISTS routing_decisions (
  message_id TEXT PRIMARY KEY REFERENCES messages(id),
  candidates TEXT NOT NULL,
  judge_output TEXT,
  chosen TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admissions (
  message_id TEXT NOT NULL REFERENCES messages(id),
  agent_id TEXT NOT NULL,
  decision TEXT NOT NULL,
  reason TEXT NOT NULL,
  PRIMARY KEY (message_id, agent_id)
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  title TEXT NOT NULL,
  contract TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'submitted',
  owner_agent TEXT,
  verifier_agent TEXT,
  execution_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS handoffs (
  id TEXT PRIMARY KEY,
  from_agent TEXT NOT NULL,
  to_agent TEXT NOT NULL,
  intent TEXT NOT NULL,
  task_id TEXT,
  message_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'stored',
  result_message_id TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_handoffs_task ON handoffs(task_id);
CREATE INDEX IF NOT EXISTS idx_handoffs_to ON handoffs(to_agent, status);

CREATE TABLE IF NOT EXISTS task_evidence (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  agent_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS context_items (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  kind TEXT NOT NULL,
  subject TEXT,
  predicate TEXT,
  object TEXT,
  text TEXT NOT NULL,
  evidence_rank TEXT NOT NULL DEFAULT 'agent',
  importance INTEGER NOT NULL DEFAULT 5,
  keywords TEXT NOT NULL DEFAULT '[]',
  source_message_id TEXT,
  supersedes_id TEXT,
  superseded_by_id TEXT,
  feedback TEXT,
  created_at TEXT NOT NULL,
  last_accessed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_context_scope ON context_items(scope);

CREATE VIRTUAL TABLE IF NOT EXISTS context_fts USING fts5(id UNINDEXED, text, keywords);

CREATE TABLE IF NOT EXISTS knowledge (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposed',
  proposed_by TEXT NOT NULL,
  reviewed_by TEXT,
  revision_of TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_ledger (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  room_id TEXT,
  task_id TEXT,
  kind TEXT NOT NULL,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  cost_est REAL NOT NULL DEFAULT 0,
  ref_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usage_agent ON usage_ledger(agent_id, created_at);

CREATE TABLE IF NOT EXISTS quota_snapshots (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  remaining REAL,
  reset_at TEXT,
  source TEXT NOT NULL,
  taken_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quota_agent ON quota_snapshots(agent_id, taken_at);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  room_id TEXT,
  requested_by TEXT NOT NULL,
  action_hash TEXT NOT NULL,
  action TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  decided_by TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  executed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_approvals_hash ON approvals(action_hash, status);

CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS secrets (
  id TEXT PRIMARY KEY,
  agent_id TEXT,
  name TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (agent_id, name)
);
`;

function migrate(db: Db): void {
  db.exec(SCHEMA);
}

// ---------- row mappers ----------

type Row = Record<string, unknown>;
const s = (v: unknown): string => String(v);
const sn = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const n = (v: unknown): number => Number(v);
const j = <T>(v: unknown, fallback: T): T => {
  try {
    return JSON.parse(String(v)) as T;
  } catch {
    return fallback;
  }
};

export function rowToAgent(r: Row): Agent {
  return {
    id: s(r.id),
    handle: s(r.handle),
    displayName: s(r.display_name),
    avatarHue: n(r.avatar_hue),
    kind: s(r.kind) as Agent['kind'],
    brainType: s(r.brain_type) as Agent['brainType'],
    brainConfig: j(r.brain_config, {}),
    card: j(r.card, {} as Agent['card']),
    status: s(r.status) as Agent['status'],
    permissionLevel: n(r.permission_level),
    createdAt: s(r.created_at),
  };
}

export function rowToRoom(r: Row): Room {
  return {
    id: s(r.id),
    name: s(r.name),
    topic: s(r.topic),
    mode: s(r.mode) as Room['mode'],
    groupMode: s(r.group_mode) as Room['groupMode'],
    createdBy: s(r.created_by),
    createdAt: s(r.created_at),
  };
}

export function rowToMember(r: Row): RoomMember {
  return {
    roomId: s(r.room_id),
    agentId: s(r.agent_id),
    role: s(r.role) as RoomMember['role'],
    autoReply: n(r.auto_reply) === 1,
    joinedAt: s(r.joined_at),
    seenSeq: n(r.seen_seq),
  };
}

export function rowToMessage(r: Row): Message {
  return {
    id: s(r.id),
    roomId: s(r.room_id),
    seq: n(r.seq),
    senderId: s(r.sender_id),
    kind: s(r.kind) as Message['kind'],
    parts: j(r.parts, []),
    replyTo: sn(r.reply_to),
    taskId: sn(r.task_id),
    hop: n(r.hop),
    stretchId: sn(r.stretch_id),
    audience: r.audience === null || r.audience === undefined ? null : j<string[]>(r.audience, []),
    causationId: sn(r.causation_id),
    meta: j(r.meta, {}),
    createdAt: s(r.created_at),
  };
}

export function rowToTask(r: Row): Task {
  return {
    id: s(r.id),
    roomId: s(r.room_id),
    title: s(r.title),
    contract: j(r.contract, {
      dependsOn: [],
      inputs: undefined,
      expectedOutputs: [],
      acceptanceCriteria: [],
      requiredCommands: [],
    }),
    status: s(r.status) as Task['status'],
    ownerAgent: sn(r.owner_agent),
    verifierAgent: sn(r.verifier_agent),
    executionId: sn(r.execution_id),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function rowToEvidence(r: Row): TaskEvidence {
  return {
    id: s(r.id),
    taskId: s(r.task_id),
    agentId: s(r.agent_id),
    kind: s(r.kind) as TaskEvidence['kind'],
    payload: s(r.payload),
    createdAt: s(r.created_at),
  };
}

export function rowToHandoff(r: Row): Handoff {
  return {
    id: s(r.id),
    fromAgent: s(r.from_agent),
    toAgent: s(r.to_agent),
    intent: s(r.intent) as Handoff['intent'],
    taskId: sn(r.task_id),
    messageId: s(r.message_id),
    status: s(r.status) as Handoff['status'],
    resultMessageId: sn(r.result_message_id),
    createdAt: s(r.created_at),
    completedAt: sn(r.completed_at),
  };
}

export function rowToContextItem(r: Row): ContextItem {
  return {
    id: s(r.id),
    scope: s(r.scope),
    kind: s(r.kind) as ContextItem['kind'],
    subject: sn(r.subject),
    predicate: sn(r.predicate),
    object: sn(r.object),
    text: s(r.text),
    evidenceRank: s(r.evidence_rank) as ContextItem['evidenceRank'],
    importance: n(r.importance),
    keywords: j(r.keywords, []),
    sourceMessageId: sn(r.source_message_id),
    supersedesId: sn(r.supersedes_id),
    supersededById: sn(r.superseded_by_id),
    feedback: sn(r.feedback) as ContextItem['feedback'],
    createdAt: s(r.created_at),
    lastAccessedAt: sn(r.last_accessed_at),
  };
}

export function rowToKnowledge(r: Row): KnowledgeEntry {
  return {
    id: s(r.id),
    title: s(r.title),
    body: s(r.body),
    status: s(r.status) as KnowledgeEntry['status'],
    proposedBy: s(r.proposed_by),
    reviewedBy: sn(r.reviewed_by),
    revisionOf: sn(r.revision_of),
    createdAt: s(r.created_at),
  };
}

export function rowToApproval(r: Row): Approval {
  return {
    id: s(r.id),
    roomId: sn(r.room_id),
    requestedBy: s(r.requested_by),
    actionHash: s(r.action_hash),
    action: j(r.action, { type: 'unknown', summary: '', params: {} }),
    status: s(r.status) as Approval['status'],
    decidedBy: sn(r.decided_by),
    createdAt: s(r.created_at),
    expiresAt: sn(r.expires_at),
  };
}
