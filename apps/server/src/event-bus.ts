// Bus event antar-instance (v0.17 Skala tahap 3).
// Tanpa REDIS_URL: bus lokal (satu proses, mode desktop/lokal).
// Dengan REDIS_URL: event disiarkan ke semua instance engine lewat
// Redis pub/sub; instance asal mengantar lokal dan mengabaikan
// gema pesannya sendiri (origin). Kunci ruang (room lock) memastikan
// satu ruang hanya diproses satu instance pada satu waktu.
import { randomUUID } from 'node:crypto';
import type { ClientEvent } from '@astamesh/core';

export interface BusEnvelope {
  origin: string;
  kind: 'broadcast' | 'user' | 'control';
  ev: ClientEvent;
  scopeWorkspaceId?: string;
  userId?: string;
  /** Kontrol hub lintas instance (stop ruang / batalkan run agent). */
  action?: 'stop-room' | 'cancel-agent';
  roomId?: string;
  agentId?: string;
}

export type BusHandler = (env: BusEnvelope) => void | Promise<void>;

export interface EventBus {
  readonly instanceId: string;
  readonly distributed: boolean;
  publishBroadcast(ev: ClientEvent, scopeWorkspaceId?: string): Promise<void>;
  publishToUser(userId: string, ev: ClientEvent): Promise<void>;
  publishControl(action: 'stop-room' | 'cancel-agent', target: { roomId?: string; agentId?: string }): Promise<void>;
  subscribe(handler: BusHandler): void;
  /** Kunci pemrosesan ruang; null bila dipegang instance lain. */
  acquireRoomLock(roomId: string): Promise<string | null>;
  releaseRoomLock(roomId: string, token: string): Promise<void>;
  /** Catat kehadiran koneksi WS (registry lintas instance). */
  presenceUp(connId: string, info: { userId: string; workspaceId: string }): Promise<void>;
  presenceDown(connId: string): Promise<void>;
  presenceCount(): Promise<number>;
  /** User dengan koneksi WS aktif saat ini (bukti kehadiran, bukan tebakan). */
  presenceUserIds(): Promise<Set<string>>;
  /**
   * Ruang yang sedang dibuka koneksi ini (v0.24.0 push): klien
   * melaporkan ruang aktifnya; null = tidak sedang melihat ruang mana
   * pun (tab tersembunyi / view lain). Dipakai push untuk menahan
   * notifikasi ruang yang sedang dilihat pengguna.
   */
  presenceSetActiveRoom(connId: string, roomId: string | null): Promise<void>;
  /** True bila user punya koneksi WS aktif yang sedang membuka ruang ini. */
  presenceViewingRoom(userId: string, roomId: string): Promise<boolean>;
  close(): Promise<void>;
}

const EVENTS_CHANNEL = 'astamesh:events';
const LOCK_TTL_MS = 30_000;
const LOCK_RENEW_MS = 10_000;
const PRESENCE_TTL_S = 45;

class LocalBus implements EventBus {
  readonly instanceId = randomUUID();
  readonly distributed = false;
  private handlers: BusHandler[] = [];
  private presence = new Map<string, { userId: string; workspaceId: string; activeRoomId: string | null }>();

  async publishBroadcast(ev: ClientEvent, scopeWorkspaceId?: string): Promise<void> {
    await this.deliver({ origin: this.instanceId, kind: 'broadcast', ev, scopeWorkspaceId });
  }

  async publishToUser(userId: string, ev: ClientEvent): Promise<void> {
    await this.deliver({ origin: this.instanceId, kind: 'user', ev, userId });
  }

  async publishControl(action: 'stop-room' | 'cancel-agent', target: { roomId?: string; agentId?: string }): Promise<void> {
    await this.deliver({ origin: this.instanceId, kind: 'control', ev: { type: 'error', roomId: null, message: '' }, action, ...target });
  }

  subscribe(handler: BusHandler): void {
    this.handlers.push(handler);
  }

  private async deliver(env: BusEnvelope): Promise<void> {
    for (const h of this.handlers) await h(env);
  }

  async acquireRoomLock(): Promise<string> {
    // Satu proses: antrean hub per ruang sudah menserialisasi.
    return 'local';
  }

  async releaseRoomLock(): Promise<void> {}

  async presenceUp(connId: string, info: { userId: string; workspaceId: string }): Promise<void> {
    this.presence.set(connId, { ...info, activeRoomId: null });
  }

