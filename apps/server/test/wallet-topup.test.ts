import { afterEach, expect, it } from 'vitest';
import { openDb } from '../src/db.js';
import { AstacService } from '../src/astac-link.js';
import { WalletService } from '../src/wallet.js';
import { buildApp } from '../src/app.js';
import { startCommerceBotStub } from './fixtures/commerce-bot.js';
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const f of cleanup.splice(0).reverse()) await f(); });
async function fixture() {
  const stub = await startCommerceBotStub();
  cleanup.push(stub.close);
  const db = await openDb(':memory:');
  cleanup.push(() => db.close());
  for (const id of ['cici', 'dedi']) {
    await db.run('INSERT INTO users(id,email,password_hash,display_name,created_at) VALUES (?,?,?,?,?)', [id, id + '@test', '', 'Test', new Date().toISOString()]);
  }
  const opts = { botBaseUrl: stub.baseUrl, secretFile: stub.secretFile, intervals: false };
  const service = new WalletService(db, new AstacService(db, opts), opts);
  cleanup.push(() => service.stop());
  return { db, service, ...stub };
}
async function linkActive(db: any, userId: string, tg: string, state: any, balance = 0) {
  await db.run("INSERT INTO astac_links(user_id,telegram_id,status,updated_at) VALUES (?,?,'active',?)", [userId, tg, new Date().toISOString()]);
  state.accounts.set(tg, { balance, active: true });
}
it('rejects topup below Rp5.000', async () => {
  const { service } = await fixture();
  await expect(service.createTopup('cici', { amount_rp: 2000 })).rejects.toMatchObject({ code: 'invalid_amount' });
});
it('create topup idempotent per client request; conflict rejected', async () => {
  const { service, state } = await fixture();
  const a = await service.createTopup('cici', { amount_rp: 5000, request_id: 'r1' });
  const b = await service.createTopup('cici', { amount_rp: 5000, request_id: 'r1' });
  expect(a.invoice.invoice_id).toBe(b.invoice.invoice_id);
  expect(state.effects.create).toBe(1);
  await expect(service.createTopup('cici', { amount_rp: 10000, request_id: 'r1' })).rejects.toMatchObject({ code: 'request_conflict' });
});
it('502 retries with same bot request id and succeeds once', async () => {
  const { service, state, db } = await fixture();
  state.create502 = 1;
  await expect(service.createTopup('cici', { amount_rp: 5000, request_id: 'r2' })).rejects.toMatchObject({ code: 'invoice_failed' });
  await db.run('UPDATE topup_requests SET next_retry_at=NULL');
  await service.retryOnce();
  expect(state.effects.create).toBe(1);
  expect((await service.listTopups('cici')).invoices).toHaveLength(1);
});
it('settled callback credits mesh wallet exactly once; replay safe', async () => {
  const { service, state } = await fixture();
  const inv = (await service.createTopup('cici', { amount_rp: 5000, request_id: 'r3' })).invoice;
  const payload = { mesh_user_id: 'cici', invoice_id: inv.invoice_id, amount_rp: 5000, astac_amount: 250000, request_id: 'cb1', credited_to: 'mesh' as const };
  await service.settle(payload);
  await service.settle(payload);
  expect((await service.getWallet('cici')).wallet.balance_astac).toBe(250000);
  expect(state.effects.merge).toBe(0);
});
it('settled credited_to bot does not credit wallet; conflict rejected', async () => {
  const { service } = await fixture();
  const inv = (await service.createTopup('cici', { amount_rp: 5000, request_id: 'r4' })).invoice;
  await service.settle({ mesh_user_id: 'cici', invoice_id: inv.invoice_id, amount_rp: 5000, astac_amount: 250000, request_id: 'cb2', credited_to: 'bot' });
  expect((await service.getWallet('cici')).wallet.balance_astac).toBe(0);
  await expect(service.settle({ mesh_user_id: 'cici', invoice_id: inv.invoice_id, amount_rp: 5000, astac_amount: 250000, request_id: 'cb3', credited_to: 'mesh' })).rejects.toMatchObject({ code: 'invoice_conflict' });
});
it('callback before create response records invoice; later create completes QR', async () => {
  const { service, state } = await fixture();
  await service.settle({ mesh_user_id: 'cici', invoice_id: 'inv-early', amount_rp: 5000, astac_amount: 250000, request_id: 'cb4', credited_to: 'mesh' });
  expect((await service.getWallet('cici')).wallet.balance_astac).toBe(250000);
  const st = await service.getTopupStatus('cici', 'inv-early');
  expect(st.invoice.status).toBe('settled');
  expect(state.calls.status).toBe(0);
});
it('expired invoice never credits', async () => {
  const { service, state } = await fixture();
  const inv = (await service.createTopup('cici', { amount_rp: 5000, request_id: 'r5' })).invoice;
  state.invoices.get(inv.invoice_id)!.status = 'expired';
  const st = await service.getTopupStatus('cici', inv.invoice_id);
  expect(st.invoice.status).toBe('expired');
  expect((await service.getWallet('cici')).wallet.balance_astac).toBe(0);
});
it('polling settled credits through same settlement path', async () => {
  const { service, state } = await fixture();
  const inv = (await service.createTopup('cici', { amount_rp: 10000, request_id: 'r6' })).invoice;
  state.settle(inv.invoice_id, 'mesh');
  const st = await service.getTopupStatus('cici', inv.invoice_id);
  expect(st.invoice.status).toBe('settled');
  expect((await service.getWallet('cici')).wallet.balance_astac).toBe(500000);
});
it('merge freezes, credits bot once, empties wallet; already_merged no double credit', async () => {
  const { service, state, db } = await fixture();
  const inv = (await service.createTopup('cici', { amount_rp: 5000, request_id: 'r7' })).invoice;
  await service.settle({ mesh_user_id: 'cici', invoice_id: inv.invoice_id, amount_rp: 5000, astac_amount: 250000, request_id: 'cb5', credited_to: 'mesh' });
  await linkActive(db, 'cici', 'tg-cici', state, 100);
  const out = await service.merge('cici');
  expect(out.wallet.merge_status).toBe('merged');
  expect(out.wallet.balance_astac).toBe(0);
  expect(state.accounts.get('tg-cici')!.balance).toBe(250100);
  await service.merge('cici');
  expect(state.effects.merge).toBe(1);
  expect(state.accounts.get('tg-cici')!.balance).toBe(250100);
});
it('merge deferred while invoice pending; zero wallet merges once', async () => {
  const { service, state, db } = await fixture();
  await service.createTopup('cici', { amount_rp: 5000, request_id: 'r8' });
  await linkActive(db, 'cici', 'tg-cici', state, 0);
  let out = await service.merge('cici');
  expect(out.wallet.merge_status).toBe('none');
  expect(out.wallet.merge_error_code).toBe('pending_topup');
  const inv = (await service.listTopups('cici')).invoices[0];
  state.invoices.get(inv.invoice_id)!.status = 'expired';
  await service.getTopupStatus('cici', inv.invoice_id);
  out = await service.merge('cici');
  expect(out.wallet.merge_status).toBe('merged');
  expect(state.effects.merge).toBe(1);
});
it('settlement after merge keeps leftover flagged for reconciliation', async () => {
  const { service, state, db } = await fixture();
  const inv = (await service.createTopup('cici', { amount_rp: 5000, request_id: 'r9' })).invoice;
  await service.settle({ mesh_user_id: 'cici', invoice_id: inv.invoice_id, amount_rp: 5000, astac_amount: 250000, request_id: 'cb6', credited_to: 'mesh' });
  await linkActive(db, 'cici', 'tg-cici', state, 0);
  await service.merge('cici');
  // Callback terlambat untuk invoice lain yang belum diketahui lokal (credited_to mesh).
  await service.settle({ mesh_user_id: 'cici', invoice_id: 'inv-late', amount_rp: 5000, astac_amount: 250000, request_id: 'cb7', credited_to: 'mesh' });
  const out = await service.getWallet('cici');
  expect(out.wallet.balance_astac).toBe(250000);
  expect(out.wallet.needs_reconciliation).toBe(true);
  expect(state.effects.merge).toBe(1);
});
it('buildApp wallet routes require session; settled callback guard 403', async () => {
  const stub = await startCommerceBotStub(); cleanup.push(stub.close);
  const built = await buildApp({ dbPath: ':memory:', passphrase: 'test-pass', astac: { intervals: false, botBaseUrl: stub.baseUrl, secretFile: stub.secretFile } });
  cleanup.push(() => built.close());
  expect((await built.app.inject({ method: 'GET', url: '/api/wallet' })).statusCode).toBe(401);
  const denied = await built.app.inject({ method: 'POST', url: '/api/internal/topup/settled', headers: { 'content-type': 'application/json' }, payload: '{}' });
  expect(denied.statusCode).toBe(403);
  expect(denied.json()).toEqual({ ok: false, error: 'forbidden' });
  const reg = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { name: 'Cici', email: 'cici@test.com', password: 'test-password-123' } });
  const token = reg.json().token;
  const created = await built.app.inject({ method: 'POST', url: '/api/topup/create', headers: { authorization: 'Bearer ' + token }, payload: { amount_rp: 5000, request_id: 'http1' } });
  expect(created.statusCode).toBe(200);
  expect(created.json().invoice.astac_amount).toBe(250000);
  const low = await built.app.inject({ method: 'POST', url: '/api/topup/create', headers: { authorization: 'Bearer ' + token }, payload: { amount_rp: 2000 } });
  expect(low.statusCode).toBe(400);
});

