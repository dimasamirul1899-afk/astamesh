// Dev seed: bootstrap workspace "ASTA" gets an empty "Ruang Kerja"
// plus the welcome system message. No demo agents are seeded.
// Run: npm run seed -w @astamesh/server
import { defaultWorkspaceId, openDb } from './db.js';
import { Vault } from './vault.js';
import { ensureUserAgent } from './store.js';
import { seedWorkspace } from './users.js';

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';
const dataDir = (await join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'data'));
mkdirSync(dataDir, { recursive: true });
const dbPath = process.env.ASTAMESH_DB ?? (await join(dataDir, 'astamesh.db'));
const passphrase = process.env.ASTAMESH_PASSPHRASE ?? 'astamesh';
const db = (await openDb(dbPath, { ownerPassphrase: passphrase }));
(await Vault.open(db, passphrase));
const human = (await ensureUserAgent(db));
const workspaceId = (await defaultWorkspaceId(db));
const { roomId } = (await seedWorkspace(db, workspaceId, human.id));

console.log(`[seed] room "Ruang Kerja" (${roomId}) — workspace bersih, tanpa agent demo`);
console.log(
  '[seed] coba: login POST /api/auth/login {"email":"dimasamirul1899@gmail.com","password":"<passphrase>"} atau {"passphrase":"astamesh"}, lalu tambahkan agent pertamamu dari menu Agent.',
);
(await db.close());
