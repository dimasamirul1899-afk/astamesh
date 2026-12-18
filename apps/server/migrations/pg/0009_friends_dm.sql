-- v0.22.0 Friends + DM: pertemanan antar pengguna dan ruang DM pribadi.
-- DM tidak terikat workspace (workspace_id NULL): akses diatur pasangan
-- dm_pair_key + status friendship, bukan keanggotaan workspace.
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
  ON friendships (LEAST(requester_id, addressee_id), GREATEST(requester_id, addressee_id));
CREATE INDEX IF NOT EXISTS idx_friendships_requester ON friendships(requester_id, status);
CREATE INDEX IF NOT EXISTS idx_friendships_addressee ON friendships(addressee_id, status);

ALTER TABLE rooms ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'room' CHECK (kind IN ('room','dm'));
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS dm_pair_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_rooms_dm_pair ON rooms(dm_pair_key) WHERE dm_pair_key IS NOT NULL;
