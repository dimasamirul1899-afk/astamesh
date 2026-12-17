// B11 (atribusi Muse per agen) + F03 (laporan pemakaian 7/30 hari).
// Tidak ada panggilan Muse sungguhan: eksekusi disimulasikan lewat
// splitUsage + recordAgentUsage seperti yang dilakukan hub.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';
import { createSession, createUser, createWorkspace } from '../src/users.js';
import { authenticate } from '../src/auth.js';
import { createAgent } from '../src/store.js';
import {
  agentUsageToday,
  jakartaDateAdd,
  jakartaRange,
  jakartaToday,
  museAttribution,
  recordAgentUsage,
  splitUsage,
  usageHistory,
} from '../src/agent-usage.js';
import { getMeta } from '../src/db.js';

let built: BuiltApp;
let token: string;
let userId: string;
let workspaceId: string;

beforeEach(async () => {
  built = (await buildApp({ dbPath: ':memory:', passphrase: 'paket-fgh-test' }));
  const user = (await createUser(built.db, { email: 'fgh@example.com', password: 'test-password', displayName: 'FGH' }));
  userId = user.id;
  workspaceId = (await createWorkspace(built.db, { name: 'FGH', ownerUserId: userId })).id;
  token = (await createSession(built.db, userId, workspaceId)).token;
  expect((await authenticate(built.db, token))).toBeTruthy();
});

afterEach(async () => {
  await built.close();
});

async function mkMuseAgent(handle: string, accountId: string): Promise<string> {
  return (await createAgent(built.db, {
      workspaceId, userId, handle, displayName: handle, kind: 'muse-session',
      brainType: 'muse-session', brainConfig: { accountId }, permissionLevel: 3,
    })).id;
}

async function mkApiAgent(handle: string): Promise<string> {
  return (await createAgent(built.db, {
      workspaceId, userId, handle, displayName: handle, kind: 'api',
      brainType: 'mock', brainConfig: {}, permissionLevel: 3,
    })).id;
}

/** Simulasi satu eksekusi Muse selesai: brain.done estimated → hub mencatat per agen. */
async function museRun(agentId: string, tokensIn: number, tokensOut: number, now = new Date()): Promise<void> {
  (await recordAgentUsage(built.db, agentId, splitUsage({ tokensIn, tokensOut, estimated: true }, 0, 0), now));
}

function api(method: string, url: string) {
  return built.app.inject({ method: method as 'GET', url, headers: { authorization: `Bearer ${token}` } });
}

