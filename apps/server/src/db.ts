// SQLite storage (node:sqlite). Schema follows DESIGN §4 + SaaS tenancy.
// One file, WAL mode, idempotent migrations at boot. Legacy single-user
// databases are migrated in place: a bootstrap owner + "ASTA" workspace
// adopt all pre-existing rows.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
import { hashPassword } from './passwords.js';
import { migrateCommerce } from './commerce-schema.js';

// Loaded via createRequire: Vite (vitest) cannot resolve the node:sqlite
// builtin, while Node itself loads it natively.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: typeof DatabaseSyncType;
};
import {
  nowIso,
  uuidv7,
  type Agent,
  type Approval,
  type ContextItem,
  type Handoff,
  type KnowledgeEntry,
  type Message,
  type Room,
  type RoomMember,
  type Task,
  type TaskEvidence,
  type TaskVerification,
  type User,
  type Workspace,
  type WorkspaceMemberInfo,
} from '@astamesh/core';

export type DbValue = string | number | bigint | boolean | null | undefined | Uint8Array;

export interface DbRunResult {
  changes: number;
  lastInsertRowid?: number | bigint;
}

/**
 * Lapisan DB async (v0.17 Skala). Semua SQL memakai placeholder `?`;
 * driver PostgreSQL menerjemahkannya ke $n. SQLite tetap untuk mode
 * lokal/desktop dan test.
 */
export interface Db {
  readonly dialect: 'sqlite' | 'postgres';
  get<T = Record<string, unknown>>(sql: string, params?: readonly DbValue[]): Promise<T | undefined>;
  all<T = Record<string, unknown>>(sql: string, params?: readonly DbValue[]): Promise<T[]>;
  run(sql: string, params?: readonly DbValue[]): Promise<DbRunResult>;
  exec(sql: string): Promise<void>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

function sqliteParams(params?: readonly DbValue[]): (string | number | bigint | null | Uint8Array)[] {
  return (params ?? []).map((p) => (p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p));
}

class SqliteDb implements Db {
  readonly dialect = 'sqlite' as const;
  private txQueue: Promise<unknown> = Promise.resolve();
  private txContext = new AsyncLocalStorage<{ active: boolean }>();

  constructor(private readonly raw: DatabaseSyncType) {}

  async get<T = Record<string, unknown>>(sql: string, params?: readonly DbValue[]): Promise<T | undefined> {
    return this.raw.prepare(sql).get(...sqliteParams(params)) as T | undefined;
  }

  async all<T = Record<string, unknown>>(sql: string, params?: readonly DbValue[]): Promise<T[]> {
    return this.raw.prepare(sql).all(...sqliteParams(params)) as T[];
  }

  async run(sql: string, params?: readonly DbValue[]): Promise<DbRunResult> {
    const res = this.raw.prepare(sql).run(...sqliteParams(params));
    return { changes: Number(res.changes), lastInsertRowid: res.lastInsertRowid };
  }

  async exec(sql: string): Promise<void> {
    this.raw.exec(sql);
  }

  async tx<T>(fn: (db: Db) => Promise<T>): Promise<T> {
    // Konteks tx yang sudah COMMIT tidak dihitung: pekerjaan async yang
    // dijadwalkan dari dalam tx (mis. antrean hub) membuka tx baru.
    if (this.txContext.getStore()?.active) return fn(this);
    const run = async (): Promise<T> => {
      const ctx = { active: true };
      this.raw.exec('BEGIN');
      try {
        const out = await this.txContext.run(ctx, () => fn(this));
        this.raw.exec('COMMIT');
        return out;
      } catch (err) {
        try { this.raw.exec('ROLLBACK'); } catch { /* abaikan */ }
        throw err;
      } finally {
        ctx.active = false;
      }
    };
    const p = this.txQueue.then(run, run);
    this.txQueue = p.then(() => undefined, () => undefined);
    return p;
  }

  async close(): Promise<void> {
    this.raw.close();
  }
}

export interface OpenDbOptions {
  /** Bootstrap owner (created only when the users table is empty). */
  ownerEmail?: string;
  ownerPassphrase?: string;
  /** postgres:// URL → driver PostgreSQL (skema tetap, mode SaaS). */
  dbUrl?: string;
}

/**
 * Tunggu PostgreSQL siap menerima koneksi dengan retry/backoff
 * terbatas. Insiden 19 Des 2026: boot engine gagal total karena satu
 * timeout koneksi PG sesaat (jendela backup) → crash-loop pm2.
 * Boot kini menunggu PG pulih (maks ~30 dtk) sebelum menyerah.
 */
export async function waitForPgReady(
  ping: () => Promise<unknown>,
  opts: { attempts?: number; baseDelayMs?: number; maxDelayMs?: number; log?: (msg: string) => void } = {},
): Promise<number> {
  const attempts = Math.max(1, Math.floor(opts.attempts ?? 10));
  const baseDelayMs = Math.max(0, Math.floor(opts.baseDelayMs ?? 500));
  const maxDelayMs = Math.max(baseDelayMs, Math.floor(opts.maxDelayMs ?? 5_000));
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await ping();
      return attempt;
    } catch (err) {
      lastError = err;
      if (attempt >= attempts) break;
      const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
      opts.log?.(`[boot] PostgreSQL belum siap (percobaan ${attempt}/${attempts}): ${String(err instanceof Error ? err.message : err).slice(0, 160)} — coba lagi ${delay}ms`);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw new Error(`PostgreSQL tidak siap sesudah ${attempts} percobaan: ${String(lastError instanceof Error ? lastError.message : lastError).slice(0, 200)}`);
}

export async function openDb(path: string, opts: OpenDbOptions = {}): Promise<Db> {
  // ASTAMESH_DB_URL + ':memory:' = mode test PG: skema efemeral per
  // openDb agar isolasi test setara SQLite :memory:. Suite PG penuh
  // memakai ASTAMESH_PG_TEST=1: path file dipetakan ke skema PG persisten
  // per path (reopen path yang sama melihat data yang sama, seperti file
  // SQLite), sehingga test yang membuka ulang DB tetap sah di PG.
  // Tanpa flag itu path file tetap SQLite (test migrasi legacy membaca
  // file SQLite sungguhan).
  if (opts.dbUrl) return openPgDb(opts.dbUrl, opts, { dropOnClose: false });
  const envUrl = process.env.ASTAMESH_DB_URL;
  if (envUrl && path === ':memory:') return openPgDb(envUrl, opts, { dropOnClose: true });
  if (envUrl && process.env.ASTAMESH_PG_TEST === '1') {
    const schema = `t_${createHash('sha256').update(resolve(path)).digest('hex').slice(0, 24)}`;
    // Segar per proses test: skema per path dibuang pada open pertama di
    // proses ini (file SQLite test selalu baru), reopen dalam proses yang
    // sama tetap melihat data yang sama.
    const freshSchema = !pgTestSchemasSeen.has(schema);
    pgTestSchemasSeen.add(schema);
    return openPgDb(envUrl, opts, { schema, dropOnClose: false, freshSchema });
  }
  const db = new SqliteDb(new DatabaseSync(path));
  await db.exec('PRAGMA journal_mode = WAL;');
  await db.exec('PRAGMA foreign_keys = ON;');
  await db.exec('PRAGMA busy_timeout = 5000;');
  await migrate(db, opts);
  await migrateCommerce(db);
  return db;
}

// ---------- PostgreSQL (v0.17 Skala tahap 2) ----------

/** Terjemahkan placeholder `?` → `$n`, menghormati string & identifier. */
export function toPgSql(sql: string): string {
  let out = '';
  let n = 0;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      out += ch;
      for (i++; i < sql.length; i++) {
        out += sql[i];
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") { out += sql[++i]; continue; }
          break;
        }
      }
    } else if (ch === '"') {
      out += ch;
      for (i++; i < sql.length; i++) {
        out += sql[i];
        if (sql[i] === '"') break;
      }
    } else if (ch === '?') {
      out += `$${++n}`;
    } else {
      out += ch;
    }
  }
  return out;
}

