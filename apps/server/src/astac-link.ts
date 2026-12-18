// Layanan tautan Telegram ↔ AstaMesh + agent gratis ASTAC (Model A).
// Mesh menerbitkan kode tautan sekali pakai; bot memverifikasi kode,
// meminta persetujuan admin, lalu memanggil provision. Eksekusi agent
// gratis selalu fail-closed: tanpa kepastian saldo dari bot, DeepSeek
// tidak pernah dipanggil. Debit dilaporkan ke bot lewat outbox agar
// tidak hilang dan tidak terdebit dua kali (request_id idempoten).
import { createHash, randomInt } from 'node:crypto';
import { nowIso, uuidv7, type Agent } from '@astamesh/core';
import { tx, type Db } from './db.js';
import { addMember, createAgent, createRoom, getAgent, getAgentByHandle, getMember, updateAgent } from './store.js';
import { ensureHumanAgent, getUserById, listWorkspacesForUser } from './users.js';
import {
  ASTAC_DAILY_CAP_TOKENS,
  ASTAC_MIN_CHARGE_ASTAC,
  ASTAC_PACKAGE_TEXT,
  ASTAC_TOKENS_PER_ASTAC,
  AstacBotClient,
  AstacBotError,
  type AstacBotOptions,
} from './astac-bot.js';

export const ASTAC_FREE_SOURCE = 'astac-free';
export const ASTAC_FREE_AGENT_NAME = 'ASTA Free';
export const ASTAC_FREE_DESCRIPTION =
  'Agent gratis berbahan ASTAC — DeepSeek Flash dengan tools web, file, dan kode sandbox. Pemakaian token didebit dari saldo ASTAC.';
export const ASTAC_FREE_CAPABILITIES = {
  streaming: true,
  tools: true,
  handoff: true,
  memory: true,
  web: true,
  files: true,
  code: true,
} as const;

/** Samakan agent ASTA Free lama ke kapabilitas v0.19.0 (idempoten). */
export async function ensureAstacFreeToolCapabilities(db: Db, agent: Agent): Promise<Agent> {
  if (agent.source !== ASTAC_FREE_SOURCE) return agent;
  const caps = agent.card.capabilities;
  const ready =
    agent.permissionLevel === 3 &&
    agent.card.description === ASTAC_FREE_DESCRIPTION &&
    caps.tools === true &&
    caps.web === true &&
    caps.files === true &&
    caps.code === true;
  if (ready) return agent;
  const updated = await updateAgent(db, agent.id, {
    permissionLevel: 3,
    card: {
      ...agent.card,
      description: ASTAC_FREE_DESCRIPTION,
      capabilities: { ...caps, ...ASTAC_FREE_CAPABILITIES },
    },
  });
  return updated ?? agent;
}
export const ASTAC_LINK_CODE_TTL_MS = 10 * 60 * 1000;
export const DEEPSEEK_BALANCE_ALERT_USD = 2;

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export type AstacLinkStatus = 'not_linked' | 'pending' | 'active' | 'disabled' | 'disconnected';

export interface AstacLinkRow {
  userId: string;
  telegramId: string | null;
  telegramUsername: string | null;
  status: Exclude<AstacLinkStatus, 'not_linked'>;
  agentId: string | null;
  lastBalance: number | null;
  lastTodayTokens: number | null;
  lastDebitAstac: number | null;
  lastDebitAt: string | null;
  balanceCheckedAt: string | null;
  linkedAt: string | null;
  updatedAt: string;
}

export interface AstacMeter {
  balance: number | null;
  todayTokens: number | null;
  cap: number;
  lastDebitAstac: number | null;
  lastDebitAt: string | null;
  checkedAt: string | null;
}

export interface AstacStatusInfo {
  status: AstacLinkStatus;
  telegramUsername: string | null;
  agentId: string | null;
  agentName: string | null;
  meter: AstacMeter | null;
  tariff: { tokensPerAstac: number; minChargeAstac: number; capTokens: number; bonusAstac: number };
}

