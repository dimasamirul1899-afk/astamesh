// WebSocket hub: clients subscribe to rooms; server pushes StreamEvents.
// Tenancy: a connection is bound to the session's active workspace —
// events never cross workspace boundaries.
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type { ClientEvent } from '@astamesh/core';
import { authenticate, type AuthContext } from './auth.js';
import type { Db } from './db.js';
import type { DeviceHub } from './devices.js';
import type { EventBus } from './event-bus.js';
import type { Hub } from './hub.js';
import type { RemoteLoginManager } from './muse-remote-login.js';
import type { RateLimiters } from './rate-limit.js';
import { ensureRoomAccess, getAgent, getRoom, listAgents } from './store.js';
import { dmAccess } from './friends.js';

interface Client {
  ws: WebSocket;
  connId: string;
  /** Antrean pesan per koneksi: subscribe sebelum typing/message berikutnya. */
  chain: Promise<void>;
  token: string;
  auth: AuthContext;
  rooms: Set<string>;
}

export class WsHub {
  private clients = new Set<Client>();
  private wss: WebSocketServer;
  private roomWsCache = new Map<string, string>();
  /** Metadata ruang untuk penyaringan event DM (kind + pasangan). */
  private roomMetaCache = new Map<string, { workspaceId: string; kind: 'room' | 'dm'; dmPairKey: string | null }>();
  private agentWsCache = new Map<string, string>();
  // Cache auth WS 30 detik: refreshAuth berjalan per pesan klien dan
  // authenticate() menyentuh beberapa query; di bawah beban konkuren
  // itu menjadi antrean pool DB. Perubahan sesi/workspace tetap
  // terdeteksi paling lambat 30 detik (refreshAuth membandingkan
  // konteks hasil autentikasi ulang dengan konteks koneksi).
  private authCache = new Map<string, { auth: AuthContext; at: number }>();

  private async authenticateCached(token: string | undefined): Promise<AuthContext | null> {
    if (!token) return null;
    const hit = this.authCache.get(token);
    if (hit && Date.now() - hit.at < 30_000) return hit.auth;
    const auth = await authenticate(this.db, token);
    if (auth) {
      if (this.authCache.size > 5000) this.authCache.clear();
      this.authCache.set(token, { auth, at: Date.now() });
    } else {
      this.authCache.delete(token);
    }
    return auth;
  }

