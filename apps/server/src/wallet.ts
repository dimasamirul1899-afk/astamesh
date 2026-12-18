import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Db } from './db.js';
import { CommerceBot, CommerceBotError, CommerceError, safeAmount, type InvoiceStatus } from './commerce-bot.js';
import type { AstacService, AstacServiceOptions } from './astac-link.js';
import { retryAtIso } from './backoff.js';

export const MIN_TOPUP_RP = 5000;
/** Batas percobaan otomatis topup sebelum status failed (retry manual tetap bisa). */
const MAX_TOPUP_ATTEMPTS = 20;
/** Poller latar: invoice pending baru diperiksa sesudah umur ini. */
const POLL_MIN_AGE_MS = 2 * 60_000;
/** Invoice pending lebih tua dari ini yang kata bot masih pending
 * ditandai expired lokal (QRIS kedaluwarsa dalam hitungan menit;
 * settlement terlambat tetap terkredit lewat settle()). */
const POLL_EXPIRE_AGE_MS = 24 * 60 * 60_000;
/** Bot tak terjangkau lebih lama dari ini → expired lokal juga,
 * agar poller tidak memindai invoice basi selamanya. */
const POLL_GIVE_UP_AGE_MS = 7 * 24 * 60 * 60_000;

const createInput = z.object({
  amount_rp: z.number().int(),
  request_id: z.string().min(1).max(128).optional(),
});
const settledInput = z.object({
  mesh_user_id: z.string().min(1),
  invoice_id: z.string().min(1).max(128),
  amount_rp: z.number().int(),
  astac_amount: z.number().int(),
  request_id: z.string().min(1).max(128),
  credited_to: z.enum(['mesh', 'bot']),
});

interface WalletRow {
  user_id: string; balance_astac: number; frozen: number;
  merge_request_id: string | null; merge_amount_astac: number | null; merge_telegram_id: string | null;
  merge_status: string; merge_error_code: string | null; merged_at: string | null;
  merge_attempts: number; merge_next_retry_at: string | null;
}
interface InvoiceRow {
  invoice_id: string; user_id: string; amount_rp: number; astac_amount: number;
  status: InvoiceStatus; credited_to: string | null; settled_at: string | null;
  qr_string: string | null; qr_image_url: string | null; expires_at: string | null; created_at: string;
  poll_attempts?: number; next_poll_at?: string | null;
}
interface RequestRow {
  request_id: string; user_id: string; client_request_id: string; amount_rp: number;
  status: string; invoice_id: string | null; attempts: number;
}

function fail(status: number, code: string, message: string): never { throw new CommerceError(status, code, message); }

export class WalletService {
  private readonly bot: CommerceBot;
  private timer: ReturnType<typeof setInterval> | undefined;
  private jobs = new Set<Promise<unknown>>();
  private stopping = false;
  constructor(private readonly db: Db, private readonly astac: AstacService, private readonly opts: AstacServiceOptions = {}) { this.bot = new CommerceBot(opts); }
  private now() { return (this.opts.now?.() ?? new Date()).toISOString(); }
  start() { if (this.opts.intervals === false || this.timer) return; this.stopping = false; this.timer = setInterval(() => { void this.retryOnce().catch(() => {}); }, this.opts.outboxIntervalMs ?? 5000); this.timer.unref?.(); void this.retryOnce().catch(() => {}); }
  async stop() { this.stopping = true; if (this.timer) clearInterval(this.timer); this.timer = undefined; await Promise.allSettled([...this.jobs]); }
  private track<T>(job: Promise<T>): Promise<T> { this.jobs.add(job); void job.finally(() => this.jobs.delete(job)).catch(() => {}); return job; }

  async ensureWallet(userId: string): Promise<WalletRow> {
    await this.db.run('INSERT INTO mesh_wallets(user_id,created_at,updated_at) VALUES (?,?,?) ON CONFLICT(user_id) DO NOTHING', [userId, this.now(), this.now()]);
    return (await this.db.get<WalletRow>('SELECT * FROM mesh_wallets WHERE user_id=?', [userId]))!;
  }
  private async wallet(userId: string) { return this.db.get<WalletRow>('SELECT * FROM mesh_wallets WHERE user_id=?', [userId]); }

