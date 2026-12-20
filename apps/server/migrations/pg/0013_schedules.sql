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
