import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { CommerceError } from './commerce-bot.js';
import { isLoopbackIp, secretMatches } from './astac-bot.js';
import type { MarketplaceService } from './marketplace.js';
import type { Hub } from './hub.js';
export type CommerceGuard = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
export function commerceInternalGuard(secret: () => string | null): CommerceGuard { return async (req, reply) => { const presented = req.headers['x-asta-secret']; if (!isLoopbackIp(req.ip) || !secretMatches(secret() ?? '', typeof presented === 'string' ? presented : undefined) || !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '') || !secret())
    return reply.code(403).send({ ok: false, error: 'forbidden' }); }; }
export function registerMarketplaceRoutes(app: FastifyInstance, deps: {
    marketplace: MarketplaceService;
    sessionOnly: CommerceGuard;
    ownerOnly: CommerceGuard;
    internalGuard: CommerceGuard;
    hub: Hub;
}) {
    const { marketplace: m, sessionOnly, ownerOnly, internalGuard, hub } = deps;
    const wrap = (fn: (req: FastifyRequest) => Promise<unknown>) => async (req: FastifyRequest, reply: FastifyReply) => { try {
        return await fn(req);
    }
    catch (e) {
        if (e instanceof CommerceError)
            return reply.code(e.status).send({ error: e.code, message: e.message });
        if (e instanceof z.ZodError)
            return reply.code(400).send({ error: 'invalid_input', message: 'Data tidak valid.' });
        throw e;
    } };
    const id = (req: FastifyRequest) => z.object({ id: z.string().min(1) }).parse(req.params).id;
    app.post('/api/marketplace/listings', { preHandler: sessionOnly, bodyLimit: 2000000 }, wrap(async (req) => ({ listing: await m.createListing(req.auth!.userId, req.body) })));
    app.get('/api/marketplace/listings', { preHandler: sessionOnly }, wrap(async (req) => m.listListings(req.auth!.userId, z.object({ limit: z.coerce.number().int().positive().optional(), offset: z.coerce.number().int().nonnegative().optional(), q: z.string().trim().max(120).optional(), minPrice: z.coerce.number().int().nonnegative().optional(), maxPrice: z.coerce.number().int().nonnegative().optional(), sort: z.enum(['newest', 'price_asc', 'price_desc', 'best_selling', 'rating']).optional(), ownedOnly: z.coerce.boolean().optional() }).parse(req.query))));
    app.get('/api/marketplace/listings/:id', { preHandler: sessionOnly }, wrap(async (req) => ({ listing: await m.getListing(req.auth!.userId, id(req)) })));
    app.get('/api/marketplace/listings/:id/reviews', { preHandler: sessionOnly }, wrap(async (req) => ({ reviews: await m.listReviews(id(req)) })));
    app.post('/api/marketplace/listings/:id/reviews', { preHandler: sessionOnly }, wrap(async (req) => m.upsertReview(req.auth!.userId, id(req), req.body)));
    app.get('/api/marketplace/sellers/:id', { preHandler: sessionOnly }, wrap(async (req) => m.sellerProfile(req.auth!.userId, id(req))));
    app.post('/api/internal/marketplace/reviews/remove', { onRequest: internalGuard }, wrap(req => m.removeReview(z.object({ reviewId: z.string().min(1) }).parse(req.body).reviewId)));
    app.get('/api/marketplace/my', { preHandler: sessionOnly }, wrap(req => m.my(req.auth!.userId)));
    app.post('/api/marketplace/listings/:id/buy', { preHandler: sessionOnly }, wrap(async (req) => ({ purchase: await m.buy(req.auth!.userId, id(req)) })));
    app.post('/api/marketplace/listings/:id/unlist', { preHandler: sessionOnly }, wrap(async (req) => ({ listing: await m.unlist(req.auth!.userId, id(req)) })));
    app.post('/api/internal/marketplace/remove', { onRequest: internalGuard }, wrap(req => m.remove(z.object({ listingId: z.string().min(1) }).parse(req.body).listingId)));
    app.post('/api/marketplace/purchases/:id/install', { preHandler: [sessionOnly, ownerOnly] }, wrap(async (req) => { const { agentId } = z.object({ agentId: z.string().min(1) }).parse(req.body); const result = await m.install(req.auth!.userId, req.auth!.workspaceId, id(req), agentId); await hub.announceAgentUpdated(agentId, req.auth!.workspaceId); return result; }));
}