function pgParams(params?: readonly DbValue[]): (string | number | bigint | null | Buffer)[] {
  return (params ?? []).map((p) =>
    p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p instanceof Uint8Array ? Buffer.from(p) : p,
  );
}

type PgPool = import('pg').Pool;
type PgClient = import('pg').PoolClient;

interface PgTxContext {
  client: PgClient;
  /** false setelah COMMIT/ROLLBACK: konteks async yang tertinggal
   * (mis. antrean hub yang dibuat di dalam tx) tidak boleh memakai
   * client yang sudah dilepas kembali ke pool. */
  active: boolean;
}

class PgDb implements Db {
  readonly dialect = 'postgres' as const;
  private txClient = new AsyncLocalStorage<PgTxContext>();

  constructor(
    private readonly pool: PgPool,
    private readonly ephemeralSchema: string | null,
  ) {}

  private activeClient(): PgClient | undefined {
    const ctx = this.txClient.getStore();
    return ctx?.active ? ctx.client : undefined;
  }

  private async query<T>(sql: string, params?: readonly DbValue[]): Promise<T[]> {
    const client = this.activeClient();
    const res = client
      ? await client.query(toPgSql(sql), pgParams(params))
      : await this.pool.query(toPgSql(sql), pgParams(params));
    return res.rows as T[];
  }

  async get<T = Record<string, unknown>>(sql: string, params?: readonly DbValue[]): Promise<T | undefined> {
    const rows = await this.query<T>(sql, params);
    return rows[0];
  }

  async all<T = Record<string, unknown>>(sql: string, params?: readonly DbValue[]): Promise<T[]> {
    return this.query<T>(sql, params);
  }

  async run(sql: string, params?: readonly DbValue[]): Promise<DbRunResult> {
    const client = this.activeClient();
    const res = client
      ? await client.query(toPgSql(sql), pgParams(params))
      : await this.pool.query(toPgSql(sql), pgParams(params));
    return { changes: res.rowCount ?? 0 };
  }

  async exec(sql: string): Promise<void> {
    const client = this.activeClient();
    if (client) await client.query(sql);
    else await this.pool.query(sql);
  }

  async tx<T>(fn: (db: Db) => Promise<T>): Promise<T> {
    if (this.activeClient()) return fn(this);
    const client = await this.pool.connect();
    const ctx: PgTxContext = { client, active: true };
    try {
      await client.query('BEGIN');
      const out = await this.txClient.run(ctx, () => fn(this));
      await client.query('COMMIT');
      return out;
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch { /* abaikan */ }
      throw err;
    } finally {
      ctx.active = false;
      client.release();
    }
  }

  async close(): Promise<void> {
    if (this.ephemeralSchema) {
      try { await this.pool.query(`DROP SCHEMA IF EXISTS "${this.ephemeralSchema}" CASCADE`); } catch { /* abaikan */ }
    }
    await this.pool.end();
  }
}

async function runPgMigrations(db: PgDb): Promise<void> {
  const { readdir, readFile } = await import('node:fs/promises');
  const dir = new URL('../migrations/pg/', import.meta.url);
  await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const applied = new Set(((await db.all('SELECT version FROM schema_migrations')) as { version: string }[]).map((r) => r.version));
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(new URL(file, dir), 'utf8');
    await db.tx(async () => {
      // DDL migrasi (mis. CREATE INDEX tabel besar) tidak boleh
      // terpotong statement_timeout pool.
      await db.run('SET LOCAL statement_timeout = 0');
      await db.exec(sql);
      await db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [file, nowIso()]);
    });
  }
}

const pgTestSchemasSeen = new Set<string>();

