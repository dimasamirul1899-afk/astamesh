import { MarketplaceService } from './marketplace.js';
import { WalletService } from './wallet.js';
// App assembly: Fastify + Hub + WS. Used by main.ts and by tests.
import Fastify, { type FastifyInstance } from 'fastify';
import compress from '@fastify/compress';
import multipart from '@fastify/multipart';
import type { ClientEvent } from '@astamesh/core';
import { bootstrapOwnerId, openDb, type Db } from './db.js';
import { Hub } from './hub.js';
import { createMailer, type Mailer } from './mailer.js';
import { MuseSessionManager } from './muse-accounts.js';
import { RemoteLoginManager } from './muse-remote-login.js';
import { GeminiCliService } from './gemini-cli.js';
import { GeminiAccountsManager } from './gemini-accounts.js';
import { registerRoutes, type ConnectorRouteService } from './routes.js';
import { ConnectorService } from './connectors/service.js';
import { ConnectorStore } from './connectors/store.js';
import { CONNECTOR_KINDS } from './connectors/registry.js';
import { createHttpAdapters } from './connectors/adapters/http.js';
import { BaileysWhatsAppAdapter } from './connectors/adapters/baileys.js';
import { MediaService } from './media.js';
import { createTurnstile, type Turnstile } from './turnstile.js';
import { createGoogleAuth, type GoogleAuthOptions, type GoogleAuthService } from './google-auth.js';
import { ensureUserAgent } from './store.js';
import { AstacService, type AstacServiceOptions } from './astac-link.js';
import { DeviceHub } from './devices.js';
import { createEventBus, type EventBus } from './event-bus.js';
import { RateLimiters, type RateLimitOptions } from './rate-limit.js';
import { Scheduler } from './schedules.js';
import { PushService, type PushOptions } from './push.js';
import { Vault } from './vault.js';
import { WsHub } from './ws.js';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.json': 'application/json', '.map': 'application/json',
};

async function registerStatic(app: FastifyInstance): Promise<void> {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    process.env.ASTAMESH_WEB_DIST,
    join(here, '..', '..', '..', 'apps', 'web', 'dist'),
    join(here, '..', 'web-dist'),
  ].filter((p): p is string => !!p);
  const dist = candidates.find((p) => existsSync(join(p, 'index.html')));
  if (!dist) return;
  // app.get sinkron: meng-await instance Fastify (thenable ready) di
  // tengah registrasi membuat boot avvio buntu.
  app.get('/*', async (req, reply) => {
        const url = (req.url ?? '/').split('?')[0];
        if (url.startsWith('/api/') || url === '/ws') return (await reply.code(404).send({ error: 'not_found' }));
        const rel = normalize(url).replace(/^([/\\])+/, '');
        const file = (await join(dist, rel));
        if (rel && file.startsWith(dist) && existsSync(file) && extname(file)) {
          // Aset Vite ber-hash di /assets: immutable selamanya.
          const cache = rel.startsWith('assets/')
            ? 'public, max-age=31536000, immutable'
            : 'public, max-age=3600';
          return (await reply.header('content-type', MIME[extname(file)] ?? 'application/octet-stream').header('cache-control', cache).send(readFileSync(file)));
        }
        return (await reply.header('content-type', MIME['.html']).header('cache-control', 'no-cache').send(readFileSync((await join(dist, 'index.html')))));
      });
}

