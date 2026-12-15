// Secret vault: AES-256-GCM with a key derived from the engine passphrase
// via scrypt. The passphrase itself is never stored; a verifier ciphertext
// lets login check a passphrase without keeping it.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Db } from './db.js';

const VERIFIER_PLAINTEXT = 'astamesh-vault-ok';

export class Vault {
  private key: Buffer;

  private constructor(key: Buffer) {
    this.key = key;
  }

  /** Initialize or unlock the vault. Throws on wrong passphrase. */
  static open(db: Db, passphrase: string): Vault {
    const saltRow = db.prepare("SELECT value FROM meta WHERE key = 'vault_salt'").get() as
      | { value: string }
      | undefined;
    let salt: Buffer;
    if (saltRow) {
      salt = Buffer.from(saltRow.value, 'base64');
    } else {
      salt = randomBytes(16);
      db.prepare("INSERT INTO meta (key, value) VALUES ('vault_salt', ?)").run(salt.toString('base64'));
    }
    const key = scryptSync(passphrase, salt, 32);
    const vault = new Vault(key);
    const verifierRow = db.prepare("SELECT value FROM meta WHERE key = 'vault_verifier'").get() as
      | { value: string }
      | undefined;
    if (verifierRow) {
      let ok = false;
      try {
        ok = vault.decrypt(verifierRow.value) === VERIFIER_PLAINTEXT;
      } catch {
        ok = false;
      }
      if (!ok) throw new Error('passphrase salah');
    } else {
      db.prepare("INSERT INTO meta (key, value) VALUES ('vault_verifier', ?)").run(
        vault.encrypt(VERIFIER_PLAINTEXT),
      );
    }
    return vault;
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [iv, tag, enc].map((b) => b.toString('base64')).join('.');
  }

  decrypt(payload: string): string {
    const [ivB, tagB, encB] = payload.split('.');
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(ivB, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(encB, 'base64')), decipher.final()]).toString('utf8');
  }

  setSecret(db: Db, agentId: string | null, name: string, value: string): void {
    db.prepare(
      `INSERT INTO secrets (id, agent_id, name, ciphertext, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET ciphertext = excluded.ciphertext`,
    ).run(`${agentId ?? 'global'}:${name}`, agentId, name, this.encrypt(value), new Date().toISOString());
  }

  deleteSecret(db: Db, agentId: string | null, name: string): void {
    db.prepare('DELETE FROM secrets WHERE agent_id IS ? AND name = ?').run(agentId, name);
  }

  getSecret(db: Db, agentId: string | null, name: string): string | null {
    const row = db
      .prepare('SELECT ciphertext FROM secrets WHERE agent_id IS ? AND name = ?')
      .get(agentId, name) as { ciphertext: string } | undefined;
    if (!row) return null;
    try {
      return this.decrypt(row.ciphertext);
    } catch {
      return null;
    }
  }

  /** Existence check without decrypting — for write-only key UI state. */
  hasSecret(db: Db, agentId: string | null, name: string): boolean {
    const row = db
      .prepare('SELECT 1 AS ok FROM secrets WHERE agent_id IS ? AND name = ?')
      .get(agentId, name) as { ok: number } | undefined;
    return row !== undefined;
  }
}

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}
