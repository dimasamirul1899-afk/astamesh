-- Kuota harian tools agent (v0.19.0): per pengguna, tanggal WIB (Asia/Jakarta).
-- Paritas SQLite ada di SCHEMA apps/server/src/db.ts.
CREATE TABLE IF NOT EXISTS tool_usage_daily (
  user_id TEXT NOT NULL,
  date TEXT NOT NULL,
  tool TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, date, tool)
);