  constructor(
    server: Server,
    private db: Db,
    private hub: Hub,
    private devices?: DeviceHub,
    private remoteLogin?: RemoteLoginManager,
    private bus?: EventBus,
    private rateLimiters?: RateLimiters,
  ) {
    // Event dari instance lain (Redis) diantar ke klien lokal di sini;
    // event asal instance ini juga melewati handler yang sama.
    this.bus?.subscribe(async (env) => {
      if (env.kind === 'broadcast') await this.deliverLocal(env.ev, env.scopeWorkspaceId);
      else if (env.kind === 'user' && env.userId) await this.deliverToUserLocal(env.userId, env.ev);
    });
    // permessage-deflate: frame teks besar (delta agent) terkompresi.
    this.wss = new WebSocketServer({ noServer: true, perMessageDeflate: { threshold: 1024 } });
    server.on('upgrade', async (req: IncomingMessage, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname === '/ws/device') {
        // Kanal perangkat: auth device token (header Authorization atau ?token=).
        const header = req.headers.authorization;
        const token =
          (header?.startsWith('Bearer ') ? header.slice(7) : undefined) ??
          (await url.searchParams.get('token')) ??
          undefined;
        const device = (await this.devices?.store.authenticateDevice(token));
        if (!this.devices || !device) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        this.wss.handleUpgrade(req, socket, head, async (ws) => {
          (await this.devices!.onDeviceConnect(ws, device));
        });
        return;
      }
      const museLogin = /^\/ws\/muse-login\/([^/]+)$/.exec(url.pathname);
      if (museLogin) {
        // Login Muse jarak jauh: hanya sesi pengguna (bukan token agent),
        // dan hanya untuk akun milik user itu (dicek lagi di attach).
        const token = (await url.searchParams.get('token')) ?? undefined;
        const auth = (await authenticate(this.db, token));
        if (!this.remoteLogin || !token || !auth || !auth.sessionId) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        const accountId = decodeURIComponent(museLogin[1]);
        this.wss.handleUpgrade(req, socket, head, async (ws) => {
          void this.remoteLogin!.attach(ws, accountId, auth.userId);
        });
        return;
      }
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }
      const token = (await url.searchParams.get('token')) ?? undefined;
      const auth = (await this.authenticateCached(token));
      if (!token || !auth) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, async (ws) => {
        (await this.onConnect(ws, token, auth));
      });
    });
  }

  private async onConnect(ws: WebSocket, token: string, auth: AuthContext): Promise<void> {
    const client: Client = { ws, connId: randomUUID(), token, auth, rooms: new Set(), chain: Promise.resolve() };
    this.clients.add(client);
    void this.bus?.presenceUp(client.connId, { userId: auth.userId, workspaceId: auth.workspaceId });
    // Handler dipasang sebelum await pertama: frame yang tiba selama
    // presence dikirim tidak boleh hilang (EventEmitter tanpa listener).
    ws.on('message', (data) => {
      client.chain = client.chain.then(() => this.onClientMessage(client, String(data))).catch(() => {});
    });
    const drop = () => {
      this.clients.delete(client);
      void this.bus?.presenceDown(client.connId);
    };
    ws.on('close', drop);
    ws.on('error', drop);
    (await this.send(ws, {
            type: 'presence',
            agents: (await listAgents(this.db, auth.workspaceId)).map((a) => ({ agentId: a.id, status: a.status })),
          }));
  }

  /** A socket must never outlive its credentials or retain another workspace's subscriptions. */
  private async refreshAuth(client: Client): Promise<boolean> {
    if (client.ws.readyState !== WebSocket.OPEN) return false;
    // refreshAuth tidak memakai cache: penurunan peran / ganti
    // workspace harus berlaku pada pesan berikutnya.
    const auth = (await authenticate(this.db, client.token));
    if (!auth || auth.workspaceId !== client.auth.workspaceId ||
        auth.userId !== client.auth.userId || auth.agentId !== client.auth.agentId) {
      this.clients.delete(client);
      void this.bus?.presenceDown(client.connId);
      client.rooms.clear();
      (await client.ws.close(4003, 'sesi atau workspace berubah; hubungkan ulang'));
      return false;
    }
    client.auth = auth;
    return true;
  }

  private async onClientMessage(client: Client, raw: string): Promise<void> {
    const t0 = Date.now();
    if (!(await this.refreshAuth(client))) return;
    if (process.env.ASTAMESH_WS_TIMING === '1' && Date.now() - t0 > 1000) {
      console.log(`[ws-timing] refreshAuth ${Date.now() - t0}ms`);
    }
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = String(msg.type ?? '');
    if (type === 'room.subscribe' && typeof msg.roomId === 'string') {
      const room = (await getRoom(this.db, msg.roomId));
      if (process.env.ASTAMESH_WS_TIMING === '1' && Date.now() - t0 > 1000) {
        console.log(`[ws-timing] subscribe total ${Date.now() - t0}ms`);
      }
      // DM: pasangan DM boleh subscribe lintas workspace (baca riwayat).
      const dmOk = room?.kind === 'dm' && (await dmAccess(this.db, room, client.auth.userId)) !== null;
      if (!room || (!dmOk && room.workspaceId !== client.auth.workspaceId)) {
        (await this.send(client.ws, { type: 'error', roomId: msg.roomId, message: 'room tidak ditemukan' }));
        return;
      }
      client.rooms.add(msg.roomId);
      (await this.send(client.ws, { type: 'room.subscribed', roomId: msg.roomId }));
    } else if (type === 'room.unsubscribe' && typeof msg.roomId === 'string') {
      (await client.rooms.delete(msg.roomId));
    } else if (type === 'room.typing' && typeof msg.roomId === 'string') {
      if (!client.rooms.has(msg.roomId)) return;
      (await this.broadcast({
                type: 'room.typing',
                roomId: msg.roomId,
                agentId: client.auth.agentId,
                typing: msg.typing === true,
              }));
    } else if (type === 'message.send' && typeof msg.roomId === 'string' && typeof msg.text === 'string') {
      if (this.rateLimiters && !this.rateLimiters.message.allow(client.auth.userId)) {
        (await this.send(client.ws, { type: 'error', roomId: msg.roomId, message: 'terlalu banyak pesan. Coba lagi sebentar lagi.' }));
        return;
      }
      const room = (await getRoom(this.db, msg.roomId));
      if (room?.kind === 'dm') {
        const access = await dmAccess(this.db, room, client.auth.userId);
        if (!access) {
          (await this.send(client.ws, { type: 'error', roomId: msg.roomId, message: 'room tidak ditemukan' }));
          return;
        }
        if (!access.canSend) {
          (await this.send(client.ws, { type: 'error', roomId: msg.roomId, message: 'Kalian tidak lagi berteman — pesan tidak bisa dikirim, riwayat tetap bisa dibaca.' }));
          return;
        }
      } else {
        if (!room || room.workspaceId !== client.auth.workspaceId) {
          (await this.send(client.ws, { type: 'error', roomId: msg.roomId, message: 'room tidak ditemukan' }));
          return;
        }
        if (client.auth.workspaceRole !== 'owner' && !(await ensureRoomAccess(this.db, msg.roomId, client.auth.agentId))) {
          (await this.send(client.ws, { type: 'error', roomId: msg.roomId, message: 'Ruang pribadi agent lain — kamu bukan pesertanya.' }));
          return;
        }
      }
      try {
        await this.hub.postMessage(msg.roomId, client.auth.agentId, {
          kind: 'chat',
          text: msg.text,
          replyTo: typeof msg.replyTo === 'string' ? msg.replyTo : null,
        });
      } catch (err) {
        (await this.send(client.ws, { type: 'error', roomId: msg.roomId, message: String(err) }));
      }
    }
  }

  private async send(ws: WebSocket, ev: ClientEvent): Promise<void> {
    if (ws.readyState === WebSocket.OPEN) (await ws.send(JSON.stringify(ev)));
  }

  private async roomMeta(roomId: string): Promise<{ workspaceId: string; kind: 'room' | 'dm'; dmPairKey: string | null } | null> {
    const cached = this.roomMetaCache.get(roomId);
    if (cached) return cached;
    const room = (await getRoom(this.db, roomId));
    if (!room) return null;
    const meta = { workspaceId: room.workspaceId, kind: room.kind === 'dm' ? 'dm' as const : 'room' as const, dmPairKey: room.dmPairKey ?? null };
    this.roomMetaCache.set(roomId, meta);
    this.roomWsCache.set(roomId, room.workspaceId);
    return meta;
  }

  private async roomWorkspace(roomId: string): Promise<string | null> {
    const meta = await this.roomMeta(roomId);
    return meta ? meta.workspaceId : null;
  }

  private async agentWorkspace(agentId: string): Promise<string | null> {
    const cached = this.agentWsCache.get(agentId);
    if (cached) return cached;
    const agent = (await getAgent(this.db, agentId));
    if (!agent) return null;
    this.agentWsCache.set(agentId, agent.workspaceId);
    return agent.workspaceId;
  }

  /** Workspace an event belongs to (null = not tenant-scoped). */
  private async eventWorkspace(ev: ClientEvent): Promise<string | null> {
    if (ev.type === 'memory.written') return ev.item.workspaceId;
    if (ev.type === 'agent.status') return (await this.agentWorkspace(ev.agentId));
    if (ev.type === 'approval.requested' || ev.type === 'approval.decided') return ev.approval.workspaceId;
    if ('roomId' in ev && ev.roomId) return (await this.roomWorkspace(ev.roomId));
    return null;
  }

  /** Kirim event hanya ke sesi milik satu user (event perangkat & remote). */
  async sendToUser(userId: string, ev: ClientEvent): Promise<void> {
    if (this.bus) return this.bus.publishToUser(userId, ev);
    return this.deliverToUserLocal(userId, ev);
  }

  private async deliverToUserLocal(userId: string, ev: ClientEvent): Promise<void> {
    for (const client of this.clients) {
      if (client.auth.userId === userId && (await this.refreshAuth(client))) (await this.send(client.ws, ev));
    }
  }

  async broadcast(ev: ClientEvent, scopeWorkspaceId?: string): Promise<void> {
    if (this.bus) return this.bus.publishBroadcast(ev, scopeWorkspaceId);
    return this.deliverLocal(ev, scopeWorkspaceId);
  }

  private async deliverLocal(ev: ClientEvent, scopeWorkspaceId?: string): Promise<void> {
    const evWs = scopeWorkspaceId ?? (await this.eventWorkspace(ev));
    // B02: event yang semestinya terbatas workspace dibuang bila konteksnya
    // hilang — jangan pernah disiarkan ke semua workspace.
    if (ev.type === 'agent.deleted' && !evWs) return;
    const roomId = 'roomId' in ev ? ev.roomId : null;
    const roomScoped =
      ev.type === 'message.created' ||
      ev.type === 'message.delta' ||
      ev.type === 'message.done' ||
      ev.type === 'routing.decided' ||
      ev.type === 'task.updated' ||
      ev.type === 'handoff.updated' ||
      ev.type === 'member.paused' ||
      ev.type === 'room.typing' ||
      ev.type === 'error';
    // Event DM hanya untuk dua pengguna pasangannya — tidak pernah
    // disiarkan berdasarkan workspace (DM tidak punya workspace).
    let dmPair: [string, string] | null = null;
    if (roomId) {
      const meta = await this.roomMeta(roomId);
      if (meta?.kind === 'dm' && meta.dmPairKey) {
        const parts = meta.dmPairKey.split(':');
        if (parts.length === 2) dmPair = [parts[0], parts[1]];
      }
    }
    for (const client of this.clients) {
      if (dmPair) {
        if (!dmPair.includes(client.auth.userId)) continue;
      } else if (evWs && client.auth.workspaceId !== evWs) continue;
      if (roomScoped && roomId && !client.rooms.has(roomId)) continue;
      if (!(await this.refreshAuth(client))) continue;
      (await this.send(client.ws, ev));
    }
  }

  private closePromise: Promise<void> | null = null;

  /**
   * Tutup hub dan tunggu sesi login jarak jauh selesai (termasuk
   * peluncuran/verifikasi yang sedang berjalan) sebelum kembali —
   * pemanggil menutup Muse/DB sesudah ini.
   */
  async close(): Promise<void> {
    if (!this.closePromise) {
      this.closePromise = (async () => {
        for (const client of this.clients) (await client.ws.close());
        await this.remoteLogin?.closeAll();
        for (const client of this.clients) client.ws.terminate();
        this.clients.clear();
        // Koneksi WS lain (login Muse, perangkat) juga diakhiri agar
        // wss.close() tidak menunggu klien yang tidak pernah pergi.
        for (const ws of this.wss.clients) ws.terminate();
        await new Promise<void>(async (resolve) => (await this.wss.close(() => resolve())));
      })();
    }
    return this.closePromise;
  }
}