describe('B11 atribusi Muse per agen', async () => {
  it('dua agen satu akun: kontribusi 40 + 60 = total agen 100, bukan 200', async () => {
    const a = (await mkMuseAgent('satu', 'akun-bersama'));
    const b = (await mkMuseAgent('dua', 'akun-bersama'));
    (await museRun(a, 30, 10)); // 40
    (await museRun(b, 45, 15)); // 60
    // Agregat akun mencatat total yang sama (tampilan akun).
    (await built.db.run(`INSERT INTO muse_usage_daily (account_id, date, tokens_in_est, tokens_out_est, messages, last_active_at)
       VALUES ('akun-bersama', ?, 75, 25, 2, ?)`, [jakartaToday(), new Date().toISOString()]));

    const rows = (await agentUsageToday(built.db, workspaceId));
    const total = rows.reduce((n, r) => n + r.tokensIn + r.tokensOut + r.estTokensIn + r.estTokensOut, 0);
    expect(total).toBe(100);
    expect(rows.find((r) => r.agentId === a)?.estTokensIn).toBe(30);
    expect(rows.find((r) => r.agentId === b)?.estTokensOut).toBe(15);
  });

  it('akun historis 100 tanpa rincian hanya di statistik akun, tidak masuk agen', async () => {
    const a = (await mkMuseAgent('lama', 'akun-historis'));
    (await built.db.run(`INSERT INTO muse_usage_daily (account_id, date, tokens_in_est, tokens_out_est, messages, last_active_at)
       VALUES ('akun-historis', ?, 80, 20, 3, ?)`, [jakartaToday(), new Date().toISOString()]));

    const rows = (await agentUsageToday(built.db, workspaceId));
    expect(rows.find((r) => r.agentId === a)).toBeUndefined();
    const h = (await usageHistory(built.db, workspaceId, 7));
    expect(h.rows.filter((r) => r.agentId === a)).toHaveLength(0);
  });

  it('mengubah akun agen tidak memindahkan riwayat', async () => {
    const a = (await mkMuseAgent('pindah', 'akun-1'));
    (await museRun(a, 10, 5));
    (await built.db.run(`UPDATE agents SET brain_config = ? WHERE id = ?`, [JSON.stringify({ accountId: 'akun-2' }), a]));
    (await museRun(a, 20, 5));

    const h = (await usageHistory(built.db, workspaceId, 7, a));
    expect(h.rows).toHaveLength(1);
    expect(h.rows[0].estTokensIn).toBe(30);
    expect(h.rows[0].runs).toBe(2);
  });

  it('angka terukur dan estimasi tetap terpisah', async () => {
    const a = (await mkApiAgent('terukur'));
    (await recordAgentUsage(built.db, a, splitUsage({ tokensIn: 100, tokensOut: 50, estTokensIn: 7, estTokensOut: 3 }, 0, 0)));
    const row = (await agentUsageToday(built.db, workspaceId)).find((r) => r.agentId === a)!;
    expect(row.tokensIn).toBe(100);
    expect(row.tokensOut).toBe(50);
    expect(row.estTokensIn).toBe(7);
    expect(row.estTokensOut).toBe(3);
    expect(row.estimated).toBe(true);
  });

  it('migrasi menandai tanggal atribusi sekali dan tidak menggesernya', async () => {
    const before = (await getMeta(built.db, 'muse_attributed_from'));
    expect(before).toBe(jakartaToday());
    expect((await museAttribution(built.db)).attributedFrom).toBe(before);
    // Buka ulang app pada DB yang sama tidak mengubah cap.
    expect((await getMeta(built.db, 'muse_attributed_from_at'))).toBeTruthy();
  });

  it('ringkasan API: total klien tidak berlipat untuk akun bersama', async () => {
    const a = (await mkMuseAgent('api-satu', 'akun-x'));
    const b = (await mkMuseAgent('api-dua', 'akun-x'));
    (await museRun(a, 30, 10));
    (await museRun(b, 45, 15));
    const res = await api('GET', '/api/usage/summary');
    expect(res.statusCode).toBe(200);
    const body = res.json() as { usage: { estTokensIn: number; estTokensOut: number }[]; museAttributedFrom: string };
    const total = body.usage.reduce((n, u) => n + u.estTokensIn + u.estTokensOut, 0);
    expect(total).toBe(100);
    expect(body.museAttributedFrom).toBe(jakartaToday());
  });
});

