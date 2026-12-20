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
