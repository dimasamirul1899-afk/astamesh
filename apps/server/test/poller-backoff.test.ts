// Backoff poller retry (audit v22): topup, marketplace, media, merge
// wallet — attempts tercatat, jeda naik, batas percobaan terminal
// jujur, dan poller menghormati next_retry_at.
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { openDb } from '../src/db.js';
import { AstacService } from '../src/astac-link.js';
import { WalletService } from '../src/wallet.js';
import { MarketplaceService } from '../src/marketplace.js';
import { buildApp } from '../src/app.js';
import { startCommerceBotStub } from './fixtures/commerce-bot.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const f of cleanup.splice(0).reverse()) await f(); });

async function walletFixture() {
  const stub = await startCommerceBotStub();
  cleanup.push(stub.close);
  const db = await openDb(':memory:');
  cleanup.push(() => db.close());
  await db.run('INSERT INTO users(id,email,password_hash,display_name,created_at) VALUES (?,?,?,?,?)', ['cici', 'cici@test', '', 'Test', new Date().toISOString()]);
  const opts = { botBaseUrl: stub.baseUrl, secretFile: stub.secretFile, intervals: false };
  const service = new WalletService(db, new AstacService(db, opts), opts);
  cleanup.push(() => service.stop());
  return { db, service, ...stub };
}

function delayMs(nextRetryAt: string, from = Date.now()): number {
  return Date.parse(nextRetryAt) - from;
}

it('topup: attempts naik, jeda naik, poller menghormati next_retry_at', async () => {
  const { service, state, db } = await walletFixture();
  state.create502 = 3;
  await expect(service.createTopup('cici', { amount_rp: 5000, request_id: 'b1' })).rejects.toMatchObject({ code: 'invoice_failed' });
  let row = (await db.get('SELECT attempts, next_retry_at, status FROM topup_requests')) as { attempts: number; next_retry_at: string; status: string };
  expect(row.attempts).toBe(1);
  expect(row.status).toBe('pending');
  // attempts=0 → jeda [500, 1000] ms (toleransi eksekusi test).
  expect(delayMs(row.next_retry_at)).toBeGreaterThan(0);
  expect(delayMs(row.next_retry_at)).toBeLessThanOrEqual(1500);

  const callsBefore = state.calls.create;
  await service.retryOnce(); // belum waktunya → bot tidak dipanggil
  expect(state.calls.create).toBe(callsBefore);

  await db.run('UPDATE topup_requests SET next_retry_at=NULL');
  await service.retryOnce();
  row = (await db.get('SELECT attempts, next_retry_at, status FROM topup_requests')) as typeof row;
  expect(row.attempts).toBe(2);
  // attempts=1 → jeda [1000, 2000] ms.
  expect(delayMs(row.next_retry_at)).toBeGreaterThan(500);
  expect(delayMs(row.next_retry_at)).toBeLessThanOrEqual(2500);
});

it('topup: batas percobaan → failed; retry manual request sama tetap bisa', async () => {
  const { service, state, db } = await walletFixture();
  state.create502 = 1;
  await expect(service.createTopup('cici', { amount_rp: 5000, request_id: 'b2' })).rejects.toMatchObject({ code: 'invoice_failed' });
  await db.run('UPDATE topup_requests SET attempts=19, next_retry_at=NULL');
  state.create502 = 1;
  await service.retryOnce();
  const row = (await db.get('SELECT attempts, next_retry_at, status FROM topup_requests')) as { attempts: number; next_retry_at: string | null; status: string };
  expect(row.attempts).toBe(20);
  expect(row.status).toBe('failed');
  expect(row.next_retry_at).toBeNull();

  const out = await service.createTopup('cici', { amount_rp: 5000, request_id: 'b2' });
  expect(out.invoice.invoice_id).toBeTruthy();
});

it('merge wallet: gagal retryable mencatat attempts + backoff; sukses mereset', async () => {
  const { service, state, db } = await walletFixture();
  const inv = (await service.createTopup('cici', { amount_rp: 5000, request_id: 'b3' })).invoice;
  await service.settle({ mesh_user_id: 'cici', invoice_id: inv.invoice_id, amount_rp: 5000, astac_amount: 250000, request_id: 'cb-b3', credited_to: 'mesh' });
  await db.run("INSERT INTO astac_links(user_id,telegram_id,status,updated_at) VALUES (?,?,'active',?)", ['cici', 'tg-cici', new Date().toISOString()]);
  state.accounts.set('tg-cici', { balance: 0, active: true });
  state.merge502 = 10; // bot merge gagal retryable terus

  await service.merge('cici');
  let w = (await db.get('SELECT merge_status, merge_attempts, merge_next_retry_at FROM mesh_wallets WHERE user_id=?', ['cici'])) as { merge_status: string; merge_attempts: number; merge_next_retry_at: string | null };
  expect(w.merge_status).toBe('pending');
  // merge() + hook getWallet masing-masing satu percobaan langsung.
  expect(w.merge_attempts).toBeGreaterThanOrEqual(1);
  expect(w.merge_next_retry_at).toBeTruthy();
  expect(delayMs(w.merge_next_retry_at!)).toBeGreaterThan(0);

  const mergeCalls = state.calls.merge;
  await service.retryOnce(); // backoff belum lewat → poller tidak memanggil bot
  expect(state.calls.merge).toBe(mergeCalls);

  state.merge502 = 0;
  await db.run('UPDATE mesh_wallets SET merge_next_retry_at=NULL');
  await service.retryOnce();
  w = (await db.get('SELECT merge_status, merge_attempts, merge_next_retry_at FROM mesh_wallets WHERE user_id=?', ['cici'])) as typeof w;
  expect(w.merge_status).toBe('merged');
  expect(w.merge_attempts).toBe(0);
  expect(w.merge_next_retry_at).toBeNull();
  expect(state.accounts.get('tg-cici')!.balance).toBe(250000);
});