export type VerifyResult =
  | { ok: true; meshUserId: string; meshName: string }
  | { ok: false; error: 'invalid_code' | 'expired' | 'already_linked' | 'telegram_taken' };

export type ProvisionResult =
  | { ok: true; agentId: string; agentName: string; roomId: string | null; workspaceId: string }
  | { ok: false; status: number; error: string };

export type PreflightResult =
  | { ok: true; telegramId: string }
  | { ok: false; message: string };

export interface AstacServiceOptions extends AstacBotOptions {
  /** Jalankan interval outbox + cek saldo harian. Bawaan true; tes mematikan. */
  intervals?: boolean;
  outboxIntervalMs?: number;
  balanceIntervalMs?: number;
  now?: () => Date;
}

type Row = Record<string, unknown>;
const sn = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const nn = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function rowToLink(r: Row): AstacLinkRow {
  return {
    userId: String(r.user_id),
    telegramId: sn(r.telegram_id),
    telegramUsername: sn(r.telegram_username),
    status: String(r.status) as AstacLinkRow['status'],
    agentId: sn(r.agent_id),
    lastBalance: nn(r.last_balance),
    lastTodayTokens: nn(r.last_today_tokens),
    lastDebitAstac: nn(r.last_debit_astac),
    lastDebitAt: sn(r.last_debit_at),
    balanceCheckedAt: sn(r.balance_checked_at),
    linkedAt: sn(r.linked_at),
    updatedAt: String(r.updated_at),
  };
}

export function hashLinkCode(code: string): string {
  return createHash('sha256').update(code.trim().toUpperCase()).digest('hex');
}

