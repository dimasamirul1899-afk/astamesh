// Semaphore konkurensi terbatas dengan antrean FIFO + timeout
// (tangga 4 audit v22: batasi run simultan lintas ruang).
//
// Run yang sudah memegang slot tidak pernah dibatalkan semaphore;
// penolakan hanya untuk yang menunggu: antrean penuh atau timeout
// antre → SemaphoreBusyError, pemanggil menyampaikan penolakan jujur
// ke user ("server sibuk, coba lagi") alih-alih menumpuk tanpa batas.

export class SemaphoreBusyError extends Error {
  constructor(message = 'server sibuk: antrean penuh, coba lagi sebentar lagi') {
    super(message);
    this.name = 'SemaphoreBusyError';
  }
}

export interface RunSemaphoreOptions {
  /** Slot simultan maksimum. */
  maxConcurrent: number;
  /** Penunggu maksimum dalam antrean (default 32). */
  maxQueue?: number;
  /** Batas waktu menunggu slot, ms (default 60_000). */
  queueTimeoutMs?: number;
}

interface Waiter {
  resolve: (release: () => void) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class RunSemaphore {
  private running = 0;
  private queue: Waiter[] = [];
  private readonly maxConcurrent: number;
  private readonly maxQueue: number;
  private readonly queueTimeoutMs: number;

  constructor(opts: RunSemaphoreOptions) {
    this.maxConcurrent = Math.max(1, Math.floor(opts.maxConcurrent) || 1);
    this.maxQueue = Math.max(0, Math.floor(opts.maxQueue ?? 32));
    this.queueTimeoutMs = Math.max(1, Math.floor(opts.queueTimeoutMs ?? 60_000));
  }

  /** Jumlah pemegang slot saat ini (untuk test/observasi). */
  get activeCount(): number {
    return this.running;
  }

  /** Jumlah penunggu dalam antrean (untuk test/observasi). */
  get queuedCount(): number {
    return this.queue.length;
  }

  /**
   * Ambil slot. Selesai dengan fungsi release (idempoten). Menolak
   * dengan SemaphoreBusyError bila antrean penuh atau timeout antre.
   */
  acquire(): Promise<() => void> {
    if (this.running < this.maxConcurrent && this.queue.length === 0) {
      this.running++;
      return Promise.resolve(this.makeRelease());
    }
    if (this.queue.length >= this.maxQueue) {
      return Promise.reject(new SemaphoreBusyError());
    }
    return new Promise<() => void>((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const idx = this.queue.indexOf(waiter);
          if (idx >= 0) this.queue.splice(idx, 1);
          reject(new SemaphoreBusyError('server sibuk: menunggu giliran terlalu lama, coba lagi sebentar lagi'));
        }, this.queueTimeoutMs),
      };
      waiter.timer.unref?.();
      this.queue.push(waiter);
    });
  }

  /** Jalankan fn dengan slot terpegang; slot selalu dilepas. */
  async run<T>(fn: () => Promise<T>): Promise<T> {
    const release = await this.acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private makeRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      // Serahkan slot ke penunggu terdepan (FIFO); bila tidak ada,
      // slot kembali kosong.
      const next = this.queue.shift();
      if (next) {
        clearTimeout(next.timer);
        next.resolve(this.makeRelease());
      } else {
        this.running--;
      }
    };
  }
}

function envInt(name: string, fallback: number, min: number, max: number): number {
  const text = process.env[name];
  if (text === undefined || text.trim() === '') return fallback;
  const raw = Number(text);
  if (!Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(raw)));
}

/** Semaphore run agent global dari env (ASTAMESH_MAX_CONCURRENT_RUNS dkk). */
export function agentRunSemaphoreFromEnv(): RunSemaphore {
  return new RunSemaphore({
    maxConcurrent: envInt('ASTAMESH_MAX_CONCURRENT_RUNS', 8, 1, 256),
    maxQueue: envInt('ASTAMESH_MAX_QUEUED_RUNS', 32, 0, 4096),
    queueTimeoutMs: envInt('ASTAMESH_RUN_QUEUE_TIMEOUT_MS', 60_000, 100, 3_600_000),
  });
}

/** Semaphore eksekusi kode Docker dari env (ASTAMESH_MAX_CONCURRENT_CODE_RUNS). */
export function codeRunSemaphoreFromEnv(): RunSemaphore {
  return new RunSemaphore({
    maxConcurrent: envInt('ASTAMESH_MAX_CONCURRENT_CODE_RUNS', 2, 1, 64),
    maxQueue: envInt('ASTAMESH_MAX_QUEUED_CODE_RUNS', 8, 0, 1024),
    queueTimeoutMs: envInt('ASTAMESH_CODE_RUN_QUEUE_TIMEOUT_MS', 30_000, 100, 3_600_000),
  });
}
