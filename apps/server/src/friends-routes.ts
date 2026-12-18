// Rute Friends + DM (v0.22.0). Semua endpoint butuh sesi pengguna
// (sessionOnly): token agen tidak mengelola pertemanan.
// Respons tidak pernah memuat email pihak lain — hanya nama + id.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Db } from './db.js';
import type { Hub } from './hub.js';
import {
  acceptFriend,
  blockFriend,
  declineFriend,
  dmAccess,
  dmPeerInfo,
  FriendError,
  listFriends,
  openDm,
  removeFriend,
  requestFriend,
} from './friends.js';

type Guard = (req: FastifyRequest, reply: FastifyReply) => Promise<void>;

const requestSchema = z.object({ email: z.string().trim().min(3).max(320) });

export function registerFriendsRoutes(app: FastifyInstance, deps: { db: Db; sessionOnly: Guard; hub: Hub }): void {
  const { db, sessionOnly, hub } = deps;

  const wrap = (fn: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) => async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      return await fn(req, reply);
    } catch (e) {
      if (e instanceof FriendError) return reply.code(e.status).send({ error: e.code, message: e.message });
      if (e instanceof z.ZodError) return reply.code(400).send({ error: 'invalid_input', message: 'Data tidak valid.' });
      throw e;
    }
  };

  const friendshipId = (req: FastifyRequest) => z.object({ id: z.string().min(1) }).parse(req.params).id;

  app.get('/api/friends', { preHandler: sessionOnly }, wrap(async (req) => {
    const online = await hub.onlineUserIds();
    return listFriends(db, req.auth!.userId, online);
  }));

  app.post('/api/friends/request', { preHandler: sessionOnly }, wrap(async (req, reply) => {
    const body = requestSchema.parse(req.body);
    const entry = await requestFriend(db, req.auth!.userId, body.email, await hub.onlineUserIds());
    return reply.code(201).send({ friend: entry });
  }));

  app.post('/api/friends/:id/accept', { preHandler: sessionOnly }, wrap(async (req) => {
    const friend = await acceptFriend(db, friendshipId(req), req.auth!.userId, await hub.onlineUserIds());
    return { friend };
  }));

  app.post('/api/friends/:id/decline', { preHandler: sessionOnly }, wrap(async (req) => {
    return declineFriend(db, friendshipId(req), req.auth!.userId);
  }));

  app.post('/api/friends/:id/block', { preHandler: sessionOnly }, wrap(async (req) => {
    return blockFriend(db, friendshipId(req), req.auth!.userId);
  }));

  app.delete('/api/friends/:id', { preHandler: sessionOnly }, wrap(async (req) => {
    return removeFriend(db, friendshipId(req), req.auth!.userId);
  }));

  app.post('/api/friends/:id/dm', { preHandler: sessionOnly }, wrap(async (req, reply) => {
    const room = await openDm(db, friendshipId(req), req.auth!.userId, req.auth!.agentId);
    // Umumkan agar klien lawan bicara yang sedang online memuat ruang
    // baru tanpa refresh manual (pengiriman event DM dibatasi pasangan).
    await hub.announceRoomCreated(room.id, room.workspaceId);
    const access = await dmAccess(db, room, req.auth!.userId);
    const peer = await dmPeerInfo(db, room, req.auth!.userId);
    const { dmPairKey: _omit, ...publicRoom } = room;
    return reply.code(201).send({
      room: { ...publicRoom, dmPeer: peer, dmCanSend: access?.canSend ?? false },
      members: [],
    });
  }));
}
