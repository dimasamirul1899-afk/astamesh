#!/usr/bin/env node
// Migrasi data SQLite → PostgreSQL (v0.17 Skala tahap 2).
// Pemakaian: ASTAMESH_DB_URL=postgres://… node scripts/migrate-sqlite-to-pg.mjs <path-sqlite>
// - Skema PG dibuat oleh migrasi berversi engine (openDb PG); skrip ini
//   hanya menyalin data, per tabel dalam satu transaksi.
// - Urutan tabel mengikuti dependensi FK. context_fts dilewati (PG
//   memakai search_vector ter-generate).
// - Verifikasi: jumlah baris per tabel SQLite vs PG harus sama; laporan
//   dicetak dan skrip keluar non-zero bila ada selisih.
// - Idempoten sebagian: ON CONFLICT DO NOTHING pada PK agar skrip aman
//   dijalankan ulang setelah kegagalan di tengah jalan.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const pg = require('pg');

const sqlitePath = process.argv[2];
const dbUrl = process.env.ASTAMESH_DB_URL;
if (!sqlitePath || !dbUrl) {
  console.error('Pemakaian: ASTAMESH_DB_URL=postgres://… node scripts/migrate-sqlite-to-pg.mjs <path-sqlite>');
  process.exit(2);
}

// Urutan FK-safe (induk sebelum anak).
const TABLES = [
  'meta',
  'users',
  'email_tokens',
  'mail_outbox',
  'workspaces',
  'workspace_members',
  'sessions',
  'agents',
  'rooms',
  'room_members',
  'messages',
  'routing_decisions',
  'admissions',
  'tasks',
  'handoffs',
  'task_evidence',
  'task_verifications',
  'context_items',
  'knowledge',
  'usage_ledger',
  'quota_snapshots',
  'approvals',
  'api_tokens',
  'secrets',
  'muse_accounts',
  'muse_usage_daily',
  'agent_usage_daily',
  'proxy_profiles',
  'gemini_cli_accounts',
  'devices',
  'device_pairings',
  'device_exec_log',
  'astac_links',
  'astac_link_codes',
  'astac_debit_outbox',
];

const sqlite = new DatabaseSync(sqlitePath, { readOnly: true });
const schema = process.env.ASTAMESH_PG_SCHEMA ?? 'public';
const pool = new pg.Pool({
  connectionString: dbUrl,
  max: 2,
  options: `-c search_path=${schema}`,
});

function pgColumns(table) {
  return pool
    .query('SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1', [table])
    .then((r) => new Set(r.rows.map((x) => x.column_name)));
}

/** Terapkan migrasi skema PG (tanpa bootstrap tenancy engine). */
async function ensureSchema() {
  if (schema !== 'public') await pool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
  const { readdir, readFile } = await import('node:fs/promises');
  const dir = new URL('../migrations/pg/', import.meta.url);
  await pool.query('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const applied = new Set((await pool.query('SELECT version FROM schema_migrations')).rows.map((r) => r.version));
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(new URL(file, dir), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)', [file, new Date().toISOString()]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}

async function main() {
  await ensureSchema();
  const report = [];
  let failed = false;
  for (const table of TABLES) {
    const exists = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
      .get(table);
    if (!exists) {
      report.push({ table, sqlite: '-', pg: '-', note: 'tidak ada di SQLite, dilewati' });
      continue;
    }
    const targetCols = await pgColumns(table);
    if (targetCols.size === 0) {
      report.push({ table, sqlite: '?', pg: '-', note: 'tabel PG tidak ditemukan — jalankan engine PG sekali untuk migrasi skema' });
      failed = true;
      continue;
    }
    const srcCols = sqlite.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    const cols = srcCols.filter((c) => targetCols.has(c));
    const rows = sqlite.prepare(`SELECT ${cols.join(', ')} FROM ${table}`).all();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const placeholders = cols.map((_, i) => `$${i + 1}`).join(', ');
      const sql = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`;
      for (const row of rows) {
        await client.query(sql, cols.map((c) => (row[c] === undefined ? null : row[c])));
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    const pgCount = Number((await pool.query(`SELECT COUNT(*) AS c FROM ${table}`)).rows[0].c);
    const ok = pgCount === rows.length;
    if (!ok) failed = true;
    report.push({ table, sqlite: rows.length, pg: pgCount, note: ok ? 'cocok' : 'SELISIH' });
  }
  for (const r of report) {
    console.log(`${r.table.padEnd(22)} sqlite=${String(r.sqlite).padStart(7)} pg=${String(r.pg).padStart(7)} ${r.note}`);
  }
  await pool.end();
  sqlite.close();
  if (failed) {
    console.error('Migrasi selesai dengan selisih — periksa laporan di atas.');
    process.exit(1);
  }
  console.log('Migrasi data selesai: seluruh tabel cocok.');
}

main().catch((err) => {
  console.error('Migrasi gagal:', err instanceof Error ? err.message : err);
  process.exit(1);
});
