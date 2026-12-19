-- v0.22.10 Hapus ruang: DM tidak dihapus sepihak — "Hapus percakapan"
-- hanya menyembunyikan DM dari daftar pengguna yang menyembunyikan.
-- DM muncul lagi bila ada pesan yang lebih baru dari hidden_at.
CREATE TABLE IF NOT EXISTS dm_hidden (
  room_id TEXT NOT NULL REFERENCES rooms(id),
  user_id TEXT NOT NULL,
  hidden_at TEXT NOT NULL,
  PRIMARY KEY (room_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_dm_hidden_user ON dm_hidden(user_id);
