import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScreenShares, registerScreenShareRoutes, shareIceServers } from '../src/screen-share.js';

const owner = { userId: 'owner', workspaceId: 'home' };
const other = { userId: 'other', workspaceId: 'home' };
const offer = { type: 'offer', sdp: 'synthetic offer' } as const;
const answer = { type: 'answer', sdp: 'synthetic answer' } as const;

describe('view-only screen share', async () => {
  it('isolates owner, workspace, and peer grants; host must consent before signals', async () => {
    const s = new ScreenShares();
    const host = (await s.create(owner));
    await expect(s.join(other, host.id)).rejects.toThrow('share_not_found');
    await expect(s.join({ ...owner, workspaceId: 'elsewhere' }, host.id)).rejects.toThrow('share_not_found');
    const viewer = (await s.join(owner, host.id));
    await expect(s.join(owner, host.id)).rejects.toThrow('viewer_already_requested');
    await expect(s.send(owner, host.id, host.capability, offer)).rejects.toThrow('host_approval_required');
    await expect(s.approve(owner, host.id, viewer.capability)).rejects.toThrow('host_required');
    await expect(s.poll(owner, host.id, 'a'.repeat(32), 0)).rejects.toThrow('share_not_found');
    (await s.approve(owner, host.id, host.capability));
    await expect(s.send(owner, host.id, viewer.capability, offer)).rejects.toThrow('invalid_offer');
    (await s.send(owner, host.id, host.capability, offer));
    await expect(s.send(owner, host.id, host.capability, offer)).rejects.toThrow('invalid_offer');
    (await s.send(owner, host.id, viewer.capability, answer));
    // ICE restart: re-offer setelah answer sah, lalu answer baru.
    (await s.send(owner, host.id, host.capability, offer));
    await expect(s.send(owner, host.id, host.capability, offer)).rejects.toThrow('invalid_offer');
    (await s.send(owner, host.id, viewer.capability, answer));
    expect((await s.poll(owner, host.id, viewer.capability, 0)).signals).toEqual([
      { seq: 1, signal: offer }, { seq: 3, signal: offer },
    ]);
    expect((await s.poll(owner, host.id, host.capability, 0)).signals).toEqual([
      { seq: 2, signal: answer }, { seq: 4, signal: answer },
    ]);
    expect((await s.poll(owner, host.id, viewer.capability, 3)).signals).toEqual([]);
    (await s.stop(owner, host.id, viewer.capability));
    await expect(s.poll(owner, host.id, host.capability, 0)).rejects.toThrow('share_not_found');
  });

  it('expires invitations and limits concurrent sessions', async () => {
    let time = 1000;
    const s = new ScreenShares(() => time);
    const x = (await s.create(owner));
    (await s.create(owner));
    await expect(s.create({ ...owner, workspaceId: 'other-project' })).rejects.toThrow('too_many_shares');
    time += 120_001;
    await expect(s.join(owner, x.id)).rejects.toThrow('share_not_found');
    const host = (await s.create(owner));
    const viewer = (await s.join(owner, host.id));
    (await s.approve(owner, host.id, host.capability));
    time += 900_001;
    await expect(s.poll(owner, host.id, viewer.capability, 0)).rejects.toThrow('share_not_found');
  });

  it('memperpanjang sesi aktif dengan batas 60 menit ke depan', async () => {
    let time = 1000;
    const s = new ScreenShares(() => time);
    const host = (await s.create(owner));
    const viewer = (await s.join(owner, host.id));
    await expect(s.extend(owner, host.id, host.capability)).rejects.toThrow('host_approval_required');
    (await s.approve(owner, host.id, host.capability));
    const first = (await s.extend(owner, host.id, viewer.capability));
    expect(first.expiresAt).toBe(1000 + 30 * 60_000);
    time += 10 * 60_000;
    (await s.extend(owner, host.id, host.capability));
    const third = (await s.extend(owner, host.id, host.capability));
    expect(third.expiresAt).toBe(1000 + 60 * 60_000);
    const capped = (await s.extend(owner, host.id, host.capability));
    expect(capped.expiresAt).toBe(time + 60 * 60_000);
    time = capped.expiresAt + 1;
    await expect(s.poll(owner, host.id, viewer.capability, 0)).rejects.toThrow('share_not_found');
  });

  it('provides time-limited TURN credentials without sending the server secret', async () => {
    const ice = (await shareIceServers('session', 1_700_000_123_000, {
          ASTAMESH_SCREEN_STUN_URLS: 'https://ignored.example,stun:stun.example',
          ASTAMESH_SCREEN_TURN_URLS: 'turns:turn.example:5349',
          ASTAMESH_SCREEN_TURN_SECRET: 'test-only-secret',
        }));
    expect(ice[0]).toEqual({ urls: ['stun:stun.example'] });
    expect(ice[1]).toMatchObject({ urls: ['turns:turn.example:5349'], username: '1700000123:session' });
    expect(ice[1].credential).toMatch(/^[A-Za-z0-9+/]+=$/);
    expect(JSON.stringify(ice)).not.toContain('test-only-secret');
  });
});

describe('screen sharing HTTP boundaries', async () => {
  afterEach(() => vi.unstubAllEnvs());
  it('gates API behind auth and configuration; rejects non-media/control payloads', async () => {
    const app = Fastify();
    (await registerScreenShareRoutes(app, async (request, reply) => {
            if (request.headers.authorization !== 'Bearer synthetic') (await reply.code(401).send({ error: 'unauthorized' }));
          }, () => owner));
    const api = '/api/screen-share';
    const headers = { authorization: 'Bearer synthetic' };
    try {
      vi.stubEnv('ASTAMESH_SCREEN_SHARE', '0');
      expect((await app.inject({ url: api + '/config', headers })).json()).toEqual({ enabled: false });
      expect((await app.inject({ method: 'POST', url: api, headers })).statusCode).toBe(404);
      vi.stubEnv('ASTAMESH_SCREEN_SHARE', '1');
      expect((await app.inject({ method: 'POST', url: api })).statusCode).toBe(401);
      const { id, capability } = (await app.inject({ method: 'POST', url: api, headers })).json();
      const host = { ...headers, 'x-screen-capability': capability };
      expect((await app.inject({ method: 'GET', url: api + '/' + id + '/ice', headers: host })).statusCode).toBe(409);
      const joined = await app.inject({ method: 'POST', url: api + '/' + id + '/join', headers });
      expect(joined.statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: api + '/' + id + '/approve', headers: host })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: api + '/' + id + '/signal', headers: host, payload: { type: 'input', key: 'a' } })).statusCode).toBe(400);
      expect((await app.inject({ method: 'POST', url: api + '/' + id + '/signal', headers: host, payload: offer })).statusCode).toBe(200);
      expect((await app.inject({ method: 'DELETE', url: api + '/' + id, headers: host })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});
