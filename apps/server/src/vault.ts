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
  static async open(db: Db, passphrase: string): Promise<Vault> {
    const saltRow = (await db.get("SELECT value FROM meta WHERE key = 'vault_salt'")) as
      | { value: string }
      | undefined;
    let salt: Buffer;
    if (saltRow) {
      salt = Buffer.from(saltRow.value, 'base64');
    } else {
      salt = randomBytes(16);
      (await db.run("INSERT INTO meta (key, value) VALUES ('vault_salt', ?)", [salt.toString('base64')]));
    }
    const key = scryptSync(passphrase, salt, 32);
    const vault = new Vault(key);
    const verifierRow = (await db.get("SELECT value FROM meta WHERE key = 'vault_verifier'")) as
      | { value: string }
      | undefined;
    if (verifierRow) {
      let ok = false;
      try {
        ok = (await vault.decrypt(verifierRow.value)) === VERIFIER_PLAINTEXT;
      } catch {
        ok = false;
      }
      if (!ok) throw new Error('passphrase salah');
    } else {
      (await db.run("INSERT INTO meta (key, value) VALUES ('vault_verifier', ?)", [vault.encrypt(VERIFIER_PLAINTEXT)]));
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

  async setSecret(db: Db, agentId: string | null, name: string, value: string): Promise<void> {
    (await db.run(`INSERT INTO secrets (id, agent_id, name, ciphertext, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET ciphertext = excluded.ciphertext`, [`${agentId ?? 'global'}:${name}`, agentId, name, this.encrypt(value), new Date().toISOString()]));
  }

  async deleteSecret(db: Db, agentId: string | null, name: string): Promise<void> {
    (await db.run('DELETE FROM secrets WHERE agent_id IS NOT DISTINCT FROM ? AND name = ?', [agentId, name]));
  }

  async getSecret(db: Db, agentId: string | null, name: string): Promise<string | null> {
    const row = (await db.get('SELECT ciphertext FROM secrets WHERE agent_id IS NOT DISTINCT FROM ? AND name = ?', [agentId, name])) as { ciphertext: string } | undefined;
    if (!row) return null;
    try {
      return (await this.decrypt(row.ciphertext));
    } catch {
      return null;
    }
  }

  /** Existence check without decrypting — for write-only key UI state. */
  async hasSecret(db: Db, agentId: string | null, name: string): Promise<boolean> {
    const row = (await db.get('SELECT 1 AS ok FROM secrets WHERE agent_id IS NOT DISTINCT FROM ? AND name = ?', [agentId, name])) as { ok: number } | undefined;
    return row !== undefined;
  }

  private userScope(workspaceId: string, userId: string): string {
    return `connector:${encodeURIComponent(workspaceId)}:${encodeURIComponent(userId)}`;
  }

  private userSecretName(name: string): string {
    return `connector:${name}`;
  }

  async setUserSecret(db: Db, workspaceId: string, userId: string, name: string, value: string): Promise<void> {
    await this.setSecret(db, this.userScope(workspaceId, userId), this.userSecretName(name), value);
  }

  async deleteUserSecret(db: Db, workspaceId: string, userId: string, name: string): Promise<void> {
    await this.deleteSecret(db, this.userScope(workspaceId, userId), this.userSecretName(name));
  }

  async getUserSecret(db: Db, workspaceId: string, userId: string, name: string): Promise<string | null> {
    return this.getSecret(db, this.userScope(workspaceId, userId), this.userSecretName(name));
  }

  async hasUserSecret(db: Db, workspaceId: string, userId: string, name: string): Promise<boolean> {
    return this.hasSecret(db, this.userScope(workspaceId, userId), this.userSecretName(name));
  }
}

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}
