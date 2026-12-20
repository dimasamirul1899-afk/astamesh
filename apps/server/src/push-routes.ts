// Rute notifikasi push (v0.24.0). Semua endpoint langganan/preferensi
// butuh sesi pengguna (sessionOnly) dan selalu terikat req.auth.userId —
// langganan pengguna lain tidak pernah terlihat (lintas pengguna = 404).
// Kunci publik VAPID bersifat publik (memang dirancang untuk dibagikan
// ke browser) sehingga endpoint-nya terbuka seperti /api/auth/config.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  isValidQuietTime,
  isValidTimezone,
  type PushPreferences,
  type PushService,
  type PushSubscription,
} from './push.js';

type Guard = (req: FastifyRequest, reply: FastifyReply) => Promise<void>;

const webpushSchema = z.object({
  kind: z.literal('webpush'),
  endpoint: z.string().trim().min(10).max(2048),
  keys: z.object({
    p256dh: z.string().trim().min(10).max(512),
    auth: z.string().trim().min(5).max(256),
  }),
  userAgent: z.string().max(500).optional(),
});

const fcmSchema = z.object({
  kind: z.literal('fcm'),
  token: z.string().trim().min(10).max(4096),
  userAgent: z.string().max(500).optional(),
});

const subscriptionSchema = z.union([webpushSchema, fcmSchema]);

const unsubscribeSchema = z.object({ endpoint: z.string().trim().min(5).max(4096) });

const preferencesSchema = z.object({
  agentReply: z.boolean().optional(),
  dm: z.boolean().optional(),
  friendRequest: z.boolean().optional(),
  scheduledRun: z.boolean().optional(),
  marketplaceSale: z.boolean().optional(),
  quietStart: z.string().nullable().optional(),
  quietEnd: z.string().nullable().optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
});

function base64urlLength(value: string): number {
  try {
    return Buffer.from(value, 'base64url').length;
  } catch {
    return -1;
  }
}

/** Endpoint push service wajib HTTPS (http hanya untuk stub lokal 127.0.0.1/localhost). */
function validWebpushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
}

function publicSubscription(sub: PushSubscription): Record<string, unknown> {
  return {
    id: sub.id,
    kind: sub.kind,
    endpoint: sub.endpoint,
    userAgent: sub.userAgent,
    createdAt: sub.createdAt,
    lastSeenAt: sub.lastSeenAt,
  };
}

export function registerPushRoutes(
  app: FastifyInstance,
  deps: { push: PushService; sessionOnly: Guard },
): void {
  const { push, sessionOnly } = deps;

  const invalid = (reply: FastifyReply, message: string) =>
    reply.code(400).send({ error: 'invalid_input', message });

  app.get('/api/push/vapid-public-key', async () => ({
    publicKey: await push.vapidPublicKey(),
    fcmConfigured: push.fcmConfigured,
  }));

  app.get('/api/push/subscriptions', { preHandler: sessionOnly }, async (req) => {
    const subscriptions = await push.listSubscriptions(req.auth!.userId);
    return { subscriptions: subscriptions.map(publicSubscription), fcmConfigured: push.fcmConfigured };
  });

  app.post('/api/push/subscriptions', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = subscriptionSchema.safeParse(req.body);
    if (!parsed.success) return invalid(reply, 'Data langganan tidak valid.');
    const body = parsed.data;
    const userAgent = body.userAgent ?? (typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : '');
    if (body.kind === 'webpush') {
      if (!validWebpushEndpoint(body.endpoint)) return invalid(reply, 'Endpoint langganan harus URL HTTPS push service.');
      if (base64urlLength(body.keys.p256dh) !== 65 || base64urlLength(body.keys.auth) !== 16) {
        return invalid(reply, 'Kunci langganan tidak valid.');
      }
      const sub = await push.upsertSubscription({
        userId: req.auth!.userId,
        kind: 'webpush',
        endpoint: body.endpoint,
        p256dh: body.keys.p256dh,
        auth: body.keys.auth,
        userAgent,
      });
      return reply.code(201).send({ subscription: publicSubscription(sub) });
    }
    if (/\s/.test(body.token)) return invalid(reply, 'Token FCM tidak valid.');
    const sub = await push.upsertSubscription({
      userId: req.auth!.userId,
      kind: 'fcm',
      endpoint: body.token,
      userAgent,
    });
    return reply.code(201).send({ subscription: publicSubscription(sub), fcmConfigured: push.fcmConfigured });
  });

  app.delete('/api/push/subscriptions/:id', { preHandler: sessionOnly }, async (req, reply) => {
    const id = z.object({ id: z.string().min(1) }).parse(req.params).id;
    const removed = await push.deleteSubscription(req.auth!.userId, id);
    if (!removed) return reply.code(404).send({ error: 'subscription_not_found', message: 'Langganan tidak ditemukan.' });
    return { ok: true };
  });

  app.post('/api/push/subscriptions/unsubscribe', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = unsubscribeSchema.safeParse(req.body);
    if (!parsed.success) return invalid(reply, 'Endpoint wajib diisi.');
    const removed = await push.deleteSubscriptionByEndpoint(req.auth!.userId, parsed.data.endpoint);
    return { ok: true, removed };
  });

  app.get('/api/push/preferences', { preHandler: sessionOnly }, async (req) => ({
    preferences: await push.getPreferences(req.auth!.userId),
  }));

  app.put('/api/push/preferences', { preHandler: sessionOnly }, async (req, reply) => {
    const parsed = preferencesSchema.safeParse(req.body);
    if (!parsed.success) return invalid(reply, 'Data preferensi tidak valid.');
    const current = await push.getPreferences(req.auth!.userId);
    const next: PushPreferences = {
      agentReply: parsed.data.agentReply ?? current.agentReply,
      dm: parsed.data.dm ?? current.dm,
      friendRequest: parsed.data.friendRequest ?? current.friendRequest,
      scheduledRun: parsed.data.scheduledRun ?? current.scheduledRun,
      marketplaceSale: parsed.data.marketplaceSale ?? current.marketplaceSale,
      quietStart: parsed.data.quietStart !== undefined ? parsed.data.quietStart : current.quietStart,
      quietEnd: parsed.data.quietEnd !== undefined ? parsed.data.quietEnd : current.quietEnd,
      timezone: parsed.data.timezone ?? current.timezone,
    };
    if ((next.quietStart === null) !== (next.quietEnd === null)) {
      return invalid(reply, 'Jam tenang butuh jam mulai dan jam selesai sekaligus.');
    }
    if (next.quietStart !== null && (!isValidQuietTime(next.quietStart) || !isValidQuietTime(next.quietEnd!))) {
      return invalid(reply, 'Format jam tenang harus HH:MM (00:00–23:59).');
    }
    if (!isValidTimezone(next.timezone)) return invalid(reply, `Zona waktu tidak dikenal: ${next.timezone}`);
    return { preferences: await push.updatePreferences(req.auth!.userId, next) };
  });

  app.post('/api/push/test', { preHandler: sessionOnly }, async (req) => {
    const result = await push.sendTest(req.auth!.userId);
    return { ok: true, ...result, fcmConfigured: push.fcmConfigured };
  });
}
