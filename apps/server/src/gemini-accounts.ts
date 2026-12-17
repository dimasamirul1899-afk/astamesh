// Gemini CLI accounts: per-user property, several accounts per user.
//
// Each account owns a session HOME at <baseDir>/<accountId>/ holding the
// Gemini CLI's own OAuth credential files. Ownership is enforced here:
// management operations are scoped to the calling user, while the brain
// runtime resolves an account's HOME by id (ownership was already
// enforced when the agent was created/patched).
//
// Migration: a legacy flat session at <baseDir>/.gemini (from the era
// when one engine-wide session existed) becomes the bootstrap owner's
// first account ("Akun utama") when that owner has no account yet.
import { cpSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { nowIso, uuidv7, type GeminiCliAccountInfo, type GeminiCliStatusInfo } from '@astamesh/core';
import type { Db } from './db.js';
import type { GeminiCliService } from './gemini-cli.js';

interface AccountRow {
  id: string;
  user_id: string;
  label: string;
  home_dir: string;
  created_at: string;
}

export interface GeminiAccountsOptions {
  /** Base dir for per-account session HOMEs (<base>/<accountId>). */
  baseDir: string;
  /** Bootstrap owner: adopts the legacy flat session as first account. */
  legacyOwnerId?: string | null;
}

export class GeminiAccountsManager {
  constructor(
    private db: Db,
    private service: GeminiCliService,
    private opts: GeminiAccountsOptions,
  ) {
    this.ready = this.adoptLegacySession();
  }

  /** Adopsi sesi lama selesai; pemanggil menunggu ini sebelum melayani. */
  readonly ready: Promise<void>;

  baseDir(): string {
    return this.opts.baseDir;
  }

  private async row(id: string, userId?: string): Promise<AccountRow | null> {
    const row = (
      userId
        ? (await this.db.get('SELECT * FROM gemini_cli_accounts WHERE id = ? AND user_id = ?', [id, userId]))
        : (await this.db.get('SELECT * FROM gemini_cli_accounts WHERE id = ?', [id]))
    ) as AccountRow | undefined;
    return row ?? null;
  }

  private async toInfo(row: AccountRow): Promise<GeminiCliAccountInfo> {
    return {
      id: row.id,
      label: row.label,
      createdAt: row.created_at,
      status: await this.service.statusForHome(row.home_dir),
    };
  }

  async createAccount(label: string, userId: string): Promise<GeminiCliAccountInfo> {
    const id = uuidv7();
    const homeDir = (await join(this.opts.baseDir, id));
    mkdirSync(homeDir, { recursive: true });
    (await this.db.run('INSERT INTO gemini_cli_accounts (id, user_id, label, home_dir, created_at) VALUES (?, ?, ?, ?, ?)', [id, userId, label, homeDir, nowIso()]));
    return (await this.toInfo((await this.row(id, userId))!));
  }

  async listAccounts(userId: string): Promise<GeminiCliAccountInfo[]> {
    const rows = (await this.db.all('SELECT * FROM gemini_cli_accounts WHERE user_id = ? ORDER BY created_at', [userId])) as unknown as AccountRow[];
    return Promise.all(rows.map(async (r) => (await this.toInfo(r))));
  }

  async getAccount(id: string, userId?: string): Promise<GeminiCliAccountInfo | null> {
    const row = (await this.row(id, userId));
    return row ? (await this.toInfo(row)) : null;
  }

  async statusOf(id: string, userId: string): Promise<GeminiCliStatusInfo | null> {
    const row = (await this.row(id, userId));
    return row ? (await this.service.statusForHome(row.home_dir)) : null;
  }

  async testAccount(
    id: string,
    userId: string,
  ): Promise<{ result: { ok: boolean; detail: string; code?: string }; status: GeminiCliStatusInfo } | null> {
    const row = (await this.row(id, userId));
    if (!row) return null;
    const result = await this.service.testForHome(row.home_dir);
    return { result, status: await this.service.statusForHome(row.home_dir) };
  }

  /** Delete the account row and its session HOME (credential files included). */
  async deleteAccount(id: string, userId: string): Promise<boolean> {
    const row = (await this.row(id, userId));
    if (!row) return false;
    (await this.db.run('DELETE FROM gemini_cli_accounts WHERE id = ? AND user_id = ?', [id, userId]));
    try {
      rmSync(row.home_dir, { recursive: true, force: true });
    } catch {
      // Row is gone either way; a leftover HOME holds only CLI files.
    }
    return true;
  }

  /** Runtime lookup: HOME for an account id, regardless of caller. */
  async homeDirForAccount(id: string): Promise<string | null> {
    return (await this.row(id))?.home_dir ?? null;
  }

  /**
   * HOME for legacy gemini-cli agents created before accounts existed
   * (no brainConfig.accountId): the bootstrap owner's first account,
   * which adopted the legacy session; else the base dir.
   */
  async defaultHomeDir(): Promise<string> {
    const ownerId = this.opts.legacyOwnerId?.trim();
    if (ownerId) {
      const row = (await this.db.get('SELECT home_dir FROM gemini_cli_accounts WHERE user_id = ? ORDER BY created_at LIMIT 1', [ownerId])) as { home_dir: string } | undefined;
      if (row) return row.home_dir;
    }
    return this.opts.baseDir;
  }

  /**
   * One-time adoption: a legacy flat session (<base>/.gemini) becomes
   * the bootstrap owner's first account "Akun utama". Idempotent — the
   * flat .gemini is moved away, and adoption only runs while the owner
   * has no account.
   */
  private async adoptLegacySession(): Promise<void> {
    const ownerId = this.opts.legacyOwnerId?.trim();
    if (!ownerId) return;
    const legacyGemini = (await join(this.opts.baseDir, '.gemini'));
    if (!existsSync(legacyGemini)) return;
    const existing = (await this.db.get('SELECT COUNT(*) AS n FROM gemini_cli_accounts WHERE user_id = ?', [ownerId])) as { n: number };
    if (Number(existing.n) > 0) return;
    try {
      const id = uuidv7();
      const homeDir = (await join(this.opts.baseDir, id));
      mkdirSync(homeDir, { recursive: true });
      const move = async (name: string) => {
        const from = (await join(this.opts.baseDir, name));
        const to = (await join(homeDir, name));
        if (!existsSync(from) || existsSync(to)) return;
        try {
          renameSync(from, to);
        } catch {
          cpSync(from, to, { recursive: true });
          rmSync(from, { recursive: true, force: true });
        }
      };
      (await move('.gemini'));
      (await move('workspace'));
      (await this.db.run('INSERT INTO gemini_cli_accounts (id, user_id, label, home_dir, created_at) VALUES (?, ?, ?, ?, ?)', [id, ownerId, 'Akun utama', homeDir, nowIso()]));
    } catch {
      // Best-effort: a failed adoption leaves the flat session in place;
      // the owner can create an account and log in again.
    }
  }
}
