import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Db, DbValue } from './db.js';
import { CommerceBot, CommerceBotError, CommerceError } from './commerce-bot.js';
import { retryAtIso } from './backoff.js';
import type { AstacService, AstacServiceOptions } from './astac-link.js';
import { getAgent, updateAgent } from './store.js';

/** Batas percobaan tahap debit/sale sebelum failed/refund. */
const MAX_PURCHASE_ATTEMPTS = 20;
const upload = z.object({ title: z.string().trim().min(3).max(80), description: z.string().trim().min(10).max(2000), filename: z.string().regex(/\.md$/i), skill_md: z.string().min(1), price_astac: z.number().int().min(100).max(Number.MAX_SAFE_INTEGER) });
interface Listing {
    id: string;
    seller_user_id: string;
    title: string;
    description: string;
    skill_md: string;
    skill_sha256: string;
    price_astac: number;
    status: string;
    sales_count: number;
    created_at: string;
    updated_at: string;
}
interface Purchase {
    id: string;
    listing_id: string;
    buyer_user_id: string;
    price_astac: number;
    txid: string;
    status: string;
    stage: string;
    buyer_telegram_id: string;
    seller_telegram_id: string;
    attempts: number;
    lease_token: string | null;
}
export type ListingSort = 'newest' | 'price_asc' | 'price_desc' | 'best_selling' | 'rating';
export interface ListingSearch {
    q?: string;
    minPrice?: number;
    maxPrice?: number;
    sort?: ListingSort;
    ownedOnly?: boolean;
    sellerId?: string;
    limit?: number;
    offset?: number;
}
interface ListingRow extends Listing { seller_name?: string; avg_rating?: number | null; review_count?: number; owned?: number | boolean; }
interface ReviewRow { id: string; listing_id: string; purchase_id: string; buyer_user_id: string; buyer_name?: string; rating: number; body: string; status: string; created_at: string; updated_at: string; }
const reviewInput = z.object({ rating: z.number().int().min(1).max(5), body: z.string().trim().max(1000).optional().default('') });
/** Agregat ulasan aktif per listing (subquery dipakai di daftar & detail). */
const RATING_JOIN = `LEFT JOIN (SELECT listing_id, AVG(rating) AS avg_rating, COUNT(*) AS review_count FROM skill_reviews WHERE status='active' GROUP BY listing_id) r ON r.listing_id=l.id`;
const escapeLike = (s: string) => s.replace(/[%_\\]/g, (c) => '\\' + c);
function fail(status: number, code: string, message: string): never { throw new CommerceError(status, code, message); }
export class MarketplaceService {
    private readonly bot: CommerceBot;
    private timer: ReturnType<typeof setInterval> | undefined;
    private jobs = new Set<Promise<unknown>>();
    private stopping = false;
    /** Push penjualan (v0.24.0): dipasang app.ts; dipanggil sekali saat pembelian completed. */
    onSaleCompleted: ((sale: { purchaseId: string; listingId: string; sellerUserId: string; buyerUserId: string; listingTitle: string; priceAstac: number }) => Promise<void>) | null = null;
    constructor(private readonly db: Db, private readonly astac: AstacService, private readonly opts: AstacServiceOptions = {}) { this.bot = new CommerceBot(opts); }
    private now() { return (this.opts.now?.() ?? new Date()).toISOString(); }
    start() { if (this.opts.intervals === false || this.timer)
        return; this.stopping = false; this.timer = setInterval(() => { void this.retryOnce().catch(() => { }); }, this.opts.outboxIntervalMs ?? 5000); this.timer.unref?.(); void this.retryOnce().catch(() => { }); }
    async stop() { this.stopping = true; if (this.timer)
        clearInterval(this.timer); this.timer = undefined; await Promise.allSettled([...this.jobs]); }
    private track<T>(job: Promise<T>): Promise<T> { this.jobs.add(job); void job.finally(() => this.jobs.delete(job)).catch(() => { }); return job; }
    async createListing(userId: string, input: unknown) { const p = upload.safeParse(input); if (!p.success)
        fail(400, 'invalid_listing', 'Data skill tidak valid.'); const v = p.data; if (!v.skill_md.trim() || Buffer.byteLength(v.skill_md, 'utf8') > 262144 || Buffer.from(v.skill_md, 'utf8').toString('utf8') !== v.skill_md)
        fail(400, 'invalid_document', 'Dokumen harus UTF-8 dan maksimal 256 KB.'); const id = randomUUID(), now = this.now(); await this.db.run('INSERT INTO skill_listings(id,seller_user_id,title,description,skill_md,skill_sha256,price_astac,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)', [id, userId, v.title, v.description, v.skill_md, createHash('sha256').update(v.skill_md).digest('hex'), v.price_astac, now, now]); return (await this.db.get<Listing>('SELECT * FROM skill_listings WHERE id=?', [id]))!; }
    private async listing(id: string) { const l = await this.db.get<Listing>('SELECT * FROM skill_listings WHERE id=?', [id]); if (!l)
        fail(404, 'not_found', 'Skill tidak ditemukan.'); return l; }
    private preview(l: ListingRow, full = false) { const { skill_md, ...rest } = l; return { ...rest, avg_rating: l.avg_rating == null ? null : Math.round(Number(l.avg_rating) * 10) / 10, review_count: Number(l.review_count ?? 0), owned: !!l.owned, preview: skill_md.split(/\r?\n/).slice(0, 10).join('\n'), original_length: skill_md.length, truncated: skill_md.length > 20000, ...(full ? { skill_md } : {}) }; }
    async listListings(userId: string, opts: ListingSearch = {}) {
        const limit = Math.min(100, Math.max(1, Math.trunc(Number(opts.limit) || 20))), offset = Math.max(0, Math.trunc(Number(opts.offset) || 0));
        const where: string[] = ["l.status='active'"], params: DbValue[] = [];
        const q = (opts.q ?? '').trim();
        if (q) { const like = `%${escapeLike(q.toLowerCase())}%`; where.push("(LOWER(l.title) LIKE ? ESCAPE '\\' OR LOWER(l.description) LIKE ? ESCAPE '\\' OR LOWER(u.display_name) LIKE ? ESCAPE '\\')"); params.push(like, like, like); }
        if (opts.minPrice != null && Number.isFinite(opts.minPrice)) { where.push('l.price_astac>=?'); params.push(Math.trunc(opts.minPrice)); }
        if (opts.maxPrice != null && Number.isFinite(opts.maxPrice)) { where.push('l.price_astac<=?'); params.push(Math.trunc(opts.maxPrice)); }
        if (opts.sellerId) { where.push('l.seller_user_id=?'); params.push(opts.sellerId); }
        if (opts.ownedOnly) { where.push("EXISTS (SELECT 1 FROM skill_purchases p WHERE p.buyer_user_id=? AND p.listing_id=l.id AND p.status='completed')"); params.push(userId); }
        const orders: Record<ListingSort, string> = { newest: 'l.created_at DESC,l.id', price_asc: 'l.price_astac ASC,l.created_at DESC,l.id', price_desc: 'l.price_astac DESC,l.created_at DESC,l.id', best_selling: 'l.sales_count DESC,l.created_at DESC,l.id', rating: '(r.avg_rating IS NULL) ASC, r.avg_rating DESC, r.review_count DESC, l.created_at DESC,l.id' };
        const order = orders[opts.sort ?? 'newest'] ?? orders.newest;
        const from = `FROM skill_listings l JOIN users u ON u.id=l.seller_user_id ${RATING_JOIN} WHERE ${where.join(' AND ')}`;
        const total = Number((await this.db.get<{ n: number }>(`SELECT COUNT(*) AS n ${from}`, params))?.n ?? 0);
        const rows = await this.db.all<ListingRow>(`SELECT l.*,u.display_name AS seller_name,r.avg_rating,r.review_count,EXISTS (SELECT 1 FROM skill_purchases p WHERE p.buyer_user_id=? AND p.listing_id=l.id AND p.status='completed') AS owned ${from} ORDER BY ${order} LIMIT ? OFFSET ?`, [userId, ...params, limit, offset]);
        return { listings: rows.map(l => this.preview(l)), total };
    }
    async getListing(userId: string, id: string) { const l = await this.listing(id); const owned = !!await this.db.get("SELECT id FROM skill_purchases WHERE buyer_user_id=? AND listing_id=? AND status='completed'", [userId, id]); if (l.status !== 'active' && l.seller_user_id !== userId && !owned)
        fail(404, 'not_found', 'Skill tidak ditemukan.'); const agg = await this.db.get<{ avg_rating: number | null; review_count: number; seller_name: string }>(`SELECT r.avg_rating,r.review_count,u.display_name AS seller_name FROM skill_listings l JOIN users u ON u.id=l.seller_user_id ${RATING_JOIN} WHERE l.id=?`, [id]); const mine = await this.db.get<ReviewRow>("SELECT * FROM skill_reviews WHERE listing_id=? AND buyer_user_id=? AND status='active'", [id, userId]); return { ...this.preview({ ...l, ...agg, owned }, l.seller_user_id === userId || owned), my_review: mine ? { rating: mine.rating, body: mine.body } : null }; }
    async listReviews(listingId: string) { await this.listing(listingId); const rows = await this.db.all<ReviewRow>("SELECT rv.id,rv.listing_id,rv.buyer_user_id,rv.rating,rv.body,rv.created_at,rv.updated_at,u.display_name AS buyer_name FROM skill_reviews rv JOIN users u ON u.id=rv.buyer_user_id WHERE rv.listing_id=? AND rv.status='active' ORDER BY rv.created_at DESC,rv.id LIMIT 100", [listingId]); return rows.map(r => ({ id: r.id, buyer_name: r.buyer_name ?? 'Pengguna AstaMesh', rating: Number(r.rating), body: r.body, created_at: r.created_at, updated_at: r.updated_at })); }
    async upsertReview(userId: string, listingId: string, input: unknown) {
        const p = reviewInput.safeParse(input); if (!p.success)
            fail(400, 'invalid_review', 'Rating harus 1–5 dan ulasan maksimal 1.000 karakter.');
        const l = await this.listing(listingId);
        if (l.seller_user_id === userId)
            fail(403, 'own_listing', 'Penjual tidak dapat mengulas skill sendiri.');
        const purchase = await this.db.get<Purchase>("SELECT * FROM skill_purchases WHERE buyer_user_id=? AND listing_id=? AND status='completed'", [userId, listingId]);
        if (!purchase)
            fail(403, 'not_purchased', 'Hanya pembeli yang pembeliannya selesai dapat memberi ulasan.');
        const now = this.now(), existing = await this.db.get<ReviewRow>('SELECT * FROM skill_reviews WHERE purchase_id=?', [purchase.id]);
        if (existing) await this.db.run("UPDATE skill_reviews SET rating=?,body=?,status='active',updated_at=? WHERE id=?", [p.data.rating, p.data.body, now, existing.id]);
        else await this.db.run('INSERT INTO skill_reviews(id,listing_id,purchase_id,buyer_user_id,rating,body,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)', [randomUUID(), listingId, purchase.id, userId, p.data.rating, p.data.body, now, now]);
        const agg = await this.db.get<{ avg_rating: number | null; review_count: number }>("SELECT AVG(rating) AS avg_rating, COUNT(*) AS review_count FROM skill_reviews WHERE listing_id=? AND status='active'", [listingId]);
        return { review: { rating: p.data.rating, body: p.data.body }, avg_rating: agg?.avg_rating == null ? null : Math.round(Number(agg.avg_rating) * 10) / 10, review_count: Number(agg?.review_count ?? 0) };
    }
    async removeReview(reviewId: string) { const r = await this.db.get<ReviewRow>('SELECT * FROM skill_reviews WHERE id=?', [reviewId]); if (!r)
        fail(404, 'not_found', 'Ulasan tidak ditemukan.'); await this.db.run("UPDATE skill_reviews SET status='removed',updated_at=? WHERE id=?", [this.now(), reviewId]); return { ok: true }; }
    async sellerProfile(userId: string, sellerId: string) {
        const seller = await this.db.get<{ id: string; display_name: string }>('SELECT id,display_name FROM users WHERE id=?', [sellerId]); if (!seller)
            fail(404, 'not_found', 'Penjual tidak ditemukan.');
        const agg = await this.db.get<{ listing_count: number; total_sales: number; avg_rating: number | null; review_count: number }>("SELECT (SELECT COUNT(*) FROM skill_listings WHERE seller_user_id=? AND status='active') AS listing_count,(SELECT COALESCE(SUM(sales_count),0) FROM skill_listings WHERE seller_user_id=?) AS total_sales,(SELECT AVG(rv.rating) FROM skill_reviews rv JOIN skill_listings l ON l.id=rv.listing_id WHERE l.seller_user_id=? AND rv.status='active') AS avg_rating,(SELECT COUNT(*) FROM skill_reviews rv JOIN skill_listings l ON l.id=rv.listing_id WHERE l.seller_user_id=? AND rv.status='active') AS review_count", [sellerId, sellerId, sellerId, sellerId]);
        const { listings } = await this.listListings(userId, { sellerId, limit: 100 });
        return { seller: { id: seller.id, name: seller.display_name, listing_count: Number(agg?.listing_count ?? 0), total_sales: Number(agg?.total_sales ?? 0), avg_rating: agg?.avg_rating == null ? null : Math.round(Number(agg.avg_rating) * 10) / 10, review_count: Number(agg?.review_count ?? 0) }, listings };
    }
    async my(userId: string) { return { listings: (await this.db.all<ListingRow>(`SELECT l.*,r.avg_rating,r.review_count FROM skill_listings l ${RATING_JOIN} WHERE l.seller_user_id=? ORDER BY l.created_at DESC`, [userId])).map(l => this.preview(l, true)), purchases: (await this.db.all("SELECT p.*,l.title,l.description,l.status AS listing_status,rv.rating AS my_rating,rv.body AS my_review_body FROM skill_purchases p JOIN skill_listings l ON l.id=p.listing_id LEFT JOIN skill_reviews rv ON rv.purchase_id=p.id AND rv.status='active' WHERE p.buyer_user_id=? ORDER BY p.created_at DESC", [userId])).map(p => this.publicPurchase(p)) }; }
    async unlist(userId: string, id: string) { const l = await this.listing(id); if (l.seller_user_id !== userId)
        fail(403, 'forbidden', 'Hanya penjual dapat menyembunyikan skill.'); await this.db.run("UPDATE skill_listings SET status='unlisted',updated_at=? WHERE id=? AND status='active'", [this.now(), id]); return this.getListing(userId, id); }
    async remove(id: string) { await this.listing(id); await this.db.run("UPDATE skill_listings SET status='removed',updated_at=? WHERE id=?", [this.now(), id]); return { ok: true }; }
    private publicPurchase<T extends Record<string, unknown>>(p: T) { const { buyer_telegram_id, seller_telegram_id, lease_token, lease_until, ...safe } = p; return safe; }
    async buy(userId: string, id: string) { const p = await this.track(this.buyOnce(userId, id)); return this.publicPurchase({ ...p }); }
    private async buyOnce(userId: string, id: string) {
        if (this.stopping)
            fail(503, 'stopping', 'Layanan sedang berhenti.');
        const existing = await this.db.get<Purchase>("SELECT * FROM skill_purchases WHERE buyer_user_id=? AND listing_id=? AND status IN ('pending','completed')", [userId, id]);
        if (existing) {
            if (existing.status === 'completed')
                fail(409, 'already_owned', 'Skill sudah dimiliki.');
            return existing;
        }
        const l = await this.listing(id);
        if (l.seller_user_id === userId)
            fail(409, 'own_listing', 'Tidak dapat membeli skill sendiri.');
        if (l.status !== 'active')
            fail(409, 'inactive_listing', 'Skill tidak dijual.');
        const identities = [];
        for (const uid of [userId, l.seller_user_id]) {
            const link = await this.astac.getLink(uid);
            if (!link?.telegramId)
                fail(409, 'not_linked', 'Buka Pengaturan > Hubungkan Telegram.');
            if (link.status !== 'active')
                fail(409, 'not_active', 'Tautan Telegram belum aktif.');
            const balance = await this.astac.bot.getBalance(link.telegramId);
            if (!balance.linked || balance.status !== 'active')
                fail(409, 'not_active', 'Akun bot belum aktif.');
            identities.push(link.telegramId);
        }
        const pid = randomUUID(), now = this.now();
        await this.db.run("INSERT INTO skill_purchases(id,listing_id,buyer_user_id,price_astac,txid,buyer_telegram_id,seller_telegram_id,created_at,updated_at) SELECT ?,id,?,price_astac,?,?,?,?,? FROM skill_listings WHERE id=? AND status='active' ON CONFLICT DO NOTHING", [pid, userId, pid, identities[0], identities[1], now, now, id]);
        const p = await this.db.get<Purchase>("SELECT * FROM skill_purchases WHERE buyer_user_id=? AND listing_id=? AND status IN ('pending','completed')", [userId, id]);
        if (!p)
            fail(409, 'inactive_listing', 'Skill tidak dijual.');
        if (p.id !== pid)
            return p;
        await this.process(p.id);
        return (await this.db.get<Purchase>('SELECT * FROM skill_purchases WHERE id=?', [p.id]))!;
    }
    async retryOnce() { if (this.stopping)
        return; return this.track((async () => { const rows = await this.db.all<{
        id: string;
    }>("SELECT id FROM skill_purchases WHERE status='pending' AND (next_retry_at IS NULL OR next_retry_at<=?) AND (lease_until IS NULL OR lease_until<=?) ORDER BY created_at LIMIT 50", [this.now(), this.now()]); for (const row of rows) {
        if (this.stopping)
            break;
        await this.process(row.id);
    } })()); }
    private async process(id: string) {
        const token = randomUUID(), now = this.now(), until = new Date(Date.parse(now) + 120000).toISOString();
        if (!(await this.db.run("UPDATE skill_purchases SET lease_token=?,lease_until=?,attempts=attempts+1 WHERE id=? AND status='pending' AND (lease_until IS NULL OR lease_until<=?)", [token, until, id, now])).changes)
            return;
        try {
            for (let step = 0; step < 3; step++) {
                const p = await this.db.get<Purchase>('SELECT * FROM skill_purchases WHERE id=? AND lease_token=?', [id, token]);
                if (!p || p.status !== 'pending')
                    return;
                let next: string, status = 'pending', error: string | null = null;
                try {
                    const payload = { request_id: p.txid + ':' + (p.stage === 'debit' ? 'buy' : p.stage), amount_astac: p.price_astac, ref: p.listing_id };
                    if (p.stage === 'debit') {
                        await this.bot.debitAstac({ ...payload, tg: p.buyer_telegram_id });
                        next = 'sale';
                    }
                    else {
                        await this.bot.credit({ ...payload, tg: p.stage === 'sale' ? p.seller_telegram_id : p.buyer_telegram_id, reason: p.stage === 'sale' ? 'marketplace_sale' : 'marketplace_refund' });
                        next = 'done';
                        status = p.stage === 'sale' ? 'completed' : 'refunded';
                    }
                }
                catch (e) {
                    error = e instanceof CommerceBotError ? e.code : 'unavailable';
                    // Backoff + jitter. debit/sale dibatasi percobaan:
                    // debit habis → failed; sale habis → refund agar
                    // buyer tidak kehilangan dana. Refund tidak dibatasi
                    // percobaan (kewajiban uang), hanya backoff terbatas.
                    const capped = p.stage !== 'refund' && p.attempts >= MAX_PURCHASE_ATTEMPTS;
                    if ((!(e instanceof CommerceBotError) || e.retryable || p.stage === 'refund') && !capped) {
                        await this.db.run('UPDATE skill_purchases SET next_retry_at=?,last_error_code=?,updated_at=? WHERE id=? AND lease_token=?', [retryAtIso(this.now(), p.attempts), error, this.now(), id, token]);
                        return;
                    }
                    next = p.stage === 'debit' ? 'done' : 'refund';
                    status = p.stage === 'debit' ? 'failed' : 'pending';
                }
                const changed = await this.db.tx(async (db) => { const r = await db.run('UPDATE skill_purchases SET stage=?,status=?,last_error_code=?,next_retry_at=NULL,updated_at=? WHERE id=? AND lease_token=? AND stage=? AND status=\'pending\'', [next, status, error, this.now(), id, token, p.stage]); if (r.changes && status === 'completed')
                    await db.run('UPDATE skill_listings SET sales_count=sales_count+1,updated_at=? WHERE id=?', [this.now(), p.listing_id]); return r.changes; });
                if (changed && status === 'completed' && this.onSaleCompleted) {
                    // Penjualan sah tercatat (transaksi di atas): beri tahu penjual via push.
                    void this.listing(p.listing_id).then((l) => this.onSaleCompleted!({
                        purchaseId: p.id,
                        listingId: p.listing_id,
                        sellerUserId: l.seller_user_id,
                        buyerUserId: p.buyer_user_id,
                        listingTitle: l.title,
                        priceAstac: p.price_astac,
                    })).catch(() => {});
                }
                if (!changed || status !== 'pending')
                    return;
            }
        }
        finally {
            await this.db.run('UPDATE skill_purchases SET lease_token=NULL,lease_until=NULL WHERE id=? AND lease_token=?', [id, token]);
        }
    }
    async install(userId: string, workspaceId: string, purchaseId: string, agentId: string) {
        return this.db.tx(async (db) => {
            const p = await db.get<Purchase>("SELECT * FROM skill_purchases WHERE id=? AND buyer_user_id=? AND status='completed'", [purchaseId, userId]);
            if (!p)
                fail(403, 'not_owned', 'Pembelian tidak tersedia.');
            const l = await this.listing(p.listing_id);
            if (l.status === 'removed')
                fail(409, 'removed', 'Skill telah ditarik.');
            const member = await db.get("SELECT role FROM workspace_members WHERE workspace_id=? AND user_id=? AND role='owner'", [workspaceId, userId]);
            if (!member)
                fail(403, 'forbidden', 'Hanya owner workspace.');
            if (db.dialect === 'postgres')
                await db.get('SELECT id FROM agents WHERE id=? FOR UPDATE', [agentId]);
            const agent = await getAgent(db, agentId);
            if (!agent || agent.workspaceId !== workspaceId || agent.userId !== userId || agent.kind === 'human')
                fail(403, 'forbidden', 'Agent bukan milik pengguna.');
            const skillId = 'marketplace-' + l.id, skills = agent.card.skills.filter(s => s.id !== skillId);
            if (skills.length >= 10)
                fail(409, 'skills_full', 'Hapus salah satu dari sepuluh skill terlebih dahulu.');
            let content = l.skill_md.slice(0, 20000);
            if (/[\uD800-\uDBFF]$/.test(content))
                content = content.slice(0, -1);
            const updated = await updateAgent(db, agentId, { card: { ...agent.card, skills: [...skills, { id: skillId, name: l.title, description: l.description, content }] } });
            return { agent: { id: updated!.id, displayName: updated!.displayName, card: updated!.card }, truncated: content.length < l.skill_md.length, original_length: l.skill_md.length, installed_length: content.length };
        });
    }
}
