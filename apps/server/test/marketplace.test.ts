import { afterEach, expect, it } from 'vitest';
import { openDb } from '../src/db.js';
import { AstacService } from '../src/astac-link.js';
import { MarketplaceService } from '../src/marketplace.js';
import { startCommerceBotStub } from './fixtures/commerce-bot.js';
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const f of cleanup.splice(0).reverse())
    await f(); });
async function fixture() {
    const stub = await startCommerceBotStub();
    cleanup.push(stub.close);
    const db = await openDb(':memory:');
    cleanup.push(() => db.close());
    for (const id of ['seller', 'buyer']) {
        await db.run('INSERT INTO users(id,email,password_hash,display_name,created_at) VALUES (?,?,?,?,?)', [id, id + '@test', '', 'Test', new Date().toISOString()]);
        await db.run("INSERT INTO astac_links(user_id,telegram_id,status,updated_at) VALUES (?,?,'active',?)", [id, id, new Date().toISOString()]);
        stub.state.accounts.set(id, { balance: 1000, active: true });
    }
    const opts = { botBaseUrl: stub.baseUrl, secretFile: stub.secretFile, intervals: false };
    const service = new MarketplaceService(db, new AstacService(db, opts), opts);
    cleanup.push(() => service.stop());
    return { db, service, ...stub };
}
const input = { title: 'Skill test', description: 'Description skill test', filename: 'SKILL.md', skill_md: '# Test', price_astac: 100 };
it.each([{ price_astac: 99 }, { filename: 'bad.txt' }, { skill_md: '\u754c'.repeat(90000) }])('rejects invalid listing', async (patch) => { const { service } = await fixture(); await expect(service.createListing('seller', { ...input, ...patch })).rejects.toThrow(); });
it('pays seller once and rejects completed duplicate', async () => { const { service, state, db } = await fixture(); const l = await service.createListing('seller', input); const p = await service.buy('buyer', l.id); expect(p.status).toBe('completed'); expect(state.accounts.get('buyer')!.balance).toBe(900); expect(state.accounts.get('seller')!.balance).toBe(1100); expect((await db.get('SELECT sales_count FROM skill_listings'))?.sales_count).toBe(1); await expect(service.buy('buyer', l.id)).rejects.toMatchObject({ status: 409 }); });
it('insufficient never credits seller', async () => { const { service, state } = await fixture(); state.accounts.get('buyer')!.balance = 0; const l = await service.createListing('seller', input); expect((await service.buy('buyer', l.id)).status).toBe('failed'); expect(state.effects.credit).toBe(0); });
it('definite sale rejection refunds', async () => { const { service, state } = await fixture(); state.creditReject.set('seller', 'not_active'); const l = await service.createListing('seller', input); expect((await service.buy('buyer', l.id)).status).toBe('refunded'); expect(state.accounts.get('buyer')!.balance).toBe(1000); });
it('ambiguous sale stays pending and replays', async () => { const { service, state, db } = await fixture(); state.failAfterEffect.add('credit'); const l = await service.createListing('seller', input); expect((await service.buy('buyer', l.id)).status).toBe('pending'); await db.run('UPDATE skill_purchases SET next_retry_at=NULL'); await service.retryOnce(); expect((await db.get('SELECT status FROM skill_purchases'))?.status).toBe('completed'); expect(state.accounts.get('buyer')!.balance).toBe(900); expect(state.accounts.get('seller')!.balance).toBe(1100); });
import { createAgent, getAgent } from '../src/store.js';
import { createWorkspace } from '../src/users.js';
import { buildApp } from '../src/app.js';
it('concurrent buyers share one financial operation', async () => { const { service, state, db } = await fixture(); const l = await service.createListing('seller', input); const results = await Promise.all([service.buy('buyer', l.id), service.buy('buyer', l.id)]); expect(results[0].id).toBe(results[1].id); expect(state.effects.debit).toBe(1); expect(state.effects.credit).toBe(1); expect((await db.get('SELECT sales_count FROM skill_listings'))?.sales_count).toBe(1); });
it('restart uses original price and Telegram snapshot', async () => { const f = await fixture(); f.state.failAfterEffect.add('credit'); const l = await f.service.createListing('seller', input); await f.service.buy('buyer', l.id); await f.service.stop(); await f.db.run("UPDATE astac_links SET telegram_id='changed' WHERE user_id='seller'"); await f.db.run('UPDATE skill_listings SET price_astac=200'); await f.db.run('UPDATE skill_purchases SET next_retry_at=NULL'); const opts = { botBaseUrl: f.baseUrl, secretFile: f.secretFile, intervals: false }; const restarted = new MarketplaceService(f.db, new AstacService(f.db, opts), opts); await restarted.retryOnce(); await restarted.stop(); expect((await f.db.get('SELECT status,price_astac,seller_telegram_id FROM skill_purchases'))).toMatchObject({ status: 'completed', price_astac: 100, seller_telegram_id: 'seller' }); expect(f.state.accounts.get('seller')!.balance).toBe(1100); });
it('preview excludes full document; unlisted installs, removed blocks', async () => { const { service, db } = await fixture(); const content = 'x'.repeat(19999) + '\ud83d\ude00' + 'TAIL'; const l = await service.createListing('seller', { ...input, skill_md: content }); const detail = await service.getListing('buyer', l.id); expect(detail).not.toHaveProperty('skill_md'); const p = await service.buy('buyer', l.id); const ws = await createWorkspace(db, { name: 'Buyer', ownerUserId: 'buyer' }); const agent = await createAgent(db, { workspaceId: ws.id, userId: 'buyer', handle: 'buyer-agent', displayName: 'Buyer', brainType: 'mock', brainConfig: { apiKey: 'secret' } }); await service.unlist('seller', l.id); const result = await service.install('buyer', ws.id, p.id, agent.id); expect(result).toMatchObject({ truncated: true, installed_length: 19999, original_length: content.length }); expect(result.agent).not.toHaveProperty('brainConfig'); expect(result.agent.card.skills[0].content).toBe(content.slice(0, 19999)); await service.install('buyer', ws.id, p.id, agent.id); expect((await getAgent(db, agent.id))!.card.skills).toHaveLength(1); await service.remove(l.id); await expect(service.install('buyer', ws.id, p.id, agent.id)).rejects.toMatchObject({ code: 'removed' }); });
it('rejects other owner and human agents', async () => { const { service, db } = await fixture(); const l = await service.createListing('seller', input), p = await service.buy('buyer', l.id), ws = await createWorkspace(db, { name: 'Buyer', ownerUserId: 'buyer' }); for (const [userId, kind] of [['seller', 'api'], ['buyer', 'human']] as const) {
    const a = await createAgent(db, { workspaceId: ws.id, userId, kind, handle: userId + kind, displayName: 'Test', brainType: 'mock' });
    await expect(service.install('buyer', ws.id, p.id, a.id)).rejects.toMatchObject({ status: 403 });
} });
it('buildApp routes require session and internal guard rejects before parsing', async () => { const stub = await startCommerceBotStub(); cleanup.push(stub.close); const built = await buildApp({ dbPath: ':memory:', passphrase: 'test-pass', astac: { intervals: false, botBaseUrl: stub.baseUrl, secretFile: stub.secretFile } }); cleanup.push(() => built.close()); const res = await built.app.inject({ method: 'GET', url: '/api/marketplace/listings' }); expect(res.statusCode).toBe(401); for (const contentType of ['text/plain', 'application/json']) {
    const denied = await built.app.inject({ method: 'POST', url: '/api/internal/marketplace/remove', headers: { 'content-type': contentType }, payload: 'invalid json' });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toEqual({ ok: false, error: 'forbidden' });
} const reg = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { name: 'Buyer', email: 'market@test.com', password: 'test-password-123' } }); expect(reg.statusCode).toBe(201); const token = reg.json().token; const created = await built.app.inject({ method: 'POST', url: '/api/marketplace/listings', headers: { authorization: 'Bearer ' + token }, payload: input }); expect(created.statusCode).toBe(200); expect(created.json().listing.title).toBe(input.title); });
it('pending concurrent retry cannot overwrite a stolen lease', async () => { const { service, db, state } = await fixture(); state.failAfterEffect.add('credit'); const l = await service.createListing('seller', input); await service.buy('buyer', l.id); await db.run("UPDATE skill_purchases SET lease_token='other-worker',lease_until=?,next_retry_at=NULL", [new Date(Date.now() + 60000).toISOString()]); await service.retryOnce(); expect((await db.get('SELECT status,lease_token FROM skill_purchases'))).toMatchObject({ status: 'pending', lease_token: 'other-worker' }); expect(state.effects.credit).toBe(1); });
it('refund failure remains a durable obligation', async () => { const { service, db, state } = await fixture(); state.creditReject.set('seller', 'not_active'); state.creditReject.set('buyer', 'not_active'); const l = await service.createListing('seller', input); expect((await service.buy('buyer', l.id)).status).toBe('pending'); expect((await db.get('SELECT stage FROM skill_purchases'))?.stage).toBe('refund'); state.creditReject.delete('buyer'); await db.run('UPDATE skill_purchases SET next_retry_at=NULL'); await service.retryOnce(); expect((await db.get('SELECT status FROM skill_purchases'))?.status).toBe('refunded'); expect(state.accounts.get('buyer')!.balance).toBe(1000); });
it('does not expose financial Telegram snapshots in API results', async () => { const { service } = await fixture(); const l = await service.createListing('seller', input); const p = await service.buy('buyer', l.id); expect(p).not.toHaveProperty('seller_telegram_id'); expect((await service.my('buyer')).purchases[0]).not.toHaveProperty('seller_telegram_id'); });
it('ten document limit preserves existing skills and rejects foreign workspace',async()=>{const {service,db}=await fixture();const l=await service.createListing('seller',input),p=await service.buy('buyer',l.id),ws=await createWorkspace(db,{name:'Buyer',ownerUserId:'buyer'});const agent=await createAgent(db,{workspaceId:ws.id,userId:'buyer',handle:'full-agent',displayName:'Full',brainType:'mock',card:{skills:Array.from({length:10},(_,i)=>({id:String(i),name:'Skill '+i,content:'preserved'}))}});await expect(service.install('buyer',ws.id,p.id,agent.id)).rejects.toMatchObject({code:'skills_full'});await expect(service.install('buyer','missing-workspace',p.id,agent.id)).rejects.toMatchObject({status:403});expect((await getAgent(db,agent.id))!.card.skills).toHaveLength(10);});
it('unlisted and removed listings reject new purchases; seller ownership enforced',async()=>{const {service}=await fixture();const l=await service.createListing('seller',input);await expect(service.unlist('buyer',l.id)).rejects.toMatchObject({status:403});await service.unlist('seller',l.id);await expect(service.buy('buyer',l.id)).rejects.toMatchObject({code:'inactive_listing'});expect((await service.listListings('buyer')).listings).toHaveLength(0);await service.remove(l.id);await service.remove(l.id);await expect(service.buy('buyer',l.id)).rejects.toMatchObject({code:'inactive_listing'});});