  async getWallet(userId: string) {
    let w = await this.ensureWallet(userId);
    // Hook merge: link aktif dan belum merged → coba merge (tidak menggagalkan respons).
    if (w.merge_status !== 'merged') {
      const link = await this.astac.getLink(userId);
      if (link?.telegramId && link.status === 'active') {
        await this.track(this.mergeOnce(userId)).catch(() => {});
        w = (await this.wallet(userId))!;
      }
    }
    const link = await this.astac.getLink(userId);
    let botBalance: number | null = null;
    if (link?.telegramId) {
      try { const b = await this.astac.bot.getBalance(link.telegramId); botBalance = b.linked ? b.balance : null; } catch { botBalance = null; }
    }
    return {
      wallet: {
        balance_astac: w.balance_astac, frozen: w.frozen === 1, merge_status: w.merge_status,
        merge_error_code: w.merge_error_code, merged_at: w.merged_at,
        needs_reconciliation: w.merge_status === 'merged' && w.balance_astac > 0,
      },
      link: { linked: !!link?.telegramId, status: link?.status ?? null },
      bot_balance: botBalance,
    };
  }

  async createTopup(userId: string, input: unknown) {
    const p = createInput.safeParse(input);
    if (!p.success) fail(400, 'invalid_input', 'Nominal topup tidak valid.');
    const amountRp = safeAmount(p.data.amount_rp, MIN_TOPUP_RP);
    safeAmount(amountRp * 50);
    const clientId = p.data.request_id ?? randomUUID();
    const w = await this.ensureWallet(userId);
    if (w.frozen === 1 && w.merge_status !== 'merged') fail(409, 'wallet_frozen', 'Wallet sedang dibekukan untuk merge. Coba lagi setelah merge selesai.');
    if (w.merge_status === 'merged') {
      const link = await this.astac.getLink(userId);
      if (!link?.telegramId || link.status !== 'active') fail(409, 'merge_done_unlinked', 'Wallet sudah pernah digabung ke bot. Hubungkan Telegram aktif agar topup masuk ke saldo bot.');
    }
    let req = await this.db.get<RequestRow>('SELECT * FROM topup_requests WHERE user_id=? AND client_request_id=?', [userId, clientId]);
    if (req) {
      if (req.amount_rp !== amountRp) fail(409, 'request_conflict', 'Request topup yang sama memakai nominal berbeda.');
      if (req.status === 'completed' && req.invoice_id) return this.invoiceView(userId, req.invoice_id, clientId);
    } else {
      const botRequestId = `topup-${randomUUID()}`;
      await this.db.run('INSERT INTO topup_requests(request_id,user_id,client_request_id,amount_rp,created_at,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(user_id,client_request_id) DO NOTHING', [botRequestId, userId, clientId, amountRp, this.now(), this.now()]);
      req = (await this.db.get<RequestRow>('SELECT * FROM topup_requests WHERE user_id=? AND client_request_id=?', [userId, clientId]))!;
      if (req.amount_rp !== amountRp) fail(409, 'request_conflict', 'Request topup yang sama memakai nominal berbeda.');
    }
    return this.track(this.driveRequest(req, clientId));
  }

