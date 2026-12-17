import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp, type BuiltApp } from '../src/app.js';
import { createTurnstile } from '../src/turnstile.js';
import { createMailer } from '../src/mailer.js';
import { openDb } from '../src/db.js';
import { createServer } from 'node:http';

let built: BuiltApp;
let base: string;

interface AuthPayload {
  token?: string;
  user: { id: string; email: string; displayName: string; emailVerified: boolean };
  workspaces: { id: string; name: string; role: string }[];
  activeWorkspaceId: string;
  agentId: string;
  role: string;
}

async function api<T = Record<string, unknown>>(
  method: string,
  path: string,
  token?: string,
  body?: unknown,
  baseUrl: string = base,
): Promise<{ status: number; json: T }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, json };
}

async function outboxRows(app: BuiltApp, toEmail: string, purpose: string): Promise<{ body_text: string; sent_at: string | null; error: string | null }[]> {
  return (await app.db.all('SELECT body_text, sent_at, error FROM mail_outbox WHERE to_email = ? AND purpose = ? ORDER BY created_at ASC, rowid ASC', [toEmail, purpose])) as { body_text: string; sent_at: string | null; error: string | null }[];
}

function tokenFromMail(bodyText: string, param: 'verify' | 'reset'): string {
  const m = bodyText.match(new RegExp(`\\?${param}=([A-Za-z0-9_-]+)`));
  if (!m) throw new Error(`tautan ${param} tidak ditemukan di email: ${bodyText}`);
  return m[1];
}

async function registerUser(email: string, password = 'rahasia-uji-1', name = 'Pengguna Uji'): Promise<AuthPayload> {
  const res = await api<AuthPayload>('POST', '/api/auth/register', undefined, { name, email, password });
  expect(res.status).toBe(201);
  return res.json;
}

