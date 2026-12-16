// Klien internal ke bot Telegram @astastore_orderbot (kontrak Agent
// Gratis ASTAC Model A). Semua panggilan mesh→bot membawa header
// x-asta-secret dari berkas rahasia bersama; nilai rahasia tidak pernah
// dicetak. Bot berjalan di host yang sama (127.0.0.1:3032).
import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';

export const ASTAC_TOKENS_PER_ASTAC = 4;
export const ASTAC_MIN_CHARGE_ASTAC = 1500;
export const ASTAC_DAILY_CAP_TOKENS = 200_000;
export const ASTAC_CONTEXT_CAP_TOKENS = 16_000;
export const ASTAC_MAX_OUTPUT_TOKENS = 2000;
export const ASTAC_BONUS_ASTAC = 500;
export const ASTAC_PACKAGE_TEXT = 'paket Rp5.000 = 250.000 ASTAC';

export interface AstacBotOptions {
  /** Basis URL API internal bot. Bawaan http://127.0.0.1:3032. */
  botBaseUrl?: string;
  /** Berkas rahasia bersama. Bawaan /home/ubuntu/.asta-mesh-link-secret. */
  secretFile?: string;
  /** Kunci DeepSeek operator (env DEEPSEEK_OPERATOR_KEY di produksi). */
  operatorKey?: string;
  /** Basis URL DeepSeek. Bawaan https://api.deepseek.com. */
  deepseekBaseUrl?: string;
  /** Injeksi fetch untuk tes. */
  fetchImpl?: typeof fetch;
  /** Timeout panggilan bot (ms). Bawaan 5000. */
  timeoutMs?: number;
  log?: (msg: string) => void;
}

export interface AstacBalance {
  linked: boolean;
  status: string;
  balance: number;
  todayTokens: number;
  cap: number;
  minChargeAstac: number;
  tokensPerAstac: number;
}

export interface AstacDebitResult {
  ok: boolean;
  debitedAstac: number;
  balanceAfter: number;
  todayTokens: number;
  capped: boolean;
  shortfallAstac: number;
}

export class AstacBotError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'AstacBotError';
  }
}

export function defaultSecretFile(env: NodeJS.ProcessEnv = process.env): string {
  return env.ASTAMESH_LINK_SECRET_FILE?.trim() || '/home/ubuntu/.asta-mesh-link-secret';
}

export function defaultBotBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return (env.ASTAMESH_BOT_INTERNAL_URL?.trim() || 'http://127.0.0.1:3032').replace(/\/+$/, '');
}

/** Baca rahasia bersama; null bila berkas tidak ada/kosong. Nilai tidak pernah dicetak. */
export function readLinkSecret(secretFile: string): string | null {
  try {
    const value = readFileSync(secretFile, 'utf8').trim();
    return value || null;
  } catch {
    return null;
  }
}