it('search matches title, description, and seller name; price filter and sorts work', async () => {
    const { service, db } = await fixture();
    await db.run("UPDATE users SET display_name='Budi Penjual' WHERE id='seller'");
    const a = await service.createListing('seller', { ...input, title: 'QA Master Gerbang', description: 'Keputusan rilis berbasis bukti', price_astac: 2500 });
    const b = await service.createListing('seller', { ...input, title: 'Spec Writer', description: 'Dokumen spesifikasi teknis', price_astac: 500 });
    expect((await service.listListings('buyer', { q: 'qa' })).listings.map((l) => l.id)).toEqual([a.id]);
    expect((await service.listListings('buyer', { q: 'spesifikasi' })).listings.map((l) => l.id)).toEqual([b.id]);
    expect((await service.listListings('buyer', { q: 'budi' })).total).toBe(2);
    expect((await service.listListings('buyer', { q: 'tidakada' })).total).toBe(0);
    expect((await service.listListings('buyer', { minPrice: 1000 })).listings.map((l) => l.id)).toEqual([a.id]);
    expect((await service.listListings('buyer', { maxPrice: 1000 })).listings.map((l) => l.id)).toEqual([b.id]);
    expect((await service.listListings('buyer', { sort: 'price_asc' })).listings.map((l) => l.id)).toEqual([b.id, a.id]);
    expect((await service.listListings('buyer', { sort: 'price_desc' })).listings.map((l) => l.id)).toEqual([a.id, b.id]);
    await service.buy('buyer', b.id);
    expect((await service.listListings('buyer', { sort: 'best_selling' })).listings[0].id).toBe(b.id);
    const owned = await service.listListings('buyer', { ownedOnly: true });
    expect(owned.listings.map((l) => l.id)).toEqual([b.id]);
    expect(owned.listings[0].owned).toBe(true);
});