async function openPgDb(
  url: string,
  opts: OpenDbOptions,
  mode: { schema?: string; dropOnClose: boolean; freshSchema?: boolean },
): Promise<Db> {
  const pg = await import('pg');
  // COUNT/SUM int8 → number (row mapper mengharapkan number).
  pg.types.setTypeParser(20, (v: string) => parseInt(v, 10));
  const schema = mode.schema
    ?? (mode.dropOnClose
      ? `s_${Math.random().toString(16).slice(2, 14)}`
      : (process.env.ASTAMESH_PG_SCHEMA ?? 'public'));
  if (schema !== 'public') {
    const boot = new pg.Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 5_000 });
    try {
      await waitForPgReady(() => boot.query('SELECT 1'), { log: (m) => console.warn(m) });
      if (mode.freshSchema) await boot.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await boot.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    } finally {
      await boot.end();
    }
  }
  // Timeout keras pool: koneksi/query yang menggantung menjadi error
  // terbatas, bukan menahan antrean ruang selamanya. statement_timeout
  // 10 detik cukup untuk query aplikasi; migrasi mematikan batas ini
  // per transaksi (SET LOCAL) agar DDL besar tidak terpotong.
  const statementTimeoutMs = Math.floor(Number(process.env.ASTAMESH_PG_STATEMENT_TIMEOUT_MS ?? 10_000));
  const connectTimeoutMs = Math.floor(Number(process.env.ASTAMESH_PG_CONNECT_TIMEOUT_MS ?? 5_000));
  const pool = new pg.Pool({
    connectionString: url,
    // Pool lebih besar: jalur WS/run agent menjalankan banyak query
    // pendek konkuren; pool 10 menjadi antrean global di bawah beban.
    max: Math.max(2, Number(process.env.ASTAMESH_PG_POOL_MAX ?? 20) || 20),
    idleTimeoutMillis: 30_000,
    ...(connectTimeoutMs > 0 ? { connectionTimeoutMillis: connectTimeoutMs } : {}),
    allowExitOnIdle: true,
    options: `-c search_path=${schema}${statementTimeoutMs > 0 ? ` -c statement_timeout=${statementTimeoutMs}` : ''}`,
  });
  const db = new PgDb(pool, mode.dropOnClose ? schema : null);
  // Boot tahan PG lambat/sesaat tidak tersedia: tunggu siap dengan
  // backoff sebelum migrasi, bukan crash-loop.
  await waitForPgReady(() => pool.query('SELECT 1'), { log: (m) => console.warn(m) });
  await runPgMigrations(db);
  await bootstrapTenancy(db, opts);
  // Paritas SQLite: adopsi baris Muse lama + kolom leak-guard juga
  // ditegakkan di PG (idempoten; migrasi PG baseline sudah membuat
  // kolomnya, ini menjaga baris lama tanpa user_id tetap teradopsi).
  await migrateMuseAccountsOwner(db);
  await migrateMuseLeakGuard(db);
  await migrateMuseAttribution(db);
  return db;
}

export async function getMeta(db: Db, key: string): Promise<string | null> {
  const row = (await db.get('SELECT value FROM meta WHERE key = ?', [key])) as { value: string } | undefined;
  return row ? String(row.value) : null;
}

export async function setMeta(db: Db, key: string, value: string): Promise<void> {
  (await db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, value]));
}

/** Bootstrap workspace id (fallback tenant for internal callers/tests). */
export async function defaultWorkspaceId(db: Db): Promise<string> {
  const fromMeta = (await getMeta(db, 'bootstrap_workspace_id'));
  if (fromMeta) return fromMeta;
  const row = (await db.get('SELECT id FROM workspaces ORDER BY created_at LIMIT 1')) as { id: string } | undefined;
  return row ? String(row.id) : '';
}

// Pemilik bootstrap tidak pernah berubah setelah ditetapkan; cache
// per instance Db agar authenticate() tidak query meta tiap panggilan.
const bootstrapOwnerCache = new WeakMap<Db, string>();

export async function bootstrapOwnerId(db: Db): Promise<string | null> {
  const hit = bootstrapOwnerCache.get(db);
  if (hit) return hit;
  const value = await getMeta(db, 'bootstrap_owner_id');
  if (value) bootstrapOwnerCache.set(db, value);
  return value;
}

