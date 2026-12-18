// Batas laju permintaan pertemanan (P1 audit v22): POST
// /api/friends/request membalas 404 vs 409 sehingga dapat dipakai
// mengenumerasi email terdaftar. Batas per user + per IP → 429 +
// Retry-After; user/IP lain tidak terpengaruh.
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';

const closers: Array<() => Promise<void>> = [];
afterAll(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function freshApp(rateLimit: { friendRequestPerHourUser: number; friendRequestPerHourIp: number }): Promise<BuiltApp> {
  const built = await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass', rateLimit });
  closers.push(() => built.close());
  return built;
}

async function register(built: BuiltApp, name: string, email: string): Promise<string> {
  const res = await built.app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { name, email, password: 'kata-sandi-uji-123' },
  });
  expect(res.statusCode).toBe(201);
  return (res.json() as { token: string }).token;
}

async function requestFriend(built: BuiltApp, token: string, email: string, remoteAddress = '127.0.0.1') {
  return built.app.inject({
    method: 'POST',
    url: '/api/friends/request',
    remoteAddress,
    headers: { authorization: `Bearer ${token}` },
    payload: { email },
  });
}

describe('rate limit permintaan pertemanan', () => {
  it('batas per user tercapai → 429 + Retry-After; user lain tidak terpengaruh', async () => {
    const built = await freshApp({ friendRequestPerHourUser: 3, friendRequestPerHourIp: 100 });
    const ani = await register(built, 'Ani', 'ani@rl.test');
    const budi = await register(built, 'Budi', 'budi@rl.test');

    // Tiga percobaan enumerasi (email tak terdaftar → 404) masih lewat.
    for (let i = 0; i < 3; i++) {
      const res = await requestFriend(built, ani, `hantu${i}@rl.test`);
      expect(res.statusCode).toBe(404);
    }
    // Keempat: batas user tercapai.
    const limited = await requestFriend(built, ani, 'hantu3@rl.test');
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error).toBe('rate_limited');
    const retryAfter = Number(limited.headers['retry-after']);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);

    // User lain dari IP yang sama tetap bisa meminta (batas IP longgar).
    const other = await requestFriend(built, budi, 'ani@rl.test');
    expect(other.statusCode).toBe(201);
  });

  it('batas per IP tercapai → user lain dari IP sama ikut 429; IP lain bebas', async () => {
    const built = await freshApp({ friendRequestPerHourUser: 100, friendRequestPerHourIp: 2 });
    const ani = await register(built, 'Ani', 'ani2@rl.test');
    const budi = await register(built, 'Budi', 'budi2@rl.test');

    expect((await requestFriend(built, ani, 'x1@rl.test', '203.0.113.7')).statusCode).toBe(404);
    expect((await requestFriend(built, ani, 'x2@rl.test', '203.0.113.7')).statusCode).toBe(404);
    // IP yang sama sudah habis: user berbeda pun ditolak.
    const limited = await requestFriend(built, budi, 'ani2@rl.test', '203.0.113.7');
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    // IP lain tidak terpengaruh.
    const otherIp = await requestFriend(built, budi, 'ani2@rl.test', '203.0.113.8');
    expect(otherIp.statusCode).toBe(201);
  });
});
