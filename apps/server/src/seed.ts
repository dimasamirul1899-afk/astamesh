// Dev seed: bootstrap workspace "ASTA" gets the mock trio
// (Planner, Builder, Reviewer) + room "Ruang Uji".
// Run: npm run seed -w @astamesh/server
import { defaultWorkspaceId, openDb } from './db.js';
import { Vault } from './vault.js';
import { ensureUserAgent, getAgentByHandle } from './store.js';
import { seedWorkspace } from './users.js';

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';
const dataDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'data');
mkdirSync(dataDir, { recursive: true });
const dbPath = process.env.ASTAMESH_DB ?? join(dataDir, 'astamesh.db');
const passphrase = process.env.ASTAMESH_PASSPHRASE ?? 'astamesh';
const db = openDb(dbPath, { ownerPassphrase: passphrase });
Vault.open(db, passphrase);
const human = ensureUserAgent(db);
const workspaceId = defaultWorkspaceId(db);
const { roomId } = seedWorkspace(db, workspaceId, human.id);

console.log('[seed] agent:');
for (const handle of ['planner', 'builder', 'reviewer']) {
  const a = getAgentByHandle(db, workspaceId, handle);
  if (a) console.log(`  @${a.handle} (${a.id})`);
}
console.log(`[seed] room "Ruang Uji" (${roomId})`);
console.log(
  '[seed] coba: login POST /api/auth/login {"email":"dimasamirul1899@gmail.com","password":"<passphrase>"} atau {"passphrase":"astamesh"}, lalu kirim pesan "Buatkan rencana fitur notifikasi" ke room.',
);
db.close();
