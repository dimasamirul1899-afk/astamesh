// Login Muse jarak jauh: browser engine (profil per akun) ditayangkan ke
// pemilik akun lewat CDP screencast, input mouse/keyboard diteruskan ke
// halaman muse.ai. User login sendiri di jendela itu; engine hanya
// meneruskan frame + input dan mendeteksi cookie sesi terbentuk.
//
// Batas keamanan:
// - Frame & input hanya lewat WS terautentikasi sesi milik pemilik akun.
// - Engine tidak pernah mencatat nilai ketikan/input (log hanya jenis
//   event bila perlu — di sini tidak ada log input sama sekali).
// - Tidak ada screenshot disimpan ke disk; frame hidup di memori saja.
// - Batas konkuren: maksimum 3 sesi aktif per engine, 1 per user.
import { WebSocket } from 'ws';
import type { CDPSession } from 'playwright-core';
import { hasHatchSession, type MuseSessionManager } from './muse-accounts.js';

// Viewport kecil + kualitas rendah: jendela ini hanya cadangan web,
// login utama kini lokal di aplikasi user. Frame yang lebih ringan
// menjaga VPS kecil tetap responsif.
export const REMOTE_LOGIN_VIEWPORT = { width: 960, height: 600 } as const;
export const REMOTE_LOGIN_BUSY_MESSAGE = 'Antrean login penuh, coba lagi sebentar lagi.';

export class RemoteLoginBusyError extends Error {
  constructor() {
    super(REMOTE_LOGIN_BUSY_MESSAGE);
    this.name = 'RemoteLoginBusyError';
  }
}

export interface RemoteLoginOptions {
  /** Interval polling cookie sesi (ms). Default 2500. */
  pollMs?: number;
  /** Batas waktu satu sesi login (ms). Default 10 menit. */
  timeoutMs?: number;
  /** Sesi pending tanpa WS dibuang setelah ini (ms). Default 60 detik. */
  pendingTtlMs?: number;
  maxGlobal?: number;
  maxPerUser?: number;
}

interface RemoteSession {
  accountId: string;
  userId: string;
  ws: WebSocket | null;
  handle: { close: () => Promise<void> } | null;
  cdp: CDPSession | null;
  pollTimer: ReturnType<typeof setInterval> | null;
  frameTimer: ReturnType<typeof setInterval> | null;
  lastFrameAt: number;
  timeoutTimer: ReturnType<typeof setTimeout> | null;
  pendingTimer: ReturnType<typeof setTimeout> | null;
  finished: boolean;
}

type ServerStatus = 'waiting' | 'connected' | 'timeout' | 'error';

const clamp = (v: unknown, min: number, max: number): number => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : 0;
  return Math.min(max, Math.max(min, n));
};

export class RemoteLoginManager {
  private sessions = new Map<string, RemoteSession>();
  /** Pekerjaan async yang sedang berjalan (attach/poll/discard/close). */
  private work = new Set<Promise<unknown>>();
  private readonly pollMs: number;
  private readonly timeoutMs: number;
  private readonly pendingTtlMs: number;
  private readonly maxGlobal: number;
  private readonly maxPerUser: number;

  constructor(
    private muse: MuseSessionManager,
    opts: RemoteLoginOptions = {},
  ) {
    this.pollMs = opts.pollMs ?? 2500;
    this.timeoutMs = opts.timeoutMs ?? 10 * 60_000;
    this.pendingTtlMs = opts.pendingTtlMs ?? 60_000;
    this.maxGlobal = opts.maxGlobal ?? 3;
    this.maxPerUser = opts.maxPerUser ?? 1;
  }

  activeCount(): number {
    return this.sessions.size;
  }

  /** Lacak pekerjaan agar closeAll menunggu semuanya selesai. */
  private async track<T>(promise: Promise<T>): Promise<T> {
    this.work.add(promise);
    void promise.then(
      async () => this.work.delete(promise),
      async () => this.work.delete(promise),
    );
    return promise;
  }

