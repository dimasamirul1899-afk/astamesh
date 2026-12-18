// Backoff poller (audit v22): eksponensial terbatas + jitter.
import { describe, expect, it } from 'vitest';
import { retryAtIso, retryDelayMs } from '../src/backoff.js';

describe('retryDelayMs', () => {
  it('jitter equal: hasil di [exp/2, exp] dengan random tetap', () => {
    expect(retryDelayMs(0, { random: () => 0 })).toBe(500);
    expect(retryDelayMs(0, { random: () => 1 })).toBe(1000);
    expect(retryDelayMs(1, { random: () => 0 })).toBe(1000);
    expect(retryDelayMs(3, { random: () => 0 })).toBe(4000);
    expect(retryDelayMs(3, { random: () => 0.5 })).toBe(6000);
  });

  it('naik seiring attempts dan dibatasi cap 60 detik', () => {
    for (let attempts = 0; attempts < 30; attempts++) {
      const d = retryDelayMs(attempts, { random: () => 0.99 });
      expect(d).toBeLessThanOrEqual(60_000);
      expect(d).toBeGreaterThan(0);
    }
    expect(retryDelayMs(20, { random: () => 0 })).toBe(30_000);
    expect(retryDelayMs(20, { random: () => 1 })).toBe(60_000);
  });

  it('batas bawah jeda naik monoton sampai cap', () => {
    const floors = [0, 1, 2, 3, 4, 5, 6, 7].map((a) => retryDelayMs(a, { random: () => 0 }));
    expect(floors).toEqual([500, 1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  });

  it('retryAtIso menambahkan jeda ke waktu dasar', () => {
    const iso = retryAtIso('2026-12-18T00:00:00.000Z', 2, { random: () => 0 });
    expect(iso).toBe('2026-12-18T00:00:02.000Z');
  });
});