export async function tx<T>(db: Db, fn: (db: Db) => Promise<T>): Promise<T> {
  return db.tx(fn);
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  email_verified_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  purpose TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_email_tokens_user ON email_tokens(user_id, purpose, created_at);

CREATE TABLE IF NOT EXISTS mail_outbox (
  id TEXT PRIMARY KEY,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  body_html TEXT NOT NULL,
  purpose TEXT NOT NULL,
  created_at TEXT NOT NULL,
  sent_at TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_mail_outbox_created ON mail_outbox(created_at);

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL DEFAULT 'member',
  joined_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_ws_members_user ON workspace_members(user_id);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE,
  active_workspace_id TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user_created ON sessions(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  user_id TEXT,
  handle TEXT NOT NULL,
  display_name TEXT NOT NULL,
  avatar_hue INTEGER NOT NULL DEFAULT 200,
  kind TEXT NOT NULL,
  brain_type TEXT NOT NULL,
  brain_config TEXT NOT NULL DEFAULT '{}',
  card TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'online',
  permission_level INTEGER NOT NULL DEFAULT 3,
  created_at TEXT NOT NULL,
  UNIQUE (workspace_id, handle)
);

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  name TEXT NOT NULL,
  topic TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'open',
  group_mode TEXT NOT NULL DEFAULT 'relay',
  kind TEXT NOT NULL DEFAULT 'room' CHECK (kind IN ('room','dm')),
  dm_pair_key TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- v0.22.0 Friends + DM: pertemanan antar pengguna. Satu baris per
-- pasangan ternormalisasi (indeks ekspresi min/max); blocked_by mencatat
-- pihak yang memblokir agar hanya ia yang bisa menghapus blokirnya.
CREATE TABLE IF NOT EXISTS friendships (
  id TEXT PRIMARY KEY,
  requester_id TEXT NOT NULL REFERENCES users(id),
  addressee_id TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined','blocked')),
  blocked_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (requester_id <> addressee_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_friendships_pair
  ON friendships (min(requester_id, addressee_id), max(requester_id, addressee_id));
CREATE INDEX IF NOT EXISTS idx_friendships_requester ON friendships(requester_id, status);
CREATE INDEX IF NOT EXISTS idx_friendships_addressee ON friendships(addressee_id, status);

-- v0.22.10 Hapus ruang: DM disembunyikan per pengguna (bukan dihapus
-- sepihak); muncul lagi bila ada pesan lebih baru dari hidden_at.
CREATE TABLE IF NOT EXISTS dm_hidden (
  room_id TEXT NOT NULL REFERENCES rooms(id),
  user_id TEXT NOT NULL,
  hidden_at TEXT NOT NULL,
  PRIMARY KEY (room_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_dm_hidden_user ON dm_hidden(user_id);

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
  workspace_id TEXT,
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
  workspace_id TEXT,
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

CREATE TABLE IF NOT EXISTS task_verifications (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  agent_id TEXT NOT NULL,
  decision TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS context_items (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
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
  workspace_id TEXT,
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
  workspace_id TEXT,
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
  workspace_id TEXT,
  agent_id TEXT NOT NULL,
  remaining REAL,
  reset_at TEXT,
  source TEXT NOT NULL,
  taken_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quota_agent ON quota_snapshots(agent_id, taken_at);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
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
  workspace_id TEXT,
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

CREATE TABLE IF NOT EXISTS connectors (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('whatsapp','telegram_bot','youtube','github','facebook_page')),
  label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'disconnected' CHECK (status IN ('disconnected','connecting','pairing','connected','error')),
  config TEXT NOT NULL DEFAULT '{}',
  last_error TEXT,
  last_checked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_connectors_workspace_owner ON connectors(workspace_id, user_id);
CREATE INDEX IF NOT EXISTS idx_connectors_user ON connectors(user_id);

-- Muse session accounts: per-user property (each user connects their own
-- Muse account), NOT workspace-scoped. Cookies live in the Chromium
-- profile + encrypted vault backup; this table only carries status
-- metadata.
CREATE TABLE IF NOT EXISTS muse_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'disconnected',
  profile_dir TEXT NOT NULL,
  last_checked_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL
);

-- Per-account daily usage estimates (chars/4) from muse-session runs.
-- Muse exposes no verified remaining-quota API, so only measured usage
-- is recorded; "sisa" is never invented.
CREATE TABLE IF NOT EXISTS muse_usage_daily (
  account_id TEXT NOT NULL,
  date TEXT NOT NULL,
  tokens_in_est INTEGER NOT NULL DEFAULT 0,
  tokens_out_est INTEGER NOT NULL DEFAULT 0,
  messages INTEGER NOT NULL DEFAULT 0,
  last_active_at TEXT,
  PRIMARY KEY (account_id, date)
);

-- Per-agent daily token usage for API/CLI brains. Provider-measured counts
-- and chars/4 estimates live in separate columns so the UI can label
-- estimates honestly instead of mixing them into measured totals.
-- Muse-session agents keep using muse_usage_daily (per account).
CREATE TABLE IF NOT EXISTS agent_usage_daily (
  agent_id TEXT NOT NULL,
  date TEXT NOT NULL,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  est_tokens_in INTEGER NOT NULL DEFAULT 0,
  est_tokens_out INTEGER NOT NULL DEFAULT 0,
  runs INTEGER NOT NULL DEFAULT 0,
  last_active_at TEXT,
  PRIMARY KEY (agent_id, date)
);

-- Proxy profiles for Muse browser traffic: per-user property.
-- Passwords live in the encrypted vault (scope 'muse-proxy'), never in
-- this table. country = 2-letter targeting suffix '-country-xx' applied
-- to the username at connect time.
CREATE TABLE IF NOT EXISTS proxy_profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  protocol TEXT NOT NULL DEFAULT 'http',
  host TEXT NOT NULL,
  port INTEGER NOT NULL,
  username TEXT NOT NULL DEFAULT '',
  country TEXT,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_proxy_profiles_user ON proxy_profiles(user_id);

-- Gemini CLI login accounts: per-user property, several accounts per
-- user allowed. Each account owns a session HOME at
-- <dbDir>/gemini-cli-home/<accountId>/ holding the CLI's own OAuth
-- credential files; this table only carries label + HOME metadata.
CREATE TABLE IF NOT EXISTS gemini_cli_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  label TEXT NOT NULL,
  home_dir TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gemini_cli_accounts_user ON gemini_cli_accounts(user_id);

-- Perangkat & Remote: perangkat milik user yang terhubung keluar ke
-- engine (relay WS). Token hash-only; pairing code sekali pakai.
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'other',
  token_hash TEXT NOT NULL UNIQUE,
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  auto_approve INTEGER NOT NULL DEFAULT 1,
  last_seen_at TEXT,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_devices_user ON devices(user_id);

CREATE TABLE IF NOT EXISTS device_pairings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  code_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_device_pairings_user ON device_pairings(user_id, created_at);

-- Audit setiap perintah remote: siapa, perangkat mana, hasil apa.
CREATE TABLE IF NOT EXISTS device_exec_log (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id),
  user_id TEXT NOT NULL,
  command TEXT NOT NULL,
  cwd TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  approval_reason TEXT,
  exit_code INTEGER,
  error TEXT,
  output_text TEXT NOT NULL DEFAULT '',
  output_bytes INTEGER NOT NULL DEFAULT 0,
  truncated INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_device_exec_device ON device_exec_log(device_id, started_at);

-- Lampiran berkas (v0.18.0): berkas di <dbDir>/attachments/<workspaceId>/,
-- baris ini hanya metadata. source: upload | generated.
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  room_id TEXT,
  uploader_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage_name TEXT NOT NULL,
  thumb_name TEXT,
  source TEXT NOT NULL DEFAULT 'upload',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachments_ws ON attachments(workspace_id, created_at);
CREATE INDEX IF NOT EXISTS idx_attachments_room ON attachments(room_id);

-- Kuota harian tools agent (v0.19.0): per pengguna, tanggal WIB (Asia/Jakarta).
CREATE TABLE IF NOT EXISTS tool_usage_daily (
  user_id TEXT NOT NULL,
  date TEXT NOT NULL,
  tool TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, date, tool)
);

-- Konfigurasi provider media per-workspace (v0.18.0). API key TIDAK di sini:
-- key tinggal di vault (secrets, nama media:<workspaceId>:api_key).
CREATE TABLE IF NOT EXISTS media_providers (
  workspace_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'fal',
  base_url TEXT,
  image_model TEXT,
  tts_model TEXT,
  video_model TEXT,
  updated_at TEXT NOT NULL
);

-- Job generate media async (video): status pending|done|failed.
CREATE TABLE IF NOT EXISTS media_jobs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  prompt TEXT NOT NULL,
  provider TEXT NOT NULL,
  external_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  attachment_id TEXT,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_media_jobs_pending ON media_jobs(status, created_at);

-- v0.23.0 Agent terjadwal: jadwal agent menjalankan prompt ke ruang
-- tanpa pengguna hadir. Pola: once|daily|weekly|interval. next_run_at
-- selalu UTC ISO (dihitung dari pola + timezone pengguna).
CREATE TABLE IF NOT EXISTS agent_schedules (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  pattern TEXT NOT NULL CHECK (pattern IN ('once','daily','weekly','interval')),
  time_of_day TEXT,
  weekdays TEXT,
  interval_minutes INTEGER,
  run_at TEXT,
  timezone TEXT NOT NULL DEFAULT 'Asia/Jakarta',
  active INTEGER NOT NULL DEFAULT 1,
  ends_at TEXT,
  next_run_at TEXT,
  last_run_at TEXT,
  last_status TEXT,
  last_message_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_schedules_due ON agent_schedules(active, next_run_at);
CREATE INDEX IF NOT EXISTS idx_schedules_agent ON agent_schedules(agent_id);
CREATE INDEX IF NOT EXISTS idx_schedules_user ON agent_schedules(user_id, active);
CREATE INDEX IF NOT EXISTS idx_schedules_room ON agent_schedules(room_id);

-- Riwayat eksekusi jadwal: fired|skipped_overlap|skipped_paused|
-- skipped_missed|failed|agent_missing|room_missing|owner_missing|
-- completed_once. Kegagalan dicatat jujur, tidak pernah debit ganda.
CREATE TABLE IF NOT EXISTS schedule_runs (
  id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL,
  fired_at TEXT NOT NULL,
  status TEXT NOT NULL,
  message_id TEXT,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_schedule_runs_schedule ON schedule_runs(schedule_id, fired_at);

-- v0.24.0 Notifikasi push: langganan per pengguna+perangkat (Web Push
-- VAPID dan FCM Android), preferensi per jenis kejadian + jam tenang,
-- dan outbox pengiriman dengan retry terbatas. Langganan kedaluwarsa
-- (push service menjawab 404/410) dihapus otomatis oleh worker outbox.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('webpush','fcm')),
  endpoint TEXT NOT NULL,
  p256dh TEXT,
  auth TEXT,
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  UNIQUE (kind, endpoint)
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id, kind);

CREATE TABLE IF NOT EXISTS push_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  agent_reply INTEGER NOT NULL DEFAULT 1,
  dm INTEGER NOT NULL DEFAULT 1,
  friend_request INTEGER NOT NULL DEFAULT 1,
  scheduled_run INTEGER NOT NULL DEFAULT 1,
  marketplace_sale INTEGER NOT NULL DEFAULT 1,
  quiet_start TEXT,
  quiet_end TEXT,
  timezone TEXT NOT NULL DEFAULT 'Asia/Jakarta',
  updated_at TEXT NOT NULL
);

-- Outbox: satu baris per (kejadian, langganan). dedupe_key unik membuat
-- satu kejadian hanya menghasilkan satu push per perangkat. status:
-- pending|sent|failed|skipped. skipped mencatat alasan jujur di
-- last_error (preference_off|quiet_hours|viewing_room|online) —
-- jam tenang dilewati dengan catatan, tidak diantrekan.
CREATE TABLE IF NOT EXISTS push_outbox (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed','skipped')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_push_outbox_due ON push_outbox(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_push_outbox_user ON push_outbox(user_id, created_at);
`;

const WORKSPACE_TABLES = [
  'agents',
  'rooms',
  'tasks',
  'handoffs',
  'context_items',
  'knowledge',
  'approvals',
  'usage_ledger',
  'quota_snapshots',
  'api_tokens',
] as const;

async function tableColumns(db: Db, table: string): Promise<Set<string>> {
  if (db.dialect === 'postgres') {
    const rows = (await db.all(
      'SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ?',
      [table],
    )) as { name: string }[];
    return new Set(rows.map((r) => String(r.name)));
  }
  const rows = (await db.all(`PRAGMA table_info(${table})`)) as { name: string }[];
  return new Set(rows.map((r) => String(r.name)));
}

async function ensureColumn(db: Db, table: string, column: string, ddl: string): Promise<void> {
  if (!(await tableColumns(db, table)).has(column)) {
    (await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`));
  }
}

/**
 * Legacy agents table carried a global UNIQUE(handle). Rebuild it with
 * per-workspace uniqueness (UNIQUE(workspace_id, handle)) + tenancy columns.
 */
async function rebuildLegacyAgents(db: Db): Promise<void> {
  const row = (await db.get("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'agents'")) as
    | { sql: string }
    | undefined;
  if (!row || !/handle\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i.test(row.sql)) return;
  (await db.exec('PRAGMA foreign_keys = OFF'));
  (await db.exec('PRAGMA legacy_alter_table = ON'));
  try {
    (await tx(db, async () => {
            (await db.exec(`
        CREATE TABLE agents_new (
          id TEXT PRIMARY KEY,
          workspace_id TEXT,
          user_id TEXT,
          handle TEXT NOT NULL,
          display_name TEXT NOT NULL,
          avatar_hue INTEGER NOT NULL DEFAULT 200,
          kind TEXT NOT NULL,
          brain_type TEXT NOT NULL,
          brain_config TEXT NOT NULL DEFAULT '{}',
          card TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL DEFAULT 'online',
          permission_level INTEGER NOT NULL DEFAULT 3,
          created_at TEXT NOT NULL,
          UNIQUE (workspace_id, handle)
        );
        INSERT INTO agents_new (id, workspace_id, user_id, handle, display_name, avatar_hue, kind, brain_type, brain_config, card, status, permission_level, created_at)
          SELECT id, NULL, NULL, handle, display_name, avatar_hue, kind, brain_type, brain_config, card, status, permission_level, created_at FROM agents;
        DROP TABLE agents;
        ALTER TABLE agents_new RENAME TO agents;
      `));
          }));
  } finally {
    (await db.exec('PRAGMA legacy_alter_table = OFF'));
    (await db.exec('PRAGMA foreign_keys = ON'));
  }
}

function sanitizeHandleBase(localPart: string): string {
  const cleaned = localPart
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .slice(0, 30);
  return cleaned || 'user';
}

async function uniqueHandleInWorkspace(db: Db, workspaceId: string, base: string): Promise<string> {
  let candidate = base;
  let n = 2;
  for (;;) {
    const row = (await db.get('SELECT id FROM agents WHERE workspace_id = ? AND handle = ?', [workspaceId, candidate])) as
      | { id: string }
      | undefined;
    if (!row) return candidate;
    candidate = `${base}-${n++}`;
  }
}

/**
 * Bootstrap: on a database with no users yet (fresh install or legacy
 * single-user DB), create the owner account + "ASTA" workspace and adopt
 * every pre-existing row into it. The owner's password hash derives from
 * the engine passphrase, so the legacy passphrase keeps working as the
 * owner's password. Idempotent: runs only while users is empty.
 */
async function bootstrapTenancy(db: Db, opts: OpenDbOptions): Promise<void> {
  const count = (await db.get('SELECT COUNT(*) AS c FROM users')) as { c: number };
  if (Number(count.c) > 0) {
    // Safety net: never leave tenant rows unassigned.
    const ws = (await defaultWorkspaceId(db));
    if (ws) {
      for (const t of WORKSPACE_TABLES) {
        (await db.run(`UPDATE ${t} SET workspace_id = ? WHERE workspace_id IS NULL OR workspace_id = ''`, [ws]));
      }
    }
    return;
  }

  const email = (opts.ownerEmail ?? process.env.ASTAMESH_OWNER_EMAIL ?? 'dimasamirul1899@gmail.com')
    .trim()
    .toLowerCase();
  const passphrase = opts.ownerPassphrase ?? process.env.ASTAMESH_PASSPHRASE ?? 'astamesh';
  const now = nowIso();

  (await tx(db, async () => {
        const legacyHuman = (await (await db.get("SELECT id, display_name FROM agents WHERE id = 'user'"))) as
          | { id: string; display_name: string }
          | undefined;
        const userId = uuidv7();
        const workspaceId = uuidv7();
        const displayName = legacyHuman?.display_name ?? 'Owner';
        (await (await db.run('INSERT INTO users (id, email, password_hash, display_name, email_verified_at, created_at) VALUES (?, ?, ?, ?, ?, ?)', [userId, email, hashPassword(passphrase), displayName, now, now])));
        (await (await db.run('INSERT INTO workspaces (id, name, owner_user_id, created_at) VALUES (?, ?, ?, ?)', [workspaceId, 'ASTA', userId, now])));
        (await (await db.run("INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)", [workspaceId, userId, now])));
        (await setMeta(db, 'bootstrap_owner_id', userId));
        (await setMeta(db, 'bootstrap_workspace_id', workspaceId));

        if (legacyHuman) {
          (await (await db.run('UPDATE agents SET user_id = ?, workspace_id = ? WHERE id = ?', [userId, workspaceId, 'user'])));
        } else {
          const handle = (await uniqueHandleInWorkspace(db, workspaceId, sanitizeHandleBase(email.split('@')[0] ?? 'owner')));
          const card = {
            name: displayName,
            handle,
            version: '1.0.0',
            brainType: 'mock',
            skills: [],
            tags: [],
            capabilities: { streaming: true, tools: true, handoff: true, memory: true },
            security: { schemes: ['bearer'] },
          };
          (await (await db.run(`INSERT INTO agents (id, workspace_id, user_id, handle, display_name, avatar_hue, kind, brain_type, brain_config, card, status, permission_level, created_at)
         VALUES ('user', ?, ?, ?, ?, 210, 'human', 'mock', '{}', ?, 'online', 5, ?)`, [workspaceId, userId, handle, displayName, JSON.stringify(card), now])));
        }

        for (const t of WORKSPACE_TABLES) {
          (await (await db.run(`UPDATE ${t} SET workspace_id = ? WHERE workspace_id IS NULL OR workspace_id = ''`, [workspaceId])));
        }
      }));
}

/**
 * One-time email-verification migration: accounts that predate the feature
 * (including the bootstrap owner) count as verified. Guarded by a meta flag
 * so later registrations stay unverified until they click the emailed link.
 */
async function migrateEmailVerification(db: Db): Promise<void> {
  (await ensureColumn(db, 'users', 'email_verified_at', 'TEXT'));
  if ((await getMeta(db, 'email_verification_migrated'))) return;
  (await tx(db, async () => {
        (await (await db.run('UPDATE users SET email_verified_at = created_at WHERE email_verified_at IS NULL')));
        (await setMeta(db, 'email_verification_migrated', nowIso()));
      }));
}

/**
 * Muse accounts became per-user: add user_id and adopt legacy rows
 * (created when accounts belonged to the engine owner) to the bootstrap
 * owner. Runs after bootstrapTenancy so the owner id exists.
 */
async function migrateMuseAccountsOwner(db: Db): Promise<void> {
  (await ensureColumn(db, 'muse_accounts', 'user_id', 'TEXT'));
  // Mode sesi: 'cookie' (hanya cookie vault, browser efemeral) atau
  // 'profile' (profil Chromium persisten). Akun lama = profil.
  (await ensureColumn(db, 'muse_accounts', 'session_mode', "TEXT NOT NULL DEFAULT 'profile'"));
  // Profil proxy eksplisit per akun (network_mode='proxy'); NULL berarti
  // resolusi default pengguna / proxy bawaan engine.
  (await ensureColumn(db, 'muse_accounts', 'proxy_profile_id', 'TEXT'));
  // Per-room agent-turn brake (chat stretches): default 3, range 1–20.
  (await ensureColumn(db, 'rooms', 'hop_limit', 'INTEGER NOT NULL DEFAULT 3'));
  // Penanda ruang pribadi eksplisit (B01): hanya ruang bertanda yang boleh
  // ikut terhapus bersama agennya. Ruang lama NULL = tidak pernah dihapus
  // otomatis, berapa pun jumlah anggotanya.
  (await ensureColumn(db, 'rooms', 'private_agent_id', 'TEXT'));
  // B08: idempotensi pengiriman klien — retry dengan ID yang sama tidak
  // menggandakan pesan maupun routing.
  (await ensureColumn(db, 'messages', 'client_message_id', 'TEXT'));
  // B12: jeda agen per ruang. F02: pesan sumber handoff.
  (await ensureColumn(db, 'room_members', 'paused', 'INTEGER NOT NULL DEFAULT 0'));
  (await ensureColumn(db, 'handoffs', 'source_message_id', 'TEXT'));
  (await db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client_id ON messages (room_id, sender_id, client_message_id) WHERE client_message_id IS NOT NULL'));
  const ownerId = (await bootstrapOwnerId(db));
  const columns = (await tableColumns(db, 'muse_accounts'));
  if (!columns.has('network_mode')) {
    (await tx(db, async () => {
            (await db.exec("ALTER TABLE muse_accounts ADD COLUMN network_mode TEXT NOT NULL DEFAULT 'vpn'"));
            // Only the local engine owner can provision WireGuard. Preserve existing
            // direct access for other users' legacy sessions, never for proxied rows.
            if (columns.has('proxy_mode') && ownerId) {
              (await (await db.run("UPDATE muse_accounts SET network_mode = 'direct' WHERE user_id NOT IN (?, '') AND proxy_mode = 'direct'", [ownerId])));
            }
          }));
  }
  if (ownerId) {
    (await db.run('UPDATE muse_accounts SET user_id = ? WHERE user_id IS NULL OR user_id = ?', [ownerId, '']));
  }
  (await db.exec('CREATE INDEX IF NOT EXISTS idx_muse_accounts_user ON muse_accounts(user_id)'));
}

/**
 * Leak-guard egress: keadaan audit 3 lapis terakhir per akun Muse.
 * Hanya keadaan terakhir yang disimpan (tanpa riwayat/tren); akun lama
 * mulai dengan verdict NULL (belum pernah diaudit).
 */
async function migrateMuseLeakGuard(db: Db): Promise<void> {
  (await ensureColumn(db, 'muse_accounts', 'egress_ip', 'TEXT'));
  // ok|leak|warn|error|direct
  (await ensureColumn(db, 'muse_accounts', 'egress_verdict', 'TEXT'));
  (await ensureColumn(db, 'muse_accounts', 'egress_checked_at', 'TEXT'));
  // JSON ringkas 3 lapis + penyebab (MuseEgressDetail).
  (await ensureColumn(db, 'muse_accounts', 'egress_detail', 'TEXT'));
}

/**
 * Login Muse OTP native + heartbeat/kuota nyata (v0.19.1, migrasi PG
 * 0006): identitas akun Muse dari probe sesi (penjaga penimpaan
 * sesi), kesehatan heartbeat, dan snapshot kuota nyata terakhir.
 * Akun lama mulai NULL (belum pernah terverifikasi identitasnya).
 */
async function migrateMuseOtp(db: Db): Promise<void> {
  (await ensureColumn(db, 'muse_accounts', 'identity_id', 'TEXT'));
  (await ensureColumn(db, 'muse_accounts', 'identity_email', 'TEXT'));
  // ok|dead|unknown
  (await ensureColumn(db, 'muse_accounts', 'health_status', 'TEXT'));
  (await ensureColumn(db, 'muse_accounts', 'quota_json', 'TEXT'));
  (await ensureColumn(db, 'muse_accounts', 'quota_checked_at', 'TEXT'));
}

/**
 * B11: stamp the first day per-agent Muse attribution is recorded.
 * Keys mirror MUSE_ATTRIBUTED_FROM_KEY / _AT_KEY in agent-usage.ts
 * (kept literal here to avoid an import cycle). Idempotent: the stamp
 * is written once and never moved; historical account aggregates are
 * not backfilled into agents.
 */
async function migrateMuseAttribution(db: Db): Promise<void> {
  if ((await getMeta(db, 'muse_attributed_from'))) return;
  const now = new Date();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(now);
  (await setMeta(db, 'muse_attributed_from', today));
  (await setMeta(db, 'muse_attributed_from_at', now.toISOString()));
}

/**
 * Agent gratis ASTAC (Model A): tautan Telegram per pengguna, kode
 * tautan sekali pakai, dan outbox debit agar laporan pemakaian ke bot
 * tidak pernah hilang atau terdebit dua kali. Kolom agents.source
 * menandai agent ASTA Free ('astac-free') agar jalur eksekusi dan UI
 * dapat memperlakukannya khusus.
 */
async function migrateAstacFree(db: Db): Promise<void> {
  (await ensureColumn(db, 'agents', 'source', 'TEXT'));
  (await db.exec(`
    CREATE TABLE IF NOT EXISTS astac_links (
      user_id TEXT PRIMARY KEY REFERENCES users(id),
      telegram_id TEXT UNIQUE,
      telegram_username TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      agent_id TEXT,
      last_balance INTEGER,
      last_today_tokens INTEGER,
      last_debit_astac INTEGER,
      last_debit_at TEXT,
      balance_checked_at TEXT,
      linked_at TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS astac_link_codes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      code_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_astac_codes_user ON astac_link_codes(user_id, created_at);
    CREATE TABLE IF NOT EXISTS astac_debit_outbox (
      request_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      telegram_id TEXT NOT NULL,
      total_tokens INTEGER NOT NULL,
      prompt_tokens INTEGER NOT NULL,
      completion_tokens INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      next_retry_at TEXT NOT NULL,
      last_error TEXT,
      debited_astac INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_astac_outbox_pending ON astac_debit_outbox(status, next_retry_at);
  `));
}

async function migrate(db: Db, opts: OpenDbOptions): Promise<void> {
  (await db.exec(SCHEMA));
  (await rebuildLegacyAgents(db));
  (await migrateEmailVerification(db));
  // Login Google: subjek OpenID (sub) per user, unik bila terisi.
  (await ensureColumn(db, 'users', 'google_sub', 'TEXT'));
  // v0.18.0+: preset Cloudflare + TTS lokal pada konfigurasi media.
  (await ensureColumn(db, 'media_providers', 'cf_account_id', 'TEXT'));
  (await ensureColumn(db, 'media_providers', 'tts_source', "TEXT NOT NULL DEFAULT 'provider'"));
  (await ensureColumn(db, 'media_providers', 'tts_voice', 'TEXT'));
  (await db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub) WHERE google_sub IS NOT NULL'));
  // v0.22.0: kolom DM pada rooms lama + indeks unik pasangan DM.
  (await ensureColumn(db, 'rooms', 'kind', "TEXT NOT NULL DEFAULT 'room' CHECK (kind IN ('room','dm'))"));
  (await ensureColumn(db, 'rooms', 'dm_pair_key', 'TEXT'));
  (await db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_rooms_dm_pair ON rooms(dm_pair_key) WHERE dm_pair_key IS NOT NULL'));
  // Audit v22 (paritas PG 0010): buang indeks duplikat UNIQUE(room_id,
  // seq), kolom retry media_jobs pada DB lama.
  (await db.exec('DROP INDEX IF EXISTS idx_messages_room_seq'));
  (await ensureColumn(db, 'media_jobs', 'attempts', 'INTEGER NOT NULL DEFAULT 0'));
  (await ensureColumn(db, 'media_jobs', 'next_retry_at', 'TEXT'));
  (await ensureColumn(db, 'agents', 'workspace_id', 'TEXT'));
  (await ensureColumn(db, 'agents', 'user_id', 'TEXT'));
  for (const t of WORKSPACE_TABLES) {
    if (t !== 'agents') (await ensureColumn(db, t, 'workspace_id', 'TEXT'));
  }
  (await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_agents_ws ON agents(workspace_id);
    CREATE INDEX IF NOT EXISTS idx_agents_user ON agents(user_id);
    CREATE INDEX IF NOT EXISTS idx_rooms_ws ON rooms(workspace_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_ws ON tasks(workspace_id);
    CREATE INDEX IF NOT EXISTS idx_handoffs_ws ON handoffs(workspace_id);
    CREATE INDEX IF NOT EXISTS idx_context_ws ON context_items(workspace_id);
    CREATE INDEX IF NOT EXISTS idx_knowledge_ws ON knowledge(workspace_id);
    CREATE INDEX IF NOT EXISTS idx_approvals_ws ON approvals(workspace_id, status);
    CREATE INDEX IF NOT EXISTS idx_usage_ws ON usage_ledger(workspace_id);
    CREATE INDEX IF NOT EXISTS idx_quota_ws ON quota_snapshots(workspace_id);
    CREATE INDEX IF NOT EXISTS idx_api_tokens_ws ON api_tokens(workspace_id);
  `));
  (await bootstrapTenancy(db, opts));
  (await migrateMuseAccountsOwner(db));
  (await migrateMuseLeakGuard(db));
  (await migrateMuseOtp(db));
  (await migrateMuseAttribution(db));
  (await migrateAstacFree(db));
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
    workspaceId: s(r.workspace_id ?? ''),
    userId: sn(r.user_id),
    handle: s(r.handle),
    displayName: s(r.display_name),
    avatarHue: n(r.avatar_hue),
    kind: s(r.kind) as Agent['kind'],
    brainType: s(r.brain_type) as Agent['brainType'],
    brainConfig: j(r.brain_config, {}),
    source: sn(r.source),
    card: j(r.card, {} as Agent['card']),
    status: s(r.status) as Agent['status'],
    permissionLevel: n(r.permission_level),
    createdAt: s(r.created_at),
  };
}

export function rowToRoom(r: Row): Room {
  return {
    id: s(r.id),
    workspaceId: s(r.workspace_id ?? ''),
    name: s(r.name),
    topic: s(r.topic),
    mode: s(r.mode) as Room['mode'],
    groupMode: s(r.group_mode) as Room['groupMode'],
    hopLimit: typeof r.hop_limit === 'number' ? r.hop_limit : 3,
    kind: r.kind === 'dm' ? 'dm' : 'room',
    dmPairKey: sn(r.dm_pair_key),
    privateAgentId: sn(r.private_agent_id),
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
    paused: n(r.paused) === 1,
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
    workspaceId: s(r.workspace_id ?? ''),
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

export function rowToVerification(r: Row): TaskVerification {
  return {
    id: s(r.id),
    taskId: s(r.task_id),
    agentId: s(r.agent_id),
    decision: s(r.decision) as TaskVerification['decision'],
    note: sn(r.note),
    createdAt: s(r.created_at),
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
    workspaceId: s(r.workspace_id ?? ''),
    fromAgent: s(r.from_agent),
    toAgent: s(r.to_agent),
    intent: s(r.intent) as Handoff['intent'],
    taskId: sn(r.task_id),
    messageId: s(r.message_id),
    sourceMessageId: sn(r.source_message_id),
    status: s(r.status) as Handoff['status'],
    resultMessageId: sn(r.result_message_id),
    createdAt: s(r.created_at),
    completedAt: sn(r.completed_at),
  };
}

export function rowToContextItem(r: Row): ContextItem {
  return {
    id: s(r.id),
    workspaceId: s(r.workspace_id ?? ''),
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
    workspaceId: s(r.workspace_id ?? ''),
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
    workspaceId: s(r.workspace_id ?? ''),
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

export function rowToUser(r: Row): User {
  return {
    id: s(r.id),
    email: s(r.email),
    displayName: s(r.display_name),
    emailVerified: r.email_verified_at !== null && r.email_verified_at !== undefined,
    createdAt: s(r.created_at),
  };
}

export function rowToWorkspace(r: Row): Workspace {
  return {
    id: s(r.id),
    name: s(r.name),
    ownerUserId: s(r.owner_user_id),
    createdAt: s(r.created_at),
  };
}

/** Row shape for the member listing join (workspace_members ⋈ users ⋈ agents). */
export function rowToWorkspaceMember(r: Row): WorkspaceMemberInfo {
  return {
    userId: s(r.user_id),
    email: s(r.email),
    displayName: s(r.display_name),
    role: s(r.role) as WorkspaceMemberInfo['role'],
    agentId: s(r.agent_id ?? ''),
    handle: s(r.handle ?? ''),
    joinedAt: s(r.joined_at),
  };
}