export function generateLinkCode(): string {
  let code = '';
  for (let i = 0; i < 8; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

export const ASTAC_MESSAGES = {
  notLinked:
    'Agent gratis ASTAC belum aktif untuk akunmu. Hubungkan Telegram dulu: buka Pengaturan → Hubungkan Telegram di AstaMesh, buat kode, lalu buka bot @astastore_orderbot dan tunggu persetujuan admin. Setelah aktif, agent ini menjawab memakai saldo ASTAC-mu.',
  pending:
    'Tautan Telegram-mu sudah tercatat dan sedang menunggu persetujuan admin di bot @astastore_orderbot. Agent gratis ASTAC aktif setelah disetujui — coba lagi nanti.',
  disabled:
    'Agent gratis ASTAC sedang dinonaktifkan. Hubungkan kembali lewat bot @astastore_orderbot untuk mengaktifkannya lagi.',
  botDown:
    'Layanan ASTAC sedang tidak tersedia, jadi saya tidak bisa menjawab sekarang. Coba lagi beberapa saat lagi.',
  operatorKeyMissing:
    'Agent gratis ASTAC belum diaktifkan oleh operator. Coba lagi nanti.',
  insufficient: (balance: number, minCharge: number) =>
    `Saldo ASTAC-mu tidak cukup untuk memakai agent gratis (saldo ${balance.toLocaleString('id-ID')} ASTAC, minimum ${minCharge.toLocaleString('id-ID')} ASTAC per permintaan). Dapatkan ASTAC di bot @astastore_orderbot dengan perintah /beliastac — ${ASTAC_PACKAGE_TEXT}, atau kumpulkan dari pembelian dan referral.`,
  capped: (cap: number) =>
    `Batas harian agent gratis tercapai (${cap.toLocaleString('id-ID')} token hari ini). Batas direset tengah malam WIB — coba lagi besok.`,
};

export class AstacService {
  readonly bot: AstacBotClient;
  private timers: ReturnType<typeof setInterval>[] = [];
  private balanceAlertedFor: string | null = null;

  constructor(
    private readonly db: Db,
    private readonly opts: AstacServiceOptions = {},
  ) {
    this.bot = new AstacBotClient(opts);
  }

  private now(): Date {
    return this.opts.now?.() ?? new Date();
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  async start(): Promise<void> {
    if (this.opts.intervals === false) return;
    const outboxTimer = setInterval(async () => {
      void this.retryOutboxOnce().catch((err) => this.opts.log?.(`astac outbox: ${String(err)}`));
    }, this.opts.outboxIntervalMs ?? 60_000);
    outboxTimer.unref?.();
    const balanceTimer = setInterval(() => {
      void this.checkDeepSeekBalanceOnce().catch((err) => this.opts.log?.(`astac saldo: ${String(err)}`));
    }, this.opts.balanceIntervalMs ?? 24 * 60 * 60 * 1000);
    balanceTimer.unref?.();
    this.timers = [outboxTimer, balanceTimer];
    // Cek pertama segera setelah engine naik (tanpa menunggu 24 jam).
    void this.checkDeepSeekBalanceOnce().catch(() => {});
  }

  stop(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  // ---------- tautan ----------

  async getLink(userId: string): Promise<AstacLinkRow | null> {
    const row = (await this.db.get('SELECT * FROM astac_links WHERE user_id = ?', [userId])) as Row | undefined;
    return row ? rowToLink(row) : null;
  }

  private async getLinkByTelegram(telegramId: string): Promise<AstacLinkRow | null> {
    const row = (await this.db.get('SELECT * FROM astac_links WHERE telegram_id = ?', [telegramId])) as Row | undefined;
    return row ? rowToLink(row) : null;
  }

  /**
   * Terbitkan kode tautan baru (menonaktifkan kode aktif sebelumnya).
   * Pengguna yang sudah tertaut menerima status tautan, bukan kode baru.
   */
  async issueCode(userId: string): Promise<{ linked: true; status: AstacLinkStatus; telegramUsername: string | null } | { linked: false; code: string; deepLink: string; expiresAt: string }> {
    const link = (await this.getLink(userId));
    if (link?.telegramId) {
      return { linked: true, status: link.status, telegramUsername: link.telegramUsername };
    }
    const code = generateLinkCode();
    const now = this.now();
    const expiresAt = new Date(now.getTime() + ASTAC_LINK_CODE_TTL_MS).toISOString();
    (await tx(this.db, async () => {
            // Satu kode aktif per pengguna: kode lama yang belum dipakai dimatikan.
            (await (await this.db.run('UPDATE astac_link_codes SET used_at = ? WHERE user_id = ? AND used_at IS NULL', [now.toISOString(), userId])));
            (await (await this.db.run('INSERT INTO astac_link_codes (id, user_id, code_hash, expires_at, used_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)', [uuidv7(), userId, (await hashLinkCode(code)), expiresAt, now.toISOString()])));
          }));
    return {
      linked: false,
      code,
      deepLink: `https://t.me/astastore_orderbot?start=mesh_${code}`,
      expiresAt,
    };
  }

  /** Verifikasi kode dari bot. Kode hanya terpakai pada keberhasilan. */
  async verifyCode(input: { code: string; telegramId: string; telegramUsername?: string | null }): Promise<VerifyResult> {
    const codeHash = (await hashLinkCode(input.code ?? ''));
    const row = (await this.db.get('SELECT * FROM astac_link_codes WHERE code_hash = ?', [codeHash])) as Row | undefined;
    if (!row || row.used_at) return { ok: false, error: 'invalid_code' };
    if (new Date(String(row.expires_at)).getTime() <= this.now().getTime()) {
      return { ok: false, error: 'expired' };
    }
    const meshUserId = String(row.user_id);
    const existing = (await this.getLink(meshUserId));
    if (existing?.telegramId) return { ok: false, error: 'already_linked' };
    const taken = (await this.getLinkByTelegram(input.telegramId));
    if (taken && taken.userId !== meshUserId) return { ok: false, error: 'telegram_taken' };
    const user = (await getUserById(this.db, meshUserId));
    if (!user) return { ok: false, error: 'invalid_code' };
    const now = this.nowIso();
    (await tx(this.db, async () => {
            (await (await this.db.run('UPDATE astac_link_codes SET used_at = ? WHERE id = ?', [now, String(row.id)])));
            (await (await this.db.run(`INSERT INTO astac_links (user_id, telegram_id, telegram_username, status, agent_id, linked_at, updated_at)
         VALUES (?, ?, ?, 'pending', NULL, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET telegram_id = excluded.telegram_id,
           telegram_username = excluded.telegram_username, status = 'pending',
           linked_at = excluded.linked_at, updated_at = excluded.updated_at`, [meshUserId, input.telegramId, input.telegramUsername ?? null, now, now])));
          }));
    return { ok: true, meshUserId, meshName: user.displayName };
  }

  // ---------- provision / disable ----------

  async provision(input: { meshUserId: string; telegramId: string }): Promise<ProvisionResult> {
    if (!this.bot.operatorKey) {
      return { ok: false, status: 503, error: 'operator_key_missing' };
    }
    const user = (await getUserById(this.db, input.meshUserId));
    if (!user) return { ok: false, status: 404, error: 'user_not_found' };
    const link = (await this.getLink(input.meshUserId));
    if (!link?.telegramId) return { ok: false, status: 409, error: 'not_linked' };
    if (link.telegramId !== input.telegramId) return { ok: false, status: 409, error: 'telegram_mismatch' };

    const existingRaw = link.agentId ? (await getAgent(this.db, link.agentId)) : null;
    const existing = existingRaw ? await ensureAstacFreeToolCapabilities(this.db, existingRaw) : null;
    if (existing && existing.source === ASTAC_FREE_SOURCE) {
      (await this.setLinkStatus(input.meshUserId, 'active'));
      void this.checkDeepSeekBalanceOnce().catch(() => {});
      const roomRow = (await this.db.get('SELECT id FROM rooms WHERE private_agent_id = ? ORDER BY created_at LIMIT 1', [existing.id])) as Row | undefined;
      return {
        ok: true,
        agentId: existing.id,
        agentName: existing.displayName,
        roomId: roomRow ? String(roomRow.id) : null,
        workspaceId: existing.workspaceId,
      };
    }

    const workspaces = (await listWorkspacesForUser(this.db, input.meshUserId));
    const workspace = workspaces.find((w) => w.role === 'owner') ?? workspaces[0];
    if (!workspace) return { ok: false, status: 409, error: 'no_workspace' };

    const provisioned = (await tx(this.db, async () => {
          let handle = 'asta-free';
          let n = 2;
          while ((await getAgentByHandle(this.db, workspace.id, handle))) handle = `asta-free-${n++}`;
          const created = (await createAgent(this.db, {
                      workspaceId: workspace.id,
                      userId: input.meshUserId,
                      handle,
                      displayName: ASTAC_FREE_AGENT_NAME,
                      avatarHue: 152,
                      kind: 'api',
                      brainType: 'openai-compat',
                      brainConfig: {
                        baseUrl: this.bot.deepseekBaseUrl,
                        model: 'deepseek-flash',
                        maxTokens: 2000,
                        astacFree: true,
                      },
                      source: ASTAC_FREE_SOURCE,
                      card: {
                        description: ASTAC_FREE_DESCRIPTION,
                        capabilities: { ...ASTAC_FREE_CAPABILITIES },
                        tags: ['astac', 'gratis'],
                      },
                      permissionLevel: 3,
                    }));
          // Ruang pribadi agar pengguna bisa langsung mengobrol.
          const human = (await ensureHumanAgent(this.db, user, workspace.id, workspace.role));
          const room = (await createRoom(this.db, {
                      workspaceId: workspace.id,
                      name: `Ruang @${handle}`,
                      topic: 'Agent gratis ASTAC — saldo ASTAC dipotong per pemakaian token',
                      mode: 'open',
                      groupMode: 'relay',
                      createdBy: human.id,
                      privateAgentId: created.id,
                    }));
          if (!(await getMember(this.db, room.id, human.id))) (await addMember(this.db, room.id, human.id, 'lead', false));
          (await addMember(this.db, room.id, created.id, 'member', true));
          (await (await this.db.run('UPDATE astac_links SET status = ?, agent_id = ?, updated_at = ? WHERE user_id = ?', ['active', created.id, this.nowIso(), input.meshUserId])));
          return { agent: created, roomId: room.id };
        }));
    void this.checkDeepSeekBalanceOnce().catch(() => {});
    return {
      ok: true,
      agentId: provisioned.agent.id,
      agentName: provisioned.agent.displayName,
      roomId: provisioned.roomId,
      workspaceId: workspace.id,
    };
  }

  async disable(meshUserId: string): Promise<void> {
    if ((await this.getLink(meshUserId))) (await this.setLinkStatus(meshUserId, 'disabled'));
  }

  private async setLinkStatus(userId: string, status: AstacLinkRow['status']): Promise<void> {
    (await this.db.run('UPDATE astac_links SET status = ?, updated_at = ? WHERE user_id = ?', [status, this.nowIso(), userId]));
  }

  /**
   * Putuskan tautan dari sisi mesh (tombol Putuskan di UI): beri tahu bot,
   * lalu tandai terputus lokal dan kosongkan telegram_id agar bisa
   * ditautkan ulang. Kegagalan bot tidak menghalangi pemutusan lokal.
   */
  async unlink(userId: string): Promise<{ botNotified: boolean }> {
    const link = (await this.getLink(userId));
    let botNotified = false;
    if (link?.telegramId) {
      try {
        await this.bot.unlink(link.telegramId);
        botNotified = true;
      } catch (err) {
        this.opts.log?.(`astac unlink bot gagal: ${String(err)}`);
      }
    }
    if (link) {
      (await this.db.run(`UPDATE astac_links SET status = 'disconnected', telegram_id = NULL, telegram_username = NULL,
           last_balance = NULL, last_today_tokens = NULL, updated_at = ? WHERE user_id = ?`, [this.nowIso(), userId]));
    }
    return { botNotified };
  }

  // ---------- status & meter ----------

  meterOf(link: AstacLinkRow): AstacMeter {
    return {
      balance: link.lastBalance,
      todayTokens: link.lastTodayTokens,
      cap: ASTAC_DAILY_CAP_TOKENS,
      lastDebitAstac: link.lastDebitAstac,
      lastDebitAt: link.lastDebitAt,
      checkedAt: link.balanceCheckedAt,
    };
  }

  /** Meter untuk serialisasi agent ASTA Free (null untuk agent lain). */
  async meterForAgent(agent: Agent): Promise<AstacMeter | null> {
    if (agent.source !== ASTAC_FREE_SOURCE || !agent.userId) return null;
    const link = (await this.getLink(agent.userId));
    return link ? this.meterOf(link) : null;
  }

  /**
   * Meter dari baris astac_links yang sudah dimuat pemanggil (jalur
   * bootstrap batch: satu JOIN untuk seluruh daftar agent).
   */
  meterFromLinkRow(agent: Agent, linkRow: Row | null): AstacMeter | null {
    if (agent.source !== ASTAC_FREE_SOURCE || !agent.userId || !linkRow) return null;
    return this.meterOf(rowToLink(linkRow));
  }

  async statusForUser(userId: string): Promise<AstacStatusInfo> {
    const tariff = {
      tokensPerAstac: ASTAC_TOKENS_PER_ASTAC,
      minChargeAstac: ASTAC_MIN_CHARGE_ASTAC,
      capTokens: ASTAC_DAILY_CAP_TOKENS,
      bonusAstac: 500,
    };
    let link = (await this.getLink(userId));
    if (!link) {
      return { status: 'not_linked', telegramUsername: null, agentId: null, agentName: null, meter: null, tariff };
    }
    // Segarkan meter bila basi (>60 dtk) dan tautan aktif; kegagalan diabaikan.
    if (link.status === 'active' && link.telegramId) {
      const checkedAt = link.balanceCheckedAt ? new Date(link.balanceCheckedAt).getTime() : 0;
      if (this.now().getTime() - checkedAt > 60_000) {
        try {
          const balance = await this.bot.getBalance(link.telegramId);
          (await this.cacheBalance(userId, balance.balance, balance.todayTokens));
          link = (await this.getLink(userId)) ?? link;
        } catch {
          // meter lama tetap ditampilkan
        }
      }
    }
    const agent = link.agentId ? (await getAgent(this.db, link.agentId)) : null;
    return {
      status: link.status,
      telegramUsername: link.telegramUsername,
      agentId: agent?.id ?? null,
      agentName: agent?.displayName ?? null,
      meter: this.meterOf(link),
      tariff,
    };
  }

  private async cacheBalance(userId: string, balance: number, todayTokens: number): Promise<void> {
    (await this.db.run('UPDATE astac_links SET last_balance = ?, last_today_tokens = ?, balance_checked_at = ?, updated_at = ? WHERE user_id = ?', [balance, todayTokens, this.nowIso(), this.nowIso(), userId]));
  }

  // ---------- eksekusi (dipanggil brain) ----------

  /** Gerbang sebelum memanggil DeepSeek. Fail-closed di semua jalur ragu. */
  async preflight(agent: Agent): Promise<PreflightResult> {
    const userId = agent.userId;
    if (!userId) return { ok: false, message: ASTAC_MESSAGES.notLinked };
    const link = (await this.getLink(userId));
    if (!link?.telegramId || link.status === 'disconnected') {
      return { ok: false, message: ASTAC_MESSAGES.notLinked };
    }
    if (link.status === 'pending') return { ok: false, message: ASTAC_MESSAGES.pending };
    if (link.status === 'disabled') return { ok: false, message: ASTAC_MESSAGES.disabled };
    if (!this.bot.operatorKey) return { ok: false, message: ASTAC_MESSAGES.operatorKeyMissing };

    let balance;
    try {
      balance = await this.bot.getBalance(link.telegramId);
    } catch {
      return { ok: false, message: ASTAC_MESSAGES.botDown };
    }
    (await this.cacheBalance(userId, balance.balance, balance.todayTokens));
    if (!balance.linked || balance.status !== 'active') {
      return { ok: false, message: ASTAC_MESSAGES.notLinked };
    }
    if (balance.todayTokens >= balance.cap) {
      return { ok: false, message: ASTAC_MESSAGES.capped(balance.cap) };
    }
    if (balance.balance < balance.minChargeAstac) {
      return { ok: false, message: ASTAC_MESSAGES.insufficient(balance.balance, balance.minChargeAstac) };
    }
    return { ok: true, telegramId: link.telegramId };
  }

  /**
   * Catat pemakaian riil dan debit ke bot. Baris outbox ditulis lebih
   * dulu; kegagalan jaringan menyisakan baris pending untuk dicoba lagi
   * dengan request_id yang sama (bot idempoten per request_id).
   */
  async settleDebit(input: {
    agent: Agent;
    telegramId: string;
    requestId: string;
    promptTokens: number;
    completionTokens: number;
  }): Promise<void> {
    const totalTokens = input.promptTokens + input.completionTokens;
    if (totalTokens <= 0 || !input.agent.userId) return;
    const now = this.nowIso();
    (await this.db.run(`INSERT INTO astac_debit_outbox (request_id, user_id, telegram_id, total_tokens, prompt_tokens, completion_tokens, status, attempts, next_retry_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)
       ON CONFLICT(request_id) DO NOTHING`, [input.requestId, input.agent.userId, input.telegramId, totalTokens, input.promptTokens, input.completionTokens, now, now, now]));
    await this.attemptDebit(input.requestId);
  }

  private async attemptDebit(requestId: string): Promise<boolean> {
    const row = (await this.db.get('SELECT * FROM astac_debit_outbox WHERE request_id = ?', [requestId])) as Row | undefined;
    if (!row || row.status === 'done') return true;
    try {
      const result = await this.bot.debit({
        telegramId: String(row.telegram_id),
        requestId,
        totalTokens: Number(row.total_tokens),
        promptTokens: Number(row.prompt_tokens),
        completionTokens: Number(row.completion_tokens),
      });
      const now = this.nowIso();
      (await tx(this.db, async () => {
                (await (await this.db.run("UPDATE astac_debit_outbox SET status = 'done', debited_astac = ?, last_error = NULL, updated_at = ? WHERE request_id = ?", [result.debitedAstac, now, requestId])));
                (await (await this.db.run(`UPDATE astac_links SET last_balance = ?, last_today_tokens = ?, last_debit_astac = ?,
             last_debit_at = ?, balance_checked_at = ?, updated_at = ? WHERE user_id = ?`, [result.balanceAfter, result.todayTokens, result.debitedAstac, now, now, now, String(row.user_id)])));
              }));
      return true;
    } catch (err) {
      const attempts = Number(row.attempts) + 1;
      const retryable = err instanceof AstacBotError ? err.retryable : true;
      const giveUp = !retryable || attempts >= 20;
      const backoffMs = Math.min(30 * 60_000, 30_000 * 2 ** Math.min(attempts, 6));
      const nextRetry = new Date(this.now().getTime() + backoffMs).toISOString();
      (await this.db.run('UPDATE astac_debit_outbox SET status = ?, attempts = ?, next_retry_at = ?, last_error = ?, updated_at = ? WHERE request_id = ?', [giveUp ? 'failed' : 'pending', attempts, nextRetry, String(err).slice(0, 300), this.nowIso(), requestId]));
      if (giveUp) this.opts.log?.(`astac debit ${requestId} menyerah: ${String(err)}`);
      return false;
    }
  }

  /** Satu putaran percobaan ulang outbox (interval + tes). */
  async retryOutboxOnce(): Promise<number> {
    const rows = (await this.db.all("SELECT request_id FROM astac_debit_outbox WHERE status = 'pending' AND next_retry_at <= ? ORDER BY created_at LIMIT 20", [this.nowIso()])) as Row[];
    let done = 0;
    for (const r of rows) {
      if (await this.attemptDebit(String(r.request_id))) done++;
    }
    return done;
  }

  // ---------- peringatan saldo DeepSeek ----------

  /**
   * Cek saldo DeepSeek operator; di bawah $2 kirim peringatan top-up ke
   * admin lewat bot. Peringatan yang sama tidak dikirim berulang untuk
   * nilai saldo yang sama persis.
   */
  async checkDeepSeekBalanceOnce(): Promise<{ balanceUsd: number | null; alerted: boolean }> {
    const balanceUsd = await this.bot.deepseekBalanceUsd();
    if (balanceUsd === null || balanceUsd >= DEEPSEEK_BALANCE_ALERT_USD) {
      if (balanceUsd !== null && balanceUsd >= DEEPSEEK_BALANCE_ALERT_USD) this.balanceAlertedFor = null;
      return { balanceUsd, alerted: false };
    }
    const marker = balanceUsd.toFixed(2);
    if (this.balanceAlertedFor === marker) return { balanceUsd, alerted: false };
    try {
      await this.bot.notifyAdmin(
        `Peringatan AstaMesh: saldo DeepSeek operator tinggal $${marker} (di bawah $2). ` +
          'Agent gratis ASTAC akan berhenti menjawab bila saldo habis — segera top up di platform.deepseek.com.',
      );
      this.balanceAlertedFor = marker;
      return { balanceUsd, alerted: true };
    } catch (err) {
      this.opts.log?.(`astac peringatan saldo gagal terkirim: ${String(err)}`);
      return { balanceUsd, alerted: false };
    }
  }
}
