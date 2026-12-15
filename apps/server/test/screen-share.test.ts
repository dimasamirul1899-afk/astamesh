import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScreenShares, registerScreenShareRoutes, shareIceServers } from '../src/screen-share.js';

const owner = { userId: 'owner', workspaceId: 'home' };
const other = { userId: 'other', workspaceId: 'home' };
const offer = { type: 'offer', sdp: 'synthetic offer' } as const;
const answer = { type: 'answer', sdp: 'synthetic answer' } as const;

describe('view-only screen share', () => {
  it('isolates owner, workspace, and peer grants; host must consent before signals', () => {
    const s = new ScreenShares();
    const host = s.create(owner);
    expect(() => s.join(other, host.id)).toThrow('share_not_found');
    expect(() => s.join({ ...owner, workspaceId: 'elsewhere' }, host.id)).toThrow('share_not_found');
    const viewer = s.join(owner, host.id);
    expect(() => s.join(owner, host.id)).toThrow('viewer_already_requested');
    expect(() => s.send(owner, host.id, host.capability, offer)).toThrow('host_approval_required');
    expect(() => s.approve(owner, host.id, viewer.capability)).toThrow('host_required');
    expect(() => s.poll(owner, host.id, 'a'.repeat(32), 0)).toThrow('share_not_found');
    s.approve(owner, host.id, host.capability);
    expect(() => s.send(owner, host.id, viewer.capability, offer)).toThrow('invalid_offer');
    s.send(owner, host.id, host.capability, offer);
    expect(() => s.send(owner, host.id, host.capability, offer)).toThrow('invalid_offer');
    s.send(owner, host.id, viewer.capability, answer);
    // ICE restart: re-offer setelah answer sah, lalu answer baru.
    s.send(owner, host.id, host.capability, offer);
    expect(() => s.send(owner, host.id, host.capability, offer)).toThrow('invalid_offer');
    s.send(owner, host.id, viewer.capability, answer);
    expect(s.poll(owner, host.id, viewer.capability, 0).signals).toEqual([
      { seq: 1, signal: offer }, { seq: 3, signal: offer },
    ]);
    expect(s.poll(owner, host.id, host.capability, 0).signals).toEqual([
      { seq: 2, signal: answer }, { seq: 4, signal: answer },
    ]);
    expect(s.poll(owner, host.id, viewer.capability, 3).signals).toEqual([]);
    s.stop(owner, host.id, viewer.capability);
    expect(() => s.poll(owner, host.id, host.capability, 0)).toThrow('share_not_found');
  });

  it('expires invitations and limits concurrent sessions', () => {
    let time = 1000;
    const s = new ScreenShares(() => time);
    const x = s.create(owner);
    s.create(owner);
    expect(() => s.create({ ...owner, workspaceId: 'other-project' })).toThrow('too_many_shares');
    time += 120_001;
    expect(() => s.join(owner, x.id)).toThrow('share_not_found');
    const host = s.create(owner);
    const viewer = s.join(owner, host.id);
    s.approve(owner, host.id, host.capability);
    time += 900_001;
    expect(() => s.poll(owner, host.id, viewer.capability, 0)).toThrow('share_not_found');
  });

  it('memperpanjang sesi aktif dengan batas 60 menit ke depan', () => {
    let time = 1000;
    const s = new ScreenShares(() => time);
    const host = s.create(owner);
    const viewer = s.join(owner, host.id);
    expect(() => s.extend(owner, host.id, host.capability)).toThrow('host_approval_required');
    s.approve(owner, host.id, host.capability);
    const first = s.extend(owner, host.id, viewer.capability);
    expect(first.expiresAt).toBe(1000 + 30 * 60_000);
    time += 10 * 60_000;
    s.extend(owner, host.id, host.capability);
    const third = s.extend(owner, host.id, host.capability);
    expect(third.expiresAt).toBe(1000 + 60 * 60_000);
    const capped = s.extend(owner, host.id, host.capability);
    expect(capped.expiresAt).toBe(time + 60 * 60_000);
    time = capped.expiresAt + 1;
    expect(() => s.poll(owner, host.id, viewer.capability, 0)).toThrow('share_not_found');
  });

  it('provides time-limited TURN credentials without sending the server secret', () => {
    const ice = shareIceServers('session', 1_700_000_123_000, {
      ASTAMESH_SCREEN_STUN_URLS: 'https://ignored.example,stun:stun.example',
      ASTAMESH_SCREEN_TURN_URLS: 'turns:turn.example:5349',
      ASTAMESH_SCREEN_TURN_SECRET: 'test-only-secret',
    });
    expect(ice[0]).toEqual({ urls: ['stun:stun.example'] });
    expect(ice[1]).toMatchObject({ urls: ['turns:turn.example:5349'], username: '1700000123:session' });
    expect(ice[1].credential).toMatch(/^[A-Za-z0-9+/]+=$/);
    expect(JSON.stringify(ice)).not.toContain('test-only-secret');
  });
});

describe('screen sharing HTTP boundaries', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('gates API behind auth and configuration; rejects non-media/control payloads', async () => {
    const app = Fastify();
    registerScreenShareRoutes(app, async (request, reply) => {
      if (request.headers.authorization !== 'Bearer synthetic') reply.code(401).send({ error: 'unauthorized' });
    }, () => owner);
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