async function marketFixture() {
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

const listingInput = { title: 'Skill test', description: 'Description skill test', filename: 'SKILL.md', skill_md: '# Test', price_astac: 100 };

it('marketplace: sale retryable mencatat backoff; batas percobaan → refund', async () => {
  const { service, state, db } = await marketFixture();
  state.creditReject.set('seller', 'temporary_glitch'); // bukan business error → retryable
  const l = await service.createListing('seller', listingInput);
  const p = await service.buy('buyer', l.id);
  expect(p.status).toBe('pending');
  let row = (await db.get('SELECT stage, attempts, next_retry_at FROM skill_purchases')) as { stage: string; attempts: number; next_retry_at: string | null };
  expect(row.stage).toBe('sale');
  expect(row.attempts).toBe(1);
  expect(row.next_retry_at).toBeTruthy();
  expect(delayMs(row.next_retry_at!)).toBeGreaterThan(0);
  expect(delayMs(row.next_retry_at!)).toBeLessThanOrEqual(2500);

  await db.run('UPDATE skill_purchases SET attempts=19, next_retry_at=NULL');
  await service.retryOnce(); // percobaan ke-20 gagal → refund (selesai dalam proses yang sama)
  const done = (await db.get('SELECT stage, status FROM skill_purchases')) as { stage: string; status: string };
  expect(done.stage).toBe('done');
  expect(done.status).toBe('refunded');
  expect(state.accounts.get('seller')!.balance).toBe(1000);
  expect(state.accounts.get('buyer')!.balance).toBe(1000);
});

it('marketplace: refund tidak dibatasi percobaan (kewajiban uang)', async () => {
  const { service, state, db } = await marketFixture();
  state.creditReject.set('seller', 'not_active');
  state.creditReject.set('buyer', 'temporary_glitch');
  const l = await service.createListing('seller', listingInput);
  expect((await service.buy('buyer', l.id)).status).toBe('pending');
  await db.run('UPDATE skill_purchases SET attempts=25, next_retry_at=NULL');
  await service.retryOnce();
  const row = (await db.get('SELECT stage, status, next_retry_at FROM skill_purchases')) as { stage: string; status: string; next_retry_at: string | null };
  expect(row.stage).toBe('refund');
  expect(row.status).toBe('pending');
  expect(row.next_retry_at).toBeTruthy();
  expect(delayMs(row.next_retry_at!)).toBeLessThanOrEqual(65_000);
});

it('media: kegagalan poll sesaat dicoba lagi dengan backoff; batas → failed + poster', async () => {
  let failStatus = true;
  const mock: Server = createServer((req, res) => {
    const url = req.url ?? '';
    const json = (status: number, obj: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (url === '/v1/videos' && req.method === 'POST') return json(200, { id: 'v1', status: 'queued' });
    if (url === '/v1/videos/v1') return failStatus ? json(500, { error: 'provider down' }) : json(200, { id: 'v1', status: 'processing' });
    res.writeHead(404); res.end('{}');
  });
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', r));
  cleanup.push(async () => { await new Promise<void>((r) => mock.close(() => r())); });
  const mockBase = `http://127.0.0.1:${(mock.address() as { port: number }).port}`;
  const attDir = mkdtempSync(join(tmpdir(), 'astamesh-media-backoff-'));
  cleanup.push(async () => { rmSync(attDir, { recursive: true, force: true }); });
  const built = await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass', attachmentsDir: attDir });
  cleanup.push(() => built.close());
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  const api = async (method: string, path: string, token?: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
  };
  const reg = await api('POST', '/api/auth/register', undefined, { name: 'Pemilik', email: 'mediab@example.com', password: 'rahasia-media-1' });
  const token = reg.json.token as string;
  const room = await api('POST', '/api/rooms', token, { name: 'Ruang Media' });
  const roomId = room.json.room.id as string;
  await api('PUT', '/api/media/config', token, { provider: 'openai', baseUrl: `${mockBase}/v1`, videoModel: 'sora-mock' });
  await api('POST', '/api/media/config/key', token, { apiKey: 'sk-test' });
  const gen = await api('POST', `/api/rooms/${roomId}/media/generate`, token, { kind: 'video', prompt: 'ombak' });
  expect(gen.status).toBe(202);
  const jobId = gen.json.jobId as string;
  const jobRow = async () => (await built.db.get('SELECT status, attempts, next_retry_at FROM media_jobs WHERE id = ?', [jobId])) as { status: string; attempts: number; next_retry_at: string | null };

  await built.media.pollJobs(); // provider 500 → retry terjadwal, bukan failed
  let job = await jobRow();
  expect(job.status).toBe('pending');
  expect(job.attempts).toBe(1);
  expect(job.next_retry_at).toBeTruthy();
  expect(delayMs(job.next_retry_at!)).toBeGreaterThan(0);

  await built.media.pollJobs(); // belum waktunya → tidak diproses
  job = await jobRow();
  expect(job.attempts).toBe(1);

  await built.db.run('UPDATE media_jobs SET attempts = 4, next_retry_at = NULL WHERE id = ?', [jobId]);
  await built.media.pollJobs(); // percobaan ke-5 → failed terminal
  job = await jobRow();
  expect(job.status).toBe('failed');
  expect(job.attempts).toBe(5);
  expect(job.next_retry_at).toBeNull();
  const msgs = await api('GET', `/api/rooms/${roomId}/messages`, token);
  const texts = (msgs.json.messages as { parts: { type: string; text?: string }[] }[]).flatMap((m) => m.parts.map((p) => p.text ?? ''));
  expect(texts.some((t) => t.includes('Generate video gagal'))).toBe(true);
});