  async presenceDown(connId: string): Promise<void> {
    this.presence.delete(connId);
  }

  async presenceSetActiveRoom(connId: string, roomId: string | null): Promise<void> {
    const entry = this.presence.get(connId);
    if (entry) entry.activeRoomId = roomId;
  }

  async presenceViewingRoom(userId: string, roomId: string): Promise<boolean> {
    for (const p of this.presence.values()) {
      if (p.userId === userId && p.activeRoomId === roomId) return true;
    }
    return false;
  }

  async presenceCount(): Promise<number> {
    return this.presence.size;
  }

  async presenceUserIds(): Promise<Set<string>> {
    return new Set([...this.presence.values()].map((p) => p.userId));
  }

  async close(): Promise<void> {}
}

type RedisClient = import('ioredis').Redis;

class RedisBus implements EventBus {
  readonly instanceId = randomUUID();
  readonly distributed = true;
  private handlers: BusHandler[] = [];
  private renewals = new Map<string, NodeJS.Timeout>();
  private presenceTimers = new Map<string, NodeJS.Timeout>();
  /** Info presence koneksi lokal (sumber nilai Redis; timer menulis ulang nilai terkini). */
  private presenceInfo = new Map<string, { userId: string; workspaceId: string; activeRoomId: string | null }>();

  constructor(
    private readonly pub: RedisClient,
    private readonly sub: RedisClient,
  ) {
    sub.on('message', (channel: string, raw: string) => {
      if (channel !== EVENTS_CHANNEL) return;
      let env: BusEnvelope;
      try {
        env = JSON.parse(raw) as BusEnvelope;
      } catch {
        return;
      }
      if (env.origin === this.instanceId) return; // sudah diantar lokal
      void this.deliver(env);
    });
  }

