// Perkerasan boot engine (insiden 19 Des 2026): PG lambat/sesaat
// tidak tersedia tidak boleh membuat engine crash-loop; langkah boot
// non-kritis gagal → peringatan, engine tetap naik.
import { createServer, connect, type Server } from 'node:net';
import { describe, expect, it } from 'vitest';
import { waitForPgReady } from '../src/db.js';
import { bootStep, buildApp } from '../src/app.js';

describe('waitForPgReady', () => {
  it('berhasil sesudah beberapa kegagalan (retry backoff)', async () => {
    let calls = 0;
    const logs: string[] = [];
    const attempt = await waitForPgReady(
      async () => {
        calls++;
        if (calls < 4) throw new Error('timeout exceeded when trying to connect');
      },
      { attempts: 6, baseDelayMs: 1, maxDelayMs: 2, log: (m) => logs.push(m) },
    );
    expect(attempt).toBe(4);
    expect(calls).toBe(4);
    expect(logs).toHaveLength(3);
    expect(logs[0]).toContain('PostgreSQL belum siap');
  });

  it('menyerah sesudah batas percobaan dengan pesan jelas', async () => {
    await expect(
      waitForPgReady(async () => { throw new Error('ECONNREFUSED'); }, { attempts: 3, baseDelayMs: 1, maxDelayMs: 2 }),
    ).rejects.toThrow(/tidak siap sesudah 3 percobaan/);
  });

  it('PG langsung siap → satu percobaan', async () => {
    expect(await waitForPgReady(async () => {}, { baseDelayMs: 1 })).toBe(1);
  });
});

describe('bootStep non-kritis', () => {
  it('kegagalan dicatat sebagai peringatan dan boot dilanjutkan', async () => {
    const warns: unknown[] = [];
    const app = { log: { warn: (obj: unknown) => { warns.push(obj); } } };
    const ok = await bootStep(app, 'geminiAccounts.ready', async () => { throw new Error('timeout exceeded when trying to connect'); });
    expect(ok).toBe(false);
    expect(warns).toHaveLength(1);
    expect((warns[0] as { bootStep: string }).bootStep).toBe('geminiAccounts.ready');
  });

  it('sukses → true tanpa peringatan', async () => {
    const warns: unknown[] = [];
    const app = { log: { warn: (obj: unknown) => { warns.push(obj); } } };
    expect(await bootStep(app, 'media.start', async () => {})).toBe(true);
    expect(warns).toHaveLength(0);
  });
});

const pgUrl = process.env.ASTAMESH_DB_URL;
describe.skipIf(!pgUrl)('boot dengan PG terlambat tersedia (integrasi PG)', () => {
  it('engine tetap naik sesudah PG siap (port menolak 1,5 dtk pertama)', async () => {
    const real = new URL(pgUrl!);
    const realPort = Number(real.port || 5432);
    // Port bebas yang awalnya menolak koneksi, lalu meneruskan ke PG.
    const probe = createServer();
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
    const delayedPort = (probe.address() as { port: number }).port;
    await new Promise<void>((r) => probe.close(() => r()));

    const delayedUrl = new URL(pgUrl!);
    delayedUrl.port = String(delayedPort);

    let forwarder: Server | null = null;
    const startForwarder = () => {
      forwarder = createServer((socket) => {
        const upstream = connect(realPort, real.hostname);
        socket.pipe(upstream);
        upstream.pipe(socket);
        socket.on('error', () => upstream.destroy());
        upstream.on('error', () => socket.destroy());
      });
      forwarder.listen(delayedPort, '127.0.0.1');
    };
    const timer = setTimeout(startForwarder, 1500);

    const built = await buildApp({
      dbPath: ':memory:',
      passphrase: 'uji-boot-pass',
      dbUrl: delayedUrl.toString(),
      astac: { intervals: false },
    });
    clearTimeout(timer);
    try {
      const res = await built.app.inject({ method: 'GET', url: '/api/health' });
      expect(res.statusCode).toBe(200);
      expect((res.json() as { ok: boolean }).ok).toBe(true);
    } finally {
      await built.close();
      forwarder?.close();
    }
  }, 120_000);
});
