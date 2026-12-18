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
