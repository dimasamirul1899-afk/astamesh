import { defaultBotBaseUrl, defaultSecretFile, readLinkSecret, type AstacBotOptions } from './astac-bot.js';

export class CommerceError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); this.name = 'CommerceError'; }
}
export function safeAmount(value: unknown, min = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) {
    throw new CommerceError(400, 'invalid_amount', 'Nominal harus berupa bilangan bulat dalam batas aman.');
  }
  return value;
}
export class CommerceBotError extends Error {
  constructor(readonly code: string, readonly retryable: boolean, readonly status: number | null) {
    super(`Transaksi bot gagal (${code}).`); this.name = 'CommerceBotError';
  }
}
export interface DebitAstacInput { tg: string; request_id: string; amount_astac: number; ref?: string }
export interface CreditInput extends DebitAstacInput { reason: 'marketplace_sale' | 'marketplace_refund' }
export interface MergeInput extends DebitAstacInput { mesh_user_id: string }
export interface CreateTopupInput { mesh_user_id: string; request_id: string; amount_rp: number }
export interface DebitAstacResult { ok: true; debited_astac: number; balance_after: number; replayed?: boolean }
export interface CreditResult { ok: true; credited_astac: number; balance_after: number; replayed?: boolean }
export type MergeResult = { ok: true; replayed?: boolean } | { ok: false; error: 'already_merged'; merged_astac: number };
export type InvoiceStatus = 'pending' | 'settled' | 'expired' | 'failed';
export interface CreateTopupResult {
  ok: true; invoice_id: string; qr_string: string; qr_image_url: string; expires_at: string;
  astac_amount: number; amount_rp: number; status: InvoiceStatus;
}
export interface TopupStatusResult {
  ok: true; invoice_id: string; status: InvoiceStatus; amount_rp: number; astac_amount: number;
  credited_to: 'mesh' | 'bot' | null; settled_at: string | null;
}
const amount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const date = (v: unknown): v is string => str(v) && Number.isFinite(Date.parse(v));
const invoiceStatus = (v: unknown): v is InvoiceStatus => typeof v === 'string' && ['pending', 'settled', 'expired', 'failed'].includes(v);
const businessErrors = new Set(['bad_request', 'not_linked', 'not_active', 'insufficient', 'forbidden', 'not_found']);
function malformed(): never { throw new CommerceBotError('invalid_response', true, 200); }
function checkInput(input: { request_id: string; tg?: string; mesh_user_id?: string }) {
  if (!str(input.request_id) || ('tg' in input && !str(input.tg)) || ('mesh_user_id' in input && !str(input.mesh_user_id))) {
    throw new CommerceError(400, 'bad_request', 'Identitas transaksi tidak valid.');
  }
}
function checkInvoice(j: Record<string, unknown>) {
  if (!str(j.invoice_id) || !invoiceStatus(j.status) || !amount(j.amount_rp) || j.amount_rp < 5000 ||
      !amount(j.astac_amount) || !Number.isSafeInteger(j.amount_rp * 50) || j.astac_amount !== j.amount_rp * 50) malformed();
}

