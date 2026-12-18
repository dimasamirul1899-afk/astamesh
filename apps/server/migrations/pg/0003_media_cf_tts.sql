-- v0.18.0+: preset Cloudflare Workers AI + TTS lokal Piper.
ALTER TABLE media_providers ADD COLUMN IF NOT EXISTS cf_account_id TEXT;
ALTER TABLE media_providers ADD COLUMN IF NOT EXISTS tts_source TEXT NOT NULL DEFAULT 'provider';
ALTER TABLE media_providers ADD COLUMN IF NOT EXISTS tts_voice TEXT;