  /**
   * Daftarkan sesi login untuk akun. Sesi lama akun yang sama digantikan.
   * Melempar RemoteLoginBusyError bila batas konkuren terlampaui.
   * Kepemilikan akun & mode brain divalidasi pemanggil (route/attach).
   */
  async start(accountId: string, userId: string): Promise<void> {
    const existing = this.sessions.get(accountId);
    if (existing) void this.discard(existing, false);
    const userSessions = [...this.sessions.values()].filter((s) => s.userId === userId).length;
    if (userSessions >= this.maxPerUser) throw new RemoteLoginBusyError();
    if (this.sessions.size >= this.maxGlobal) throw new RemoteLoginBusyError();
    const session: RemoteSession = {
      accountId,
      userId,
      ws: null,
      handle: null,
      cdp: null,
      pollTimer: null,
      frameTimer: null,
      lastFrameAt: 0,
      timeoutTimer: null,
      pendingTimer: null,
      finished: false,
    };
    session.pendingTimer = setTimeout(async () => {
      void this.discard(session, true);
    }, this.pendingTtlMs);
    this.sessions.set(accountId, session);
  }

  /** Pasang WS pemilik akun ke sesi yang sudah didaftarkan start(). */
  async attach(ws: WebSocket, accountId: string, userId: string): Promise<void> {
    return this.track(this.attachInner(ws, accountId, userId));
  }

  private async attachInner(ws: WebSocket, accountId: string, userId: string): Promise<void> {
    const account = (await this.muse.getAccount(accountId, userId));
    if (!account) {
      (await ws.close(4404, 'akun Muse tidak ditemukan'));
      return;
    }
    if (account.manualOnly) {
      (await ws.close(4410, 'login jarak jauh hanya untuk akun mode otak agent'));
      return;
    }
    const session = this.sessions.get(accountId);
    if (!session || session.userId !== userId || session.finished) {
      (await ws.close(4404, 'sesi login tidak ditemukan; mulai lagi dari tombol Login Muse'));
      return;
    }
    if (session.pendingTimer) {
      clearTimeout(session.pendingTimer);
      session.pendingTimer = null;
    }
    if (session.ws && session.ws !== ws) {
      (await session.ws.close(4409, 'digantikan koneksi baru'));
    }
    session.ws = ws;

    ws.on('message', async (data) => {
      void this.onClientMessage(session, String(data));
    });
    ws.on('close', async () => {
      if (session.ws === ws) void this.discard(session, true);
    });
    ws.on('error', async () => {
      if (session.ws === ws) void this.discard(session, true);
    });

    let handle: Awaited<ReturnType<MuseSessionManager['openRemoteLoginContext']>>;
    try {
      handle = await this.muse.openRemoteLoginContext(accountId, userId);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Browser login gagal dibuka.';
      (await this.muse.markRemoteLoginError(accountId, message));
      (await this.finish(session, 'error', message));
      return;
    }
    if (session.finished) {
      await handle.close().catch(() => {});
      return;
    }
    session.handle = handle;

    let cdp: CDPSession;
    try {
      cdp = await handle.context.newCDPSession(handle.page);
    } catch {
      (await this.muse.markRemoteLoginError(accountId, 'Browser login gagal dibuka.'));
      (await this.finish(session, 'error', 'Browser login gagal dibuka.'));
      return;
    }
    if (session.finished) {
      session.handle = null;
      await handle.close().catch(() => {});
      return;
    }
    session.cdp = cdp;

    cdp.on('Page.screencastFrame', async (frame) => {
      void cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
      if (session.finished || session.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
      // Lewati frame bila klien lambat; frame berikutnya menyusul.
      if (ws.bufferedAmount > 2_000_000) return;
      session.lastFrameAt = Date.now();
      (await ws.send(JSON.stringify({ type: 'frame', data: frame.data })));
    });

    try {
      await cdp.send('Page.startScreencast', {
        format: 'jpeg',
        quality: 40,
        maxWidth: REMOTE_LOGIN_VIEWPORT.width,
        maxHeight: REMOTE_LOGIN_VIEWPORT.height,
        everyNthFrame: 1,
      });
    } catch {
      (await this.muse.markRemoteLoginError(accountId, 'Tayangan browser login gagal dimulai.'));
      (await this.finish(session, 'error', 'Tayangan browser login gagal dimulai.'));
      return;
    }
    if (session.finished) {
      session.handle = null;
      session.cdp = null;
      await handle.close().catch(() => {});
      return;
    }

    (await this.sendStatus(session, 'waiting'));
    // Screencast headless tidak selalu memancarkan frame untuk halaman
    // statis; bila tidak ada frame >2,5 dtk, kirim tangkapan layar CDP
    // sebagai frame cadangan agar klien selalu melihat halaman.
    session.frameTimer = setInterval(async () => {
      if (session.finished || Date.now() - session.lastFrameAt < 2500) return;
      void cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 40 })
        .then(async (shot) => {
          if (session.finished || session.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
          session.lastFrameAt = Date.now();
          (await ws.send(JSON.stringify({ type: 'frame', data: shot.data })));
        })
        .catch(() => {});
    }, 1000);
    session.timeoutTimer = setTimeout(async () => {
      (await this.muse.markRemoteLoginTimeout(accountId));
      (await this.finish(session, 'timeout', 'Login belum selesai dalam 10 menit. Coba lagi.'));
    }, this.timeoutMs);
    session.pollTimer = setInterval(async () => {
      void this.track(this.pollSession(session, handle.context));
    }, this.pollMs);
  }

