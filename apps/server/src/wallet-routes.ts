import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { CommerceError } from './commerce-bot.js';
import type { WalletService } from './wallet.js';
import type { CommerceGuard } from './marketplace-routes.js';

export function registerWalletRoutes(app: FastifyInstance, deps: {
  wallet: WalletService;
  sessionOnly: CommerceGuard;
  internalGuard: CommerceGuard;
}) {
  const { wallet: w, sessionOnly, internalGuard } = deps;
  const wrap = (fn: (req: FastifyRequest) => Promise<unknown>) => async (req: FastifyRequest, reply: FastifyReply) => {
    try { return await fn(req); } catch (e) {
      if (e instanceof CommerceError) return reply.code(e.status).send({ ok: false, error: e.code, message: e.message });
      if (e instanceof z.ZodError) return reply.code(400).send({ ok: false, error: 'invalid_input', message: 'Data tidak valid.' });
      throw e;
    }
  };
  app.get('/api/wallet', { preHandler: sessionOnly }, wrap(req => w.getWallet(req.auth!.userId)));
  app.post('/api/wallet/merge', { preHandler: sessionOnly }, wrap(req => w.merge(req.auth!.userId)));
  app.post('/api/topup/create', { preHandler: sessionOnly }, wrap(req => w.createTopup(req.auth!.userId, req.body)));
  app.get('/api/topup/:invoiceId/status', { preHandler: sessionOnly }, wrap(req => w.getTopupStatus(req.auth!.userId, z.object({ invoiceId: z.string().min(1) }).parse(req.params).invoiceId)));
  app.get('/api/topup', { preHandler: sessionOnly }, wrap(req => w.listTopups(req.auth!.userId, z.object({ limit: z.coerce.number().int().positive().optional() }).parse(req.query).limit)));
  app.post('/api/internal/topup/settled', { onRequest: internalGuard }, wrap(async (req) => {
    const body = z.object({
      mesh_user_id: z.string().min(1), invoice_id: z.string().min(1), amount_rp: z.number().int(),
      astac_amount: z.number().int(), request_id: z.string().min(1), credited_to: z.enum(['mesh', 'bot']),
    }).parse(req.body);
    return w.settle(body);
  }));
}