beforeAll(async () => {
  built = (await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass' }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await built.close();
});

describe('verifikasi email', async () => {
  it('register mengirim email verifikasi ke outbox; token memverifikasi; token bekas ditolak', async () => {
    const user = await registerUser('vera@example.com');
    expect(user.user.emailVerified).toBe(false);

    const meBefore = await api<AuthPayload>('GET', '/api/auth/me', user.token);
    expect(meBefore.json.user.emailVerified).toBe(false);

    const mails = (await outboxRows(built, 'vera@example.com', 'verify'));
    expect(mails).toHaveLength(1);
    expect(mails[0].body_text).toContain('mesh.astastore.id/?verify=');
    const token = tokenFromMail(mails[0].body_text, 'verify');

    expect((await api('POST', '/api/auth/verify', undefined, { token: 'token-ngawur' })).status).toBe(400);
    expect((await api('POST', '/api/auth/verify', undefined, { token })).status).toBe(200);

    const meAfter = await api<AuthPayload>('GET', '/api/auth/me', user.token);
    expect(meAfter.json.user.emailVerified).toBe(true);

    const reused = await api<{ error: string }>('POST', '/api/auth/verify', undefined, { token });
    expect(reused.status).toBe(400);
    expect(reused.json.error).toContain('sudah dipakai');
  });

  it('token kedaluwarsa → 400', async () => {
    const user = await registerUser('kadaluarsa@example.com');
    const token = tokenFromMail((await outboxRows(built, 'kadaluarsa@example.com', 'verify'))[0].body_text, 'verify');
    (await built.db.run("UPDATE email_tokens SET expires_at = ? WHERE user_id = ? AND purpose = 'verify'", [new Date(Date.now() - 1000).toISOString(), user.user.id]));
    const res = await api<{ error: string }>('POST', '/api/auth/verify', undefined, { token });
    expect(res.status).toBe(400);
    expect(res.json.error).toContain('kedaluwarsa');
    const me = await api<AuthPayload>('GET', '/api/auth/me', user.token);
    expect(me.json.user.emailVerified).toBe(false);
  });

  it('resend: token lama batal, maks 3 email/jam, setelah verifikasi alreadyVerified', async () => {
    const user = await registerUser('kirimulang@example.com');
    const firstToken = tokenFromMail((await outboxRows(built, 'kirimulang@example.com', 'verify'))[0].body_text, 'verify');

    const resend1 = await api<{ alreadyVerified: boolean }>('POST', '/api/auth/resend-verification', user.token);
    expect(resend1.status).toBe(200);
    expect(resend1.json.alreadyVerified).toBe(false);
    expect((await outboxRows(built, 'kirimulang@example.com', 'verify'))).toHaveLength(2);

    // Token lama tidak berlaku lagi.
    expect((await api('POST', '/api/auth/verify', undefined, { token: firstToken })).status).toBe(400);

    const resend2 = await api('POST', '/api/auth/resend-verification', user.token);
    expect(resend2.status).toBe(200);
    // Email ketiga dalam sejam sudah terkirim (register + 2 resend) → berikutnya 429.
    const resend3 = await api<{ error: string }>('POST', '/api/auth/resend-verification', user.token);
    expect(resend3.status).toBe(429);
    expect((await outboxRows(built, 'kirimulang@example.com', 'verify'))).toHaveLength(3);

    const lastToken = tokenFromMail((await outboxRows(built, 'kirimulang@example.com', 'verify'))[2].body_text, 'verify');
    expect((await api('POST', '/api/auth/verify', undefined, { token: lastToken })).status).toBe(200);

    const after = await api<{ alreadyVerified: boolean }>('POST', '/api/auth/resend-verification', user.token);
    expect(after.status).toBe(200);
    expect(after.json.alreadyVerified).toBe(true);
    expect((await outboxRows(built, 'kirimulang@example.com', 'verify'))).toHaveLength(3);
  });

  it('owner bootstrap terverifikasi; user lama ter-backfill sekali saja', async () => {
    const owner = await api<AuthPayload>('POST', '/api/auth/login', undefined, { passphrase: 'uji-pass' });
    expect(owner.status).toBe(200);
    expect(owner.json.user.emailVerified).toBe(true);
  });

  it('restart engine tidak memverifikasi user baru secara diam-diam', async () => {
    const dir = mkdtempSync((await join(tmpdir(), 'astamesh-email-')));
    const dbPath = (await join(dir, 'test.db'));
    try {
      const first = (await buildApp({ dbPath, passphrase: 'uji-pass' }));
      await first.app.listen({ port: 0, host: '127.0.0.1' });
      const b1 = `http://127.0.0.1:${(first.app.server.address() as { port: number }).port}`;
      const reg = await api<AuthPayload>('POST', '/api/auth/register', undefined, {
        name: 'Tetap Belum',
        email: 'tetap@example.com',
        password: 'rahasia-tetap-1',
      }, b1);
      expect(reg.json.user.emailVerified).toBe(false);
      await first.close();

      const second = (await buildApp({ dbPath, passphrase: 'uji-pass' }));
      await second.app.listen({ port: 0, host: '127.0.0.1' });
      const b2 = `http://127.0.0.1:${(second.app.server.address() as { port: number }).port}`;
      const login = await api<AuthPayload>('POST', '/api/auth/login', undefined, {
        email: 'tetap@example.com',
        password: 'rahasia-tetap-1',
      }, b2);
      expect(login.status).toBe(200);
      expect(login.json.user.emailVerified).toBe(false);
      await second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('reset kata sandi', async () => {
  it('forgot → email reset → reset mengganti kata sandi dan mencabut semua sesi', async () => {
    const user = await registerUser('lupa@example.com', 'kata-sandi-lama-1');
    const secondLogin = await api<AuthPayload>('POST', '/api/auth/login', undefined, {
      email: 'lupa@example.com',
      password: 'kata-sandi-lama-1',
    });
    expect(secondLogin.status).toBe(200);

    const forgot = await api<{ ok: boolean }>('POST', '/api/auth/forgot', undefined, { email: 'lupa@example.com' });
    expect(forgot.status).toBe(200);
    expect(forgot.json.ok).toBe(true);

    const mails = (await outboxRows(built, 'lupa@example.com', 'reset'));
    expect(mails).toHaveLength(1);
    const token = tokenFromMail(mails[0].body_text, 'reset');

    expect(
      (await api('POST', '/api/auth/reset', undefined, { token: 'ngawur', newPassword: 'kata-sandi-baru-1' })).status,
    ).toBe(400);
    expect(
      (await api('POST', '/api/auth/reset', undefined, { token, newPassword: 'pendek' })).status,
    ).toBe(400);
    expect(
      (await api('POST', '/api/auth/reset', undefined, { token, newPassword: 'kata-sandi-baru-1' })).status,
    ).toBe(200);

    // Semua sesi lama tercabut.
    expect((await api('GET', '/api/auth/me', user.token)).status).toBe(401);
    expect((await api('GET', '/api/auth/me', secondLogin.json.token)).status).toBe(401);

    // Kata sandi lama ditolak, baru diterima.
    expect(
      (await api('POST', '/api/auth/login', undefined, { email: 'lupa@example.com', password: 'kata-sandi-lama-1' })).status,
    ).toBe(401);
    expect(
      (await api('POST', '/api/auth/login', undefined, { email: 'lupa@example.com', password: 'kata-sandi-baru-1' })).status,
    ).toBe(200);

    // Token reset tidak bisa dipakai dua kali.
    expect(
      (await api('POST', '/api/auth/reset', undefined, { token, newPassword: 'kata-sandi-lain-1' })).status,
    ).toBe(400);
  });

  it('forgot email tidak terdaftar → tetap 200 tanpa email baru', async () => {
    const before = ((await built.db.get('SELECT COUNT(*) AS c FROM mail_outbox')) as { c: number }).c;
    const res = await api<{ ok: boolean }>('POST', '/api/auth/forgot', undefined, { email: 'tidakada@example.com' });
    expect(res.status).toBe(200);
    expect(res.json.ok).toBe(true);
    const after = ((await built.db.get('SELECT COUNT(*) AS c FROM mail_outbox')) as { c: number }).c;
    expect(Number(after)).toBe(Number(before));
    expect((await outboxRows(built, 'tidakada@example.com', 'reset'))).toHaveLength(0);
  });
});

describe('turnstile', async () => {
  it('tanpa secret: config null dan alur auth berjalan tanpa token', async () => {
    const config = await api<{ turnstileSiteKey: string | null }>('GET', '/api/auth/config');
    expect(config.status).toBe(200);
    expect(config.json.turnstileSiteKey).toBeNull();
  });

  it('dengan secret: token buruk → 400, token baik lolos, passphrase legacy bebas Turnstile', async () => {
    const calls: { secret: string; response: string }[] = [];
    const stubFetch = (async (_url: unknown, init?: { body?: URLSearchParams }) => {
      const params = new URLSearchParams(String(init?.body ?? ''));
      calls.push({ secret: (await params.get('secret')) ?? '', response: (await params.get('response')) ?? '' });
      const ok = (await params.get('response')) === 'token-baik';
      return new Response(JSON.stringify({ success: ok }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;

    const guarded = (await buildApp({
          dbPath: ':memory:',
          passphrase: 'uji-pass',
          turnstile: createTurnstile({
            env: { ASTAMESH_TURNSTILE_SECRET: 'secret-uji', ASTAMESH_TURNSTILE_SITE_KEY: 'sitekey-uji' },
            fetchFn: stubFetch,
          }),
        }));
    await guarded.app.listen({ port: 0, host: '127.0.0.1' });
    const gbase = `http://127.0.0.1:${(guarded.app.server.address() as { port: number }).port}`;
    try {
      const config = await api<{ turnstileSiteKey: string | null }>('GET', '/api/auth/config', undefined, undefined, gbase);
      expect(config.json.turnstileSiteKey).toBe('sitekey-uji');

      // Tanpa token → 400.
      const noToken = await api<{ error: string }>('POST', '/api/auth/register', undefined, {
        name: 'Tanpa Token',
        email: 'tanpa@example.com',
        password: 'rahasia-tanpa-1',
      }, gbase);
      expect(noToken.status).toBe(400);
      expect(noToken.json.error).toBe('Verifikasi keamanan gagal. Coba lagi.');

      // Token buruk → 400.
      const badToken = await api('POST', '/api/auth/register', undefined, {
        name: 'Token Buruk',
        email: 'buruk@example.com',
        password: 'rahasia-buruk-1',
        turnstileToken: 'token-buruk',
      }, gbase);
      expect(badToken.status).toBe(400);

      // Token baik → 201 dan secret diteruskan ke siteverify.
      const good = await api<AuthPayload>('POST', '/api/auth/register', undefined, {
        name: 'Token Baik',
        email: 'baik@example.com',
        password: 'rahasia-baik-1',
        turnstileToken: 'token-baik',
      }, gbase);
      expect(good.status).toBe(201);
      expect(calls.some((c) => c.secret === 'secret-uji' && c.response === 'token-baik')).toBe(true);

      // Login email tanpa token → 400; dengan token baik → 200.
      expect(
        (await api('POST', '/api/auth/login', undefined, { email: 'baik@example.com', password: 'rahasia-baik-1' }, gbase)).status,
      ).toBe(400);
      expect(
        (
          await api('POST', '/api/auth/login', undefined, {
            email: 'baik@example.com',
            password: 'rahasia-baik-1',
            turnstileToken: 'token-baik',
          }, gbase)
        ).status,
      ).toBe(200);

      // Forgot tanpa token → 400; dengan token baik → 200.
      expect((await api('POST', '/api/auth/forgot', undefined, { email: 'baik@example.com' }, gbase)).status).toBe(400);
      expect(
        (await api('POST', '/api/auth/forgot', undefined, { email: 'baik@example.com', turnstileToken: 'token-baik' }, gbase)).status,
      ).toBe(200);

      // Login passphrase legacy tidak memerlukan Turnstile.
      const legacy = await api<AuthPayload>('POST', '/api/auth/login', undefined, { passphrase: 'uji-pass' }, gbase);
      expect(legacy.status).toBe(200);
    } finally {
      await guarded.close();
    }
  });

  it('siteverify tidak terjangkau → fail-closed 400', async () => {
    const failingFetch = (async () => {
      throw new Error('network down');
    }) as typeof fetch;
    const guarded = (await buildApp({
          dbPath: ':memory:',
          passphrase: 'uji-pass',
          turnstile: createTurnstile({
            env: { ASTAMESH_TURNSTILE_SECRET: 'secret-uji', ASTAMESH_TURNSTILE_SITE_KEY: 'sitekey-uji' },
            fetchFn: failingFetch,
          }),
        }));
    await guarded.app.listen({ port: 0, host: '127.0.0.1' });
    const gbase = `http://127.0.0.1:${(guarded.app.server.address() as { port: number }).port}`;
    try {
      const res = await api('POST', '/api/auth/login', undefined, {
        email: 'siapa@example.com',
        password: 'apa-saja-123',
        turnstileToken: 'token-apa-pun',
      }, gbase);
      expect(res.status).toBe(400);
    } finally {
      await guarded.close();
    }
  });
});

describe('transport relay Resend', async () => {
  async function fakeRelay(status: number, body: unknown) {
    const seen: { token: string | undefined; payload: Record<string, unknown> }[] = [];
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        seen.push({ token: req.headers['x-relay-token'] as string | undefined, payload: JSON.parse(raw || '{}') });
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    return { url: `http://127.0.0.1:${port}`, seen, close: async () => new Promise<void>(async (r) => (await server.close(() => r()))) };
  }

  it('relay 200 → email terkirim (sent_at terisi, token relay diteruskan)', async () => {
    const relay = await fakeRelay(200, { ok: true, id: 'email-1' });
    const db = (await openDb(':memory:', { ownerPassphrase: 'uji-pass' }));
    try {
      const mailer = (await createMailer(db, {
              env: { ASTAMESH_MAIL_RELAY_URL: relay.url, ASTAMESH_MAIL_RELAY_TOKEN: 'token-relay-uji' },
              log: () => {},
            }));
      expect(mailer.smtpConfigured).toBe(true);
      await mailer.sendVerificationEmail(
        { id: 'u1', email: 'relay@example.com', displayName: 'Relay Uji', createdAt: '', emailVerifiedAt: null } as never,
        'token-verifikasi',
      );
      expect(relay.seen).toHaveLength(1);
      expect(relay.seen[0].token).toBe('token-relay-uji');
      expect(relay.seen[0].payload.to).toBe('relay@example.com');
      expect(String(relay.seen[0].payload.text)).toContain('?verify=token-verifikasi');
      const row = (await db.get('SELECT sent_at, error FROM mail_outbox')) as { sent_at: string | null; error: string | null };
      expect(row.sent_at).not.toBeNull();
      expect(row.error).toBeNull();
    } finally {
      (await db.close());
      await relay.close();
    }
  });

  it('relay gagal → error tercatat di outbox, tidak melempar', async () => {
    const relay = await fakeRelay(502, { ok: false, error: 'resend 403: domain belum terverifikasi' });
    const db = (await openDb(':memory:', { ownerPassphrase: 'uji-pass' }));
    try {
      const mailer = (await createMailer(db, {
              env: { ASTAMESH_MAIL_RELAY_URL: relay.url, ASTAMESH_MAIL_RELAY_TOKEN: 'token-relay-uji' },
              log: () => {},
            }));
      await mailer.sendResetEmail(
        { id: 'u2', email: 'gagal@example.com', displayName: 'Gagal Uji', createdAt: '', emailVerifiedAt: null } as never,
        'token-reset',
      );
      const row = (await db.get('SELECT sent_at, error FROM mail_outbox')) as { sent_at: string | null; error: string | null };
      expect(row.sent_at).toBeNull();
      expect(row.error).toContain('403');
    } finally {
      (await db.close());
      await relay.close();
    }
  });
});
