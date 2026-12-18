-- Login Muse OTP native + heartbeat/kuota nyata (v0.19.1).
-- identity_id/identity_email: identitas akun Muse dari probe sesi,
-- dipakai menolak penimpaan sesi akun lain secara senyap.
-- health_status: ok|dead|unknown dari heartbeat /api/session.
-- quota_json: snapshot kuota nyata terakhir (MuseQuotaInfo JSON).
ALTER TABLE muse_accounts ADD COLUMN IF NOT EXISTS identity_id TEXT;
ALTER TABLE muse_accounts ADD COLUMN IF NOT EXISTS identity_email TEXT;
ALTER TABLE muse_accounts ADD COLUMN IF NOT EXISTS health_status TEXT;
ALTER TABLE muse_accounts ADD COLUMN IF NOT EXISTS quota_json TEXT;
ALTER TABLE muse_accounts ADD COLUMN IF NOT EXISTS quota_checked_at TEXT;
