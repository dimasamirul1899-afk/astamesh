import type { Db } from './db.js';

/** SQLite counterpart of PostgreSQL migration 0006. */
export async function migrateCommerce(db: Db): Promise<void> {
  if (db.dialect !== 'sqlite') return;
  await db.exec(COMMERCE_SCHEMA);
  // Paritas PG 0010 pada DB lama: kolom backoff merge wallet.
  const cols = (await db.all('PRAGMA table_info(mesh_wallets)')) as { name: string }[];
  const have = new Set(cols.map((c) => String(c.name)));
  if (!have.has('merge_attempts')) await db.exec('ALTER TABLE mesh_wallets ADD COLUMN merge_attempts INTEGER NOT NULL DEFAULT 0');
  if (!have.has('merge_next_retry_at')) await db.exec('ALTER TABLE mesh_wallets ADD COLUMN merge_next_retry_at TEXT');
  // Paritas PG 0011 pada DB lama: kolom backoff poller invoice topup.
  const invCols = (await db.all('PRAGMA table_info(topup_invoices)')) as { name: string }[];
  const invHave = new Set(invCols.map((c) => String(c.name)));
  if (!invHave.has('poll_attempts')) await db.exec('ALTER TABLE topup_invoices ADD COLUMN poll_attempts INTEGER NOT NULL DEFAULT 0');
  if (!invHave.has('next_poll_at')) await db.exec('ALTER TABLE topup_invoices ADD COLUMN next_poll_at TEXT');
  await db.exec('CREATE INDEX IF NOT EXISTS idx_topup_invoices_poll ON topup_invoices(status,next_poll_at,created_at)');
}

const COMMERCE_SCHEMA = `
-- Persisted commerce journals; no cascade deletes of financial history.
CREATE TABLE IF NOT EXISTS skill_listings (
 id TEXT PRIMARY KEY, seller_user_id TEXT NOT NULL REFERENCES users(id),
 title TEXT NOT NULL, description TEXT NOT NULL, skill_md TEXT NOT NULL, skill_sha256 TEXT NOT NULL,
 price_astac BIGINT NOT NULL CHECK (price_astac BETWEEN 100 AND 9007199254740991 AND price_astac = CAST(price_astac AS BIGINT)),
 status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','unlisted','removed')),
 sales_count BIGINT NOT NULL DEFAULT 0 CHECK (sales_count BETWEEN 0 AND 9007199254740991 AND sales_count = CAST(sales_count AS BIGINT)), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_skill_listings_status_created ON skill_listings(status, created_at DESC);
CREATE TABLE IF NOT EXISTS skill_purchases (
 id TEXT PRIMARY KEY, listing_id TEXT NOT NULL REFERENCES skill_listings(id), buyer_user_id TEXT NOT NULL REFERENCES users(id),
 price_astac BIGINT NOT NULL CHECK (price_astac BETWEEN 100 AND 9007199254740991 AND price_astac = CAST(price_astac AS BIGINT)), txid TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed','refunded','failed')),
 buyer_telegram_id TEXT, seller_telegram_id TEXT,
 stage TEXT NOT NULL DEFAULT 'debit' CHECK (stage IN ('debit','sale','refund','done')), attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0), next_retry_at TEXT, last_error_code TEXT, lease_token TEXT, lease_until TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_skill_purchases_completed ON skill_purchases(buyer_user_id,listing_id) WHERE status='completed';
CREATE UNIQUE INDEX IF NOT EXISTS idx_skill_purchases_live ON skill_purchases(buyer_user_id,listing_id) WHERE status IN ('pending','completed');
CREATE INDEX IF NOT EXISTS idx_skill_purchases_retry ON skill_purchases(status,next_retry_at,lease_until);
CREATE TABLE IF NOT EXISTS skill_reviews (
 id TEXT PRIMARY KEY, listing_id TEXT NOT NULL REFERENCES skill_listings(id), purchase_id TEXT NOT NULL UNIQUE REFERENCES skill_purchases(id), buyer_user_id TEXT NOT NULL REFERENCES users(id),
 rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5), body TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','removed')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_skill_reviews_listing ON skill_reviews(listing_id,status,created_at DESC);
CREATE TABLE IF NOT EXISTS mesh_wallets (
 user_id TEXT PRIMARY KEY REFERENCES users(id), balance_astac BIGINT NOT NULL DEFAULT 0 CHECK (balance_astac BETWEEN 0 AND 9007199254740991 AND balance_astac = CAST(balance_astac AS BIGINT)),
 frozen INTEGER NOT NULL DEFAULT 0 CHECK (frozen IN (0,1)),
 merge_request_id TEXT UNIQUE, merge_amount_astac BIGINT CHECK (merge_amount_astac BETWEEN 0 AND 9007199254740991 AND merge_amount_astac = CAST(merge_amount_astac AS BIGINT)), merge_telegram_id TEXT,
 merge_status TEXT NOT NULL DEFAULT 'none' CHECK (merge_status IN ('none','pending','merged','error')), merge_error_code TEXT, merged_at TEXT, merge_attempts INTEGER NOT NULL DEFAULT 0, merge_next_retry_at TEXT, lease_token TEXT, lease_until TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS mesh_wallet_ledger (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), delta_astac BIGINT NOT NULL CHECK (delta_astac BETWEEN -9007199254740991 AND 9007199254740991 AND delta_astac = CAST(delta_astac AS BIGINT)),
 reason TEXT NOT NULL DEFAULT 'topup_settled' CHECK (reason IN ('topup_settled','merge_out','marketplace_buy','marketplace_sale','adjust')), ref TEXT NOT NULL UNIQUE,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_mesh_wallet_ledger_user ON mesh_wallet_ledger(user_id,created_at);
CREATE TABLE IF NOT EXISTS topup_invoices (
 invoice_id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), amount_rp BIGINT NOT NULL CHECK (amount_rp BETWEEN 5000 AND 9007199254740991 AND amount_rp = CAST(amount_rp AS BIGINT)), astac_amount BIGINT NOT NULL CHECK (astac_amount BETWEEN 250000 AND 9007199254740991 AND astac_amount = CAST(astac_amount AS BIGINT)),
 status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','settled','expired','failed')),
 credited_to TEXT CHECK (credited_to IN ('mesh','bot')), settled_at TEXT, poll_attempts INTEGER NOT NULL DEFAULT 0, next_poll_at TEXT,
 request_id TEXT UNIQUE, qr_string TEXT, qr_image_url TEXT, expires_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK (amount_rp <= 180143985094819 AND astac_amount = amount_rp * 50)
);
CREATE INDEX IF NOT EXISTS idx_topup_invoices_user ON topup_invoices(user_id,created_at);
CREATE INDEX IF NOT EXISTS idx_topup_invoices_poll ON topup_invoices(status,next_poll_at,created_at);
CREATE TABLE IF NOT EXISTS topup_requests (
 request_id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), client_request_id TEXT NOT NULL,
 amount_rp BIGINT NOT NULL CHECK (amount_rp BETWEEN 5000 AND 9007199254740991 AND amount_rp = CAST(amount_rp AS BIGINT)), status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed','failed')),
 invoice_id TEXT REFERENCES topup_invoices(invoice_id), attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0), next_retry_at TEXT, last_error_code TEXT, lease_token TEXT, lease_until TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(user_id,client_request_id), CHECK (amount_rp <= 180143985094819)
);
CREATE INDEX IF NOT EXISTS idx_topup_requests_retry ON topup_requests(status,next_retry_at,lease_until);
`;
