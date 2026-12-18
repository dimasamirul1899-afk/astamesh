#!/usr/bin/env node
// Backfill v0.19.0: aktifkan kapabilitas web/files/code + level izin 3
// untuk agent ASTA Free yang sudah ter-provision. Aman dijalankan ulang.
// Pemakaian:
//   ASTAMESH_DB_URL=postgres://… node scripts/backfill-astac-free-tools.mjs
//   node scripts/backfill-astac-free-tools.mjs <path-sqlite>
import { openDb } from '../dist/db.js';
import { ensureAstacFreeToolCapabilities } from '../dist/astac-link.js';

const dbUrl = process.env.ASTAMESH_DB_URL;
const sqlitePath = process.argv[2];
if (!dbUrl && !sqlitePath) {
  console.error('Pemakaian: ASTAMESH_DB_URL=postgres://… node scripts/backfill-astac-free-tools.mjs  |  node scripts/backfill-astac-free-tools.mjs <path-sqlite>');
  process.exit(2);
}

const db = await openDb(sqlitePath ?? ':memory:', dbUrl ? { dbUrl } : {});
try {
  const rows = await db.all("SELECT id FROM agents WHERE source = 'astac-free' ORDER BY created_at");
  let changed = 0;
  for (const row of rows) {
    const agent = await db.get('SELECT * FROM agents WHERE id = ?', [row.id]);
    if (!agent) continue;
    // getAgent lewat store agar card ter-parse sama seperti runtime.
    const { getAgent } = await import('../dist/store.js');
    const parsed = await getAgent(db, String(row.id));
    if (!parsed) continue;
    const before = JSON.stringify({ level: parsed.permissionLevel, caps: parsed.card.capabilities, desc: parsed.card.description });
    const updated = await ensureAstacFreeToolCapabilities(db, parsed);
    const after = JSON.stringify({ level: updated.permissionLevel, caps: updated.card.capabilities, desc: updated.card.description });
    if (before !== after) changed++;
    console.log(`${updated.id} @${updated.handle}: level=${updated.permissionLevel} web=${updated.card.capabilities.web === true} files=${updated.card.capabilities.files === true} code=${updated.card.capabilities.code === true}`);
  }
  console.log(`Selesai: ${rows.length} agent ASTA Free diperiksa, ${changed} diperbarui.`);
} finally {
  await db.close();
}
