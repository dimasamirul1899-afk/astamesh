// Engine entrypoint. Binds 127.0.0.1 by default (DESIGN §9).
import { buildApp } from './app.js';

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? '127.0.0.1';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';
const dataDir = (await join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'data'));
mkdirSync(dataDir, { recursive: true });
const dbPath = process.env.ASTAMESH_DB ?? (await join(dataDir, 'astamesh.db'));
const passphrase = process.env.ASTAMESH_PASSPHRASE;

if (!passphrase) {
  console.warn('[astamesh] ASTAMESH_PASSPHRASE tidak diset — memakai passphrase dev "astamesh". Jangan pakai di produksi.');
}

const dbUrl = process.env.ASTAMESH_DB_URL;
const redisUrl = process.env.REDIS_URL;
const built = (await buildApp({ dbPath, dbUrl, redisUrl, passphrase: passphrase ?? 'astamesh', logger: true }));

await built.app.listen({ port, host });
console.log(`[astamesh] engine siap di http://${host}:${port} (db: ${dbPath})`);

const shutdown = async () => {
  await built.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