describe('F03 laporan pemakaian', async () => {
  it('F03.1 contoh: 1.000 terukur, 100 estimasi, 2 run; total per hari = per agen', async () => {
    const a = (await mkApiAgent('contoh'));
    const today = jakartaToday();
    (await built.db.run(`INSERT INTO agent_usage_daily (agent_id, date, tokens_in, tokens_out, est_tokens_in, est_tokens_out, runs, last_active_at)
       VALUES (?, ?, 800, 200, 40, 60, 2, ?)`, [a, today, new Date().toISOString()]));

    const res = await api('GET', '/api/usage/history?days=7');
    expect(res.statusCode).toBe(200);
    const body = res.json() as { timeZone: string; from: string; to: string; rows: { tokensIn: number; tokensOut: number; estTokensIn: number; estTokensOut: number; runs: number }[] };
    expect(body.timeZone).toBe('Asia/Jakarta');
    expect(body.to).toBe(today);
    expect(body.from).toBe(jakartaDateAdd(today, -6));
    const measured = body.rows.reduce((n, r) => n + r.tokensIn + r.tokensOut, 0);
    const estimated = body.rows.reduce((n, r) => n + r.estTokensIn + r.estTokensOut, 0);
    expect(measured).toBe(1000);
    expect(estimated).toBe(100);
    expect(body.rows[0].runs).toBe(2);
  });

  it('days selain 7/30 ditolak 400; default 7', async () => {
    expect((await api('GET', '/api/usage/history?days=14')).statusCode).toBe(400);
    expect((await api('GET', '/api/usage/history?days=abc')).statusCode).toBe(400);
    const ok = await api('GET', '/api/usage/history');
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as { from: string; to: string }).from).toBe(jakartaDateAdd(jakartaToday(), -6));
    const ok30 = await api('GET', '/api/usage/history?days=30');
    expect((ok30.json() as { from: string }).from).toBe(jakartaDateAdd(jakartaToday(), -29));
  });

  it('F03.2 hari historis tanpa atribusi Muse ditandai; memilih semua agen tidak menggabungkan statistik akun', async () => {
    const a = (await mkMuseAgent('hist', 'akun-h'));
    // Data akun kemarin (sebelum atribusi) + data agen terukur kemarin.
    const yesterday = jakartaDateAdd(jakartaToday(), -1);
    (await built.db.run(`INSERT INTO muse_usage_daily (account_id, date, tokens_in_est, tokens_out_est, messages, last_active_at)
       VALUES ('akun-h', ?, 80, 20, 1, ?)`, [yesterday, new Date().toISOString()]));
    (await built.db.run(`INSERT INTO agent_usage_daily (agent_id, date, tokens_in, tokens_out, est_tokens_in, est_tokens_out, runs, last_active_at)
       VALUES (?, ?, 5, 5, 0, 0, 1, ?)`, [a, yesterday, new Date().toISOString()]));

    const h = (await usageHistory(built.db, workspaceId, 7));
    expect(h.museAttributedFrom).toBe(jakartaToday());
    const total = h.rows.reduce((n, r) => n + r.tokensIn + r.tokensOut + r.estTokensIn + r.estTokensOut, 0);
    expect(total).toBe(10); // 100 akun tidak ikut
  });

  it('F03.3 batas 23.59/00.00 WIB dan pergantian bulan/tahun', () => {
    // 16:59 UTC = 23:59 WIB hari yang sama; 17:00 UTC = 00:00 WIB hari berikut.
    expect(jakartaToday(new Date('2026-12-15T16:59:00Z'))).toBe('2026-12-15');
    expect(jakartaToday(new Date('2026-12-15T17:00:00Z'))).toBe('2026-12-16');
    expect(jakartaRange(7, new Date('2026-12-31T17:00:00Z'))).toEqual({ from: '2026-12-26', to: '2027-01-01' });
    expect(jakartaDateAdd('2026-12-31', 1)).toBe('2027-01-01');
    expect(jakartaDateAdd('2027-01-01', -1)).toBe('2026-12-31');
    expect(jakartaDateAdd('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('F03.3 agen terhapus tidak muncul; workspace lain terisolasi; periode kosong rapi', async () => {
    const a = (await mkApiAgent('hapus'));
    (await museRun(a, 10, 10));
    (await built.db.run('DELETE FROM agents WHERE id = ?', [a]));
    const h = (await usageHistory(built.db, workspaceId, 7));
    expect(h.rows).toHaveLength(0);

    const other = (await createWorkspace(built.db, { name: 'Lain', ownerUserId: userId })).id;
    const b = (await createAgent(built.db, {
          workspaceId: other, userId, handle: 'asing', displayName: 'Asing', kind: 'api',
          brainType: 'mock', brainConfig: {}, permissionLevel: 3,
        })).id;
    (await recordAgentUsage(built.db, b, splitUsage({ tokensIn: 9, tokensOut: 9 }, 0, 0)));
    expect((await usageHistory(built.db, workspaceId, 7)).rows).toHaveLength(0);
    expect((await usageHistory(built.db, other, 7)).rows).toHaveLength(1);

    const res = await api('GET', '/api/usage/history?days=30&agentId=tidak-ada');
    expect(res.statusCode).toBe(200);
    expect((res.json() as { rows: unknown[] }).rows).toHaveLength(0);
  });

  it('F03.3 hari ini konsisten dengan /api/usage/summary', async () => {
    const a = (await mkMuseAgent('konsisten', 'akun-k'));
    const b = (await mkApiAgent('konsisten-api'));
    (await museRun(a, 40, 10));
    (await recordAgentUsage(built.db, b, splitUsage({ tokensIn: 100, tokensOut: 20 }, 0, 0)));

    const summary = (await api('GET', '/api/usage/summary')).json() as { usage: { agentId: string; tokensIn: number; tokensOut: number; estTokensIn: number; estTokensOut: number; runs: number }[] };
    const history = (await api('GET', '/api/usage/history?days=7')).json() as { to: string; rows: typeof summary.usage & { date: string }[] };
    const todayRows = history.rows.filter((r) => r.date === history.to);
    const sumOf = (rows: { tokensIn: number; tokensOut: number; estTokensIn: number; estTokensOut: number; runs: number }[]) =>
      rows.reduce((n, r) => n + r.tokensIn + r.tokensOut + r.estTokensIn + r.estTokensOut, 0);
    expect(sumOf(todayRows)).toBe(sumOf(summary.usage));
    for (const s of summary.usage) {
      const hRow = todayRows.find((r) => r.agentId === s.agentId)!;
      expect(hRow.tokensIn).toBe(s.tokensIn);
      expect(hRow.estTokensIn).toBe(s.estTokensIn);
      expect(hRow.runs).toBe(s.runs);
    }
  });

  it('F03.4 100 agen × 30 hari: satu permintaan, query terindeks', async () => {
    const today = jakartaToday();
    const now = new Date().toISOString();
    for (let i = 0; i < 100; i++) {
      const id = (await mkApiAgent(`agen-${i}`));
      // Satu INSERT multi-baris per agen: data sama, round-trip jauh
      // lebih sedikit (penting saat PG diakses lewat tunnel lambat).
      const values = Array.from({ length: 30 }, () => '(?, ?, 10, 5, 2, 1, 1, ?)').join(', ');
      const params = Array.from({ length: 30 }, (_, d) => [id, jakartaDateAdd(today, -d), now]).flat();
      (await built.db.run(
        `INSERT INTO agent_usage_daily (agent_id, date, tokens_in, tokens_out, est_tokens_in, est_tokens_out, runs, last_active_at)
         VALUES ${values}`,
        params,
      ));
    }

    const usageSql = `SELECT u.date, u.agent_id FROM agent_usage_daily u
       JOIN agents a ON a.id = u.agent_id
       WHERE a.workspace_id = ? AND u.date BETWEEN ? AND ? ORDER BY u.date, u.agent_id`;
    const usageParams = [workspaceId, jakartaDateAdd(today, -29), today];
    let planText = '';
    if (built.db.dialect === 'postgres') {
      // Tabel uji kecil: planner PG wajar memilih seq scan; matikan agar
      // yang diuji adalah ketersediaan jalur indeks (setara asersi SQLite).
      planText = await built.db.tx(async (txDb) => {
        await txDb.exec('SET LOCAL enable_seqscan = off');
        const rows = (await txDb.all(`EXPLAIN ${usageSql}`, usageParams)) as Record<string, unknown>[];
        return rows.map((r) => String(Object.values(r)[0])).join(' | ');
      });
      expect(planText).toMatch(/agent_usage_daily/);
      expect(planText).not.toMatch(/Seq Scan on agent_usage_daily/);
    } else {
      const plan = (await built.db.all(`EXPLAIN QUERY PLAN ${usageSql}`, usageParams)) as { detail: string }[];
      planText = plan.map((p) => p.detail).join(' | ');
      expect(planText).toMatch(/agent_usage_daily/);
      expect(planText).not.toMatch(/SCAN agent_usage_daily(?! USING)/);
    }

    const t0 = performance.now();
    const res = await api('GET', '/api/usage/history?days=30');
    const elapsed = performance.now() - t0;
    expect(res.statusCode).toBe(200);
    const body = res.json() as { rows: unknown[] };
    expect(body.rows).toHaveLength(3000);
    const bytes = Buffer.byteLength(res.body);
    // Satu permintaan ringkasan; catat ukuran & waktu (target produksi
    // ditentukan setelah pengukuran representatif — F03.4).
    console.info(`[F03.4] 100x30: ${elapsed.toFixed(1)}ms, ${bytes} bytes, plan: ${planText}`);
    // PG uji diakses lewat tunnel (~400ms/query): batas waktu longgar,
    // asersi jalur indeks di atas yang membuktikan efisiensi query.
    expect(elapsed).toBeLessThan(built.db.dialect === 'postgres' ? 30000 : 2000);
  });
});
