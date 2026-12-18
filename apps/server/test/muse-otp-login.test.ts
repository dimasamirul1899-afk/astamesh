// Login Muse OTP native + heartbeat + kuota nyata.
// Stub lokal meniru API native-auth muse.ai (bootstrap/send-otp/
// confirm-otp/register-completion), /api/session, endpoint kuota,
// dan halaman chat untuk verifikasi. Tidak ada akun Muse asli yang
// disentuh; kode OTP fixture tidak pernah dicetak.
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';
import {
  MuseNativeAuth,
  MuseOtpError,
  createMuseHttpTransport,
  extractIdentity,
  extractQuota,
  museBrowserHeaders,
  parseSetCookie,
  type MuseHttpTransport,
} from '../src/muse-otp-login.js';

const CHAT_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Muse Fixture</title></head>
<body>
<button aria-label="Obrolan baru" id="new-chat">Obrolan baru</button>
<div id="messages"></div>
<div id="typing" aria-label="Muse sedang mengetik" style="display:none">mengetik…</div>
<button aria-label="Hentikan" id="stop" style="display:none">Hentikan</button>
<textarea id="composer" placeholder="Tulis pesan…"></textarea>
<button aria-label="Kirim" id="send">Kirim</button>
<script>
const messages = document.getElementById('messages');
const typing = document.getElementById('typing');
const stopBtn = document.getElementById('stop');
const composer = document.getElementById('composer');
let timer = null;
document.getElementById('new-chat').addEventListener('click', () => { messages.innerHTML = ''; });
stopBtn.addEventListener('click', () => { if (timer) clearInterval(timer); typing.style.display = 'none'; stopBtn.style.display = 'none'; });
document.getElementById('send').addEventListener('click', () => {
  const prompt = composer.value;
  composer.value = '';
  const user = document.createElement('div');
  user.className = 'user-bubble';
  user.textContent = prompt;
  messages.appendChild(user);
  let reply = 'Balasan fixture.';
  if (prompt.includes('Balas persis: OK')) reply = 'OK';
  const bubble = document.createElement('div');
  bubble.className = 'prose';
  messages.appendChild(bubble);
  typing.style.display = 'block';
  stopBtn.style.display = 'block';
  const words = reply.split(' ');
  let i = 0;
  timer = setInterval(() => {
    i++;
    bubble.textContent = words.slice(0, i).join(' ');
    if (i >= words.length) {
      clearInterval(timer);
      typing.style.display = 'none';
      stopBtn.style.display = 'none';
    }
  }, 120);
});
</script>
</body></html>`;

const LOGIN_HTML = `<!doctype html><html><body><h1>Log in</h1><input placeholder="Email" /></body></html>`;

let fixture: Server;
let fixtureBase: string;
let built: BuiltApp;
let base: string;
let ownerToken: string;
let salahToken: string;
let lambatToken: string;
let incompleteToken: string;
let proxyToken: string;
let sehatToken: string;
let kuotaToken: string;
let tmp: string;

// Keadaan stub yang dikendalikan test.
const stub = {
  hits: new Map<string, number>(),
  lastEmail: '',
  revoked: new Set<string>(),
  quotaEnabled: true,
  // Meniru muse.ai nyata (terverifikasi 18 Des 2026): pintu masuk
  // native-auth web adalah /restart; /bootstrap 404 di web. Matikan
  // flag ini untuk menguji fallback bootstrap klien mobile.
  restartEnabled: true,
  lastNativeUa: '',
  // Balasan chat fixture diperlambat (uji timeout verifikasi).
  slowReply: false,
};

function hit(path: string): void {
  stub.hits.set(path, (stub.hits.get(path) ?? 0) + 1);
}

function sessionName(cookieHeader: string): string | null {
  const m = /hatch_sess=sess-([a-z0-9_-]+)/i.exec(cookieHeader);
  return m ? m[1] : null;
}

async function api<T = Record<string, unknown>>(
  method: string,
  path: string,
  token?: string,
  body?: unknown,
): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}${path}`, {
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

interface AccountView {
  id: string;
  status: string;
  sessionMode: string;
  lastError: string | null;
  identity: { id: string | null; email: string | null } | null;
  health: { status: string | null; checkedAt: string | null };
  quota: { remainingTokens: number | null } | null;
}

async function makeUser(email: string): Promise<string> {
  const reg = await api<{ token: string }>('POST', '/api/auth/register', undefined, {
    name: email.split('@')[0],
    email,
    password: 'uji-pass-123',
  });
  expect(reg.status).toBe(201);
  return reg.json.token;
}

async function otpStart(token: string, email: string, accountId?: string) {
  return api<{ pendingId?: string; expiresInSec?: number; sentAt?: string; account?: AccountView; error?: string; code?: string }>(
    'POST', '/api/muse-accounts/otp/start', token, { email, ...(accountId ? { accountId } : {}) },
  );
}

async function otpConfirm(token: string, pendingId: string, code: string) {
  return api<{ account?: AccountView; error?: string; code?: string; attemptsLeft?: number; upstreamType?: string | null }>(
    'POST', '/api/muse-accounts/otp/confirm', token, { pendingId, code },
  );
}

/** Tunggu akun mencapai status final (verifikasi kini asinkron). */
async function waitAccount(token: string, id: string, timeoutMs = 90_000): Promise<AccountView> {
  const deadline = Date.now() + timeoutMs;
  let last: AccountView | undefined;
  while (Date.now() < deadline) {
    const list = await api<{ accounts: AccountView[] }>('GET', '/api/muse-accounts', token);
    last = list.json.accounts.find((a) => a.id === id);
    if (last && last.status !== 'verifying' && last.status !== 'connecting') return last;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`akun ${id} tidak mencapai status final (terakhir: ${last?.status})`);
}

beforeAll(async () => {
  fixture = createServer((req, res) => {
    const url = req.url ?? '/';
    const cookie = req.headers.cookie ?? '';
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      hit(url);
      const json = (status: number, payload: unknown, cookies: string[] = []) => {
        res.writeHead(status, { 'content-type': 'application/json', ...(cookies.length ? { 'set-cookie': cookies } : {}) });
        res.end(JSON.stringify(payload));
      };
      if (url.startsWith('/api/auth/native/')) {
        // Edge Meta menolak UA non-browser; lapisan aplikasi menolak
        // permintaan tanpa token CSRF dari restart.
        stub.lastNativeUa = String(req.headers['user-agent'] ?? '');
        if (!/Chrome\//.test(stub.lastNativeUa)) { json(403, { error: 'Forbidden' }); return; }
        if (url === '/api/auth/native/restart') {
          if (!stub.restartEnabled) { json(404, { type: 'notFound', title: 'Not found', status: 404 }); return; }
          // muse.ai nyata: csrf_token body BERBEDA dari cookie
          // hatch_native_auth_csrf; header sah memakai token body.
          json(201, { csrf_token: 'csrf-body-fixture', flow_state: 'started' }, [
            'hatch_native_auth_csrf=csrf-cookie-fixture; Path=/; HttpOnly',
            'hatch_native_auth_temp=temp-fixture; Path=/; HttpOnly',
          ]);
          return;
        }
        if (url === '/api/auth/native/bootstrap') {
          if (stub.restartEnabled) { json(404, { type: 'notFound', title: 'Not found', detail: 'The authentication action was not found.', status: 404 }); return; }
          json(200, { ok: true }, ['hatch_native_auth_csrf=csrf-body-fixture; Path=/; HttpOnly']);
          return;
        }
        if (req.headers['x-hatch-csrf-token'] !== 'csrf-body-fixture') {
          json(403, { type: 'csrfFailed', title: 'Request blocked', detail: 'Refresh the page and try again.', status: 403 });
          return;
        }
      }
      if (url === '/api/auth/native/send-otp') {
        try { stub.lastEmail = String(JSON.parse(body || '{}').contact_point ?? ''); } catch { stub.lastEmail = ''; }
        // Cookie CSRF berotasi pada send-otp; confirm tetap harus
        // memakai token body restart, bukan nilai cookie terbaru.
        json(201, { registration_state: 'otp_sent', password_login_available: false, flow: 'login', has_muse_account: true }, [
          'hatch_native_auth_csrf=csrf-cookie-rotated; Path=/; HttpOnly',
        ]);
        return;
      }
      if (url === '/api/auth/native/confirm-otp') {
        let code = '';
        try { code = String(JSON.parse(body || '{}').otp_code ?? ''); } catch { code = ''; }
        const name = stub.lastEmail.split('@')[0] || 'user';
        if (stub.lastEmail.startsWith('incomplete@')) {
          json(200, { needs_registration: true }, ['hatch_native_auth_pending=1; Path=/']);
          return;
        }
        if (code === '000000') { json(400, { error: 'otp expired' }); return; }
        if (code !== '123456') { json(400, { type: 'invalidCode', title: 'Kode tidak valid', detail: 'Kode tidak valid. Coba lagi.', status: 400 }); return; }
        json(200, { ok: true }, [`hatch_sess=sess-${name}; Path=/; HttpOnly`, 'hatch_native_auth_csrf=csrf-cookie-rotated; Path=/']);
        return;
      }
      if (url === '/api/auth/native/register-completion') {
        json(200, { ok: true });
        return;
      }
      if (url === '/api/session') {
        const name = sessionName(cookie);
        if (!name || stub.revoked.has(name)) { json(401, { error: 'unauthorized' }); return; }
        json(200, { user: { id: `user-${name}`, email: `${name}@example.com` } });
        return;
      }
      if (url === '/api/settings/subscription/balance') {
        const name = sessionName(cookie);
        if (!name || stub.revoked.has(name)) { json(401, { error: 'unauthorized' }); return; }
        if (!stub.quotaEnabled) { json(404, { error: 'not found' }); return; }
        json(200, { remaining_tokens: 123456, limit_tokens: 200000, used_pct: 38.3 });
        return;
      }
      const name = sessionName(cookie);
      res.writeHead(200, { 'content-type': 'text/html' });
      const html = stub.slowReply ? CHAT_HTML.replace('}, 120);', '}, 60000);') : CHAT_HTML;
      res.end(name && !stub.revoked.has(name) ? html : LOGIN_HTML);
    });
  });
  await new Promise<void>((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  const fixturePort = (fixture.address() as { port: number }).port;
  fixtureBase = `http://127.0.0.1:${fixturePort}`;

  tmp = mkdtempSync(join(tmpdir(), 'astamesh-otp-'));
  built = await buildApp({
    dbPath: join(tmp, 'test.db'),
    passphrase: 'uji-pass',
    muse: {
      profileRoot: join(tmp, 'profiles'),
      baseUrl: fixtureBase,
      headless: true,
      pollMs: 120,
      heartbeatMs: 0,
      otpTtlMs: 1500,
      verifyDeadlineMs: 20000,
      verifyRetryDelayMs: 500,
    },
  });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
  const login = await api<{ token: string }>('POST', '/api/auth/login', undefined, { passphrase: 'uji-pass' });
  ownerToken = login.json.token;
  expect(ownerToken).toBeTruthy();
  salahToken = await makeUser('salah-user@example.com');
  lambatToken = await makeUser('lambat-user@example.com');
  incompleteToken = await makeUser('incomplete-user@example.com');
  proxyToken = await makeUser('proxy-user@example.com');
  sehatToken = await makeUser('sehat-user@example.com');
  kuotaToken = await makeUser('kuota-user@example.com');
}, 60_000);

afterAll(async () => {
  await built?.close();
  await new Promise<void>((resolve) => fixture?.close(() => resolve()));
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe('parser OTP (unit)', () => {
  it('parseSetCookie membaca atribut cookie sesi', () => {
    const c = parseSetCookie('hatch_sess=abc; Domain=.muse.ai; Path=/; Secure; HttpOnly; Max-Age=3600; SameSite=Lax');
    expect(c?.name).toBe('hatch_sess');
    expect(c?.domain).toBe('muse.ai');
    expect(c?.secure).toBe(true);
    expect(c?.httpOnly).toBe(true);
    expect(c?.sameSite).toBe('Lax');
    expect(parseSetCookie('tanpa-sama-dengan')).toBeNull();
  });

  it('extractIdentity toleran terhadap bentuk payload', () => {
    expect(extractIdentity({ user: { id: 'u1', email: 'A@Example.com' } })?.key).toBe('u1');
    expect(extractIdentity({ email: 'b@example.com' })?.key).toBe('email:b@example.com');
    expect(extractIdentity({ ok: true })).toBeNull();
  });

  it('extractQuota hanya mengisi angka yang benar-benar ada', () => {
    const q = extractQuota({ remaining_tokens: 500, limit_tokens: 1000, used_pct: 50 }, '/x');
    expect(q?.remainingTokens).toBe(500);
    expect(q?.limitTokens).toBe(1000);
    expect(q?.usedPct).toBe(50);
    expect(extractQuota({ ok: true }, '/x')).toBeNull();
    const left = extractQuota({ additionalLeftTokens: 10, extraLeftTokens: 5, freeUsedPct: 12 }, '/y');
    expect(left?.remainingTokens).toBe(15);
    expect(left?.usedPct).toBe(12);
  });
});

describe('transport native-auth (hotfix 403)', () => {
  it('header browser menyerupai Chrome same-origin', () => {
    const h = museBrowserHeaders('https://muse.ai');
    expect(h['User-Agent']).toContain('Chrome/');
    expect(h['sec-ch-ua']).toContain('Google Chrome');
    expect(h.Origin).toBe('https://muse.ai');
    expect(h['Sec-Fetch-Site']).toBe('same-origin');
  });

  it('transport HTTP mengirim UA browser (lolos gerbang edge stub)', async () => {
    const transport = createMuseHttpTransport({ baseUrl: fixtureBase });
    const res = await transport({ method: 'POST', path: '/api/auth/native/restart', body: '{}' });
    expect(res.status).toBe(201);
    expect(stub.lastNativeUa).toContain('Chrome/');
  });

  it('restart 404 → fallback bootstrap tetap menyiapkan CSRF', async () => {
    const seen: string[] = [];
    const fake: MuseHttpTransport = async (req) => {
      seen.push(req.path);
      if (req.path.endsWith('/restart')) return { status: 404, setCookies: [], text: '', json: { type: 'notFound' } };
      return { status: 200, setCookies: ['hatch_native_auth_csrf=tok; Path=/'], text: '{}', json: { ok: true } };
    };
    const auth = new MuseNativeAuth(fake);
    await auth.bootstrap();
    expect(seen).toEqual(['/api/auth/native/restart', '/api/auth/native/bootstrap']);
  });

  it('send-otp ditolak csrfFailed → csrf_failed (bukan unknown)', async () => {
    const fake: MuseHttpTransport = async (req) => {
      if (req.path.endsWith('/restart')) {
        return { status: 201, setCookies: ['hatch_native_auth_csrf=cookie-tok; Path=/'], text: '{}', json: { csrf_token: 'body-tok' } };
      }
      return { status: 403, setCookies: [], text: '', json: { type: 'csrfFailed', title: 'Request blocked', detail: 'Refresh the page and try again.', status: 403 } };
    };
    const auth = new MuseNativeAuth(fake);
    await auth.bootstrap();
    await expect(auth.sendOtp('x@example.com')).rejects.toMatchObject({ code: 'csrf_failed', upstream: { status: 403, type: 'csrfFailed' } });
    await expect(auth.sendOtp('x@example.com')).rejects.toBeInstanceOf(MuseOtpError);
  });

  it('token CSRF body restart tidak tertimpa cookie setelah send-otp', async () => {
    const seenCsrf: (string | undefined)[] = [];
    const logs: string[] = [];
    const fake: MuseHttpTransport = async (req) => {
      seenCsrf.push(req.headers?.['x-hatch-csrf-token']);
      if (req.path.endsWith('/restart')) {
        return { status: 201, setCookies: ['hatch_native_auth_csrf=cookie-tok; Path=/'], text: '{}', json: { csrf_token: 'body-tok' } };
      }
      if (req.path.endsWith('/send-otp')) {
        return { status: 201, setCookies: ['hatch_native_auth_csrf=cookie-rotated; Path=/'], text: '{}', json: { registration_state: 'otp_sent' } };
      }
      return { status: 400, setCookies: [], text: '', json: { type: 'invalidCode', title: 'Kode tidak valid', detail: 'Kode tidak valid. Coba lagi.', status: 400 } };
    };
    const auth = new MuseNativeAuth(fake, { log: (m) => logs.push(m) });
    await auth.bootstrap();
    await auth.sendOtp('x@example.com');
    await expect(auth.confirmOtp('000000')).rejects.toMatchObject({ code: 'otp_wrong', upstream: { status: 400, type: 'invalidCode' } });
    expect(seenCsrf).toEqual([undefined, 'body-tok', 'body-tok']);
    expect(logs.join('\n')).toContain('type=invalidCode');
    expect(logs.join('\n')).not.toContain('000000');
  });

  it('confirm csrfFailed dengan detail generik tetap csrf_failed + tercatat di log', async () => {
    const logs: string[] = [];
    const fake: MuseHttpTransport = async (req) => {
      if (req.path.endsWith('/restart')) {
        return { status: 201, setCookies: ['hatch_native_auth_csrf=cookie-tok; Path=/'], text: '{}', json: { csrf_token: 'body-tok' } };
      }
      if (req.path.endsWith('/send-otp')) return { status: 201, setCookies: [], text: '{}', json: { registration_state: 'otp_sent' } };
      return { status: 403, setCookies: [], text: '', json: { type: 'csrfFailed', title: 'Request blocked', detail: 'Refresh the page and try again.', status: 403 } };
    };
    const auth = new MuseNativeAuth(fake, { log: (m) => logs.push(m) });
    await auth.bootstrap();
    await auth.sendOtp('x@example.com');
    await expect(auth.confirmOtp('123456')).rejects.toMatchObject({ code: 'csrf_failed', upstream: { status: 403, type: 'csrfFailed' } });
    expect(logs.join('\n')).toContain('status=403 type=csrfFailed');
    expect(logs.join('\n')).not.toContain('123456');
  });

  it('restart mati di stub → login OTP tetap jalan lewat fallback bootstrap', async () => {
    stub.restartEnabled = false;
    try {
      const token = await makeUser('fallback-user@example.com');
      const started = await otpStart(token, 'fallback@example.com');
      expect(started.status).toBe(200);
      const confirmed = await otpConfirm(token, started.json.pendingId!, '123456');
      expect(confirmed.json.account?.status).toBe('verifying');
      const final = await waitAccount(token, confirmed.json.account!.id);
      expect(final.status).toBe('connected');
    } finally {
      stub.restartEnabled = true;
    }
  }, 120_000);
});

describe('login OTP native', () => {
  it('kode benar → connected, mode cookie, identitas + kuota tercatat', async () => {
    const started = await otpStart(ownerToken, 'bung@example.com');
    expect(started.status).toBe(200);
    expect(started.json.pendingId).toBeTruthy();
    expect(started.json.sentAt).toBeTruthy();
    expect(Number.isNaN(Date.parse(started.json.sentAt!))).toBe(false);
    const confirmed = await otpConfirm(ownerToken, started.json.pendingId!, '123456');
    expect(confirmed.status).toBe(200);
    // Confirm membalas segera dengan status verifying (verifikasi
    // browser berjalan di latar belakang, request tidak ditahan).
    expect(confirmed.json.account?.status).toBe('verifying');
    expect(confirmed.json.account?.sessionMode).toBe('cookie');
    expect(confirmed.json.account?.identity?.id).toBe('user-bung');
    expect(confirmed.json.account?.identity?.email).toBe('bung@example.com');
    // Cookie sesi tidak pernah muncul di respons API.
    expect(JSON.stringify(confirmed.json)).not.toContain('sess-bung');
    const final = await waitAccount(ownerToken, confirmed.json.account!.id);
    expect(final.status).toBe('connected');
    // Kuota disegarkan tepat setelah connected; tunggu angkanya tiba.
    let quotaTokens: number | null | undefined;
    for (let i = 0; i < 60; i++) {
      const list = await api<{ accounts: AccountView[] }>('GET', '/api/muse-accounts', ownerToken);
      quotaTokens = list.json.accounts.find((a) => a.id === final.id)?.quota?.remainingTokens;
      if (quotaTokens === 123456) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    expect(quotaTokens).toBe(123456);
  }, 120_000);

  it('kode salah 5× → pending batal; kode kedaluwarsa dari Muse diteruskan', async () => {
    const started = await otpStart(salahToken, 'salah@example.com');
    const pendingId = started.json.pendingId!;
    const expired = await otpConfirm(salahToken, pendingId, '000000');
    expect(expired.status).toBe(410);
    expect(expired.json.code).toBe('otp_expired');

    const started2 = await otpStart(salahToken, 'salah@example.com');
    const pending2 = started2.json.pendingId!;
    for (let i = 0; i < 4; i++) {
      const wrong = await otpConfirm(salahToken, pending2, '999999');
      expect(wrong.status).toBe(400);
      expect(wrong.json.code).toBe('otp_wrong');
      expect(wrong.json.attemptsLeft).toBe(4 - i);
      expect(wrong.json.upstreamType).toBe('invalidCode');
      expect(wrong.json.error).toContain(`Sisa percobaan: ${4 - i}`);
    }
    const fifth = await otpConfirm(salahToken, pending2, '999999');
    expect(fifth.status).toBe(410);
    const afterCancel = await otpConfirm(salahToken, pending2, '123456');
    expect(afterCancel.status).toBe(410);
  }, 60_000);

  it('pending kedaluwarsa (TTL) → 410', async () => {
    const started = await otpStart(lambatToken, 'lambat@example.com');
    await new Promise((r) => setTimeout(r, 1700));
    const confirmed = await otpConfirm(lambatToken, started.json.pendingId!, '123456');
    expect(confirmed.status).toBe(410);
    expect(confirmed.json.code).toBe('otp_expired');
  }, 30_000);

  it('identitas beda → 409, sesi lama tidak ditimpa', async () => {
    const list = await api<{ accounts: AccountView[] }>('GET', '/api/muse-accounts', ownerToken);
    const bung = list.json.accounts.find((a) => a.identity?.id === 'user-bung');
    expect(bung).toBeTruthy();
    const started = await otpStart(ownerToken, 'oranglain@example.com', bung!.id);
    expect(started.status).toBe(200);
    const confirmed = await otpConfirm(ownerToken, started.json.pendingId!, '123456');
    expect(confirmed.status).toBe(409);
    expect(confirmed.json.code).toBe('identity_mismatch');
    const after = await api<{ accounts: AccountView[] }>('GET', '/api/muse-accounts', ownerToken);
    const still = after.json.accounts.find((a) => a.id === bung!.id);
    expect(still?.status).toBe('connected');
    expect(still?.identity?.id).toBe('user-bung');
    // Sesi lama masih bekerja (Tes memicu verifikasi latar → connected).
    const tested = await api<{ account: AccountView }>('POST', `/api/muse-accounts/${bung!.id}/test`, ownerToken, {});
    expect(tested.json.account.status).toBe('verifying');
    const retested = await waitAccount(ownerToken, bung!.id);
    expect(retested.status).toBe('connected');
  }, 120_000);

  it('profil belum lengkap → 409 profile_incomplete dengan arahan browser', async () => {
    const started = await otpStart(incompleteToken, 'incomplete@example.com');
    const confirmed = await otpConfirm(incompleteToken, started.json.pendingId!, '123456');
    expect(confirmed.status).toBe(409);
    expect(confirmed.json.code).toBe('profile_incomplete');
    expect(confirmed.json.error).toContain('browser');
  }, 30_000);

  it('proxy gagal → fail-closed, stub tidak menerima panggilan langsung', async () => {
    const profile = await api<{ profile: { id: string } }>('POST', '/api/proxy-profiles', proxyToken, {
      name: 'Proxy Mati', protocol: 'http', host: '127.0.0.1', port: 9, username: '', password: '', country: null, isDefault: false,
    });
    expect(profile.status).toBe(201);
    const created = await api<{ account: AccountView }>('POST', '/api/muse-accounts', proxyToken, { label: 'Akun Proxy', mode: 'brain' });
    const accountId = created.json.account.id;
    const patched = await api('PATCH', `/api/muse-accounts/${accountId}/network`, proxyToken, { mode: 'proxy', proxyProfileId: profile.json.profile.id });
    expect(patched.status).toBe(200);
    const hitsBefore = [...stub.hits.values()].reduce((s, n) => s + n, 0);
    const started = await otpStart(proxyToken, 'proxy@example.com', accountId);
    expect(started.status).toBeGreaterThanOrEqual(400);
    const hitsAfter = [...stub.hits.values()].reduce((s, n) => s + n, 0);
    expect(hitsAfter).toBe(hitsBefore);
  }, 60_000);
});

describe('heartbeat + kuota nyata', () => {
  it('heartbeat sehat → health ok; sesi dicabut → expired + dead', async () => {
    const started = await otpStart(sehatToken, 'sehat@example.com');
    const confirmed = await otpConfirm(sehatToken, started.json.pendingId!, '123456');
    const accountId = confirmed.json.account!.id;
    expect(confirmed.json.account?.status).toBe('verifying');
    expect((await waitAccount(sehatToken, accountId)).status).toBe('connected');

    const beat = await api<{ account: AccountView }>('POST', `/api/muse-accounts/${accountId}/heartbeat`, sehatToken, {});
    expect(beat.json.account.health.status).toBe('ok');
    expect(beat.json.account.quota?.remainingTokens).toBe(123456);

    stub.revoked.add('sehat');
    const dead = await api<{ account: AccountView }>('POST', `/api/muse-accounts/${accountId}/heartbeat`, sehatToken, {});
    expect(dead.json.account.health.status).toBe('dead');
    expect(dead.json.account.status).toBe('expired');
    expect(dead.json.account.lastError).toContain('heartbeat');
    stub.revoked.delete('sehat');
  }, 120_000);

  it('kuota 404 → remaining null + catatan jujur', async () => {
    const started = await otpStart(kuotaToken, 'kuota@example.com');
    const confirmed = await otpConfirm(kuotaToken, started.json.pendingId!, '123456');
    const accountId = confirmed.json.account!.id;
    stub.quotaEnabled = false;
    try {
      const usage = await api<{ remaining: number | null; remainingNote: string; quota: unknown }>(
        'GET', `/api/muse-accounts/${accountId}/usage`, kuotaToken,
      );
      // Kuota lama dari login (saat stub aktif) boleh dipertahankan;
      // yang dilarang adalah mengarang angka baru. Matikan stub lalu
      // akun baru: refresh gagal → tetap angka lama ATAU null jujur.
      expect(usage.json.remaining === null || usage.json.remaining === 123456).toBe(true);
      const started2 = await otpStart(kuotaToken, 'kuota2@example.com');
      const confirmed2 = await otpConfirm(kuotaToken, started2.json.pendingId!, '123456');
      const usage2 = await api<{ remaining: number | null; remainingNote: string }>(
        'GET', `/api/muse-accounts/${confirmed2.json.account!.id}/usage`, kuotaToken,
      );
      expect(usage2.json.remaining).toBeNull();
      expect(usage2.json.remainingNote).toBe('Sisa: tidak disediakan Muse');
    } finally {
      stub.quotaEnabled = true;
    }
  }, 120_000);
});

describe('verifikasi asinkron (hotfix 524)', () => {
  it('confirm membalas cepat (<2 dtk) dengan verifying, lalu connected via polling', async () => {
    const token = await makeUser('asinkron-user@example.com');
    const started = await otpStart(token, 'asinkron@example.com');
    const t0 = Date.now();
    const confirmed = await otpConfirm(token, started.json.pendingId!, '123456');
    const elapsed = Date.now() - t0;
    expect(confirmed.status).toBe(200);
    expect(confirmed.json.account?.status).toBe('verifying');
    // Verifikasi browser fixture butuh beberapa detik; confirm tidak
    // boleh menahannya (bukti: balas jauh sebelum verifikasi selesai).
    expect(elapsed).toBeLessThan(2000);
    const final = await waitAccount(token, confirmed.json.account!.id);
    expect(final.status).toBe('connected');
  }, 120_000);

  it('verifikasi timeout → error jujur; Verifikasi ulang (POST /test) → connected tanpa login ulang', async () => {
    const token = await makeUser('timeout-user@example.com');
    stub.slowReply = true;
    try {
      const started = await otpStart(token, 'timeout@example.com');
      const confirmed = await otpConfirm(token, started.json.pendingId!, '123456');
      expect(confirmed.json.account?.status).toBe('verifying');
      const accountId = confirmed.json.account!.id;
      const failed = await waitAccount(token, accountId, 240_000);
      expect(failed.status).toBe('error');
      expect(failed.lastError).toContain('Verifikasi ulang');
      // Sesi tersimpan: verifikasi ulang tanpa OTP baru.
      stub.slowReply = false;
      const retest = await api<{ account: AccountView }>('POST', `/api/muse-accounts/${accountId}/test`, token, {});
      expect(retest.json.account.status).toBe('verifying');
      const recovered = await waitAccount(token, accountId, 240_000);
      expect(recovered.status).toBe('connected');
    } finally {
      stub.slowReply = false;
    }
  }, 600_000);
});
