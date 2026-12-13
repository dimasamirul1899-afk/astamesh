// App assembly: Fastify + Hub + WS. Used by main.ts and by tests.
import Fastify, { type FastifyInstance } from 'fastify';
import type { ClientEvent } from '@astamesh/core';
import { openDb, type Db } from './db.js';
import { Hub } from './hub.js';
import { registerRoutes } from './routes.js';
import { ensureUserAgent } from './store.js';
import { Vault } from './vault.js';
import { WsHub } from './ws.js';

export interface AppOptions {
  dbPath: string;
  passphrase: string;
  logger?: boolean;
}

export interface BuiltApp {
  app: FastifyInstance;
  db: Db;
  vault: Vault;
  hub: Hub;
  ws: WsHub;
  close: () => Promise<void>;
}

export function buildApp(opts: AppOptions): BuiltApp {
  const db = openDb(opts.dbPath);
  const vault = Vault.open(db, opts.passphrase);
  ensureUserAgent(db);

  const app = Fastify({ logger: opts.logger ?? false });
  // Treat empty JSON bodies as {} (POST actions like /start send no body).
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const text = typeof body === 'string' ? body : '';
    if (!text.trim()) return done(null, {});
    try {
      done(null, JSON.parse(text));
    } catch (err) {
      done(err as Error);
    }
  });
  let ws: WsHub | null = null;
  const emit = (ev: ClientEvent) => ws?.broadcast(ev);
  const hub = new Hub(db, vault, emit);
  registerRoutes(app, { db, vault, hub, passphrase: opts.passphrase });
  ws = new WsHub(app.server, db, hub);

  return {
    app,
    db,
    vault,
    hub,
    ws,
    close: async () => {
      ws?.close();
      await app.close();
      db.close();
    },
  };
}
