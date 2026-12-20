// Notifikasi push (v0.24.0): Web Push (VAPID) untuk web/PWA dan FCM
// HTTP v1 untuk Android (Capacitor). Langganan per pengguna+perangkat,
// preferensi per jenis kejadian + jam tenang, outbox dengan retry
// terbatas agar pengiriman tidak pernah memblokir run agent.
//
// Aturan anti-dobel: push hanya dikirim bila pengguna tidak sedang
// melihat ruang terkait (presence WS + ruang aktif klien). Kejadian
// tanpa ruang (pertemanan, penjualan) ditahan bila pengguna online di
// aplikasi. Jam tenang: push DILEWATI dengan catatan di outbox
// (status skipped, last_error=quiet_hours) — tidak diantrekan, agar
// tidak meledak pagi hari. Pelaku sendiri tidak pernah menerima push
// untuk kejadiannya sendiri. Satu kejadian → satu push per perangkat
// (dedupe_key unik di outbox).
//
// Kredensial: kunci privat VAPID dari env ASTAMESH_VAPID_PRIVATE_KEY
// (di produksi: /srv/astamesh/.env 0600). Tanpa env, pasangan dibuat
// sekali dan disimpan di tabel meta server (tidak pernah disajikan
// lewat API; yang publik hanya kunci publik). FCM memakai berkas
// service account di jalur ASTAMESH_FCM_SERVICE_ACCOUNT_FILE (berkas
// di server, tidak masuk repo); tanpa berkas itu jalur FCM menjawab
// jujur fcm_not_configured.
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Agent as HttpsAgent } from 'node:https';
import webpush from 'web-push';
import { nowIso, uuidv7 } from '@astamesh/core';
import { getMeta, setMeta, type Db } from './db.js';
import type { EventBus } from './event-bus.js';
import { zonedParts } from './schedules.js';

export type PushKind = 'agent_reply' | 'dm' | 'friend_request' | 'scheduled_run' | 'marketplace_sale';
export type PushSubscriptionKind = 'webpush' | 'fcm';

export interface PushPayload {
  title: string;
  body: string;
  /** Jalur deep link di aplikasi, mis. /?room=<id> atau /?view=friends. */
  url: string;
  roomId: string | null;
  kind: PushKind | 'test';
  tag: string;
}

export interface PushSubscription {
  id: string;
  userId: string;
  kind: PushSubscriptionKind;
  endpoint: string;
  p256dh: string | null;
  auth: string | null;
  userAgent: string;
  createdAt: string;
  lastSeenAt: string;
}

export interface PushPreferences {
  agentReply: boolean;
  dm: boolean;
  friendRequest: boolean;
  scheduledRun: boolean;
  marketplaceSale: boolean;
  quietStart: string | null;
  quietEnd: string | null;
  timezone: string;
}

export const DEFAULT_PUSH_PREFERENCES: PushPreferences = {
  agentReply: true,
  dm: true,
  friendRequest: true,
  scheduledRun: true,
  marketplaceSale: true,
  quietStart: null,
  quietEnd: null,
  timezone: 'Asia/Jakarta',
};

export interface PushSendResult {
  ok: boolean;
  statusCode?: number;
  code?: string;
  message?: string;
}

/** Pengirim satu push ke satu langganan (seam test mengganti ini). */
export type PushSender = (sub: PushSubscription, payload: PushPayload) => Promise<PushSendResult>;

export interface PushOptions {
  vapid?: { publicKey: string; privateKey: string; subject: string };
  sender?: PushSender;
  fcmServiceAccountFile?: string;
  /** Interval worker outbox; 0 = hanya manual (test). */
  workerIntervalMs?: number;
  now?: () => number;
  log?: (msg: string) => void;
  /** Agent HTTPS khusus pengirim web-push (test stub lokal). */
  webPushAgent?: HttpsAgent;
}

export interface NotifyInput {
  kind: PushKind | 'test';
  /** Identitas kejadian untuk dedupe (id pesan/run/pembelian). */
  eventId: string;
  userIds: string[];
  actorUserId?: string | null;
  roomId?: string | null;
  title: string;
  body: string;
  url: string;
  /** Lewati gerbang preferensi/jam tenang/presence (notifikasi uji). */
  bypassGates?: boolean;
}

export interface NotifyResult {
  queued: number;
  skipped: number;
}

