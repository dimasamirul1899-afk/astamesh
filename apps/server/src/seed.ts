// Dev seed: 3 mock agents (Planner, Builder, Reviewer) + room "Ruang Uji".
// Run: npm run seed -w @astamesh/server
import { openDb } from './db.js';
import { Vault } from './vault.js';
import {
  addMember,
  createAgent,
  createRoom,
  ensureUserAgent,
  getAgentByHandle,
  listRooms,
} from './store.js';

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';
const dataDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'data');
mkdirSync(dataDir, { recursive: true });
const dbPath = process.env.ASTAMESH_DB ?? join(dataDir, 'astamesh.db');
const passphrase = process.env.ASTAMESH_PASSPHRASE ?? 'astamesh';
const db = openDb(dbPath);
Vault.open(db, passphrase);
ensureUserAgent(db);

function ensureAgent(handle: string, displayName: string, brainConfig: Record<string, unknown>, description: string) {
  const existing = getAgentByHandle(db, handle);
  if (existing) return existing;
  return createAgent(db, {
    handle,
    displayName,
    kind: 'api',
    brainType: 'mock',
    brainConfig,
    permissionLevel: 3,
    card: {
      name: displayName,
      handle,
      description,
      version: '1.0.0',
      brainType: 'mock',
      skills: [],
      tags: ['demo'],
      capabilities: { streaming: true, tools: true, handoff: true, memory: true },
      security: { schemes: ['bearer'] },
    },
  });
}

const planner = ensureAgent(
  'planner',
  'Planner',
  {
    passAfterHop: 4,
    script: [
      {
        match: 'tutup',
        reply: 'Ditutup. Rencana, implementasi, dan review selesai — semua terverifikasi.',
      },
      {
        match: 'rencana',
        reply:
          'Rencana saya: 1) analisis kebutuhan, 2) bangun fitur, 3) review hasil. @builder silakan kerjakan langkah 2.',
        toolCalls: [
          {
            name: 'memory.write',
            args: {
              text: 'Rencana kerja dibuat: analisis, bangun, review.',
              kind: 'decision',
              importance: 7,
              keywords: ['rencana', 'kerja'],
            },
          },
        ],
        toolTrace: 'Planner mencatat rencana ke memori room',
      },
    ],
    defaultReply: 'Planner siap. Sebutkan kebutuhanmu, saya susun rencananya.',
  },
  'Menyusun rencana dan membagi tugas ke agent lain.',
);

const builder = ensureAgent(
  'builder',
  'Builder',
  {
    passAfterHop: 4,
    script: [
      {
        match: 'kerjakan',
        reply:
          'Selesai dibangun: modul inti berjalan dan tes hijau. @reviewer mohon review hasilnya.',
        toolCalls: [
          {
            name: 'memory.write',
            args: {
              text: 'Builder menyelesaikan implementasi modul inti; tes hijau.',
              kind: 'observation',
              importance: 6,
              keywords: ['implementasi', 'tes'],
            },
          },
        ],
        toolTrace: 'Builder mencatat hasil implementasi',
      },
    ],
    defaultReply: 'Builder siap membangun.',
  },
  'Mengimplementasikan rencana menjadi hasil nyata.',
);

const reviewer = ensureAgent(
  'reviewer',
  'Reviewer',
  {
    passAfterHop: 4,
    script: [
      {
        match: 'review',
        reply:
          'Review selesai: implementasi sesuai rencana, tidak ada temuan kritis. @planner silakan tutup.',
        toolCalls: [{ name: 'memory.search', args: { q: 'rencana' } }],
        toolTrace: 'Reviewer memeriksa memori rencana',
      },
    ],
    defaultReply: 'Reviewer siap memeriksa.',
  },
  'Memverifikasi pekerjaan agent lain secara independen.',
);

let room = listRooms(db).find((r) => r.name === 'Ruang Uji');
if (!room) {
  room = createRoom(db, {
    name: 'Ruang Uji',
    topic: 'Demo multi-agent: Planner → Builder → Reviewer',
    createdBy: 'user',
  });
  addMember(db, room.id, 'user', 'lead', false);
  addMember(db, room.id, planner.id, 'lead', true);
  addMember(db, room.id, builder.id, 'member', true);
  addMember(db, room.id, reviewer.id, 'member', true);
}

console.log('[seed] agent:');
for (const a of [planner, builder, reviewer]) console.log(`  @${a.handle} (${a.id})`);
console.log(`[seed] room "Ruang Uji" (${room.id})`);
console.log('[seed] coba: login POST /api/auth/login {"passphrase":"astamesh"}, lalu kirim pesan "Buatkan rencana fitur notifikasi" ke room.');
db.close();
