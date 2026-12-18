import { afterEach, describe, expect, it } from 'vitest';
import { openDb, type Db } from '../src/db.js';
import { CommerceBot, safeAmount } from '../src/commerce-bot.js';
import { migrateCommerce } from '../src/commerce-schema.js';
import { startCommerceBotStub } from './fixtures/commerce-bot.js';

const isPg = !!process.env.ASTAMESH_DB_URL;
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
async function database() {
  const db = await openDb(':memory:'); cleanup.push(() => db.close());
  await db.run("INSERT INTO users (id,email,password_hash,display_name,created_at) VALUES ('seller','seller@test','','Seller','now'),('buyer','buyer@test','','Buyer','now')");
  return db;
}
async function listing(db: Db) {
  await db.run("INSERT INTO skill_listings (id,seller_user_id,title,description,skill_md,skill_sha256,price_astac) VALUES ('skill','seller','Skill','Description','# Skill','hash',100)");
}
async function fixture() {
  const stub = await startCommerceBotStub(); cleanup.push(stub.close);
  const bot = new CommerceBot({ botBaseUrl: stub.baseUrl, secretFile: stub.secretFile });
  stub.state.accounts.set('buyer', { balance: 1000, active: true });
  return { ...stub, bot };
}
describe('commerce schema', () => {
  it('accepts all contracted ledger reasons without exposing an adjustment API', async () => {
    const db = await database();
    for (const reason of ['topup_settled', 'merge_out', 'marketplace_buy', 'marketplace_sale', 'adjust']) {
      await db.run('INSERT INTO mesh_wallet_ledger(id,user_id,delta_astac,reason,ref) VALUES (?,\'buyer\',100,?,?)', [reason, reason, reason]);
    }
    expect(await db.all('SELECT reason FROM mesh_wallet_ledger')).toHaveLength(5);
  });
  it('boots all six tables idempotently with defaults and leases', async () => {
    const db = await database(); await migrateCommerce(db);
    for (const table of ['skill_listings','skill_purchases','mesh_wallets','mesh_wallet_ledger','topup_invoices','topup_requests']) {
      const row = isPg
        ? await db.get("SELECT table_name AS name FROM information_schema.tables WHERE table_schema=current_schema() AND table_name=?", [table])
        : await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name=?", [table]);
      expect(row).toBeTruthy();
    }
    await listing(db);
    await db.run("INSERT INTO mesh_wallets(user_id) VALUES ('buyer')");
    expect(await db.get('SELECT balance_astac,frozen,merge_status,lease_token FROM mesh_wallets')).toMatchObject({ balance_astac: 0, frozen: 0, merge_status: 'none', lease_token: null });
  });
  it('rejects concurrent pending and completed ownership, permits explicit retry after failure', async () => {
    const db = await database(); await listing(db);
    const insert = (id: string, status: string) => db.run('INSERT INTO skill_purchases(id,listing_id,buyer_user_id,price_astac,txid,status) VALUES (?,\'skill\',\'buyer\',100,?,?)', [id,id,status]);
    await insert('first','pending'); await expect(insert('second','pending')).rejects.toThrow();
    await db.run("UPDATE skill_purchases SET status='completed'");
    await expect(insert('second','completed')).rejects.toThrow();
    await db.run("UPDATE skill_purchases SET status='failed'"); await insert('retry','pending');
  });
  it('enforces integers, enums, foreign keys, unique transaction references', async () => {
    const db = await database(); await listing(db);
    for (const amount of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(db.run('UPDATE skill_listings SET price_astac=?', [amount])).rejects.toThrow();
    }
    await expect(db.run("UPDATE skill_listings SET status='unknown'")).rejects.toThrow();
    await expect(db.run("INSERT INTO mesh_wallets(user_id) VALUES ('missing')")).rejects.toThrow();
    await db.run("INSERT INTO mesh_wallet_ledger(id,user_id,delta_astac,reason,ref) VALUES ('a','buyer',100,'topup_settled','same')");
    await expect(db.run("INSERT INTO mesh_wallet_ledger(id,user_id,delta_astac,reason,ref) VALUES ('b','buyer',100,'topup_settled','same')")).rejects.toThrow();
    await db.run("INSERT INTO topup_requests(request_id,user_id,client_request_id,amount_rp) VALUES ('a','buyer','client',5000)");
    await expect(db.run("INSERT INTO topup_requests(request_id,user_id,client_request_id,amount_rp) VALUES ('b','buyer','client',5000)")).rejects.toThrow();
  });
  it('guards every journal enum and amount and preserves financial foreign keys', async () => {
    const db=await database(); await listing(db);
    await db.run("INSERT INTO skill_purchases(id,listing_id,buyer_user_id,price_astac,txid) VALUES ('p','skill','buyer',100,'tx')");
    await db.run("INSERT INTO mesh_wallets(user_id) VALUES ('buyer')");
    await db.run("INSERT INTO mesh_wallet_ledger(id,user_id,delta_astac,reason,ref) VALUES ('l','buyer',-100,'merge_out','ref')");
    await db.run("INSERT INTO topup_invoices(invoice_id,user_id,amount_rp,astac_amount) VALUES ('i','buyer',5000,250000)");
    await db.run("INSERT INTO topup_requests(request_id,user_id,client_request_id,amount_rp) VALUES ('r','buyer','c',5000)");
    for(const [table,column] of [['skill_purchases','status'],['skill_purchases','stage'],['mesh_wallets','merge_status'],['mesh_wallet_ledger','reason'],['topup_invoices','status'],['topup_invoices','credited_to'],['topup_requests','status']]) {
      await expect(db.run(`UPDATE ${table} SET ${column}='invalid'`)).rejects.toThrow();
    }
    for(const [table,column] of [['skill_purchases','price_astac'],['mesh_wallets','balance_astac'],['mesh_wallets','merge_amount_astac'],['mesh_wallet_ledger','delta_astac'],['topup_invoices','amount_rp'],['topup_invoices','astac_amount'],['topup_requests','amount_rp']]) {
      // PostgreSQL meng-cast 1.5 ke bigint (membulatkan) sebelum CHECK berjalan,
      // jadi penolakan pecahan di level DB hanya berlaku di SQLite; di PG integer
      // ditegakkan lapisan aplikasi (zod .int() + safeAmount). Batas aman-integer
      // tetap ditolak CHECK di kedua mesin.
      if (!isPg) await expect(db.run(`UPDATE ${table} SET ${column}=1.5`)).rejects.toThrow();
      await expect(db.run(`UPDATE ${table} SET ${column}=?`,[Number.MAX_SAFE_INTEGER+1])).rejects.toThrow();
    }
    await expect(db.run("UPDATE mesh_wallets SET frozen=2")).rejects.toThrow();
    await expect(db.run("UPDATE topup_invoices SET astac_amount=250001")).rejects.toThrow();
    await expect(db.run("INSERT INTO skill_purchases(id,listing_id,buyer_user_id,price_astac,txid,status) VALUES ('p2','skill','buyer',100,'tx','failed')")).rejects.toThrow();
    await expect(db.run("DELETE FROM users WHERE id='buyer'")).rejects.toThrow();
    await expect(db.run("DELETE FROM skill_listings WHERE id='skill'")).rejects.toThrow();
    const claim=()=>db.run("UPDATE skill_purchases SET lease_token='owner',lease_until='later' WHERE id='p' AND lease_token IS NULL");
    expect((await claim()).changes).toBe(1); expect((await claim()).changes).toBe(0);
    const indexes = isPg
      ? await db.all<{name:string}>("SELECT indexname AS name FROM pg_indexes WHERE schemaname=current_schema()")
      : await db.all<{name:string}>("SELECT name FROM sqlite_master WHERE type='index'");
    expect(indexes.map(i=>i.name)).toEqual(expect.arrayContaining(['idx_skill_purchases_completed','idx_skill_purchases_live','idx_skill_purchases_retry','idx_topup_requests_retry']));
  });
});
describe('commerce bot contract', () => {
  it('debits 100 once and replays the original balance', async () => {
    const {bot,state} = await fixture();
    const input = { tg:'buyer',request_id:'buy',amount_astac:100 };
    const first = await bot.debitAstac(input);
    await bot.debitAstac({...input,request_id:'other'});
    expect(await bot.debitAstac(input)).toEqual({...first,replayed:true});
    expect(first).toMatchObject({ok:true,balance_after:900});
    expect(state.accounts.get('buyer')?.balance).toBe(800);
    expect(state.effects.debit).toBe(2);
  });
  it('insufficient and inactive are definitive without mutation', async () => {
    const {bot,state} = await fixture();
    await expect(bot.debitAstac({tg:'buyer',request_id:'large',amount_astac:2000})).rejects.toMatchObject({code:'insufficient',retryable:false});
    state.accounts.get('buyer')!.active=false;
    await expect(bot.debitAstac({tg:'buyer',request_id:'inactive',amount_astac:100})).rejects.toMatchObject({code:'not_active',retryable:false});
    expect(state.effects.debit).toBe(0);
  });
  it('retries create 502 with the same ID without a second invoice', async () => {
    const {bot,state} = await fixture(); state.create502=1;
    const input={mesh_user_id:'buyer',amount_rp:5000,request_id:'topup'};
    await expect(bot.createTopup(input)).rejects.toMatchObject({retryable:true,status:502});
    const invoice=await bot.createTopup(input);
    expect(await bot.createTopup(input)).toEqual(invoice);
    expect(state.effects.create).toBe(1);
  });
  it('replays merge and reports already merged for another ID', async () => {
    const {bot,state}=await fixture();
    const input={tg:'buyer',mesh_user_id:'mesh',request_id:'merge',amount_astac:100};
    expect(await bot.merge(input)).toEqual({ok:true});
    expect(await bot.merge(input)).toEqual({ok:true});
    expect(await bot.merge({...input,request_id:'second'})).toMatchObject({ok:false,error:'already_merged',merged_astac:100});
    expect(state.effects.merge).toBe(1);
  });
  it('retries a lost credit response without duplicating its effect', async () => {
    const {bot,state}=await fixture(); state.failAfterEffect.add('credit');
    const input={tg:'buyer',request_id:'sale',amount_astac:100,reason:'marketplace_sale' as const};
    await expect(bot.credit(input)).rejects.toMatchObject({retryable:true});
    expect(await bot.credit(input)).toMatchObject({ok:true,balance_after:1100});
    expect(state.effects.credit).toBe(1);
  });
  it('retains deterministic credit rejection and rejects changed replay payload', async () => {
    const {bot,state}=await fixture(); state.creditReject.set('buyer','not_active');
    const input={tg:'buyer',request_id:'sale',amount_astac:100,reason:'marketplace_sale' as const};
    await expect(bot.credit(input)).rejects.toMatchObject({code:'not_active',retryable:false});
    expect(state.effects.credit).toBe(0); state.creditReject.clear();
    await bot.credit(input);
    await expect(bot.credit({...input,amount_astac:200})).rejects.toMatchObject({code:'bad_request',retryable:false});
    expect(state.accounts.get('buyer')?.balance).toBe(1100);
  });
  it('exposes pending and settled invoice evidence and missing invoice', async () => {
    const {bot,state}=await fixture();
    const invoice=await bot.createTopup({mesh_user_id:'buyer',amount_rp:5000,request_id:'invoice'});
    expect(await bot.topupStatus(invoice.invoice_id)).toMatchObject({status:'pending',credited_to:null,settled_at:null});
    state.settle(invoice.invoice_id,'mesh');
    expect(await bot.topupStatus(invoice.invoice_id)).toMatchObject({status:'settled',credited_to:'mesh',astac_amount:250000});
    await expect(bot.topupStatus('missing')).rejects.toMatchObject({code:'not_found',status:404,retryable:false});
  });
  it('requires secret header and JSON content type', async () => {
    const {baseUrl}=await fixture();
    const res=await fetch(`${baseUrl}/internal/astac/debit-astac`,{method:'POST',body:'{}'});
    expect(res.status).toBe(403); expect(await res.json()).toEqual({ok:false,error:'forbidden'});
  });
  it.each([
    {amount_rp:5000,astac_amount:250001},
    {amount_rp:5001,astac_amount:250050},
    {amount_rp:5000,astac_amount:250000,qr_image_url:'javascript:alert(1)'},
    {amount_rp:5000,astac_amount:250000,expires_at:'bad-date'},
  ])('rejects invalid create response %j', async (override) => {
    const {secretFile}=await fixture();
    const body={ok:true,invoice_id:'i',status:'pending',qr_string:'qr',qr_image_url:'https://example.test/qr',expires_at:new Date().toISOString(),...override};
    const bot=new CommerceBot({secretFile,fetchImpl:async()=>Response.json(body)});
    await expect(bot.createTopup({mesh_user_id:'buyer',amount_rp:5000,request_id:'r'})).rejects.toMatchObject({retryable:true,code:'invalid_response'});
  });
  it('rejects settled status without complete settlement evidence', async () => {
    const {secretFile}=await fixture();
    const bot=new CommerceBot({secretFile,fetchImpl:async()=>Response.json({ok:true,invoice_id:'i',status:'settled',amount_rp:5000,astac_amount:250000,credited_to:null,settled_at:null})});
    await expect(bot.topupStatus('i')).rejects.toMatchObject({retryable:true});
  });
  it.each(['create', 'status'])('rejects array invoice status from %s without coercion', async (operation) => {
    const {secretFile}=await fixture();
    const body={ok:true,invoice_id:'i',status:['settled'],amount_rp:5000,astac_amount:250000,
      credited_to:null,settled_at:null,qr_string:'qr',qr_image_url:'https://example.test/qr',expires_at:new Date().toISOString()};
    const bot=new CommerceBot({secretFile,fetchImpl:async()=>Response.json(body)});
    const result=operation==='create'
      ?bot.createTopup({mesh_user_id:'buyer',amount_rp:5000,request_id:'r'})
      :bot.topupStatus('i');
    await expect(result).rejects.toMatchObject({retryable:true,code:'invalid_response'});
  });
  it.each([['bad JSON',200,'not json'],['5xx business-looking body',503,'{"ok":false,"error":"not_active"}'],['invalid success amount',200,'{"ok":true,"balance_after":-1,"debited_astac":100}'],['unknown error',400,'{"ok":false,"error":"secret text"}']])('%s is ambiguous', async (_,status,body) => {
    const {secretFile}=await fixture();
    const bot=new CommerceBot({secretFile,fetchImpl:async()=>new Response(body,{status:status as number})});
    await expect(bot.debitAstac({tg:'buyer',request_id:'x',amount_astac:100})).rejects.toMatchObject({retryable:true});
  });
  it('rejects unsafe inputs', () => {
    for(const value of [1.1,-1,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'100']) expect(()=>safeAmount(value,0)).toThrow();
    expect(safeAmount(0,0)).toBe(0);
  });
});