/** Perbandingan rahasia konstan-waktu untuk header x-asta-secret masuk. */
export function secretMatches(expected: string, presented: string | undefined): boolean {
  if (!presented) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(presented, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** IP loopback (termasuk bentuk ::ffff:127.0.0.1 dari socket dual-stack). */
export function isLoopbackIp(ip: string | undefined): boolean {
  if (!ip) return false;
  const normalized = ip.replace(/^::ffff:/i, '');
  return normalized === '127.0.0.1' || normalized === '::1' || normalized.startsWith('127.');
}

const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export class AstacBotClient {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly opts: AstacBotOptions = {}) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 5000;
  }

  get botBaseUrl(): string {
    return (this.opts.botBaseUrl?.trim() || defaultBotBaseUrl()).replace(/\/+$/, '');
  }

  get secretFile(): string {
    return this.opts.secretFile?.trim() || defaultSecretFile();
  }

  get operatorKey(): string | null {
    const key = this.opts.operatorKey ?? process.env.DEEPSEEK_OPERATOR_KEY;
    return key?.trim() ? key.trim() : null;
  }

  get deepseekBaseUrl(): string {
    return (this.opts.deepseekBaseUrl?.trim() || 'https://api.deepseek.com').replace(/\/+$/, '');
  }

  secret(): string | null {
    return readLinkSecret(this.secretFile);
  }

  private async call(path: string, init: { method: string; body?: unknown }): Promise<Record<string, unknown>> {
    const secret = this.secret();
    if (!secret) {
      throw new AstacBotError('berkas rahasia tautan tidak tersedia', null, false);
    }
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.botBaseUrl}${path}`, {
        method: init.method,
        headers: {
          'content-type': 'application/json',
          'x-asta-secret': secret,
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new AstacBotError(`bot tidak terjangkau: ${String(err)}`, null, true);
    }
    const text = await res.text().catch(() => '');
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = {};
    }
    if (!res.ok) {
      const detail = typeof json.error === 'string' ? json.error : text.slice(0, 120);
      throw new AstacBotError(`bot HTTP ${res.status}: ${detail}`, res.status, res.status >= 500);
    }
    return json;
  }

  async getBalance(telegramId: string): Promise<AstacBalance> {
    const json = await this.call(`/internal/astac/balance?tg=${encodeURIComponent(telegramId)}`, { method: 'GET' });
    return {
      linked: json.linked === true,
      status: typeof json.status === 'string' ? json.status : 'unknown',
      balance: num(json.balance),
      todayTokens: num(json.today_tokens),
      cap: num(json.cap, ASTAC_DAILY_CAP_TOKENS) || ASTAC_DAILY_CAP_TOKENS,
      minChargeAstac: num(json.min_charge_astac, ASTAC_MIN_CHARGE_ASTAC) || ASTAC_MIN_CHARGE_ASTAC,
      tokensPerAstac: num(json.tokens_per_astac, ASTAC_TOKENS_PER_ASTAC) || ASTAC_TOKENS_PER_ASTAC,
    };
  }

  async debit(input: {
    telegramId: string;
    requestId: string;
    totalTokens: number;
    promptTokens: number;
    completionTokens: number;
  }): Promise<AstacDebitResult> {
    const json = await this.call('/internal/astac/debit', {
      method: 'POST',
      body: {
        tg: input.telegramId,
        request_id: input.requestId,
        total_tokens: input.totalTokens,
        prompt_tokens: input.promptTokens,
        completion_tokens: input.completionTokens,
      },
    });
    return {
      ok: json.ok === true,
      debitedAstac: num(json.debited_astac),
      balanceAfter: num(json.balance_after),
      todayTokens: num(json.today_tokens),
      capped: json.capped === true,
      shortfallAstac: num(json.shortfall_astac),
    };
  }

  async unlink(telegramId: string): Promise<void> {
    await this.call('/internal/link/unlink', { method: 'POST', body: { tg: telegramId } });
  }

  async notifyAdmin(text: string): Promise<void> {
    await this.call('/internal/notify-admin', { method: 'POST', body: { text } });
  }

  /**
   * Saldo DeepSeek operator (USD) dari /user/balance. Mengembalikan total
   * seluruh mata uang; null bila kunci tidak ada atau panggilan gagal.
   */
  async deepseekBalanceUsd(): Promise<number | null> {
    const key = this.operatorKey;
    if (!key) return null;
    try {
      const res = await this.fetchImpl(`${this.deepseekBaseUrl}/user/balance`, {
        method: 'GET',
        headers: { authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!res.ok) return null;
      const json = (await res.json()) as {
        balance_infos?: { total_balance?: string | number }[];
      };
      let total = 0;
      let seen = false;
      for (const info of json.balance_infos ?? []) {
        const value = Number(info.total_balance);
        if (Number.isFinite(value)) {
          total += value;
          seen = true;
        }
      }
      return seen ? total : null;
    } catch {
      return null;
    }
  }
}