it('reviews: only completed buyers, seller forbidden, update keeps one, aggregate correct', async () => {
    const { service, db } = await fixture();
    const l = await service.createListing('seller', input);
    await expect(service.upsertReview('buyer', l.id, { rating: 5, body: 'Bagus' })).rejects.toMatchObject({ status: 403, code: 'not_purchased' });
    await expect(service.upsertReview('seller', l.id, { rating: 5, body: 'Bagus' })).rejects.toMatchObject({ status: 403, code: 'own_listing' });
    await service.buy('buyer', l.id);
    await expect(service.upsertReview('buyer', l.id, { rating: 6, body: '' })).rejects.toMatchObject({ status: 400 });
    const r1 = await service.upsertReview('buyer', l.id, { rating: 4, body: 'Membantu sekali' });
    expect(r1).toMatchObject({ avg_rating: 4, review_count: 1 });
    const r2 = await service.upsertReview('buyer', l.id, { rating: 5, body: 'Diperbarui: luar biasa' });
    expect(r2).toMatchObject({ avg_rating: 5, review_count: 1 });
    expect((await db.get('SELECT COUNT(*) AS n FROM skill_reviews'))?.n).toBe(1);
    const detail = await service.getListing('buyer', l.id);
    expect(detail).toMatchObject({ avg_rating: 5, review_count: 1, my_review: { rating: 5, body: 'Diperbarui: luar biasa' } });
    const reviews = await service.listReviews(l.id);
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({ rating: 5, body: 'Diperbarui: luar biasa' });
    const found = await service.listListings('buyer', { sort: 'rating' });
    expect(found.listings[0]).toMatchObject({ id: l.id, avg_rating: 5, review_count: 1 });
    const mine = await service.my('buyer');
    expect(mine.purchases[0]).toMatchObject({ my_rating: 5, my_review_body: 'Diperbarui: luar biasa' });
});

it('operator review removal excludes from aggregate and listing; seller profile summarizes', async () => {
    const { service, db } = await fixture();
    const l = await service.createListing('seller', input);
    await service.buy('buyer', l.id);
    await service.upsertReview('buyer', l.id, { rating: 2, body: 'Kurang' });
    const profile = await service.sellerProfile('buyer', 'seller');
    expect(profile.seller).toMatchObject({ listing_count: 1, total_sales: 1, avg_rating: 2, review_count: 1 });
    expect(profile.listings.map((x) => x.id)).toEqual([l.id]);
    await expect(service.sellerProfile('buyer', 'tidak-ada')).rejects.toMatchObject({ status: 404 });
    const review = await db.get<{ id: string }>('SELECT id FROM skill_reviews');
    await service.removeReview(review!.id);
    expect(await service.listReviews(l.id)).toHaveLength(0);
    expect((await service.getListing('buyer', l.id))).toMatchObject({ avg_rating: null, review_count: 0, my_review: null });
    await expect(service.removeReview('tidak-ada')).rejects.toMatchObject({ status: 404 });
});
