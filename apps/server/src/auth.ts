// Bearer tokens: hash-only storage, plaintext shown exactly once.
import { createHash, randomBytes } from 'node:crypto';
import { nowIso, uuidv7 } from '@astamesh/core';
import type { Db } from './db.js';
import { USER_AGENT_ID } from './store.js';

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function issueToken(db: Db, agentId: string, scopes: string[]): string {
  const token = `am_${randomBytes(24).toString('base64url')}`;
  db.prepare(
    'INSERT INTO api_tokens (id, agent_id, token_hash, scopes, created_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)',
  ).run(uuidv7(), agentId, hashToken(token), JSON.stringify(scopes), nowIso());
  return token;
}

export interface AuthContext {
  agentId: string;
  scopes: string[];
  isOwner: boolean;
}

export function authenticate(db: Db, token: string | undefined): AuthContext | null {
  if (!token) return null;
  const row = db
    .prepare('SELECT agent_id, scopes FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL')
    .get(hashToken(token)) as { agent_id: string; scopes: string } | undefined;
  if (!row) return null;
  let scopes: string[] = [];
  try {
    scopes = JSON.parse(row.scopes) as string[];
  } catch {
    scopes = [];
  }
  return { agentId: row.agent_id, scopes, isOwner: row.agent_id === USER_AGENT_ID };
}

export function revokeToken(db: Db, tokenId: string): boolean {
  const res = db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(nowIso(), tokenId);
  return Number(res.changes) > 0;
}

export function revokeAgentTokens(db: Db, agentId: string): void {
  db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL').run(nowIso(), agentId);
}
