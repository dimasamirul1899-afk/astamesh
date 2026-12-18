-- v0.22.1: poller status invoice topup latar (celah Gerbang 2 audit
-- v22). Invoice pending yang callback settled-nya hilang kini
-- diperiksa berkala ke bot dengan backoff tercatat per invoice,
-- bukan hanya saat user membuka status. Pasangan SQLite ada di
-- commerce-schema.ts (CREATE/ensureColumn idempoten).

ALTER TABLE topup_invoices ADD COLUMN IF NOT EXISTS poll_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE topup_invoices ADD COLUMN IF NOT EXISTS next_poll_at TEXT;

-- Pemindaian poller: pending yang jatuh tempo diperiksa.
CREATE INDEX IF NOT EXISTS idx_topup_invoices_poll ON topup_invoices(status, next_poll_at, created_at);
