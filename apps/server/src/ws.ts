// WebSocket hub: clients subscribe to rooms; server pushes StreamEvents.
import type { IncomingMessage, Server } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type { ClientEvent } from '@astamesh/core';
import { authenticate, type AuthContext } from './auth.js';
import type { Db } from './db.js';
import type { Hub } from './hub.js';
import { listAgents } from './store.js';

interface Client {
  ws: WebSocket;
  auth: AuthContext;
  rooms: Set<string>;
}

export class WsHub {
  private clients = new Set<Client>();
  private wss: WebSocketServer;

  constructor(
    server: Server,
    private db: Db,
    private hub: Hub,
  ) {
    this.wss = new WebSocketServer({ noServer: true });
    server.on('upgrade', (req: IncomingMessage, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }
      const token = url.searchParams.get('token') ?? undefined;
      const auth = authenticate(this.db, token);
      if (!auth) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.onConnect(ws, auth);
      });
    });
  }

  private onConnect(ws: WebSocket, auth: AuthContext): void {
    const client: Client = { ws, auth, rooms: new Set() };
    this.clients.add(client);
    this.send(ws, {
      type: 'presence',
      agents: listAgents(this.db).map((a) => ({ agentId: a.id, status: a.status })),
    });
    ws.on('message', (data) => {
      void this.onClientMessage(client, String(data));
    });
    ws.on('close', () => this.clients.delete(client));
    ws.on('error', () => this.clients.delete(client));
  }

  private async onClientMessage(client: Client, raw: string): Promise<void> {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = String(msg.type ?? '');
    if (type === 'room.subscribe' && typeof msg.roomId === 'string') {
      client.rooms.add(msg.roomId);
    } else if (type === 'room.unsubscribe' && typeof msg.roomId === 'string') {
      client.rooms.delete(msg.roomId);
    } else if (type === 'room.typing' && typeof msg.roomId === 'string') {
      this.broadcast({
        type: 'room.typing',
        roomId: msg.roomId,
        agentId: client.auth.agentId,
        typing: msg.typing === true,
      });
    } else if (type === 'message.send' && typeof msg.roomId === 'string' && typeof msg.text === 'string') {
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

  broadcast(ev: ClientEvent): void {
    const roomId = 'roomId' in ev ? ev.roomId : null;
    for (const client of this.clients) {
      if (roomId && !client.rooms.has(roomId) && ev.type !== 'approval.requested') continue;
      this.send(client.ws, ev);
    }
  }

  close(): void {
    for (const client of this.clients) client.ws.close();
    this.wss.close();
  }
}
