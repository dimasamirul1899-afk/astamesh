// Backoff eksponensial terbatas + jitter untuk poller retry
// (topup, marketplace, media, merge wallet). Jitter meratakan
// thundering herd sesudah outage bot/provider pulih.

export interface RetryDelayOptions {
  /** Jeda dasar (percobaan pertama), ms. */
  baseMs?: number;
  /** Batas atas jeda, ms. */
  capMs?: number;
  /** Sumber acak 0..1 (dapat disuntik untuk test). */
  random?: () => number;
}

/**
 * Jeda coba-lagi berikutnya: eksponensial dari baseMs, dibatasi
 * capMs, dengan equal jitter — hasil di [exp/2, exp] sehingga jeda
 * tetap naik seiring attempts tetapi tidak serempak antar item.
 */
export function retryDelayMs(attempts: number, opts: RetryDelayOptions = {}): number {
  const baseMs = opts.baseMs ?? 1_000;
  const capMs = opts.capMs ?? 60_000;
  const exp = Math.min(capMs, baseMs * 2 ** Math.min(Math.max(Math.floor(attempts), 0), 10));
  const rand = (opts.random ?? Math.random)();
  return Math.floor(exp / 2 + rand * (exp / 2));
}

/** ISO waktu coba-lagi berikutnya dari waktu sekarang (ISO). */
export function retryAtIso(nowIso: string, attempts: number, opts: RetryDelayOptions = {}): string {
  return new Date(Date.parse(nowIso) + retryDelayMs(attempts, opts)).toISOString();
}
