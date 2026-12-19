import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';

// Mock fetch ke Google: token endpoint + userinfo.
function mockGoogleFetch(profile: Record<string, unknown>): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/token')) {
      const body = String(init?.body ?? '');
      if (!body.includes('code_verifier=')) return new Response('{}', { status: 400 });
      return Response.json({ access_token: 'ya29.mock', token_type: 'Bearer', expires_in: 3600 });
    }
    if (url.includes('/userinfo')) {
      const auth = (init?.headers as Record<string, string> | undefined)?.authorization ?? '';
      if (auth !== 'Bearer ya29.mock') return new Response('{}', { status: 401 });
      return Response.json(profile);
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
}

let built: BuiltApp;
let base: string;
let profile: Record<string, unknown> = {
  sub: 'google-sub-1',
  email: 'sari@gmail.com',
  email_verified: true,
  name: 'Sari Google',
};

beforeAll(async () => {
  built = (await buildApp({
      dbPath: ':memory:',
      passphrase: 'uji-pass',
      googleAuth: {
        clientId: 'client-id-uji',
        clientSecret: 'secret-uji',
        publicUrl: 'https://mesh.example.test',
        fetchFn: (input, init) => mockGoogleFetch(profile)(input, init),
      },
    }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await built.close();
});

async function startAndGetState(): Promise<string> {
  const res = await fetch(`${base}/api/auth/google/start`, { redirect: 'manual' });
  expect(res.status).toBe(302);
  const location = (await res.headers.get('location')) ?? '';
  const url = new URL(location);
  expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
  expect((await url.searchParams.get('client_id'))).toBe('client-id-uji');
  expect((await url.searchParams.get('redirect_uri'))).toBe('https://mesh.example.test/api/auth/google/callback');
  expect((await url.searchParams.get('scope'))).toBe('openid email profile');
  expect((await url.searchParams.get('code_challenge_method'))).toBe('S256');
  expect((await url.searchParams.get('code_challenge'))).toBeTruthy();
  const state = (await url.searchParams.get('state'));
  expect(state).toBeTruthy();
  return state!;
}

describe('login Google', async () => {
  it('config menyatakan googleLogin true saat env lengkap', async () => {
    const res = await fetch(`${base}/api/auth/config`);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.googleLogin).toBe(true);
  });

  it('callback user baru membuat user + workspace + sesi, redirect fragment token', async () => {
    const state = await startAndGetState();
    const res = await fetch(`${base}/api/auth/google/callback?code=kode-1&state=${state}`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    const location = (await res.headers.get('location')) ?? '';
    expect(location.startsWith('https://mesh.example.test/#token=ams_')).toBe(true);
    const token = decodeURIComponent(location.split('#token=')[1]);
    const me = await fetch(`${base}/api/auth/me`, { headers: { authorization: `Bearer ${token}` } });
    expect(me.status).toBe(200);
    const payload = (await me.json()) as {
      user: { email: string; displayName: string; emailVerified: boolean };
      workspaces: { name: string }[];
    };
    expect(payload.user.email).toBe('sari@gmail.com');
    expect(payload.user.displayName).toBe('Sari Google');
    expect(payload.user.emailVerified).toBe(true);
    expect(payload.workspaces[0]?.name).toBe('Workspace Sari Google');
    const rooms = await fetch(`${base}/api/rooms`, { headers: { authorization: `Bearer ${token}` } });
    const roomsJson = (await rooms.json()) as { rooms: { name: string }[] };
    expect(roomsJson.rooms.some((r) => r.name === 'Ruang Kerja')).toBe(true);
  });

  it('callback email terdaftar menautkan google_sub dan login sebagai user itu', async () => {
    const reg = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Bimo', email: 'bimo@gmail.com', password: 'rahasia-bimo-1' }),
    });
    expect(reg.status).toBe(201);
    const regJson = (await reg.json()) as { user: { id: string } };

    profile = { sub: 'google-sub-2', email: 'bimo@gmail.com', email_verified: true, name: 'Bimo G' };
    const state = await startAndGetState();
    const res = await fetch(`${base}/api/auth/google/callback?code=kode-2&state=${state}`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    const location = (await res.headers.get('location')) ?? '';
    const token = decodeURIComponent(location.split('#token=')[1]);
    const me = await fetch(`${base}/api/auth/me`, { headers: { authorization: `Bearer ${token}` } });
    const payload = (await me.json()) as { user: { id: string; emailVerified: boolean } };
    expect(payload.user.id).toBe(regJson.user.id);
    expect(payload.user.emailVerified).toBe(true);

    const row = (await built.db.get('SELECT google_sub FROM users WHERE id = ?', [regJson.user.id])) as { google_sub: string };
    expect(row.google_sub).toBe('google-sub-2');
  });

  it('state salah ditolak dengan redirect auth_error', async () => {
    const res = await fetch(`${base}/api/auth/google/callback?code=kode-x&state=state-ngawur`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect((await res.headers.get('location'))).toBe('https://mesh.example.test/?auth_error=google');
  });

  it('email belum terverifikasi di Google ditolak', async () => {
    profile = { sub: 'google-sub-3', email: 'belum@gmail.com', email_verified: false, name: 'Belum' };
    const state = await startAndGetState();
    const res = await fetch(`${base}/api/auth/google/callback?code=kode-3&state=${state}`, { redirect: 'manual' });
    expect((await res.headers.get('location'))).toBe('https://mesh.example.test/?auth_error=google');
  });
});

describe('login Google alur mobile (aplikasi Android)', async () => {
  const NONCE = 'nonce-aplikasi-uji-0123456789abcdef';

  async function startMobileAndGetState(nonce = NONCE): Promise<string> {
    const res = await fetch(`${base}/api/auth/google/start?flow=mobile&nonce=${nonce}`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    const url = new URL((await res.headers.get('location')) ?? '');
    return url.searchParams.get('state')!;
  }

  async function exchange(code: string, nonce: string) {
    return fetch(`${base}/api/auth/google/mobile/exchange`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, nonce }),
    });
  }

  it('start mobile tanpa nonce sah ditolak 400', async () => {
    const res = await fetch(`${base}/api/auth/google/start?flow=mobile&nonce=pendek`, { redirect: 'manual' });
    expect(res.status).toBe(400);
  });

  it('callback mobile redirect deep link berisi kode, tukar kode memberi sesi', async () => {
    profile = { sub: 'google-sub-mobile', email: 'mobile@gmail.com', email_verified: true, name: 'Mobile Uji' };
    const state = await startMobileAndGetState();
    const res = await fetch(`${base}/api/auth/google/callback?code=kode-m1&state=${state}`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    const location = (await res.headers.get('location')) ?? '';
    expect(location.startsWith('id.astastore.astamesh://auth/callback?code=')).toBe(true);
    expect(location).not.toContain('token=');
    const code = decodeURIComponent(location.split('code=')[1]);

    const exchanged = await exchange(code, NONCE);
    expect(exchanged.status).toBe(200);
    const payload = (await exchanged.json()) as { token: string; user: { email: string } };
    expect(payload.token.startsWith('ams_')).toBe(true);
    expect(payload.user.email).toBe('mobile@gmail.com');
    const me = await fetch(`${base}/api/auth/me`, { headers: { authorization: `Bearer ${payload.token}` } });
    expect(me.status).toBe(200);

    // Kode sekali pakai: tukar ulang ditolak.
    const replay = await exchange(code, NONCE);
    expect(replay.status).toBe(401);
  });

  it('nonce salah ditolak dan kode ikut hangus', async () => {
    const state = await startMobileAndGetState();
    const res = await fetch(`${base}/api/auth/google/callback?code=kode-m2&state=${state}`, { redirect: 'manual' });
    const code = decodeURIComponent(((await res.headers.get('location')) ?? '').split('code=')[1]);
    const wrong = await exchange(code, 'nonce-lain-0123456789abcdef0123');
    expect(wrong.status).toBe(401);
    const retry = await exchange(code, NONCE);
    expect(retry.status).toBe(401);
  });

  it('callback mobile gagal redirect deep link error, bukan web', async () => {
    profile = { sub: 'google-sub-mobile-2', email: 'gagal@gmail.com', email_verified: false, name: 'Gagal' };
    const state = await startMobileAndGetState();
    const res = await fetch(`${base}/api/auth/google/callback?code=kode-m3&state=${state}`, { redirect: 'manual' });
    expect((await res.headers.get('location'))).toBe('id.astastore.astamesh://auth/callback?error=google');
  });

  it('kode mobile kedaluwarsa ditolak', async () => {
    profile = { sub: 'google-sub-mobile-3', email: 'kedaluwarsa@gmail.com', email_verified: true, name: 'Kedaluwarsa' };
    const state = await startMobileAndGetState();
    const res = await fetch(`${base}/api/auth/google/callback?code=kode-m4&state=${state}`, { redirect: 'manual' });
    const code = decodeURIComponent(((await res.headers.get('location')) ?? '').split('code=')[1]);
    // Paksa kedaluwarsa: geser jam melewati TTL 2 menit.
    const realNow = Date.now;
    Date.now = () => realNow() + 3 * 60 * 1000;
    try {
      const expired = await exchange(code, NONCE);
      expect(expired.status).toBe(401);
    } finally {
      Date.now = realNow;
    }
  });
});

describe('login Google nonaktif tanpa env', async () => {
  it('config googleLogin false dan start 404', async () => {
    const off = (await buildApp({
          dbPath: ':memory:',
          passphrase: 'uji-pass',
          googleAuth: { clientId: '', clientSecret: '', publicUrl: '' },
        }));
    await off.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = off.app.server.address() as { port: number };
    const offBase = `http://127.0.0.1:${addr.port}`;
    const cfg = await fetch(`${offBase}/api/auth/config`);
    const json = (await cfg.json()) as Record<string, unknown>;
    expect(json.googleLogin).toBe(false);
    const start = await fetch(`${offBase}/api/auth/google/start`, { redirect: 'manual' });
    expect(start.status).toBe(404);
    await off.close();
  });
});
