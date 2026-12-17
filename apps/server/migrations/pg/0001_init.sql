-- Skema PostgreSQL AstaMesh (v0.17 Skala) — bentuk final setara SQLite
-- setelah seluruh migrasi SQLite (db.ts SCHEMA + ensureColumn + AstacFree).
-- Kolom boolean-ish tetap INTEGER 0/1 dan timestamp tetap TEXT ISO agar
-- row mapper & perbandingan leksikografis identik di kedua driver.
-- Pencarian memori: tsvector 'simple' ter-generate + GIN (pengganti FTS5).

CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  email_verified_at TEXT,
  google_sub TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_users_google_sub ON users(google_sub) WHERE google_sub IS NOT NULL;

CREATE TABLE email_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  purpose TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_email_tokens_user ON email_tokens(user_id, purpose, created_at);

CREATE TABLE mail_outbox (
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
CREATE INDEX idx_mail_outbox_created ON mail_outbox(created_at);

CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE workspace_members (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL DEFAULT 'member',
  joined_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX idx_ws_members_user ON workspace_members(user_id);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE,
  active_workspace_id TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
-- token_hash unik di atas sudah menjadi indeks jalur panas auth.

CREATE TABLE agents (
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
  source TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (workspace_id, handle)
);
CREATE INDEX idx_agents_ws ON agents(workspace_id);
CREATE INDEX idx_agents_user ON agents(user_id);

CREATE TABLE rooms (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  name TEXT NOT NULL,
  topic TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'open',
  group_mode TEXT NOT NULL DEFAULT 'relay',
  hop_limit INTEGER NOT NULL DEFAULT 3,
  private_agent_id TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_rooms_ws ON rooms(workspace_id);

CREATE TABLE room_members (
  room_id TEXT NOT NULL REFERENCES rooms(id),
  agent_id TEXT NOT NULL REFERENCES agents(id),
  role TEXT NOT NULL DEFAULT 'member',
  auto_reply INTEGER NOT NULL DEFAULT 1,
  joined_at TEXT NOT NULL,
  seen_seq INTEGER NOT NULL DEFAULT 0,
  paused INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (room_id, agent_id)
);
CREATE INDEX idx_room_members_agent ON room_members(agent_id);
-- room_members(room_id) terlayani awalan PK (room_id, agent_id).

CREATE TABLE messages (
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
  client_message_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (room_id, seq)
);
CREATE INDEX idx_messages_room_seq ON messages(room_id, seq);
CREATE INDEX idx_messages_causation ON messages(causation_id);
CREATE UNIQUE INDEX idx_messages_client_id ON messages (room_id, sender_id, client_message_id) WHERE client_message_id IS NOT NULL;

CREATE TABLE routing_decisions (
  message_id TEXT PRIMARY KEY REFERENCES messages(id),
  candidates TEXT NOT NULL,
  judge_output TEXT,
  chosen TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE admissions (
  message_id TEXT NOT NULL REFERENCES messages(id),
  agent_id TEXT NOT NULL,
  decision TEXT NOT NULL,
  reason TEXT NOT NULL,
  PRIMARY KEY (message_id, agent_id)
);

CREATE TABLE tasks (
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
CREATE INDEX idx_tasks_ws ON tasks(workspace_id);
CREATE INDEX idx_tasks_ws_status ON tasks(workspace_id, status);

CREATE TABLE handoffs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  from_agent TEXT NOT NULL,
  to_agent TEXT NOT NULL,
  intent TEXT NOT NULL,
  task_id TEXT,
  message_id TEXT NOT NULL,
  source_message_id TEXT,
  status TEXT NOT NULL DEFAULT 'stored',
  result_message_id TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX idx_handoffs_task ON handoffs(task_id);
CREATE INDEX idx_handoffs_to ON handoffs(to_agent, status);
CREATE INDEX idx_handoffs_ws ON handoffs(workspace_id);

CREATE TABLE task_evidence (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  agent_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE task_verifications (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  agent_id TEXT NOT NULL,
  decision TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE context_items (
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
  last_accessed_at TEXT,
  search_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(text, '') || ' ' || coalesce(keywords, ''))) STORED
);
CREATE INDEX idx_context_scope ON context_items(scope);
CREATE INDEX idx_context_ws ON context_items(workspace_id);
CREATE INDEX idx_context_search ON context_items USING GIN (search_vector);

CREATE TABLE knowledge (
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
CREATE INDEX idx_knowledge_ws ON knowledge(workspace_id);

CREATE TABLE usage_ledger (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  agent_id TEXT NOT NULL,
  room_id TEXT,
  task_id TEXT,
  kind TEXT NOT NULL,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  cost_est DOUBLE PRECISION NOT NULL DEFAULT 0,
  ref_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_usage_agent ON usage_ledger(agent_id, created_at);
CREATE INDEX idx_usage_ws ON usage_ledger(workspace_id);

CREATE TABLE quota_snapshots (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  agent_id TEXT NOT NULL,
  remaining DOUBLE PRECISION,
  reset_at TEXT,
  source TEXT NOT NULL,
  taken_at TEXT NOT NULL
);
CREATE INDEX idx_quota_agent ON quota_snapshots(agent_id, taken_at);
CREATE INDEX idx_quota_ws ON quota_snapshots(workspace_id);

CREATE TABLE approvals (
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
CREATE INDEX idx_approvals_hash ON approvals(action_hash, status);
CREATE INDEX idx_approvals_ws ON approvals(workspace_id, status);

CREATE TABLE api_tokens (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  agent_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX idx_api_tokens_ws ON api_tokens(workspace_id);

CREATE TABLE secrets (
  id TEXT PRIMARY KEY,
  agent_id TEXT,
  name TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (agent_id, name)
);

CREATE TABLE muse_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'disconnected',
  profile_dir TEXT NOT NULL,
  last_checked_at TEXT,
  last_error TEXT,
  session_mode TEXT NOT NULL DEFAULT 'profile',
  proxy_profile_id TEXT,
  network_mode TEXT NOT NULL DEFAULT 'vpn',
  egress_ip TEXT,
  egress_verdict TEXT,
  egress_checked_at TEXT,
  egress_detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_muse_accounts_user ON muse_accounts(user_id);

CREATE TABLE muse_usage_daily (
  account_id TEXT NOT NULL,
  date TEXT NOT NULL,
  tokens_in_est INTEGER NOT NULL DEFAULT 0,
  tokens_out_est INTEGER NOT NULL DEFAULT 0,
  messages INTEGER NOT NULL DEFAULT 0,
  last_active_at TEXT,
  PRIMARY KEY (account_id, date)
);

CREATE TABLE agent_usage_daily (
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
-- Kueri riwayat pemakaian memindai rentang tanggal lintas agen.
CREATE INDEX idx_agent_usage_date ON agent_usage_daily(date, agent_id);

CREATE TABLE proxy_profiles (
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
CREATE INDEX idx_proxy_profiles_user ON proxy_profiles(user_id);

CREATE TABLE gemini_cli_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  label TEXT NOT NULL,
  home_dir TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_gemini_cli_accounts_user ON gemini_cli_accounts(user_id);

CREATE TABLE devices (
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
CREATE INDEX idx_devices_user ON devices(user_id);

CREATE TABLE device_pairings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  code_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_device_pairings_user ON device_pairings(user_id, created_at);

CREATE TABLE device_exec_log (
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
CREATE INDEX idx_device_exec_device ON device_exec_log(device_id, started_at);

CREATE TABLE astac_links (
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

CREATE TABLE astac_link_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  code_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_astac_codes_user ON astac_link_codes(user_id, created_at);

CREATE TABLE astac_debit_outbox (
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
CREATE INDEX idx_astac_outbox_pending ON astac_debit_outbox(status, next_retry_at);
