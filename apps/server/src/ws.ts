// WebSocket hub: clients subscribe to rooms; server pushes StreamEvents.
// Tenancy: a connection is bound to the session's active workspace —
// events never cross workspace boundaries.
import type { IncomingMessage, Server } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type { ClientEvent } from '@astamesh/core';
import { authenticate, type AuthContext } from './auth.js';
import type { Db } from './db.js';
import type { DeviceHub } from './devices.js';
import type { Hub } from './hub.js';
import type { RemoteLoginManager } from './muse-remote-login.js';
import { ensureRoomAccess, getAgent, getRoom, listAgents } from './store.js';

interface Client {
  ws: WebSocket;
  token: string;
  auth: AuthContext;
  rooms: Set<string>;
}

export class WsHub {
  private clients = new Set<Client>();
  private wss: WebSocketServer;
  private roomWsCache = new Map<string, string>();
  private agentWsCache = new Map<string, string>();

  constructor(
    server: Server,
    private db: Db,
    private hub: Hub,
    private devices?: DeviceHub,
    private remoteLogin?: RemoteLoginManager,
  ) {
    this.wss = new WebSocketServer({ noServer: true });
    server.on('upgrade', (req: IncomingMessage, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname === '/ws/device') {
        // Kanal perangkat: auth device token (header Authorization atau ?token=).
        const header = req.headers.authorization;
        const token =
          (header?.startsWith('Bearer ') ? header.slice(7) : undefined) ??
          url.searchParams.get('token') ??
          undefined;
        const device = this.devices?.store.authenticateDevice(token);
        if (!this.devices || !device) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        this.wss.handleUpgrade(req, socket, head, (ws) => {
          this.devices!.onDeviceConnect(ws, device);
        });
        return;
      }
      const museLogin = /^\/ws\/muse-login\/([^/]+)$/.exec(url.pathname);
      if (museLogin) {
        // Login Muse jarak jauh: hanya sesi pengguna (bukan token agent),
        // dan hanya untuk akun milik user itu (dicek lagi di attach).
        const token = url.searchParams.get('token') ?? undefined;
        const auth = authenticate(this.db, token);
        if (!this.remoteLogin || !token || !auth || !auth.sessionId) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        const accountId = decodeURIComponent(museLogin[1]);
        this.wss.handleUpgrade(req, socket, head, (ws) => {
          void this.remoteLogin!.attach(ws, accountId, auth.userId);
        });
        return;
      }
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }
      const token = url.searchParams.get('token') ?? undefined;
      const auth = authenticate(this.db, token);
      if (!token || !auth) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.onConnect(ws, token, auth);
      });
    });
  }

  private onConnect(ws: WebSocket, token: string, auth: AuthContext): void {
    const client: Client = { ws, token, auth, rooms: new Set() };
    this.clients.add(client);
    this.send(ws, {
      type: 'presence',
      agents: listAgents(this.db, auth.workspaceId).map((a) => ({ agentId: a.id, status: a.status })),
    });
    ws.on('message', (data) => {
      void this.onClientMessage(client, String(data));
    });
    ws.on('close', () => this.clients.delete(client));
    ws.on('error', () => this.clients.delete(client));
  }

  /** A socket must never outlive its credentials or retain another workspace's subscriptions. */
  private refreshAuth(client: Client): boolean {
    if (client.ws.readyState !== WebSocket.OPEN) return false;
    const auth = authenticate(this.db, client.token);
    if (!auth || auth.workspaceId !== client.auth.workspaceId ||
        auth.userId !== client.auth.userId || auth.agentId !== client.auth.agentId) {
      this.clients.delete(client);
      client.rooms.clear();
      client.ws.close(4003, 'sesi atau workspace berubah; hubungkan ulang');
      return false;
    }
    client.auth = auth;
    return true;
  }

  private async onClientMessage(client: Client, raw: string): Promise<void> {
    if (!this.refreshAuth(client)) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = String(msg.type ?? '');
    if (type === 'room.subscribe' && typeof msg.roomId === 'string') {
      const room = getRoom(this.db, msg.roomId);
      if (!room || room.workspaceId !== client.auth.workspaceId) {
        this.send(client.ws, { type: 'error', roomId: msg.roomId, message: 'room tidak ditemukan' });
        return;
      }
      client.rooms.add(msg.roomId);
    } else if (type === 'room.unsubscribe' && typeof msg.roomId === 'string') {
      client.rooms.delete(msg.roomId);
    } else if (type === 'room.typing' && typeof msg.roomId === 'string') {
      if (!client.rooms.has(msg.roomId)) return;
      this.broadcast({
        type: 'room.typing',
        roomId: msg.roomId,
        agentId: client.auth.agentId,
        typing: msg.typing === true,
      });
    } else if (type === 'message.send' && typeof msg.roomId === 'string' && typeof msg.text === 'string') {
      const room = getRoom(this.db, msg.roomId);
      if (!room || room.workspaceId !== client.auth.workspaceId) {
        this.send(client.ws, { type: 'error', roomId: msg.roomId, message: 'room tidak ditemukan' });
        return;
      }
      if (client.auth.workspaceRole !== 'owner' && !ensureRoomAccess(this.db, msg.roomId, client.auth.agentId)) {
        this.send(client.ws, { type: 'error', roomId: msg.roomId, message: 'Ruang pribadi agent lain — kamu bukan pesertanya.' });
        return;
      }
      try {
        await this.hub.postMessage(msg.roomId, client.auth.agentId, {
          kind: 'chat',
          text: msg.text,
          replyTo: typeof msg.replyTo === 'string' ? msg.replyTo : null,
        });
      } catch (err) {
        this.send(client.ws, { type: 'error', roomId: msg.roomId, message: String(err) });
      }
    }
  }

  private send(ws: WebSocket, ev: ClientEvent): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(ev));
  }

  private roomWorkspace(roomId: string): string | null {
    const cached = this.roomWsCache.get(roomId);
    if (cached) return cached;
    const room = getRoom(this.db, roomId);
    if (!room) return null;
    this.roomWsCache.set(roomId, room.workspaceId);
    return room.workspaceId;
  }

  private agentWorkspace(agentId: string): string | null {
    const cached = this.agentWsCache.get(agentId);
    if (cached) return cached;
    const agent = getAgent(this.db, agentId);
    if (!agent) return null;
    this.agentWsCache.set(agentId, agent.workspaceId);
    return agent.workspaceId;
  }

  /** Workspace an event belongs to (null = not tenant-scoped). */
  private eventWorkspace(ev: ClientEvent): string | null {
    if (ev.type === 'memory.written') return ev.item.workspaceId;
    if (ev.type === 'agent.status') return this.agentWorkspace(ev.agentId);
    if (ev.type === 'approval.requested' || ev.type === 'approval.decided') return ev.approval.workspaceId;
    if ('roomId' in ev && ev.roomId) return this.roomWorkspace(ev.roomId);
    return null;
  }

  /** Kirim event hanya ke sesi milik satu user (event perangkat & remote). */
  sendToUser(userId: string, ev: ClientEvent): void {
    for (const client of this.clients) {
      if (client.auth.userId === userId && this.refreshAuth(client)) this.send(client.ws, ev);
    }
  }

  broadcast(ev: ClientEvent, scopeWorkspaceId?: string): void {
    const evWs = scopeWorkspaceId ?? this.eventWorkspace(ev);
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
    for (const client of this.clients) {
      if (evWs && client.auth.workspaceId !== evWs) continue;
      if (roomScoped && roomId && !client.rooms.has(roomId)) continue;
      if (!this.refreshAuth(client)) continue;
      this.send(client.ws, ev);
    }
  }

  private closePromise: Promise<void> | null = null;

  /**
   * Tutup hub dan tunggu sesi login jarak jauh selesai (termasuk
   * peluncuran/verifikasi yang sedang berjalan) sebelum kembali —
   * pemanggil menutup Muse/DB sesudah ini.
   */
  close(): Promise<void> {
    if (!this.closePromise) {
      this.closePromise = (async () => {
        for (const client of this.clients) client.ws.close();
        await this.remoteLogin?.closeAll();
        for (const client of this.clients) client.ws.terminate();
        this.clients.clear();
        // Koneksi WS lain (login Muse, perangkat) juga diakhiri agar
        // wss.close() tidak menunggu klien yang tidak pernah pergi.
        for (const ws of this.wss.clients) ws.terminate();
        await new Promise<void>((resolve) => this.wss.close(() => resolve()));
      })();
    }
    return this.closePromise;
  }
}
