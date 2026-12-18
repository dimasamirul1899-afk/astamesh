import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';

const INVITE_MS = 2 * 60_000;
const SESSION_MS = 15 * 60_000;
const EXTEND_MS = 15 * 60_000;
const MAX_AHEAD_MS = 60 * 60_000;
const MAX_SESSIONS = 128;
const MAX_SIGNALS = 256;
const capPattern = /^[a-f0-9]{32}$/;
const idPattern = /^[a-f0-9]{24}$/;
const key = (bytes: number) => randomBytes(bytes).toString('hex');
const signalSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('offer'), sdp: z.string().min(1).max(24_000) }).strict(),
  z.object({ type: z.literal('answer'), sdp: z.string().min(1).max(24_000) }).strict(),
  z.object({ type: z.literal('ice'), candidate: z.object({
    candidate: z.string().max(2048),
    sdpMid: z.string().max(128).nullable().optional(),
    sdpMLineIndex: z.number().int().min(0).max(128).nullable().optional(),
    usernameFragment: z.string().max(256).nullable().optional(),
  }).strict() }).strict(),
]);
type Signal = z.infer<typeof signalSchema>;
type Side = 'host' | 'viewer';
type State = 'waiting' | 'requested' | 'approved';
type SignalEvent = { seq: number; signal: Signal };
export type ScreenScope = { userId: string; workspaceId: string };
type Share = {
  id: string; scope: ScreenScope; host: string; viewer?: string;
  state: State; expires: number; seq: number; offered: boolean; answered: boolean;
  queues: Record<Side, SignalEvent[]>;
};
class ShareError extends Error {
  constructor(readonly status: number, readonly code: string, readonly retryAfterSeconds?: number) { super(code); }
}
const sameScope = (a: ScreenScope, b: ScreenScope) => a.userId === b.userId && a.workspaceId === b.workspaceId;
const matches = async (input: string, cap?: string) =>
  Boolean(cap && (await capPattern.test(input)) && timingSafeEqual(Buffer.from(input), Buffer.from(cap)));

export class ScreenShares {
  private readonly sessions = new Map<string, Share>();
  constructor(private readonly clock = Date.now) {}

  private async sweep() {
    const now = this.clock();
    for (const [id, share] of this.sessions) if (share.expires <= now) this.sessions.delete(id);
  }

  private async get(scope: ScreenScope, id: string) {
    (await this.sweep());
    const share = this.sessions.get(id);
    if (!share || !sameScope(scope, share.scope)) throw new ShareError(404, 'share_not_found');
    return share;
  }

  private async side(share: Share, capability: string): Promise<Side> {
    if ((await matches(capability, share.host))) return 'host';
    if ((await matches(capability, share.viewer))) return 'viewer';
    throw new ShareError(404, 'share_not_found');
  }

  async create(scope: ScreenScope) {
    (await this.sweep());
    if (this.sessions.size >= MAX_SESSIONS ||
        [...this.sessions.values()].filter(s => s.scope.userId === scope.userId).length >= 2) {
      throw new ShareError(429, 'too_many_shares', 30);
    }
    const id = (await key(12));
    const host = (await key(16));
    this.sessions.set(id, {
      id, scope, host, state: 'waiting', expires: this.clock() + INVITE_MS, seq: 0,
      offered: false, answered: false, queues: { host: [], viewer: [] },
    });
    return { id, capability: host };
  }

  async join(scope: ScreenScope, id: string) {
    const share = (await this.get(scope, id));
    if (share.state !== 'waiting') throw new ShareError(409, 'viewer_already_requested');
    const viewer = (await key(16));
    share.viewer = viewer;
    share.state = 'requested';
    return { id, capability: viewer };
  }

  async approve(scope: ScreenScope, id: string, capability: string) {
    const share = (await this.get(scope, id));
    if ((await this.side(share, capability)) !== 'host') throw new ShareError(403, 'host_required');
    if (share.state !== 'requested') throw new ShareError(409, 'viewer_not_waiting');
    share.state = 'approved';
    share.expires = this.clock() + SESSION_MS;
  }

  /** Perpanjang sesi aktif 15 menit (maks 60 menit di depan waktu sekarang). */
  async extend(scope: ScreenScope, id: string, capability: string) {
    const share = (await this.get(scope, id));
    (await this.side(share, capability));
    if (share.state !== 'approved') throw new ShareError(409, 'host_approval_required');
    const now = this.clock();
    share.expires = Math.min(Math.max(share.expires, now) + EXTEND_MS, now + MAX_AHEAD_MS);
    return { expiresAt: share.expires };
  }

