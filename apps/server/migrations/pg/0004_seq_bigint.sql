-- seq pesan naik tanpa batas per ruang; INTEGER (int4) menolak nilai sentinel
-- besar dan akan penuh di skala besar. Naikkan ke BIGINT (SQLite INTEGER
-- sudah 64-bit, tidak perlu perubahan paritas).
ALTER TABLE messages ALTER COLUMN seq TYPE BIGINT;
ALTER TABLE room_members ALTER COLUMN seen_seq TYPE BIGINT;