  static async connect(url: string): Promise<RedisBus> {
    const mod = (await import('ioredis')) as unknown as { default: new (url: string, opts: Record<string, unknown>) => RedisClient };
    const Redis = mod.default;
    const pub = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 3 });
    const sub = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 3 });
    await pub.connect();
    await sub.connect();
    await sub.subscribe(EVENTS_CHANNEL);
    return new RedisBus(pub, sub);
  }

  async publishBroadcast(ev: ClientEvent, scopeWorkspaceId?: string): Promise<void> {
    const env: BusEnvelope = { origin: this.instanceId, kind: 'broadcast', ev, scopeWorkspaceId };
    await this.deliver(env);
    await this.publishRemote(env);
  }

  async publishToUser(userId: string, ev: ClientEvent): Promise<void> {
    const env: BusEnvelope = { origin: this.instanceId, kind: 'user', ev, userId };
    await this.deliver(env);
    await this.publishRemote(env);
  }

  async publishControl(action: 'stop-room' | 'cancel-agent', target: { roomId?: string; agentId?: string }): Promise<void> {
    const env: BusEnvelope = { origin: this.instanceId, kind: 'control', ev: { type: 'error', roomId: null, message: '' }, action, ...target };
    await this.deliver(env);
    await this.publishRemote(env);
  }

  /** Publish lintas instance tidak boleh menjatuhkan engine (Redis
   * putus/penutupan): pengantaran lokal sudah terjadi; kegagalan
   * dicatat saja. */
  private async publishRemote(env: BusEnvelope): Promise<void> {
    try {
      await this.pub.publish(EVENTS_CHANNEL, JSON.stringify(env));
    } catch (err) {
      console.error(`[bus] publish ${env.kind} gagal: ${String(err).slice(0, 200)}`);
    }
  }

  subscribe(handler: BusHandler): void {
    this.handlers.push(handler);
  }

  private async deliver(env: BusEnvelope): Promise<void> {
    for (const h of this.handlers) {
      try {
        await h(env);
      } catch (err) {
        console.error(`[bus] handler gagal: ${String(err).slice(0, 200)}`);
      }
    }
  }

  async acquireRoomLock(roomId: string): Promise<string | null> {
    const token = randomUUID();
    const key = `astamesh:roomlock:${roomId}`;
    let ok: string | null;
    try {
      ok = await this.pub.set(key, token, 'PX', LOCK_TTL_MS, 'NX');
    } catch {
      return null; // Redis gangguan: pemanggil mempolling ulang.
    }
    if (ok !== 'OK') return null;
    const timer = setInterval(() => {
      void this.pub
        .eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end", 1, key, token, String(LOCK_TTL_MS))
        .catch(() => {});
    }, LOCK_RENEW_MS);
    timer.unref();
    this.renewals.set(roomId, timer);
    return token;
  }

  async releaseRoomLock(roomId: string, token: string): Promise<void> {
    const timer = this.renewals.get(roomId);
    if (timer) {
      clearInterval(timer);
      this.renewals.delete(roomId);
    }
    await this.pub
      .eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", 1, `astamesh:roomlock:${roomId}`, token)
      .catch(() => {});
  }

  async presenceUp(connId: string, info: { userId: string; workspaceId: string }): Promise<void> {
    const key = `astamesh:presence:${this.instanceId}:${connId}`;
    this.presenceInfo.set(connId, { ...info, activeRoomId: null });
    const write = () => {
      const current = this.presenceInfo.get(connId);
      if (!current) return;
      void this.pub.set(key, JSON.stringify(current), 'EX', PRESENCE_TTL_S).catch(() => {});
    };
    write();
    const timer = setInterval(write, (PRESENCE_TTL_S * 1000) / 3);
    timer.unref();
    this.presenceTimers.set(connId, timer);
  }

  async presenceDown(connId: string): Promise<void> {
    const timer = this.presenceTimers.get(connId);
    if (timer) {
      clearInterval(timer);
      this.presenceTimers.delete(connId);
    }
    this.presenceInfo.delete(connId);
    await this.pub.del(`astamesh:presence:${this.instanceId}:${connId}`).catch(() => {});
  }

  async presenceSetActiveRoom(connId: string, roomId: string | null): Promise<void> {
    const entry = this.presenceInfo.get(connId);
    if (!entry) return;
    entry.activeRoomId = roomId;
    await this.pub
      .set(`astamesh:presence:${this.instanceId}:${connId}`, JSON.stringify(entry), 'EX', PRESENCE_TTL_S)
      .catch(() => {});
  }

  async presenceViewingRoom(userId: string, roomId: string): Promise<boolean> {
    try {
      let cursor = '0';
      do {
        const [next, keys] = await this.pub.scan(cursor, 'MATCH', 'astamesh:presence:*', 'COUNT', 200);
        cursor = next;
        if (keys.length > 0) {
          const values = await this.pub.mget(...keys);
          for (const v of values) {
            if (!v) continue;
            try {
              const info = JSON.parse(v) as { userId?: string; activeRoomId?: string | null };
              if (info.userId === userId && info.activeRoomId === roomId) return true;
            } catch { /* abaikan nilai rusak */ }
          }
        }
      } while (cursor !== '0');
    } catch { /* Redis tak terjangkau: tidak ada bukti sedang melihat */ }
    return false;
  }

  async presenceCount(): Promise<number> {
    try {
      let cursor = '0';
      let count = 0;
      do {
        const [next, keys] = await this.pub.scan(cursor, 'MATCH', 'astamesh:presence:*', 'COUNT', 200);
        cursor = next;
        count += keys.length;
      } while (cursor !== '0');
      return count;
    } catch {
      return 0;
    }
  }

  async presenceUserIds(): Promise<Set<string>> {
    const out = new Set<string>();
    try {
      let cursor = '0';
      do {
        const [next, keys] = await this.pub.scan(cursor, 'MATCH', 'astamesh:presence:*', 'COUNT', 200);
        cursor = next;
        if (keys.length > 0) {
          const values = await this.pub.mget(...keys);
          for (const v of values) {
            if (!v) continue;
            try {
              const info = JSON.parse(v) as { userId?: string };
              if (info.userId) out.add(info.userId);
            } catch { /* abaikan nilai rusak */ }
          }
        }
      } while (cursor !== '0');
    } catch { /* Redis tak terjangkau: tidak ada bukti online */ }
    return out;
  }

  async close(): Promise<void> {
    for (const t of this.renewals.values()) clearInterval(t);
    for (const t of this.presenceTimers.values()) clearInterval(t);
    this.renewals.clear();
    this.presenceTimers.clear();
    await this.sub.quit().catch(() => {});
    await this.pub.quit().catch(() => {});
  }
}

export async function createEventBus(redisUrl?: string): Promise<EventBus> {
  if (!redisUrl) return new LocalBus();
  return RedisBus.connect(redisUrl);
}
