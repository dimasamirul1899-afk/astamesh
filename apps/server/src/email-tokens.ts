// Single-use email tokens (verify / reset). Plaintext exists only in the
// emailed link; the database stores the SHA-256 hash.
import { createHash, randomBytes } from 'node:crypto';
import { nowIso, uuidv7 } from '@astamesh/core';
import type { Db } from './db.js';

export type EmailTokenPurpose = 'verify' | 'reset';

const TTL_MS: Record<EmailTokenPurpose, number> = {
  verify: 48 * 60 * 60 * 1000,
  reset: 60 * 60 * 1000,
};

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Issue a token for (user, purpose). Any still-unused token of the same
 * purpose is invalidated, so only the newest emailed link works.
 * Returns the plaintext token for the email link.
 */
export function createEmailToken(db: Db, userId: string, purpose: EmailTokenPurpose): string {
  const token = randomBytes(32).toString('base64url');
  const now = new Date();
  db.prepare(
    'UPDATE email_tokens SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL',
  ).run(now.toISOString(), userId, purpose);
  db.prepare(
    'INSERT INTO email_tokens (id, user_id, purpose, token_hash, expires_at, used_at, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)',
  ).run(
    uuidv7(),
    userId,
    purpose,
    hashToken(token),
    new Date(now.getTime() + TTL_MS[purpose]).toISOString(),
    now.toISOString(),
  );
  return token;
}

export type ConsumeResult =
  | { ok: true; userId: string }
  | { ok: false; reason: 'invalid' | 'expired' | 'used' };

/** Validate + burn a token. Exactly-once: a second use reports 'used'. */
export function consumeEmailToken(db: Db, token: string, purpose: EmailTokenPurpose): ConsumeResult {
  const row = db
    .prepare('SELECT id, user_id, expires_at, used_at FROM email_tokens WHERE token_hash = ? AND purpose = ?')
    .get(hashToken(token), purpose) as
    | { id: string; user_id: string; expires_at: string; used_at: string | null }
    | undefined;
  if (!row) return { ok: false, reason: 'invalid' };
  if (row.used_at) return { ok: false, reason: 'used' };
  if (new Date(row.expires_at).getTime() <= Date.now()) return { ok: false, reason: 'expired' };
  db.prepare('UPDATE email_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL').run(nowIso(), row.id);
  return { ok: true, userId: String(row.user_id) };
}

/** Tokens issued for (user, purpose) within the window — resend rate limit. */
export function countRecentEmailTokens(
  db: Db,
  userId: string,
  purpose: EmailTokenPurpose,
  windowMs: number,
): number {
  const since = new Date(Date.now() - windowMs).toISOString();
  const row = db
    .prepare('SELECT COUNT(*) AS c FROM email_tokens WHERE user_id = ? AND purpose = ? AND created_at >= ?')
    .get(userId, purpose, since) as { c: number };
  return Number(row.c);
}