  private async driveRequest(req: RequestRow, clientId: string) {
    try {
      const r = await this.bot.createTopup({ mesh_user_id: req.user_id, request_id: req.request_id, amount_rp: req.amount_rp });
      await this.db.tx(async (db) => {
        await db.run(`INSERT INTO topup_invoices(invoice_id,user_id,amount_rp,astac_amount,status,request_id,qr_string,qr_image_url,expires_at,created_at,updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(invoice_id) DO UPDATE SET qr_string=excluded.qr_string,qr_image_url=excluded.qr_image_url,expires_at=excluded.expires_at,request_id=COALESCE(topup_invoices.request_id,excluded.request_id),updated_at=excluded.updated_at`,
          [r.invoice_id, req.user_id, r.amount_rp, r.astac_amount, 'pending', req.request_id, r.qr_string ?? null, r.qr_image_url ?? null, r.expires_at, this.now(), this.now()]);
        await db.run("UPDATE topup_requests SET status='completed',invoice_id=?,last_error_code=NULL,next_retry_at=NULL,updated_at=? WHERE request_id=?", [r.invoice_id, this.now(), req.request_id]);
      });
      return this.invoiceView(req.user_id, r.invoice_id, clientId);
    } catch (e) {
      const code = e instanceof CommerceBotError ? e.code : 'unavailable';
      const retryable = !(e instanceof CommerceBotError) || e.retryable;
      // Backoff eksponensial + jitter; sesudah batas percobaan status
      // failed — user dapat mencoba lagi manual dengan request id
      // yang sama (createTopup menggerakkan ulang request gagal).
      const exhausted = !retryable || req.attempts + 1 >= MAX_TOPUP_ATTEMPTS;
      await this.db.run('UPDATE topup_requests SET attempts=attempts+1,last_error_code=?,next_retry_at=?,updated_at=? WHERE request_id=?',
        [code, exhausted ? null : retryAtIso(this.now(), req.attempts), this.now(), req.request_id]);
      if (exhausted) await this.db.run("UPDATE topup_requests SET status='failed',updated_at=? WHERE request_id=?", [this.now(), req.request_id]);
      fail(retryable ? 502 : 400, code === 'invoice_failed' ? 'invoice_failed' : code, retryable ? 'Pembuatan invoice gagal sementara. Coba lagi dengan request yang sama.' : 'Pembuatan invoice ditolak bot.');
    }
  }

  private async invoiceView(userId: string, invoiceId: string, clientId?: string) {
    const inv = await this.db.get<InvoiceRow>('SELECT * FROM topup_invoices WHERE invoice_id=? AND user_id=?', [invoiceId, userId]);
    if (!inv) fail(404, 'not_found', 'Invoice tidak ditemukan.');
    return { invoice: { ...inv, ...(clientId ? { request_id: clientId } : {}) } };
  }

  async getTopupStatus(userId: string, invoiceId: string) {
    let inv = await this.db.get<InvoiceRow>('SELECT * FROM topup_invoices WHERE invoice_id=? AND user_id=?', [invoiceId, userId]);
    if (!inv) fail(404, 'not_found', 'Invoice tidak ditemukan.');
    let refreshed = true;
    // Invoice expired lokal tetap diperiksa ulang ke bot: settlement
    // yang tiba sesudah penandaan expired harus tetap terkredit.
    if (inv.status === 'pending' || inv.status === 'expired') {
      try {
        const s = await this.bot.topupStatus(invoiceId);
        if (s.status === 'settled') {
          await this.settle({ mesh_user_id: userId, invoice_id: invoiceId, amount_rp: s.amount_rp, astac_amount: s.astac_amount, request_id: `poll-${invoiceId}`, credited_to: s.credited_to as 'mesh' | 'bot', settled_at: s.settled_at });
        } else if (s.status !== 'pending') {
          await this.db.run("UPDATE topup_invoices SET status=?,updated_at=? WHERE invoice_id=? AND status IN ('pending','expired')", [s.status, this.now(), invoiceId]);
        }
      } catch { refreshed = false; }
      inv = (await this.db.get<InvoiceRow>('SELECT * FROM topup_invoices WHERE invoice_id=? AND user_id=?', [invoiceId, userId]))!;
    }
    return { invoice: inv, refreshed };
  }

  async listTopups(userId: string, limit = 20) {
    const rows = await this.db.all<InvoiceRow>('SELECT * FROM topup_invoices WHERE user_id=? ORDER BY created_at DESC LIMIT ?', [userId, Math.min(100, Math.max(1, Math.trunc(limit) || 20))]);
    return { invoices: rows };
  }

