// Engine khusus load test (v0.17 Skala tahap 7): buildApp dengan batas
// laju longgar agar registrasi massal uji tidak tertahan rate limit.
// Env: ASTAMESH_DB_URL (PG), ASTAMESH_PG_SCHEMA, REDIS_URL, PORT.
import { buildApp } from '../dist/app.js';

const port = Number(process.env.PORT ?? 8899);
const built = await buildApp({
  dbPath: process.env.ASTAMESH_DB ?? ':memory:',
  dbUrl: process.env.ASTAMESH_DB_URL,
  redisUrl: process.env.REDIS_URL,
  passphrase: process.env.ASTAMESH_PASSPHRASE ?? 'load-pass',
  rateLimit: { authPerMinute: 100000, messagePerMinute: 1000000 },
});
await built.app.listen({ port, host: '127.0.0.1' });
console.log(`LOAD_ENGINE_READY pid=${process.pid} port=${port}`);

if (process.env.ASTAMESH_QUERY_COUNT === '1') {
  let count = 0;
  const bySql = new Map();
  for (const m of ['get', 'all', 'run', 'exec']) {
    const orig = built.db[m].bind(built.db);
    built.db[m] = async (...a) => {
      count++;
      const key = String(a[0] ?? '').replace(/\s+/g, ' ').slice(0, 90);
      bySql.set(key, (bySql.get(key) ?? 0) + 1);
      return orig(...a);
    };
  }
  setInterval(() => {
    console.log(`QUERIES total=${count}`);
    for (const [k, v] of [...bySql.entries()].sort((x, y) => y[1] - x[1]).slice(0, 15)) console.log(`  ${v}x ${k}`);
  }, 10000).unref();
}

process.on('SIGTERM', async () => {
  await built.close();
  process.exit(0);
});