/** Commerce calls are intentionally separate from the Model A token debit client. */
export class CommerceBot {
  constructor(private readonly opts: AstacBotOptions = {}) {}
  private async call(path: string, body?: unknown, allowAlreadyMerged = false): Promise<Record<string, unknown>> {
    const secret = readLinkSecret(this.opts.secretFile ?? defaultSecretFile());
    if (!secret) throw new CommerceBotError('secret_unavailable', true, null);
    let res: Response;
    let json: unknown;
    try {
      res = await (this.opts.fetchImpl ?? fetch)(`${(this.opts.botBaseUrl ?? defaultBotBaseUrl()).replace(/\/+$/, '')}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'content-type': 'application/json', 'x-asta-secret': secret },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 5000),
      });
    } catch { throw new CommerceBotError('transport_error', true, null); }
    if (res.status === 502) {
      // Bot memakai 502 khusus invoice_failed (Cashi gagal) — retryable dengan request_id sama.
      try { const j502 = await res.json() as Record<string, unknown>; if (j502?.error === 'invoice_failed') throw new CommerceBotError('invoice_failed', true, 502); } catch (e) { if (e instanceof CommerceBotError) throw e; }
      throw new CommerceBotError('bot_unavailable', true, 502);
    }
    if (res.status >= 500) { await res.body?.cancel(); throw new CommerceBotError('bot_unavailable', true, res.status); }
    try { json = await res.json(); } catch { throw new CommerceBotError('invalid_response', true, res.status); }
    if (!json || typeof json !== 'object' || Array.isArray(json)) throw new CommerceBotError('invalid_response', true, res.status);
    const j = json as Record<string, unknown>;
    if (j.ok === false && allowAlreadyMerged && j.error === 'already_merged' && amount(j.merged_astac)) return j;
    if (j.ok === false && typeof j.error === 'string' && businessErrors.has(j.error)) throw new CommerceBotError(j.error, false, res.status);
    if (!res.ok || j.ok !== true) throw new CommerceBotError('invalid_response', true, res.status);
    return j;
  }
  async debitAstac(input: DebitAstacInput): Promise<DebitAstacResult> {
    checkInput(input); safeAmount(input.amount_astac, 1);
    const j = await this.call('/internal/astac/debit-astac', { ...input, reason: 'marketplace_buy' });
    if (!amount(j.balance_after) || j.debited_astac !== input.amount_astac) malformed();
    return j as unknown as DebitAstacResult;
  }
  async credit(input: CreditInput): Promise<CreditResult> {
    checkInput(input); safeAmount(input.amount_astac, 1);
    if (!['marketplace_sale', 'marketplace_refund'].includes(input.reason)) throw new CommerceError(400, 'bad_request', 'Alasan kredit tidak valid.');
    const j = await this.call('/internal/astac/credit', input);
    if (!amount(j.balance_after) || j.credited_astac !== input.amount_astac) malformed();
    return j as unknown as CreditResult;
  }
  async merge(input: MergeInput): Promise<MergeResult> {
    checkInput(input); safeAmount(input.amount_astac, 0);
    return await this.call('/internal/astac/merge', input, true) as unknown as MergeResult;
  }
  async createTopup(input: CreateTopupInput): Promise<CreateTopupResult> {
    checkInput(input); safeAmount(input.amount_rp, 5000); safeAmount(input.amount_rp * 50);
    const j = await this.call('/internal/topup/create', input); checkInvoice(j);
    // Kontrak bot: qr_image_url = PNG data-URL dari Cashi; qr_string payload mentah bila ada (boleh null).
    if (j.amount_rp !== input.amount_rp || !(j.qr_string === null || str(j.qr_string)) || !date(j.expires_at) || !(j.qr_image_url === null || str(j.qr_image_url))) malformed();
    if (typeof j.qr_image_url === 'string' && !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(j.qr_image_url)) {
      try { if (!['http:', 'https:'].includes(new URL(j.qr_image_url).protocol)) malformed(); } catch { malformed(); }
    }
    if (j.qr_string === null && j.qr_image_url === null) malformed();
    return j as unknown as CreateTopupResult;
  }
  async topupStatus(invoiceId: string): Promise<TopupStatusResult> {
    if (!str(invoiceId)) throw new CommerceError(400, 'bad_request', 'Invoice tidak valid.');
    const j = await this.call(`/internal/topup/status?invoice_id=${encodeURIComponent(invoiceId)}`); checkInvoice(j);
    if (j.invoice_id !== invoiceId || ![null, 'mesh', 'bot'].includes(j.credited_to as null | string) ||
        !(j.settled_at === null || date(j.settled_at)) ||
        (j.status === 'settled' && (j.credited_to === null || !date(j.settled_at)))) malformed();
    return j as unknown as TopupStatusResult;
  }
}
