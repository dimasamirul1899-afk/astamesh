-- v0.22 audit skalabilitas: indeks jalur panas, penghitung seq per
-- ruang, dan kolom retry poller. Pasangan SQLite ada di db.ts +
-- commerce-schema.ts (CREATE/ensureColumn idempoten).

-- Alokasi seq pesan tanpa MAX scan + advisory lock: UPDATE rooms
-- menaikkan penghitung dan RETURNING memberi seq berikutnya; kunci
-- baris rooms menyerialkan penulis per ruang (setara advisory lock
-- lama, satu statement lebih sedikit).
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS next_seq BIGINT NOT NULL DEFAULT 0;
UPDATE rooms r
   SET next_seq = COALESCE((SELECT MAX(m.seq) FROM messages m WHERE m.room_id = r.id), 0)
 WHERE r.next_seq = 0;

-- idx_messages_room_seq menduplikasi UNIQUE(room_id, seq) dari
-- 0001_init.sql: indeks unik yang sama melayani query room+seq.
DROP INDEX IF EXISTS idx_messages_room_seq;

-- Katalog marketplace: WHERE status='active' ORDER BY created_at DESC.
CREATE INDEX IF NOT EXISTS idx_skill_listings_status_created ON skill_listings(status, created_at DESC);

-- Jalur panas sesi sudah memakai UNIQUE token_hash; indeks ini untuk
-- MAX(created_at) per user (lastActiveAt Friends) dan penghapusan
-- sesi per user.
CREATE INDEX IF NOT EXISTS idx_sessions_user_created ON sessions(user_id, created_at DESC);

-- Retry poller media video: attempts tercatat + jadwal coba lagi.
ALTER TABLE media_jobs ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media_jobs ADD COLUMN IF NOT EXISTS next_retry_at TEXT;

-- Retry merge wallet: backoff tercatat per wallet, bukan scan 5 detik.
ALTER TABLE mesh_wallets ADD COLUMN IF NOT EXISTS merge_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE mesh_wallets ADD COLUMN IF NOT EXISTS merge_next_retry_at TEXT;
