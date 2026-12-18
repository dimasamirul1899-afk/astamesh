// Rate limit token-bucket ringan (v0.17 Skala tahap 4).
// Per kunci (IP untuk auth, userId untuk kirim pesan). Keadaan di
// memori per instance: batas efektif = batas × jumlah instance,
// cukup untuk menahan banjir; lockout kegagalan auth tetap di auth.ts.

interface Bucket {
  tokens: number;
  updatedAt: number;
}

export class TokenBucketLimiter {
  private buckets = new Map<string, Bucket>();

  constructor(
    private readonly capacity: number,
    private readonly refillPerSecond: number,
  ) {}

  /** true bila permintaan boleh lewat (satu token terpakai). */
  allow(key: string, now = Date.now()): boolean {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { tokens: this.capacity, updatedAt: now };
      this.buckets.set(key, bucket);
    }
    const elapsed = (now - bucket.updatedAt) / 1000;
    if (elapsed > 0) {
      bucket.tokens = Math.min(this.capacity, bucket.tokens + elapsed * this.refillPerSecond);
      bucket.updatedAt = now;
    }
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  /** Detik sampai satu token tersedia lagi (untuk header Retry-After). */
  retryAfterSeconds(key: string, now = Date.now()): number {
    const bucket = this.buckets.get(key);
    if (!bucket) return 1;
    const elapsed = (now - bucket.updatedAt) / 1000;
    const tokens = Math.min(this.capacity, bucket.tokens + Math.max(0, elapsed) * this.refillPerSecond);
    if (tokens >= 1) return 1;
    return Math.max(1, Math.ceil((1 - tokens) / this.refillPerSecond));
  }

  /** Buang bucket lama agar peta tidak tumbuh tanpa batas. */
  prune(now = Date.now()): void {
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.updatedAt > 10 * 60_000) this.buckets.delete(key);
    }
  }
}

export interface RateLimitOptions {
  /** Permintaan auth per menit per IP (default 30). */
  authPerMinute?: number;
  /** Kirim pesan per menit per user (default 120). */
  messagePerMinute?: number;
}

export class RateLimiters {
  readonly auth: TokenBucketLimiter;
  readonly message: TokenBucketLimiter;
  private pruneTimer: NodeJS.Timeout;

  constructor(opts: RateLimitOptions = {}) {
    const authPerMinute = opts.authPerMinute ?? 30;
    const messagePerMinute = opts.messagePerMinute ?? 120;
    this.auth = new TokenBucketLimiter(authPerMinute, authPerMinute / 60);
    this.message = new TokenBucketLimiter(messagePerMinute, messagePerMinute / 60);
    this.pruneTimer = setInterval(() => {
      this.auth.prune();
      this.message.prune();
    }, 60_000);
    this.pruneTimer.unref();
  }

  close(): void {
    clearInterval(this.pruneTimer);
  }
}