it('poller latar: invoice pending berumur → settled terkredit sekali; replay tidak dobel', async () => {
  const { service, state, db } = await fixture();
  const inv = (await service.createTopup('cici', { amount_rp: 5000, request_id: 'p1' })).invoice;
  // Invoice masih segar (<2 menit): poller belum memeriksanya.
  expect(await service.pollTopupInvoicesOnce()).toBe(0);
  expect(state.calls.status).toBe(0);
  // Tuakan invoice; bot menyatakan settled (callback hilang).
  await db.run('UPDATE topup_invoices SET created_at=? WHERE invoice_id=?', [new Date(Date.now() - 5 * 60_000).toISOString(), inv.invoice_id]);
  state.settle(inv.invoice_id, 'mesh');
  expect(await service.pollTopupInvoicesOnce()).toBe(1);
  expect((await service.getWallet('cici')).wallet.balance_astac).toBe(250000);
  expect((await service.listTopups('cici')).invoices[0].status).toBe('settled');
  // Putaran berikutnya: tidak ada yang pending, saldo tidak dobel.
  expect(await service.pollTopupInvoicesOnce()).toBe(0);
  expect((await service.getWallet('cici')).wallet.balance_astac).toBe(250000);
});

it('poller latar: bot expired → expired lokal; pending >24 jam → expired; settle terlambat tetap terkredit', async () => {
  const { service, state, db } = await fixture();
  const a = (await service.createTopup('cici', { amount_rp: 5000, request_id: 'p2' })).invoice;
  const b = (await service.createTopup('dedi', { amount_rp: 5000, request_id: 'p3' })).invoice;
  const old = new Date(Date.now() - 25 * 60 * 60_000).toISOString();
  await db.run('UPDATE topup_invoices SET created_at=?', [old]);
  state.invoices.get(a.invoice_id)!.status = 'expired';
  // b tetap pending di bot tetapi sudah >24 jam.
  expect(await service.pollTopupInvoicesOnce()).toBe(2);
  expect((await service.listTopups('cici')).invoices[0].status).toBe('expired');
  expect((await service.listTopups('dedi')).invoices[0].status).toBe('expired');
  expect((await service.getWallet('dedi')).wallet.balance_astac).toBe(0);
  // Callback settled terlambat untuk b tetap terkredit sekali.
  await service.settle({ mesh_user_id: 'dedi', invoice_id: b.invoice_id, amount_rp: 5000, astac_amount: 250000, request_id: 'cb-late', credited_to: 'mesh' });
  expect((await service.getWallet('dedi')).wallet.balance_astac).toBe(250000);
});

it('poller latar: bot gagal → backoff tercatat, invoice tetap pending', async () => {
  const { service, state, db } = await fixture();
  const inv = (await service.createTopup('cici', { amount_rp: 5000, request_id: 'p4' })).invoice;
  await db.run('UPDATE topup_invoices SET created_at=? WHERE invoice_id=?', [new Date(Date.now() - 5 * 60_000).toISOString(), inv.invoice_id]);
  state.invoices.delete(inv.invoice_id); // bot membalas 404
  expect(await service.pollTopupInvoicesOnce()).toBe(1);
  const row = await db.get<{ status: string; poll_attempts: number; next_poll_at: string | null }>(
    'SELECT status, poll_attempts, next_poll_at FROM topup_invoices WHERE invoice_id=?',
    [inv.invoice_id],
  );
  expect(row?.status).toBe('pending');
  expect(row?.poll_attempts).toBe(1);
  expect(row?.next_poll_at).toBeTruthy();
  expect(Date.parse(row!.next_poll_at!)).toBeGreaterThan(Date.now());
  // Belum jatuh tempo: putaran berikutnya tidak memeriksa lagi.
  expect(await service.pollTopupInvoicesOnce()).toBe(0);
  expect(state.calls.status).toBe(1);
});