export interface AppOptions {
  dbPath: string;
  /** postgres:// URL → PostgreSQL (skema tetap); tanpa ini SQLite di dbPath. */
  dbUrl?: string;
  /** redis:// URL → bus event antar-instance; tanpa ini bus lokal. */
  redisUrl?: string;
  /** Batas laju auth & kirim pesan (uji dapat mengecilkan). */
  rateLimit?: RateLimitOptions;
  passphrase: string;
  logger?: boolean;
  /** Test seams; defaults read the process env. */
  mailer?: Mailer;
  turnstile?: Turnstile;
  googleAuth?: GoogleAuthOptions;
  /** Muse-session overrides (fixture E2E); defaults read the process env. */
  muse?: {
    profileRoot?: string;
    baseUrl?: string;
    headless?: boolean;
    chromiumPath?: string;
    pollMs?: number;
    /** Probe egress leak-guard (tes menyuntikkan mock). */
    egressProbes?: {
      direct?: () => Promise<string>;
      route?: (accountId: string) => Promise<string>;
      browser?: (accountId: string) => Promise<string>;
    };
    /** Umur pending login OTP (tes memendekkan ini). */
    otpTtlMs?: number;
    /** Interval heartbeat sesi Muse; 0 = mati (tes). */
    heartbeatMs?: number;
    /** Batas waktu verifikasi browser (tes memendekkan ini). */
    verifyDeadlineMs?: number;
    verifyAttempts?: number;
    verifyRetryDelayMs?: number;
    /** Remote-login overrides (tests shrink these). */
    remoteLoginPollMs?: number;
    remoteLoginTimeoutMs?: number;
  };
  /** Gemini CLI overrides (fixture E2E); defaults read the process env. */
  geminiCli?: {
    command?: string;
    homeDir?: string;
    env?: NodeJS.ProcessEnv;
  };
  /** Direktori artefak unduhan aplikasi; default <dbDir>/downloads. */
  downloadsDir?: string;
  /** Direktori lampiran berkas; default <dbDir>/attachments. */
  attachmentsDir?: string;
  /** Agent gratis ASTAC: opsi bot/kunci operator; bawaan membaca env. */
  astac?: AstacServiceOptions;
  /** Notifikasi push (v0.24.0): seam test (sender/VAPID/worker); bawaan membaca env. */
  push?: PushOptions;
  connectorService?: ConnectorRouteService;
  /** Encrypted connector session artifacts; must resolve outside the repository. */
  connectorSessionDir?: string;
}

export interface BuiltApp {
  app: FastifyInstance;
  db: Db;
  vault: Vault;
  hub: Hub;
  ws: WsHub;
  muse: MuseSessionManager;
  remoteLogin: RemoteLoginManager;
  geminiCli: GeminiCliService;
  geminiAccounts: GeminiAccountsManager;
  devices: DeviceHub;
  astac: AstacService;
  marketplace: MarketplaceService;
  wallet: WalletService;
  media: MediaService;
  scheduler: Scheduler;
  push: PushService;
  attachmentsDir: string;
  bus: EventBus;
  close: () => Promise<void>;
}

/**
 * Langkah boot non-kritis: kegagalannya dicatat sebagai peringatan
 * dan boot dilanjutkan. Insiden 19 Des 2026: adoptLegacySession
 * (geminiAccounts.ready) menggagalkan seluruh start engine karena
 * satu timeout PG sesaat → crash-loop + 502. Langkah kritis (openDb,
 * migrasi, hub, rute) tetap gagal keras seperti semula.
 */
export async function bootStep(
  app: { log: { warn: (obj: unknown, msg?: string) => void } },
  name: string,
  fn: () => Promise<void>,
): Promise<boolean> {
  try {
    await fn();
    return true;
  } catch (err) {
    app.log.warn({ err, bootStep: name }, `[boot] langkah non-kritis ${name} gagal — engine tetap naik`);
    return false;
  }
}

