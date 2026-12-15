export type RemoteInputEvent =
  | { t: 'move'; x: number; y: number }
  | { t: 'down'; b: number }
  | { t: 'up'; b: number }
  | { t: 'wheel'; dx: number; dy: number }
  | { t: 'key'; code: string; key: string; down: boolean };

export type ControlMessage = { t: 'control'; enabled: boolean };

/**
 * Petakan posisi pointer di elemen video ke koordinat ternormalisasi 0..1
 * terhadap isi video (memperhitungkan letterbox object-fit: contain).
 * Mengembalikan null bila pointer di area letterbox.
 */
export function normalizePointer(
  rect: { left: number; top: number; width: number; height: number },
  videoWidth: number,
  videoHeight: number,
  clientX: number,
  clientY: number,
): { x: number; y: number } | null {
  if (!videoWidth || !videoHeight || !rect.width || !rect.height) return null;
  const scale = Math.min(rect.width / videoWidth, rect.height / videoHeight);
  const contentW = videoWidth * scale;
  const contentH = videoHeight * scale;
  const offsetX = rect.left + (rect.width - contentW) / 2;
  const offsetY = rect.top + (rect.height - contentH) / 2;
  const x = (clientX - offsetX) / contentW;
  const y = (clientY - offsetY) / contentH;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  return { x, y };
}

/**
 * Coalescer gerakan mouse: kirim paling banyak satu event per interval,
 * selalu yang terbaru (latest-wins). Event non-move diteruskan seketika
 * setelah move terakhir yang tertunda dikirim lebih dulu.
 */
export class MoveCoalescer {
  private pending: RemoteInputEvent | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastSentAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly send: (event: RemoteInputEvent) => void,
    private readonly intervalMs = 16,
    private readonly now: () => number = Date.now,
  ) {}

  push(event: RemoteInputEvent) {
    if (event.t !== 'move') {
      this.flush();
      this.send(event);
      this.lastSentAt = this.now();
      return;
    }
    const elapsed = this.now() - this.lastSentAt;
    if (elapsed >= this.intervalMs && !this.timer) {
      this.send(event);
      this.lastSentAt = this.now();
      return;
    }
    this.pending = event;
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.flush();
      }, this.intervalMs - elapsed);
    }
  }

  flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.pending) {
      this.send(this.pending);
      this.pending = null;
      this.lastSentAt = this.now();
    }
  }

  dispose() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
  }
}

/** Tombol yang ditangani mode kontrol (cegah perilaku bawaan browser). */
export function isHandledKey(code: string): boolean {
  return !code.startsWith('F') || /^F(1[0-2]|[1-9])$/.test(code);
}
