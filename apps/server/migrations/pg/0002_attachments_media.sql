-- v0.18.0: lampiran berkas + provider media (BYO key) + job media async.
-- Paritas SQLite ada di SCHEMA apps/server/src/db.ts.

CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  room_id TEXT,
  uploader_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size BIGINT NOT NULL,
  sha256 TEXT NOT NULL,
  storage_name TEXT NOT NULL,
  thumb_name TEXT,
  source TEXT NOT NULL DEFAULT 'upload',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachments_ws ON attachments(workspace_id, created_at);
CREATE INDEX IF NOT EXISTS idx_attachments_room ON attachments(room_id);

CREATE TABLE IF NOT EXISTS media_providers (
  workspace_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'fal',
  base_url TEXT,
  image_model TEXT,
  tts_model TEXT,
  video_model TEXT,
  updated_at TEXT NOT NULL
);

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
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_media_jobs_pending ON media_jobs(status, created_at);