  async send(scope: ScreenScope, id: string, capability: string, signal: Signal) {
    const share = (await this.get(scope, id));
    const side = (await this.side(share, capability));
    if (share.state !== 'approved') throw new ShareError(409, 'host_approval_required');
    if (share.seq >= MAX_SIGNALS) throw new ShareError(429, 'signal_limit');
    if (signal.type === 'offer') {
      // Offer pertama, atau re-offer ICE-restart setelah answer sebelumnya.
      if (side !== 'host' || (share.offered && !share.answered)) throw new ShareError(409, 'invalid_offer');
      share.offered = true;
      share.answered = false;
    } else if (signal.type === 'answer') {
      if (side !== 'viewer' || !share.offered || share.answered) throw new ShareError(409, 'invalid_answer');
      share.answered = true;
    }
    share.queues[side === 'host' ? 'viewer' : 'host'].push({ seq: ++share.seq, signal });
  }

  async poll(scope: ScreenScope, id: string, capability: string, after: number) {
    const share = (await this.get(scope, id));
    const side = (await this.side(share, capability));
    return { state: share.state, expiresAt: share.expires, signals: share.queues[side].filter(e => e.seq > after) };
  }

  async stop(scope: ScreenScope, id: string, capability: string) {
    const share = (await this.get(scope, id));
    (await this.side(share, capability));
    this.sessions.delete(id);
  }
}

export async function shareIceServers(shareId: string, expiresAt: number, env = process.env) {
  const urls = (value: string | undefined, allowed: RegExp) =>
    (value ?? '').split(',').map(url => url.trim()).filter(url => allowed.test(url)).slice(0, 4);
  const stun = urls(env.ASTAMESH_SCREEN_STUN_URLS, /^stuns?:[^\s@]+$/);
  const turn = urls(env.ASTAMESH_SCREEN_TURN_URLS, /^turns?:[^\s@]+$/);
  const iceServers: { urls: string[]; username?: string; credential?: string }[] = [];
  if (stun.length) iceServers.push({ urls: stun });
  if (turn.length && env.ASTAMESH_SCREEN_TURN_SECRET) {
    const username = Math.floor(expiresAt / 1000) + ':' + shareId;
    const credential = (await createHmac('sha1', env.ASTAMESH_SCREEN_TURN_SECRET).update(username)).digest('base64');
    iceServers.push({ urls: turn, username, credential });
  }
  return iceServers;
}

type SessionGuard = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
export async function registerScreenShareRoutes(
  app: FastifyInstance, sessionOnly: SessionGuard, scopeFor: (req: FastifyRequest) => ScreenScope,
) {
  const shares = new ScreenShares();
  const prefix = '/api/screen-share';
  const enabled = () => process.env.ASTAMESH_SCREEN_SHARE === '1';
  async function bind(method: 'GET' | 'POST' | 'DELETE', path: string, run: (req: FastifyRequest, scope: ScreenScope) => unknown) {
    app.route({
            method, url: prefix + path, preHandler: sessionOnly, bodyLimit: 32_768,
            async handler(req, reply) {
              reply.header('Cache-Control', 'no-store');
              if (!enabled() && path !== '/config') return (await reply.code(404).send({ error: 'screen_share_disabled' }));
              try { return (await run(req, scopeFor(req))); }
              catch (err) {
                if (err instanceof ShareError) {
                  if (err.status === 429 && err.retryAfterSeconds !== undefined) reply.header('Retry-After', String(err.retryAfterSeconds));
                  return (await reply.code(err.status).send({ error: err.code }));
                }
                if (err instanceof z.ZodError) return (await reply.code(400).send({ error: 'invalid_screen_share_request' }));
                throw err;
              }
            },
          });
  }
  const id = (req: FastifyRequest) => z.object({ id: z.string().regex(idPattern) }).parse(req.params).id;
  const cap = (req: FastifyRequest) => z.string().regex(capPattern).parse(req.headers['x-screen-capability']);
  (await bind('GET', '/config', () => ({ enabled: enabled() })));
  (await bind('POST', '', async (_req, scope) => (await shares.create(scope))));
  (await bind('POST', '/:id/join', async (req, scope) => (await shares.join(scope, id(req)))));
  (await bind('GET', '/:id', async (req, scope) => {
        const { after } = z.object({ after: z.coerce.number().int().min(0).max(MAX_SIGNALS).default(0) }).parse(req.query);
        return (await shares.poll(scope, id(req), cap(req), after));
      }));
  (await bind('GET', '/:id/ice', async (req, scope) => {
        const shareId = id(req);
        const status = (await shares.poll(scope, shareId, cap(req), MAX_SIGNALS));
        if (status.state !== 'approved') throw new ShareError(409, 'host_approval_required');
        return { iceServers: (await shareIceServers(shareId, status.expiresAt)) };
      }));
  (await bind('POST', '/:id/approve', async (req, scope) => { (await shares.approve(scope, id(req), cap(req))); return { ok: true }; }));
  (await bind('POST', '/:id/extend', async (req, scope) => (await shares.extend(scope, id(req), cap(req)))));
  (await bind('POST', '/:id/signal', async (req, scope) => { (await shares.send(scope, id(req), cap(req), signalSchema.parse(req.body))); return { ok: true }; }));
  (await bind('DELETE', '/:id', async (req, scope) => { (await shares.stop(scope, id(req), cap(req))); return { ok: true }; }));
}