  private async pollSession(session: RemoteSession, context: { cookies: () => Promise<Array<{ name: string; value: string }>> }): Promise<void> {
    if (session.finished) return;
    const cookies = await context.cookies().catch(() => []);
    if (!hasHatchSession(cookies)) return;
    // Cadangkan cookie sesi sebelum konteks ditutup (cookie sesi hilang
    // saat browser restart; verifikasi memulihkannya dari vault).
    (await this.muse.backupSessionCookies(session.accountId, cookies as Array<Record<string, unknown>>));
    // Sesi terbentuk: hentikan tayangan, tutup konteks, verifikasi akun.
    session.finished = true;
    this.clearTimers(session);
    await session.cdp?.send('Page.stopScreencast').catch(() => {});
    await session.handle?.close().catch(() => {});
    session.handle = null;
    session.cdp = null;
    try {
      // Verifikasi berjalan di latar belakang; pantau status akun
      // sampai final agar status WS yang dikirim jujur.
      let account = await this.muse.completeRemoteLogin(session.accountId, session.userId);
      const deadline = Date.now() + 6 * 60_000;
      while (account.status === 'verifying' && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 3000));
        account = (await this.muse.getAccount(session.accountId, session.userId)) ?? account;
      }
      this.sessions.delete(session.accountId);
      if (account.status === 'connected') {
        (await this.sendStatus(session, 'connected'));
      } else {
        (await this.sendStatus(session, 'error', account.lastError ?? 'Sesi belum terhubung. Coba login lagi.'));
      }
    } catch (err) {
      this.sessions.delete(session.accountId);
      (await this.sendStatus(session, 'error', err instanceof Error ? err.message : 'Verifikasi sesi gagal.'));
    }
    (await session.ws?.close(1000, 'login selesai'));
  }

  private async onClientMessage(session: RemoteSession, raw: string): Promise<void> {
    if (session.finished || !session.cdp) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    // Nilai input tidak pernah dicatat; hanya diteruskan ke halaman.
    try {
      if (msg.type === 'mouse') await this.dispatchMouse(session.cdp, msg);
      else if (msg.type === 'key') await this.dispatchKey(session.cdp, msg);
    } catch {
      // Input gagal diteruskan (halaman berpindah dsb.) — abaikan.
    }
  }

  private async dispatchMouse(cdp: CDPSession, msg: Record<string, unknown>): Promise<void> {
    const x = clamp(msg.x, 0, REMOTE_LOGIN_VIEWPORT.width);
    const y = clamp(msg.y, 0, REMOTE_LOGIN_VIEWPORT.height);
    const button = msg.button === 'right' || msg.button === 'middle' ? msg.button : 'left';
    switch (msg.event) {
      case 'pressed':
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 });
        break;
      case 'released':
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 });
        break;
      case 'moved':
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
        break;
      case 'wheel':
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseWheel', x, y, deltaX: 0, deltaY: clamp(msg.deltaY, -2000, 2000),
        });
        break;
      default:
        break;
    }
  }

  private async dispatchKey(cdp: CDPSession, msg: Record<string, unknown>): Promise<void> {
    const modifiers = clamp(msg.modifiers, 0, 15);
    const key = typeof msg.key === 'string' ? msg.key.slice(0, 32) : undefined;
    const code = typeof msg.code === 'string' ? msg.code.slice(0, 32) : undefined;
    if (msg.event === 'char') {
      const text = typeof msg.text === 'string' ? msg.text.slice(0, 8) : '';
      if (!text) return;
      await cdp.send('Input.dispatchKeyEvent', { type: 'char', text, modifiers });
      return;
    }
    if (msg.event !== 'down' && msg.event !== 'up') return;
    await cdp.send('Input.dispatchKeyEvent', {
      type: msg.event === 'down' ? 'keyDown' : 'keyUp',
      ...(key ? { key } : {}),
      ...(code ? { code } : {}),
      modifiers,
    });
  }

  private async sendStatus(session: RemoteSession, status: ServerStatus, message?: string): Promise<void> {
    const ws = session.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    (await ws.send(JSON.stringify({ type: 'status', status, ...(message ? { message } : {}) })));
  }

  private async finish(session: RemoteSession, status: ServerStatus, message?: string): Promise<void> {
    if (session.finished) return;
    session.finished = true;
    this.clearTimers(session);
    this.sessions.delete(session.accountId);
    (await this.sendStatus(session, status, message));
    const handle = session.handle;
    session.handle = null;
    session.cdp = null;
    if (handle) void this.track(handle.close().catch(() => {}));
    (await session.ws?.close(1000, 'sesi login berakhir'));
  }

  /** Buang sesi tanpa status akhir (digantikan / dibatalkan / kedaluwarsa). */
  private async discard(session: RemoteSession, markCancelled: boolean): Promise<void> {
    return this.track(this.discardInner(session, markCancelled));
  }

  private async discardInner(session: RemoteSession, markCancelled: boolean): Promise<void> {
    if (session.finished) return;
    session.finished = true;
    this.clearTimers(session);
    if (this.sessions.get(session.accountId) === session) this.sessions.delete(session.accountId);
    // Tandai batal sebelum menutup browser agar status akun tidak
    // tertinggal 'connecting' saat sesi sudah hilang dari peta.
    if (markCancelled) (await this.muse.markRemoteLoginCancelled(session.accountId));
    await session.cdp?.send('Page.stopScreencast').catch(() => {});
    await session.handle?.close().catch(() => {});
    session.handle = null;
    session.cdp = null;
    // Tutup WS sesi: hub menunggu koneksi WS selesai saat shutdown,
    // sesi yang dibuang tidak boleh meninggalkan WS menggantung.
    (await session.ws?.close(1000, 'sesi login berakhir'));
  }

  private clearTimers(session: RemoteSession): void {
    if (session.pollTimer) clearInterval(session.pollTimer);
    if (session.frameTimer) clearInterval(session.frameTimer);
    if (session.timeoutTimer) clearTimeout(session.timeoutTimer);
    if (session.pendingTimer) clearTimeout(session.pendingTimer);
    session.pollTimer = null;
    session.frameTimer = null;
    session.timeoutTimer = null;
    session.pendingTimer = null;
  }

  /**
   * Tutup semua sesi dan tunggu seluruh pekerjaan yang sedang berjalan
   * (peluncuran browser, polling yang menyelesaikan verifikasi,
   * penutupan handle) sebelum kembali — pemanggil menutup Muse/DB
   * sesudah ini, jadi tidak boleh ada pekerjaan yang tertinggal.
   */
  async closeAll(): Promise<void> {
    const all = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.allSettled(all.map(async (s) => (await this.discard(s, false))));
    while (this.work.size > 0) {
      await Promise.allSettled([...this.work]);
    }
  }
}