export async function buildApp(opts: AppOptions): Promise<BuiltApp> {
  const db = (await openDb(opts.dbPath, { ownerPassphrase: opts.passphrase, dbUrl: opts.dbUrl }));
  const bus = await createEventBus(opts.redisUrl);
  const rateLimiters = new RateLimiters(opts.rateLimit);
  const vault = (await Vault.open(db, opts.passphrase));
  (await ensureUserAgent(db));

  const app = Fastify({ logger: opts.logger ?? false });
  await app.register(multipart);
  // Kompresi HTTP (brotli/gzip) untuk jaringan lemot; ambang 1KB.
  // Hanya tipe teks/JSON: artefak unduhan biner tidak dikompresi ulang
  // (Content-Length & Range harus utuh).
  await app.register(compress, {
    encodings: ['br', 'gzip'],
    threshold: 1024,
    customTypes: (contentType: string) =>
      /^(text\/|application\/(json|javascript|xml)|image\/svg)/.test(contentType),
  });
  // CORS: token-authenticated local-first engine; allow browser/Electron/Capacitor
  // origins to call the API. Authorization header still required for everything.
  app.addHook('onRequest', async (req, reply) => {
    const origin = req.headers.origin;
    if (origin) {
      reply.header('access-control-allow-origin', origin);
      reply.header('access-control-allow-headers', 'authorization, content-type, x-screen-capability');
      reply.header('access-control-allow-methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      reply.header('vary', 'Origin');
    }
    if (req.method === 'OPTIONS') return (await reply.code(204).send());
  });
  // Serve the built SPA same-origin when present (web deployment + Electron sidecar).
  await registerStatic(app);
  // Arsip profil Chromium (sinkron profil dari aplikasi): body biner
  // mentah, dibatasi di route.
  app.addContentTypeParser(['application/gzip', 'application/octet-stream'], { parseAs: 'buffer' }, (_req, body, done) => {
    done(null, body);
  });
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
  const emit = async (ev: ClientEvent, workspaceId?: string) => {
    if (ws) await ws.broadcast(ev, workspaceId);
    else await bus.publishBroadcast(ev, workspaceId);
  };
  const profileRoot =
    opts.muse?.profileRoot ??
    process.env.ASTAMESH_MUSE_PROFILE_ROOT ??
    (opts.dbPath === ':memory:'
      ? (await join(process.env.TMPDIR ?? '/tmp', 'astamesh-muse-profiles'))
      : (await join(dirname(opts.dbPath), 'muse-profiles')));
  const muse = new MuseSessionManager(db, vault, {
    profileRoot,
    baseUrl: opts.muse?.baseUrl,
    headless: opts.muse?.headless,
    chromiumPath: opts.muse?.chromiumPath,
    pollMs: opts.muse?.pollMs,
    egressProbes: opts.muse?.egressProbes,
    otpTtlMs: opts.muse?.otpTtlMs,
    heartbeatMs: opts.muse?.heartbeatMs,
    verifyDeadlineMs: opts.muse?.verifyDeadlineMs,
    verifyAttempts: opts.muse?.verifyAttempts,
    verifyRetryDelayMs: opts.muse?.verifyRetryDelayMs,
    log: (msg) => app.log.info(msg),
  });
  const remoteLogin = new RemoteLoginManager(muse, {
    pollMs: opts.muse?.remoteLoginPollMs,
    timeoutMs: opts.muse?.remoteLoginTimeoutMs,
  });
  const geminiCliHome =
    opts.geminiCli?.homeDir ??
    process.env.ASTAMESH_GEMINI_CLI_HOME ??
    (opts.dbPath === ':memory:'
      ? (await join(process.env.TMPDIR ?? '/tmp', 'astamesh-gemini-cli-home'))
      : (await join(dirname(opts.dbPath), 'gemini-cli-home')));
  const geminiCli = new GeminiCliService({
    command: opts.geminiCli?.command ?? process.env.ASTAMESH_GEMINI_CLI_COMMAND,
    homeDir: geminiCliHome,
    env: opts.geminiCli?.env,
  });
  const geminiAccounts = new GeminiAccountsManager(db, geminiCli, {
    baseDir: geminiCliHome,
    legacyOwnerId: (await bootstrapOwnerId(db)),
  });
  await bootStep(app, 'muse.ready', async () => { await muse.ready; });
  muse.startHeartbeat();
  // Panaskan pool browser Muse di latar agar pesan pertama tidak
  // membayar cold start Chromium.
  void muse.warmConnectedAccounts().catch(() => {});
  await bootStep(app, 'geminiAccounts.ready', async () => { await geminiAccounts.ready; });
  const astac = new AstacService(db, { log: (msg) => app.log.info(msg), ...opts.astac });
  await bootStep(app, 'astac.start', async () => { await astac.start(); });
  const marketplace = new MarketplaceService(db, astac, opts.astac);
  await bootStep(app, 'marketplace.start', async () => { marketplace.start(); });
  const wallet = new WalletService(db, astac, opts.astac);
  await bootStep(app, 'wallet.start', async () => { wallet.start(); });
  const hub = new Hub(db, vault, emit, muse, geminiCli, geminiAccounts, astac, bus);
  const devices = new DeviceHub(db, async (userId, ev) => {
    if (ws) await ws.sendToUser(userId, ev);
    else await bus.publishToUser(userId, ev);
  });
  const mailer = opts.mailer ?? (await createMailer(db, { log: (msg) => app.log.info(msg) }));
  const turnstile = opts.turnstile ?? createTurnstile();
  const googleAuth: GoogleAuthService = createGoogleAuth(opts.googleAuth);
  const downloadsDir =
    opts.downloadsDir ??
    process.env.ASTAMESH_DOWNLOADS_DIR ??
    (opts.dbPath === ':memory:'
      ? (await join(process.env.TMPDIR ?? '/tmp', 'astamesh-downloads'))
      : (await join(dirname(opts.dbPath), 'downloads')));
  const attachmentsDir =
    opts.attachmentsDir ??
    process.env.ASTAMESH_ATTACHMENTS_DIR ??
    (opts.dbPath === ':memory:'
      ? (await join(process.env.TMPDIR ?? '/tmp', 'astamesh-attachments'))
      : (await join(dirname(opts.dbPath), 'attachments')));
  const media = new MediaService(db, vault, attachmentsDir, async (roomId, senderId, parts) => {
    await hub.postMessage(roomId, senderId, { kind: 'chat', parts });
  });
  hub.attachMedia(media);
  hub.setAttachmentsRoot(attachmentsDir);
  await bootStep(app, 'media.start', async () => { media.start(); });
  // Agent terjadwal (v0.23.0): tick 30 dtk; kegagalan start tidak
  // menggagalkan engine (bootStep), catch-up berjalan di tick pertama.
  const scheduler = new Scheduler(db, hub, astac);
  await bootStep(app, 'scheduler.start', async () => { scheduler.start(); });
  // Notifikasi push (v0.24.0): outbox worker + pemicu hub/jadwal/
  // marketplace. Kegagalan start tidak menggagalkan engine.
  const push = new PushService(db, bus, { log: (msg) => app.log.info(msg), ...opts.push });
  hub.attachPush(push);
  scheduler.attachPush(push);
  marketplace.onSaleCompleted = async (sale) => { await push.notifyMarketplaceSale(sale); };
  await bootStep(app, 'push.start', async () => { await push.start(); });
  const connectorStore = new ConnectorStore(db);
  const connectorSessionDir = opts.connectorSessionDir
    ?? process.env.ASTAMESH_CONNECTOR_SESSION_DIR
    ?? (opts.dbPath === ':memory:'
      ? join(process.env.TEMP ?? process.env.TMPDIR ?? '.', 'astamesh-connector-sessions')
      : join(dirname(opts.dbPath), 'connector-sessions'));
  mkdirSync(connectorSessionDir, { recursive: true });
  const whatsapp = new BaileysWhatsAppAdapter(connectorSessionDir, vault);
  const connectorCore = new ConnectorService(connectorStore, vault, { adapters: createHttpAdapters(), whatsapp, sessionDir: connectorSessionDir });
  void connectorCore.restoreWhatsApp().catch(() => undefined);
  const connectorService: ConnectorRouteService = opts.connectorService ?? {
    list: (w, u) => connectorCore.list(w, u),
    kinds: () => Object.values(CONNECTOR_KINDS),
    validate: (kind, credentials) => connectorCore.validate(kind, credentials),
    create: input => connectorCore.create(input),
    get: (id, w, u) => connectorCore.get(id, w, u),
    delete: (id, w, u) => connectorCore.delete(id, w, u),
    test: (id, w, u) => connectorCore.test(id, w, u),
    whatsappStart: (id, w, u) => connectorCore.whatsappStart(id, w, u),
    whatsappLogout: (id, w, u) => connectorCore.whatsappLogout(id, w, u),
    whatsappStatus: (id, w, u) => connectorCore.whatsappStatus(id, w, u),
    whatsappSendTest: (id, w, u, input) => connectorCore.whatsappSendTest(id, w, u, input),
    sendTest: (id, w, u, input) => connectorCore.sendTest(id, w, u, input),
  };
  (await registerRoutes(app, { db, vault, hub, passphrase: opts.passphrase, mailer, turnstile, googleAuth, muse, remoteLogin, geminiCli, geminiAccounts, devices, downloadsDir, attachmentsDir, media, astac, marketplace, wallet, rateLimiters, connectorService, scheduler, push }));
  ws = new WsHub(app.server, db, hub, devices, remoteLogin, bus, rateLimiters);

  return {
    app,
    db,
    vault,
    hub,
    ws,
    muse,
    remoteLogin,
    geminiCli,
    geminiAccounts,
    devices,
    astac,
    marketplace,
    wallet,
    media,
    scheduler,
    push,
    attachmentsDir,
    bus,
    close: async () => {
      push.stop();
      scheduler.stop();
      await marketplace.stop();
      await wallet.stop();
      media.stop();
      (await astac.stop());
      (await devices.close());
      // Hub ditunggu: sesi login jarak jauh (browser + verifikasi)
      // harus selesai sebelum Muse dan DB ditutup.
      await ws?.close();
      await muse.closeAll();
      await app.close();
      rateLimiters.close();
      await bus.close();
      (await db.close());
    },
  };
}