  /** Settlement bersama callback bot dan polling status. Idempoten per invoice_id. */
  async settle(input: { mesh_user_id: string; invoice_id: string; amount_rp: number; astac_amount: number; request_id: string; credited_to: 'mesh' | 'bot'; settled_at?: string | null }) {
    const p = settledInput.safeParse(input);
    if (!p.success) fail(400, 'invalid_input', 'Payload settlement tidak valid.');
    const v = p.data;
    safeAmount(v.amount_rp, MIN_TOPUP_RP); safeAmount(v.astac_amount, 1);
    if (v.astac_amount !== v.amount_rp * 50) fail(400, 'amount_mismatch', 'Jumlah ASTAC tidak sesuai nominal.');
    const user = await this.db.get('SELECT id FROM users WHERE id=?', [v.mesh_user_id]);
    if (!user) fail(400, 'unknown_user', 'Pengguna tidak dikenal.');
    const settledAt = input.settled_at && Number.isFinite(Date.parse(input.settled_at)) ? new Date(Date.parse(input.settled_at)).toISOString() : this.now();
    await this.db.tx(async (db) => {
      const existing = await db.get<InvoiceRow>('SELECT * FROM topup_invoices WHERE invoice_id=?', [v.invoice_id]);
      if (existing) {
        if (existing.user_id !== v.mesh_user_id || existing.amount_rp !== v.amount_rp || existing.astac_amount !== v.astac_amount) fail(409, 'invoice_conflict', 'Invoice bertentangan dengan catatan lokal.');
        if (existing.status === 'settled') {
          if (existing.credited_to && existing.credited_to !== v.credited_to) fail(409, 'invoice_conflict', 'Tujuan kredit bertentangan.');
          return; // replay persis: tidak ada mutasi
        }
      } else {
        await db.run(`INSERT INTO topup_invoices(invoice_id,user_id,amount_rp,astac_amount,status,credited_to,settled_at,request_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
          [v.invoice_id, v.mesh_user_id, v.amount_rp, v.astac_amount, 'pending', null, null, v.request_id, this.now(), this.now()]);
      }
      await db.run("INSERT INTO mesh_wallets(user_id,created_at,updated_at) VALUES (?,?,?) ON CONFLICT(user_id) DO NOTHING", [v.mesh_user_id, this.now(), this.now()]);
      if (v.credited_to === 'mesh') {
        const w = (await db.get<WalletRow>('SELECT * FROM mesh_wallets WHERE user_id=?', [v.mesh_user_id]))!;
        const next = w.balance_astac + v.astac_amount;
        if (!Number.isSafeInteger(next)) fail(400, 'invalid_amount', 'Saldo melebihi batas aman.');
        const led = await db.run("INSERT INTO mesh_wallet_ledger(id,user_id,delta_astac,reason,ref,created_at) VALUES (?,?,?,'topup_settled',?,?) ON CONFLICT(ref) DO NOTHING",
          [randomUUID(), v.mesh_user_id, v.astac_amount, `topup:${v.invoice_id}`, this.now()]);
        if (led.changes) await db.run('UPDATE mesh_wallets SET balance_astac=?,updated_at=? WHERE user_id=?', [next, this.now(), v.mesh_user_id]);
      }
      await db.run("UPDATE topup_invoices SET status='settled',credited_to=?,settled_at=?,updated_at=? WHERE invoice_id=?", [v.credited_to, settledAt, this.now(), v.invoice_id]);
    });
    return { ok: true };
  }

  async merge(userId: string) {
    await this.track(this.mergeOnce(userId)).catch(() => {});
    return this.getWallet(userId);
  }

  private async mergeOnce(userId: string) {
    if (this.stopping) return;
    const link = await this.astac.getLink(userId);
    if (!link?.telegramId) fail(409, 'not_linked', 'Hubungkan Telegram terlebih dahulu.');
    let w = await this.ensureWallet(userId);
    if (w.merge_status === 'merged') return;
    if (!w.merge_request_id) {
      const pendingInvoice = await this.db.get("SELECT invoice_id FROM topup_invoices WHERE user_id=? AND status='pending'", [userId]);
      const pendingRequest = await this.db.get("SELECT request_id FROM topup_requests WHERE user_id=? AND status='pending'", [userId]);
      if (pendingInvoice || pendingRequest) {
        // Topup pending menghalangi merge: jadwalkan pemeriksaan
        // berikutnya dengan backoff agar poller tidak memindai tiap 5 dtk.
        await this.db.run("UPDATE mesh_wallets SET merge_error_code='pending_topup',merge_next_retry_at=?,updated_at=? WHERE user_id=?", [retryAtIso(this.now(), w.merge_attempts ?? 0), this.now(), userId]);
        return;
      }
      await this.db.run("UPDATE mesh_wallets SET merge_request_id=?,merge_amount_astac=?,merge_telegram_id=?,merge_status='pending',merge_error_code=NULL,frozen=1,updated_at=? WHERE user_id=? AND merge_request_id IS NULL",
        [`merge-${userId}`, w.balance_astac, link.telegramId, this.now(), userId]);
      w = (await this.wallet(userId))!;
    }
    const snapshot = w.merge_amount_astac ?? 0;
    try {
      const r = await this.bot.merge({ tg: w.merge_telegram_id!, mesh_user_id: userId, request_id: w.merge_request_id!, amount_astac: snapshot });
      if (r.ok === false) {
        if (r.merged_astac !== snapshot) {
          await this.db.run("UPDATE mesh_wallets SET merge_status='error',merge_error_code='merge_mismatch',merge_next_retry_at=NULL,updated_at=? WHERE user_id=?", [this.now(), userId]);
          return;
        }
      }
      await this.db.tx(async (db) => {
        const cur = (await db.get<WalletRow>('SELECT * FROM mesh_wallets WHERE user_id=?', [userId]))!;
        if (cur.merge_status === 'merged') return;
        if (snapshot > 0) {
          const led = await db.run("INSERT INTO mesh_wallet_ledger(id,user_id,delta_astac,reason,ref,created_at) VALUES (?,?,?,'merge_out',?,?) ON CONFLICT(ref) DO NOTHING",
            [randomUUID(), userId, -snapshot, `merge:${userId}`, this.now()]);
          if (led.changes) await db.run('UPDATE mesh_wallets SET balance_astac=balance_astac-?,updated_at=? WHERE user_id=?', [snapshot, this.now(), userId]);
        }
        await db.run("UPDATE mesh_wallets SET merge_status='merged',merge_error_code=NULL,frozen=0,merge_attempts=0,merge_next_retry_at=NULL,merged_at=?,updated_at=? WHERE user_id=?", [this.now(), this.now(), userId]);
      });
    } catch (e) {
      const code = e instanceof CommerceBotError ? e.code : 'unavailable';
      const retryable = !(e instanceof CommerceBotError) || e.retryable;
      if (retryable) {
        await this.db.run("UPDATE mesh_wallets SET merge_status='pending',merge_error_code=?,merge_attempts=merge_attempts+1,merge_next_retry_at=?,updated_at=? WHERE user_id=?", [code, retryAtIso(this.now(), w.merge_attempts ?? 0), this.now(), userId]);
      } else {
        // Non-retryable: terminal untuk poller; merge manual tetap bisa.
        await this.db.run("UPDATE mesh_wallets SET merge_status='error',merge_error_code=?,frozen=0,merge_next_retry_at=NULL,updated_at=? WHERE user_id=?", [code, this.now(), userId]);
      }
    }
  }

  /**
   * Poller latar status invoice (celah Gerbang 2 audit v22): invoice
   * pending berumur >2 menit diperiksa ke bot tanpa menunggu user
   * membuka status, sehingga callback settled yang hilang tetap
   * terkredit. Settlement lewat settle() yang sama dengan callback
   * (idempoten per invoice_id). Kegagalan bot dijadwalkan ulang
   * dengan backoff eksponensial + jitter per invoice.
   */
  async pollTopupInvoicesOnce(): Promise<number> {
    if (this.stopping) return 0;
    const nowMs = Date.parse(this.now());
    const cutoff = new Date(nowMs - POLL_MIN_AGE_MS).toISOString();
    const rows = await this.db.all<InvoiceRow>(
      "SELECT * FROM topup_invoices WHERE status='pending' AND created_at<=? AND (next_poll_at IS NULL OR next_poll_at<=?) ORDER BY created_at LIMIT 20",
      [cutoff, this.now()],
    );
    let processed = 0;
    for (const inv of rows) {
      if (this.stopping) break;
      processed++;
      const ageMs = nowMs - Date.parse(inv.created_at);
      const attempts = inv.poll_attempts ?? 0;
      const scheduleRetry = async () => {
        await this.db.run(
          'UPDATE topup_invoices SET poll_attempts=poll_attempts+1,next_poll_at=?,updated_at=? WHERE invoice_id=? AND status=\'pending\'',
          [retryAtIso(this.now(), attempts, { baseMs: 30_000, capMs: 900_000 }), this.now(), inv.invoice_id],
        );
      };
      const markExpired = async () => {
        await this.db.run(
          "UPDATE topup_invoices SET status='expired',next_poll_at=NULL,updated_at=? WHERE invoice_id=? AND status='pending'",
          [this.now(), inv.invoice_id],
        );
      };
      try {
        const s = await this.bot.topupStatus(inv.invoice_id);
        if (s.status === 'settled') {
          await this.settle({
            mesh_user_id: inv.user_id,
            invoice_id: inv.invoice_id,
            amount_rp: s.amount_rp,
            astac_amount: s.astac_amount,
            request_id: `poll-${inv.invoice_id}`,
            credited_to: s.credited_to as 'mesh' | 'bot',
            settled_at: s.settled_at,
          });
        } else if (s.status === 'expired' || s.status === 'failed') {
          await this.db.run(
            "UPDATE topup_invoices SET status=?,next_poll_at=NULL,updated_at=? WHERE invoice_id=? AND status='pending'",
            [s.status, this.now(), inv.invoice_id],
          );
        } else if (ageMs > POLL_EXPIRE_AGE_MS) {
          await markExpired();
        } else {
          await scheduleRetry();
        }
      } catch {
        // Bot tak terjangkau / settlement konflik: jadwalkan ulang
        // dengan backoff; jangan menandai expired buta kecuali invoice
        // sudah sangat basi.
        if (ageMs > POLL_GIVE_UP_AGE_MS) await markExpired();
        else await scheduleRetry();
      }
    }
    return processed;
  }

  async retryOnce() {
    if (this.stopping) return;
    return this.track((async () => {
      // Poller invoice lebih dulu: settlement yang ditemukan di sini
      // dapat membuka merge wallet pada putaran yang sama.
      await this.pollTopupInvoicesOnce().catch(() => {});
      const reqs = await this.db.all<RequestRow>("SELECT * FROM topup_requests WHERE status='pending' AND (next_retry_at IS NULL OR next_retry_at<=?) ORDER BY created_at LIMIT 20", [this.now()]);
      for (const r of reqs) { if (this.stopping) break; await this.driveRequest(r, r.client_request_id).catch(() => {}); }
      const wallets = await this.db.all<{ user_id: string }>("SELECT user_id FROM mesh_wallets WHERE merge_status='pending' AND merge_request_id IS NOT NULL AND (merge_next_retry_at IS NULL OR merge_next_retry_at<=?) ORDER BY updated_at LIMIT 20", [this.now()]);
      for (const w of wallets) { if (this.stopping) break; await this.mergeOnce(w.user_id).catch(() => {}); }
      // Wallet belum merged dengan link aktif (hook pasca-link): coba merge berkala.
      const unmerged = await this.db.all<{ user_id: string }>("SELECT user_id FROM mesh_wallets WHERE merge_status='none' AND (merge_next_retry_at IS NULL OR merge_next_retry_at<=?) ORDER BY updated_at LIMIT 20", [this.now()]);
      for (const w of unmerged) {
        if (this.stopping) break;
        const link = await this.astac.getLink(w.user_id);
        if (link?.telegramId && link.status === 'active') await this.mergeOnce(w.user_id).catch(() => {});
      }
    })());
  }
}
