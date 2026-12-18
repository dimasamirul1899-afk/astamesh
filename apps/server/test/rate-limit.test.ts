// Tahap 4 Skala: kompresi, header cache, rate limit.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';
import { TokenBucketLimiter } from '../src/rate-limit.js';

describe('TokenBucketLimiter', () => {
  it('kapasitas habis lalu terisi ulang seiring waktu', () => {
    const limiter = new TokenBucketLimiter(3, 1); // 3 token, 1/detik
    const t0 = 1_000_000;
    expect(limiter.allow('k', t0)).toBe(true);
    expect(limiter.allow('k', t0)).toBe(true);
    expect(limiter.allow('k', t0)).toBe(true);
    expect(limiter.allow('k', t0)).toBe(false);
    expect(limiter.allow('lain', t0)).toBe(true);
    expect(limiter.allow('k', t0 + 2000)).toBe(true);
    expect(limiter.allow('k', t0 + 2000)).toBe(true);
    expect(limiter.allow('k', t0 + 2000)).toBe(false);
  });

  it('retryAfterSeconds: detik sampai token berikutnya tersedia', () => {
    const limiter = new TokenBucketLimiter(1, 0.5); // 1 token, isi ulang 0,5/detik
    const t0 = 2_000_000;
    expect(limiter.allow('k', t0)).toBe(true);
    expect(limiter.retryAfterSeconds('k', t0)).toBe(2);
    expect(limiter.retryAfterSeconds('k', t0 + 1000)).toBe(1);
    expect(limiter.retryAfterSeconds('tidak-ada', t0)).toBe(1);
  });
});

describe('HTTP: kompresi + cache + rate limit', () => {
  let built: BuiltApp;

  beforeAll(async () => {
    built = await buildApp({
      dbPath: ':memory:',
      passphrase: 'uji-pass',
      rateLimit: { authPerMinute: 5, messagePerMinute: 3 },
    });
  });

  afterAll(async () => {
    await built.close();
  });

  it('aset ber-hash immutable + brotli; index no-cache', async () => {
    const index = await built.app.inject({ method: 'GET', url: '/', headers: { 'accept-encoding': 'br' } });
    if (index.statusCode === 404) return; // web dist belum dibangun di lingkungan ini
    expect(index.statusCode).toBe(200);
    expect(index.headers['cache-control']).toBe('no-cache');
    const assetMatch = /assets\/[^"]+\.js/.exec(index.body);
    expect(assetMatch).toBeTruthy();
    const asset = await built.app.inject({
      method: 'GET',
      url: `/${assetMatch![0]}`,
      headers: { 'accept-encoding': 'br' },
    });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(asset.headers['content-encoding']).toBe('br');
    const plain = await built.app.inject({ method: 'GET', url: `/${assetMatch![0]}` });
    expect(asset.rawPayload.length).toBeLessThan(plain.rawPayload.length);
  });

  it('respons API besar terkompresi gzip', async () => {
    const login = await built.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { passphrase: 'uji-pass' },
    });
    const token = (login.json() as { token: string }).token;
    const room = await built.app.inject({
      method: 'POST',
      url: '/api/rooms',
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'Ruang Kompresi', memberIds: [] },
    });
    const roomId = (room.json() as { room: { id: string } }).room.id;
    const longText = 'kata '.repeat(600);
    await built.hub.postMessage(roomId, 'user', { kind: 'chat', text: longText });
    const res = await built.app.inject({
      method: 'GET',
      url: `/api/rooms/${roomId}/messages`,
      headers: { authorization: `Bearer ${token}`, 'accept-encoding': 'gzip' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-encoding']).toBe('gzip');
  });

  it('auth: melewati batas per IP → 429 + header Retry-After', async () => {
    let saw429 = false;
    for (let i = 0; i < 8; i++) {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: 'tidakada@uji.id', password: 'salah' },
      });
      if (res.statusCode === 429) {
        saw429 = true;
        const retryAfter = Number(res.headers['retry-after']);
        expect(Number.isInteger(retryAfter)).toBe(true);
        expect(retryAfter).toBeGreaterThanOrEqual(1);
      }
    }
    expect(saw429).toBe(true);
  });

  it('kirim pesan: melewati batas per user → 429', async () => {
    // Batas auth sudah terpakai uji sebelumnya; login legacy tetap
    // dihitung guard yang sama, jadi pakai app segar untuk uji ini.
    const fresh = await buildApp({
      dbPath: ':memory:',
      passphrase: 'uji-pass',
      rateLimit: { authPerMinute: 30, messagePerMinute: 3 },
    });
    try {
      const login = await fresh.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { passphrase: 'uji-pass' },
      });
      const token = (login.json() as { token: string }).token;
      const room = await fresh.app.inject({
        method: 'POST',
        url: '/api/rooms',
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'Ruang Batas', memberIds: [] },
      });
      const roomId = (room.json() as { room: { id: string } }).room.id;
      const statuses: number[] = [];
      for (let i = 0; i < 5; i++) {
        const res = await fresh.app.inject({
          method: 'POST',
          url: `/api/rooms/${roomId}/messages`,
          headers: { authorization: `Bearer ${token}` },
          payload: { text: `pesan ${i}` },
        });
        statuses.push(res.statusCode);
      }
      expect(statuses.slice(0, 3)).toEqual([201, 201, 201]);
      expect(statuses[3]).toBe(429);
      const limited = await fresh.app.inject({
        method: 'POST',
        url: `/api/rooms/${roomId}/messages`,
        headers: { authorization: `Bearer ${token}` },
        payload: { text: 'pesan lagi' },
      });
      expect(limited.statusCode).toBe(429);
      const retryAfter = Number(limited.headers['retry-after']);
      expect(Number.isInteger(retryAfter)).toBe(true);
      expect(retryAfter).toBeGreaterThanOrEqual(1);
    } finally {
      await fresh.close();
    }
  });
});