/** Antarmuka yang dipakai Hub/Scheduler/Marketplace/Friends. */
export interface PushNotifier {
  notifyAgentReply(input: { roomId: string; workspaceId: string; agentName: string; text: string; messageId: string }): Promise<NotifyResult>;
  notifyDm(input: { roomId: string; fromUserId: string; fromName: string; toUserId: string; messageId: string }): Promise<NotifyResult>;
  notifyFriendRequest(input: { toUserId: string; fromUserId: string; friendshipId: string }): Promise<NotifyResult>;
  notifyScheduledRun(input: { userId: string; scheduleId: string; scheduleName: string; agentName?: string; roomId: string; status: 'completed' | 'failed'; detail?: string; eventId: string }): Promise<NotifyResult>;
  notifyMarketplaceSale(input: { sellerUserId: string; buyerUserId: string; purchaseId: string; listingTitle: string; priceAstac: number }): Promise<NotifyResult>;
}

const MAX_ATTEMPTS = 3;
const RETRY_BACKOFF_MS = [30_000, 120_000, 600_000];
const OUTBOX_BATCH = 50;
const VAPID_META_KEY = 'push_vapid_v1';

/** Cuplikan aman untuk isi notifikasi: satu baris, maks ±80 karakter. */
export function pushSnippet(text: string, max = 80): string {
  const clean = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`~[\]()]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

const TIME_OF_DAY_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidQuietTime(value: string): boolean {
  return TIME_OF_DAY_RE.test(value);
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** True bila momen ini berada di rentang jam tenang pengguna (boleh melewati tengah malam). */
export function isQuietHours(prefs: Pick<PushPreferences, 'quietStart' | 'quietEnd' | 'timezone'>, nowMs: number): boolean {
  if (!prefs.quietStart || !prefs.quietEnd) return false;
  if (!isValidQuietTime(prefs.quietStart) || !isValidQuietTime(prefs.quietEnd)) return false;
  const toMinutes = (v: string) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));
  const start = toMinutes(prefs.quietStart);
  const end = toMinutes(prefs.quietEnd);
  if (start === end) return false;
  let local: number;
  try {
    const p = zonedParts(nowMs, prefs.timezone);
    local = p.hour * 60 + p.minute;
  } catch {
    return false;
  }
  return start < end ? local >= start && local < end : local >= start || local < end;
}

function preferenceEnabled(prefs: PushPreferences, kind: PushKind | 'test'): boolean {
  switch (kind) {
    case 'agent_reply': return prefs.agentReply;
    case 'dm': return prefs.dm;
    case 'friend_request': return prefs.friendRequest;
    case 'scheduled_run': return prefs.scheduledRun;
    case 'marketplace_sale': return prefs.marketplaceSale;
    case 'test': return true;
  }
}

type Row = Record<string, unknown>;

function rowToSubscription(r: Row): PushSubscription {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    kind: String(r.kind) === 'fcm' ? 'fcm' : 'webpush',
    endpoint: String(r.endpoint),
    p256dh: r.p256dh == null ? null : String(r.p256dh),
    auth: r.auth == null ? null : String(r.auth),
    userAgent: String(r.user_agent ?? ''),
    createdAt: String(r.created_at),
    lastSeenAt: String(r.last_seen_at),
  };
}

function rowToPreferences(r: Row): PushPreferences {
  const flag = (v: unknown) => Number(v ?? 1) !== 0;
  return {
    agentReply: flag(r.agent_reply),
    dm: flag(r.dm),
    friendRequest: flag(r.friend_request),
    scheduledRun: flag(r.scheduled_run),
    marketplaceSale: flag(r.marketplace_sale),
    quietStart: r.quiet_start == null ? null : String(r.quiet_start),
    quietEnd: r.quiet_end == null ? null : String(r.quiet_end),
    timezone: String(r.timezone ?? 'Asia/Jakarta'),
  };
}

interface FcmServiceAccount {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

export class PushService implements PushNotifier {
  private vapid: { publicKey: string; privateKey: string; subject: string } | null = null;
  private vapidReady: Promise<void> | null = null;
  private fcmAccount: FcmServiceAccount | null = null;
  private fcmChecked = false;
  private fcmToken: { value: string; expiresAtMs: number } | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private outboxChain: Promise<unknown> = Promise.resolve();
  private readonly sender: PushSender;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;

  constructor(
    private readonly db: Db,
    private readonly bus: EventBus | null,
    private readonly opts: PushOptions = {},
  ) {
    this.now = opts.now ?? (() => Date.now());
    this.log = opts.log ?? (() => {});
    this.sender = opts.sender ?? ((sub, payload) => this.sendDefault(sub, payload));
  }

  /** Siapkan VAPID + deteksi FCM, lalu nyalakan worker outbox. */
  async start(): Promise<void> {
    await this.ensureVapid();
    this.loadFcmAccount();
    const interval = this.opts.workerIntervalMs ?? 5_000;
    if (interval > 0 && !this.timer) {
      this.timer = setInterval(() => {
        void this.processOutboxOnce().catch(() => {});
      }, interval);
      this.timer.unref?.();
      void this.processOutboxOnce().catch(() => {});
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  get fcmConfigured(): boolean {
    this.loadFcmAccount();
    return this.fcmAccount !== null;
  }

  async vapidPublicKey(): Promise<string> {
    await this.ensureVapid();
    return this.vapid!.publicKey;
  }

  private async ensureVapid(): Promise<void> {
    if (this.vapid) return;
    if (!this.vapidReady) {
      this.vapidReady = (async () => {
        if (this.opts.vapid) {
          this.vapid = this.opts.vapid;
          return;
        }
        const envPublic = process.env.ASTAMESH_VAPID_PUBLIC_KEY?.trim();
        const envPrivate = process.env.ASTAMESH_VAPID_PRIVATE_KEY?.trim();
        const subject = process.env.ASTAMESH_VAPID_SUBJECT?.trim()
          || process.env.ASTAMESH_PUBLIC_URL?.trim()
          || 'mailto:admin@astastore.id';
        if (envPublic && envPrivate) {
          this.vapid = { publicKey: envPublic, privateKey: envPrivate, subject };
          return;
        }
        const stored = await getMeta(this.db, VAPID_META_KEY).catch(() => null);
        if (stored) {
          try {
            const parsed = JSON.parse(stored) as { publicKey?: string; privateKey?: string };
            if (parsed.publicKey && parsed.privateKey) {
              this.vapid = { publicKey: parsed.publicKey, privateKey: parsed.privateKey, subject };
              return;
            }
          } catch { /* buat ulang di bawah */ }
        }
        const generated = webpush.generateVAPIDKeys();
        this.vapid = { publicKey: generated.publicKey, privateKey: generated.privateKey, subject };
        await setMeta(this.db, VAPID_META_KEY, JSON.stringify({ publicKey: generated.publicKey, privateKey: generated.privateKey })).catch(() => {});
        this.log('[push] pasangan VAPID dibuat dan disimpan di meta server');
      })();
    }
    await this.vapidReady;
  }

  private loadFcmAccount(): void {
    if (this.fcmChecked) return;
    this.fcmChecked = true;
    const file = this.opts.fcmServiceAccountFile ?? process.env.ASTAMESH_FCM_SERVICE_ACCOUNT_FILE?.trim();
    if (!file) return;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      const projectId = typeof parsed.project_id === 'string' ? parsed.project_id : '';
      const clientEmail = typeof parsed.client_email === 'string' ? parsed.client_email : '';
      const privateKey = typeof parsed.private_key === 'string' ? parsed.private_key : '';
      if (projectId && clientEmail && privateKey) {
        this.fcmAccount = { projectId, clientEmail, privateKey };
      } else {
        this.log('[push] berkas service account FCM tidak lengkap — FCM nonaktif');
      }
    } catch {
      this.log('[push] berkas service account FCM tidak terbaca — FCM nonaktif');
    }
  }

  // ---------- langganan & preferensi ----------

  async listSubscriptions(userId: string): Promise<PushSubscription[]> {
    const rows = (await this.db.all(
      'SELECT * FROM push_subscriptions WHERE user_id = ? ORDER BY created_at ASC',
      [userId],
    )) as Row[];
    return rows.map(rowToSubscription);
  }

  async upsertSubscription(input: {
    userId: string;
    kind: PushSubscriptionKind;
    endpoint: string;
    p256dh?: string | null;
    auth?: string | null;
    userAgent?: string;
  }): Promise<PushSubscription> {
    const now = nowIso();
    const existing = (await this.db.get(
      'SELECT * FROM push_subscriptions WHERE kind = ? AND endpoint = ?',
      [input.kind, input.endpoint],
    )) as Row | undefined;
    if (existing) {
      // Perangkat yang sama berganti pengguna (browser dipakai bersama):
      // langganan berpindah ke pengguna yang baru mendaftar.
      await this.db.run(
        'UPDATE push_subscriptions SET user_id = ?, p256dh = ?, auth = ?, user_agent = ?, last_seen_at = ? WHERE id = ?',
        [input.userId, input.p256dh ?? null, input.auth ?? null, (input.userAgent ?? '').slice(0, 200), now, String(existing.id)],
      );
      return rowToSubscription({ ...existing, user_id: input.userId, p256dh: input.p256dh ?? null, auth: input.auth ?? null, user_agent: (input.userAgent ?? '').slice(0, 200), last_seen_at: now });
    }
    const sub: PushSubscription = {
      id: uuidv7(),
      userId: input.userId,
      kind: input.kind,
      endpoint: input.endpoint,
      p256dh: input.p256dh ?? null,
      auth: input.auth ?? null,
      userAgent: (input.userAgent ?? '').slice(0, 200),
      createdAt: now,
      lastSeenAt: now,
    };
    await this.db.run(
      'INSERT INTO push_subscriptions (id, user_id, kind, endpoint, p256dh, auth, user_agent, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [sub.id, sub.userId, sub.kind, sub.endpoint, sub.p256dh, sub.auth, sub.userAgent, sub.createdAt, sub.lastSeenAt],
    );
    return sub;
  }

  /** Hapus langganan milik pengguna; false bila tidak ada/bukan miliknya (404 di rute). */
  async deleteSubscription(userId: string, id: string): Promise<boolean> {
    const res = await this.db.run('DELETE FROM push_subscriptions WHERE id = ? AND user_id = ?', [id, userId]);
    return res.changes > 0;
  }

  /** Matikan perangkat ini: hapus langganan berdasarkan endpoint/token. */
  async deleteSubscriptionByEndpoint(userId: string, endpoint: string): Promise<boolean> {
    const res = await this.db.run('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?', [endpoint, userId]);
    return res.changes > 0;
  }

  async getPreferences(userId: string): Promise<PushPreferences> {
    const row = (await this.db.get('SELECT * FROM push_preferences WHERE user_id = ?', [userId])) as Row | undefined;
    return row ? rowToPreferences(row) : { ...DEFAULT_PUSH_PREFERENCES };
  }

  async updatePreferences(userId: string, prefs: PushPreferences): Promise<PushPreferences> {
    const now = nowIso();
    await this.db.run(
      `INSERT INTO push_preferences (user_id, agent_reply, dm, friend_request, scheduled_run, marketplace_sale, quiet_start, quiet_end, timezone, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET agent_reply = excluded.agent_reply, dm = excluded.dm,
         friend_request = excluded.friend_request, scheduled_run = excluded.scheduled_run,
         marketplace_sale = excluded.marketplace_sale, quiet_start = excluded.quiet_start,
         quiet_end = excluded.quiet_end, timezone = excluded.timezone, updated_at = excluded.updated_at`,
      [
        userId,
        prefs.agentReply ? 1 : 0,
        prefs.dm ? 1 : 0,
        prefs.friendRequest ? 1 : 0,
        prefs.scheduledRun ? 1 : 0,
        prefs.marketplaceSale ? 1 : 0,
        prefs.quietStart,
        prefs.quietEnd,
        prefs.timezone,
        now,
      ],
    );
    return this.getPreferences(userId);
  }

  // ---------- pengiriman (outbox) ----------

  async notify(input: NotifyInput): Promise<NotifyResult> {
    const nowMs = this.now();
    const payload: PushPayload = {
      title: input.title,
      body: input.body,
      url: input.url,
      roomId: input.roomId ?? null,
      kind: input.kind,
      tag: `${input.kind}:${input.eventId}`,
    };
    const recipients = [...new Set(input.userIds)].filter((u) => u && u !== input.actorUserId);
    if (recipients.length === 0) return { queued: 0, skipped: 0 };
    const online = this.bus ? await this.bus.presenceUserIds().catch(() => new Set<string>()) : new Set<string>();
    let queued = 0;
    let skipped = 0;
    for (const userId of recipients) {
      const subs = await this.listSubscriptions(userId);
      if (subs.length === 0) continue;
      let gateReason: string | null = null;
      if (!input.bypassGates) {
        const prefs = await this.getPreferences(userId);
        if (!preferenceEnabled(prefs, input.kind)) gateReason = 'preference_off';
        else if (isQuietHours(prefs, nowMs)) gateReason = 'quiet_hours';
        else if (input.roomId) {
          const viewing = this.bus ? await this.bus.presenceViewingRoom(userId, input.roomId).catch(() => false) : false;
          if (viewing) gateReason = 'viewing_room';
        } else if (online.has(userId)) gateReason = 'online';
      }
      for (const sub of subs) {
        const dedupeKey = `${input.kind}:${input.eventId}:${sub.id}`;
        const res = await this.db.run(
          `INSERT INTO push_outbox (id, user_id, subscription_id, kind, dedupe_key, payload, status, attempts, next_attempt_at, last_error, created_at, sent_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, NULL) ON CONFLICT(dedupe_key) DO NOTHING`,
          [
            uuidv7(),
            userId,
            sub.id,
            input.kind,
            dedupeKey,
            JSON.stringify(payload),
            gateReason ? 'skipped' : 'pending',
            gateReason ? null : new Date(nowMs).toISOString(),
            gateReason,
            new Date(nowMs).toISOString(),
          ],
        );
        if (res.changes > 0) {
          if (gateReason) skipped += 1;
          else queued += 1;
        }
      }
    }
    if (queued > 0) void this.processOutboxOnce().catch(() => {});
    return { queued, skipped };
  }

  /** Satu putaran worker: kirim baris pending yang jatuh tempo. */
  async processOutboxOnce(): Promise<{ sent: number; failed: number; retried: number }> {
    // Rantai serial: panggilan bersamaan (tendangan notify + worker +
    // endpoint uji) antre, tidak saling membatalkan — pemanggil yang
    // menunggu dijamin melihat hasil pengiriman yang sudah tuntas.
    const run = this.outboxChain.then(() => this.processOutboxPass());
    this.outboxChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async processOutboxPass(): Promise<{ sent: number; failed: number; retried: number }> {
    let sent = 0;
    let failed = 0;
    let retried = 0;
    const nowMs = this.now();
    const rows = (await this.db.all(
      `SELECT * FROM push_outbox WHERE status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
       ORDER BY created_at ASC LIMIT ?`,
      [new Date(nowMs).toISOString(), OUTBOX_BATCH],
    )) as Row[];
    for (const row of rows) {
      const outcome = await this.deliverRow(row, nowMs);
      if (outcome === 'sent') sent += 1;
      else if (outcome === 'failed') failed += 1;
      else retried += 1;
    }
    return { sent, failed, retried };
  }

  private async deliverRow(row: Row, nowMs: number): Promise<'sent' | 'failed' | 'retried'> {
    const outboxId = String(row.id);
    const subRow = (await this.db.get('SELECT * FROM push_subscriptions WHERE id = ?', [String(row.subscription_id)])) as Row | undefined;
    if (!subRow) {
      await this.db.run(
        "UPDATE push_outbox SET status = 'failed', last_error = 'subscription_gone' WHERE id = ?",
        [outboxId],
      );
      return 'failed';
    }
    const sub = rowToSubscription(subRow);
    let payload: PushPayload;
    try {
      payload = JSON.parse(String(row.payload)) as PushPayload;
    } catch {
      await this.db.run("UPDATE push_outbox SET status = 'failed', last_error = 'payload_invalid' WHERE id = ?", [outboxId]);
      return 'failed';
    }
    let result: PushSendResult;
    try {
      result = await this.sender(sub, payload);
    } catch (err) {
      result = { ok: false, code: 'send_error', message: err instanceof Error ? err.message : String(err) };
    }
    const attempts = Number(row.attempts ?? 0) + 1;
    if (result.ok) {
      await this.db.run(
        "UPDATE push_outbox SET status = 'sent', attempts = ?, sent_at = ?, last_error = NULL WHERE id = ?",
        [attempts, new Date(nowMs).toISOString(), outboxId],
      );
      await this.db.run('UPDATE push_subscriptions SET last_seen_at = ? WHERE id = ?', [new Date(nowMs).toISOString(), sub.id]).catch(() => {});
      return 'sent';
    }
    const gone = result.statusCode === 404 || result.statusCode === 410 || result.code === 'unregistered' || result.code === 'gone';
    const errorText = (result.code ?? `http_${result.statusCode ?? 0}`).slice(0, 120);
    if (gone) {
      // Langganan kedaluwarsa: push service menyatakan endpoint/token mati.
      await this.db.run('DELETE FROM push_subscriptions WHERE id = ?', [sub.id]);
      await this.db.run(
        "UPDATE push_outbox SET status = 'failed', attempts = ?, last_error = 'subscription_expired' WHERE id = ?",
        [attempts, outboxId],
      );
      return 'failed';
    }
    if (result.code === 'fcm_not_configured' || attempts >= MAX_ATTEMPTS) {
      await this.db.run(
        "UPDATE push_outbox SET status = 'failed', attempts = ?, last_error = ? WHERE id = ?",
        [attempts, errorText, outboxId],
      );
      return 'failed';
    }
    const backoff = RETRY_BACKOFF_MS[Math.min(attempts - 1, RETRY_BACKOFF_MS.length - 1)];
    await this.db.run(
      'UPDATE push_outbox SET attempts = ?, next_attempt_at = ?, last_error = ? WHERE id = ?',
      [attempts, new Date(nowMs + backoff).toISOString(), errorText, outboxId],
    );
    return 'retried';
  }

  private async sendDefault(sub: PushSubscription, payload: PushPayload): Promise<PushSendResult> {
    if (sub.kind === 'fcm') return this.sendFcm(sub, payload);
    await this.ensureVapid();
    if (!sub.p256dh || !sub.auth) return { ok: false, code: 'subscription_keys_missing' };
    try {
      const res = await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify(payload),
        {
          vapidDetails: this.vapid!,
          TTL: 3600,
          urgency: 'high',
          ...(this.opts.webPushAgent ? { agent: this.opts.webPushAgent } : {}),
        },
      );
      return { ok: true, statusCode: res.statusCode };
    } catch (err) {
      const e = err as { statusCode?: number; message?: string };
      return { ok: false, statusCode: e.statusCode, code: e.statusCode ? `http_${e.statusCode}` : 'send_error', message: e.message };
    }
  }

  private async fcmAccessToken(): Promise<string | null> {
    if (!this.fcmAccount) return null;
    if (this.fcmToken && this.fcmToken.expiresAtMs > this.now() + 60_000) return this.fcmToken.value;
    const iat = Math.floor(this.now() / 1000);
    const encode = (obj: Record<string, unknown>) => Buffer.from(JSON.stringify(obj)).toString('base64url');
    const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
      iss: this.fcmAccount.clientEmail,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat,
      exp: iat + 3600,
    })}`;
    const signer = createSign('RSA-SHA256');
    signer.update(unsigned);
    const jwt = `${unsigned}.${signer.sign(this.fcmAccount.privateKey).toString('base64url')}`;
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }),
    });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
    if (!body.access_token) return null;
    this.fcmToken = { value: body.access_token, expiresAtMs: this.now() + (body.expires_in ?? 3600) * 1000 };
    return body.access_token;
  }

  private async sendFcm(sub: PushSubscription, payload: PushPayload): Promise<PushSendResult> {
    this.loadFcmAccount();
    if (!this.fcmAccount) return { ok: false, code: 'fcm_not_configured' };
    const token = await this.fcmAccessToken().catch(() => null);
    if (!token) return { ok: false, code: 'fcm_auth_failed' };
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${this.fcmAccount.projectId}/messages:send`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        message: {
          token: sub.endpoint,
          notification: { title: payload.title, body: payload.body },
          data: { url: payload.url, roomId: payload.roomId ?? '', kind: payload.kind, tag: payload.tag },
          android: { priority: 'HIGH' },
        },
      }),
    });
    if (res.ok) return { ok: true, statusCode: res.status };
    const text = await res.text().catch(() => '');
    if (res.status === 404 || text.includes('UNREGISTERED') || text.includes('registration-token-not-registered')) {
      return { ok: false, statusCode: 404, code: 'unregistered' };
    }
    return { ok: false, statusCode: res.status, code: `http_${res.status}` };
  }

  // ---------- pemicu kejadian ----------

  private async userName(userId: string): Promise<string> {
    const row = (await this.db.get('SELECT display_name FROM users WHERE id = ?', [userId]).catch(() => undefined)) as
      | { display_name: string }
      | undefined;
    return row ? String(row.display_name) : 'Pengguna';
  }

  async notifyAgentReply(input: { roomId: string; workspaceId: string; agentName: string; text: string; messageId: string }): Promise<NotifyResult> {
    const members = (await this.db.all('SELECT user_id FROM workspace_members WHERE workspace_id = ?', [input.workspaceId]).catch(() => [])) as Row[];
    const userIds = members.map((r) => String(r.user_id));
    const snippet = pushSnippet(input.text);
    return this.notify({
      kind: 'agent_reply',
      eventId: input.messageId,
      userIds,
      roomId: input.roomId,
      title: input.agentName,
      body: snippet || 'Balasan baru dari agent.',
      url: `/?room=${encodeURIComponent(input.roomId)}`,
    });
  }

  async notifyDm(input: { roomId: string; fromUserId: string; fromName: string; toUserId: string; messageId: string }): Promise<NotifyResult> {
    // DM: tanpa isi pesan — cukup nama pengirim (privasi di layar kunci).
    return this.notify({
      kind: 'dm',
      eventId: input.messageId,
      userIds: [input.toUserId],
      actorUserId: input.fromUserId,
      roomId: input.roomId,
      title: 'AstaMesh',
      body: `Pesan baru dari ${input.fromName}`,
      url: `/?room=${encodeURIComponent(input.roomId)}`,
    });
  }

  async notifyFriendRequest(input: { toUserId: string; fromUserId: string; friendshipId: string }): Promise<NotifyResult> {
    const fromName = await this.userName(input.fromUserId);
    const row = (await this.db.get('SELECT updated_at FROM friendships WHERE id = ?', [input.friendshipId]).catch(() => undefined)) as
      | { updated_at: string }
      | undefined;
    return this.notify({
      kind: 'friend_request',
      eventId: `${input.friendshipId}:${row ? String(row.updated_at) : ''}`,
      userIds: [input.toUserId],
      actorUserId: input.fromUserId,
      roomId: null,
      title: 'Permintaan pertemanan',
      body: `${fromName} ingin berteman denganmu`,
      url: '/?view=friends',
    });
  }

  async notifyScheduledRun(input: { userId: string; scheduleId: string; scheduleName: string; agentName?: string; roomId: string; status: 'completed' | 'failed'; detail?: string; eventId: string }): Promise<NotifyResult> {
    const done = input.status === 'completed';
    return this.notify({
      kind: 'scheduled_run',
      eventId: input.eventId,
      userIds: [input.userId],
      roomId: input.roomId,
      title: done ? 'Jadwal selesai' : 'Jadwal gagal',
      body: done
        ? `${input.agentName ?? 'Agent'} menyelesaikan jadwal "${input.scheduleName}"${input.detail ? `: ${pushSnippet(input.detail, 60)}` : ''}`
        : `Jadwal "${input.scheduleName}" gagal${input.detail ? `: ${pushSnippet(input.detail, 60)}` : ''}`,
      url: `/?room=${encodeURIComponent(input.roomId)}`,
    });
  }

  async notifyMarketplaceSale(input: { sellerUserId: string; buyerUserId: string; purchaseId: string; listingTitle: string; priceAstac: number }): Promise<NotifyResult> {
    return this.notify({
      kind: 'marketplace_sale',
      eventId: input.purchaseId,
      userIds: [input.sellerUserId],
      actorUserId: input.buyerUserId,
      roomId: null,
      title: 'Skill terjual',
      body: `"${pushSnippet(input.listingTitle, 50)}" terjual (+${input.priceAstac.toLocaleString('id-ID')} ASTAC)`,
      url: '/?view=marketplace',
    });
  }

  /** Notifikasi uji ke semua perangkat pengguna (melewati gerbang). */
  async sendTest(userId: string): Promise<{ subscriptions: number; sent: number; failed: number }> {
    const subs = await this.listSubscriptions(userId);
    const eventId = uuidv7();
    await this.notify({
      kind: 'test',
      eventId,
      userIds: [userId],
      roomId: null,
      title: 'AstaMesh',
      body: 'Notifikasi uji dari AstaMesh — push berfungsi di perangkat ini.',
      url: '/',
      bypassGates: true,
    });
    await this.processOutboxOnce();
    // Hitung hasil nyata baris uji ini (bukan hitungan satu putaran
    // worker, yang bisa saja dikerjakan tendangan notify lebih dulu).
    const rows = (await this.db.all(
      'SELECT status FROM push_outbox WHERE dedupe_key LIKE ?',
      [`test:${eventId}:%`],
    ).catch(() => [])) as { status: string }[];
    return {
      subscriptions: subs.length,
      sent: rows.filter((r) => r.status === 'sent').length,
      failed: rows.filter((r) => r.status === 'failed').length,
    };
  }
}
