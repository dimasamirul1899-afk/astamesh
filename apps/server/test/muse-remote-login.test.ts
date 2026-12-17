// Login Muse jarak jauh: E2E terhadap fixture lokal yang meniru
// muse.ai (halaman login → cookie hatch_sess → halaman chat).
// Tidak ada akun Muse asli yang disentuh.
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { buildApp, type BuiltApp } from '../src/app.js';

const LOGIN_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Masuk — Muse Fixture</title>
<style>body{margin:0;font-family:sans-serif;background:#0b1220;color:#fff}
#email{position:absolute;left:40px;top:40px;width:300px;height:40px;font-size:16px}
#login{position:absolute;left:40px;top:100px;width:200px;height:44px;font-size:16px}
</style></head>
<body>
<input id="email" type="email" placeholder="Email" />
<button id="login">Log in</button>
<script>
document.getElementById('login').addEventListener('click', () => {
  document.cookie = 'hatch_sess=fixture-valid; path=/';
  location.reload();
});
</script>
</body></html>`;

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

let fixture: Server;
let fixtureBase: string;
let built: BuiltApp;
let base: string;
let wsBase: string;
let ownerToken: string;
let tmp: string;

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

async function registerUser(name: string, email: string): Promise<string> {
  const reg = await api<{ token: string }>('POST', '/api/auth/register', undefined, {
    name,
    email,
    password: 'kata-sandi-uji-123',
  });
  expect(reg.status).toBe(201);
  expect(reg.json.token).toBeTruthy();
  return reg.json.token;
}

async function createBrainAccount(token: string, label: string): Promise<string> {
  const created = await api<{ account: { id: string } }>('POST', '/api/muse-accounts', token, { label, mode: 'brain' });
  expect(created.status).toBe(201);
  return created.json.account.id;
}

interface WsClient {
  ws: WebSocket;
  messages: Array<Record<string, unknown>>;
  waitFor: (pred: (m: Record<string, unknown>) => boolean, timeoutMs?: number) => Promise<Record<string, unknown>>;
  closeCode: () => Promise<number>;
}

function connectWs(accountId: string, token: string): WsClient {
  const ws = new WebSocket(`${wsBase}/ws/muse-login/${accountId}?token=${encodeURIComponent(token)}`);
  const messages: Array<Record<string, unknown>> = [];
  const waiters: Array<{ pred: (m: Record<string, unknown>) => boolean; resolve: (m: Record<string, unknown>) => void }> = [];
  let code: number | null = null;
  const codeWaiters: Array<(c: number) => void> = [];
  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(String(data)) as Record<string, unknown>;
      messages.push(msg);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(msg)) {
          waiters[i].resolve(msg);
          waiters.splice(i, 1);
        }
      }
    } catch { /* abaikan */ }
  });
  ws.on('close', (c) => {
    code = c;
    for (const w of codeWaiters.splice(0)) w(c);
  });
  ws.on('error', () => {});
  return {
    ws,
    messages,
    waitFor: (pred, timeoutMs = 30_000) => new Promise((resolve, reject) => {
      const found = messages.find(pred);
      if (found) return resolve(found);
      const timer = setTimeout(() => reject(new Error('waitFor WS timeout')), timeoutMs);
      waiters.push({ pred, resolve: (m) => { clearTimeout(timer); resolve(m); } });
    }),
    closeCode: () => new Promise((resolve) => {
      if (code !== null) return resolve(code);
      codeWaiters.push(resolve);
    }),
  };
}

async function waitForValue<T>(fn: () => T | null, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v !== null) return v;
    if (Date.now() > deadline) throw new Error('waitForValue timeout');
    await new Promise((r) => setTimeout(r, 200));
  }
}

beforeAll(async () => {
  fixture = createServer((req, res) => {
    const cookie = req.headers.cookie ?? '';
    const loggedIn = cookie.includes('hatch_sess=fixture-valid');
    if (req.url === '/api/session') {
      res.writeHead(loggedIn ? 200 : 401, { 'content-type': 'application/json' });
      res.end(JSON.stringify(loggedIn ? { ok: true } : { error: 'unauthorized' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(loggedIn ? CHAT_HTML : LOGIN_HTML);
  });
  await new Promise<void>((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  const fixturePort = (fixture.address() as { port: number }).port;
  fixtureBase = `http://127.0.0.1:${fixturePort}`;

  tmp = mkdtempSync((await join(tmpdir(), 'astamesh-remote-login-')));
  built = (await buildApp({
      dbPath: (await join(tmp, 'test.db')),
      passphrase: 'uji-pass',
      muse: {
        profileRoot: (await join(tmp, 'profiles')),
        baseUrl: fixtureBase,
        headless: true,
        pollMs: 120,
        remoteLoginPollMs: 300,
        remoteLoginTimeoutMs: 120_000,
      },
    }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
  wsBase = `ws://127.0.0.1:${addr.port}`;

  const login = await api<{ token: string }>('POST', '/api/auth/login', undefined, { passphrase: 'uji-pass' });
  ownerToken = login.json.token;
  expect(ownerToken).toBeTruthy();
}, 60_000);

afterAll(async () => {
  await built?.close();
  await new Promise<void>(async (resolve) => (await fixture?.close(() => resolve())));
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe('login Muse jarak jauh', async () => {
  it('start → frame → input ketik+klik → terhubung', async () => {
    const accountId = await createBrainAccount(ownerToken, 'Remote Utama');
    const started = await api('POST', `/api/muse-accounts/${accountId}/remote-login/start`, ownerToken, {});
    expect(started.status).toBe(200);
    expect(started.json).toMatchObject({ ok: true });

    const client = (await connectWs(accountId, ownerToken));
    const frame = await client.waitFor((m) => m.type === 'frame');
    expect(typeof frame.data).toBe('string');
    expect((frame.data as string).startsWith('/9j/')).toBe(true); // JPEG
    await client.waitFor((m) => m.type === 'status' && m.status === 'waiting');

    // Klik kolom email (40,40 300×40), ketik, lalu klik tombol Log in (40,100 200×44).
    (await client.ws.send(JSON.stringify({ type: 'mouse', event: 'pressed', x: 190, y: 60, button: 'left' })));
    (await client.ws.send(JSON.stringify({ type: 'mouse', event: 'released', x: 190, y: 60, button: 'left' })));
    for (const ch of 'bung@example.com') {
      (await client.ws.send(JSON.stringify({ type: 'key', event: 'char', text: ch, modifiers: 0 })));
    }
    (await client.ws.send(JSON.stringify({ type: 'mouse', event: 'pressed', x: 140, y: 122, button: 'left' })));
    (await client.ws.send(JSON.stringify({ type: 'mouse', event: 'released', x: 140, y: 122, button: 'left' })));

    await client.waitFor((m) => m.type === 'status' && m.status === 'connected', 90_000);
    expect(JSON.stringify(client.messages)).not.toContain('fixture-valid');

    const list = await api<{ accounts: Array<{ id: string; status: string }> }>('GET', '/api/muse-accounts', ownerToken);
    expect(list.json.accounts.find((a) => a.id === accountId)?.status).toBe('connected');
    expect(built.remoteLogin.activeCount()).toBe(0);
    await api('DELETE', `/api/muse-accounts/${accountId}`, ownerToken);
  }, 120_000);

  it('gerbang: asing 404, manual 410, WS asing ditolak', async () => {
    const otherToken = await registerUser('Orang Lain', 'lain@example.com');
    const mineId = await createBrainAccount(ownerToken, 'Remote Gerbang');

    const foreignStart = await api('POST', `/api/muse-accounts/${mineId}/remote-login/start`, otherToken, {});
    expect(foreignStart.status).toBe(404);

    const manual = await api<{ account: { id: string } }>('POST', '/api/muse-accounts', ownerToken, { label: 'Remote Manual', mode: 'manual' });
    expect(manual.status).toBe(201);
    const manualStart = await api('POST', `/api/muse-accounts/${manual.json.account.id}/remote-login/start`, ownerToken, {});
    expect(manualStart.status).toBe(410);

    const started = await api('POST', `/api/muse-accounts/${mineId}/remote-login/start`, ownerToken, {});
    expect(started.status).toBe(200);
    const foreignWs = (await connectWs(mineId, otherToken));
    expect(await foreignWs.closeCode()).toBe(4404);

    const noAuthWs = new WebSocket(`${wsBase}/ws/muse-login/${mineId}`);
    const noAuthClosed = await new Promise<boolean>((resolve) => {
      noAuthWs.on('error', () => resolve(true));
      noAuthWs.on('close', () => resolve(true));
      setTimeout(() => resolve(false), 5000);
    });
    expect(noAuthClosed).toBe(true);

    // Bersihkan sesi pending: pasang WS pemilik lalu tutup (batal).
    const ownerWs = (await connectWs(mineId, ownerToken));
    await ownerWs.waitFor((m) => m.type === 'frame');
    (await ownerWs.ws.close());
    await waitForValue(() => (built.remoteLogin.activeCount() === 0 ? true : null));
    await api('DELETE', `/api/muse-accounts/${mineId}`, ownerToken);
    await api('DELETE', `/api/muse-accounts/${manual.json.account.id}`, ownerToken);
  }, 120_000);

  it('tutup WS membatalkan sesi dan membebaskan slot user', async () => {
    const firstId = await createBrainAccount(ownerToken, 'Remote Batal 1');
    const secondId = await createBrainAccount(ownerToken, 'Remote Batal 2');

    expect((await api('POST', `/api/muse-accounts/${firstId}/remote-login/start`, ownerToken, {})).status).toBe(200);
    const client = (await connectWs(firstId, ownerToken));
    await client.waitFor((m) => m.type === 'frame');
    (await client.ws.close());

    await waitForValue(() => (built.remoteLogin.activeCount() === 0 ? true : null));
    const list = await api<{ accounts: Array<{ id: string; status: string }> }>('GET', '/api/muse-accounts', ownerToken);
    expect(list.json.accounts.find((a) => a.id === firstId)?.status).toBe('disconnected');

    // Slot bebas: sesi akun kedua user yang sama diterima.
    expect((await api('POST', `/api/muse-accounts/${secondId}/remote-login/start`, ownerToken, {})).status).toBe(200);
    const second = (await connectWs(secondId, ownerToken));
    await second.waitFor((m) => m.type === 'frame');
    (await second.ws.close());
    await waitForValue(() => (built.remoteLogin.activeCount() === 0 ? true : null));
    await api('DELETE', `/api/muse-accounts/${firstId}`, ownerToken);
    await api('DELETE', `/api/muse-accounts/${secondId}`, ownerToken);
  }, 120_000);

  it('batas konkuren: 1 per user dan 3 per engine → 429', async () => {
    const userB = await registerUser('Pengguna B', 'b@example.com');
    const userC = await registerUser('Pengguna C', 'c@example.com');
    const userD = await registerUser('Pengguna D', 'd@example.com');

    const ownerA1 = await createBrainAccount(ownerToken, 'Batas A1');
    const ownerA2 = await createBrainAccount(ownerToken, 'Batas A2');
    const bId = await createBrainAccount(userB, 'Batas B');
    const cId = await createBrainAccount(userC, 'Batas C');
    const dId = await createBrainAccount(userD, 'Batas D');

    expect((await api('POST', `/api/muse-accounts/${ownerA1}/remote-login/start`, ownerToken, {})).status).toBe(200);
    // Sesi kedua user yang sama (akun berbeda) ditolak.
    const secondSameUser = await api<{ error: string }>('POST', `/api/muse-accounts/${ownerA2}/remote-login/start`, ownerToken, {});
    expect(secondSameUser.status).toBe(429);
    expect(secondSameUser.json.error).toContain('Antrean login penuh');

    expect((await api('POST', `/api/muse-accounts/${bId}/remote-login/start`, userB, {})).status).toBe(200);
    expect((await api('POST', `/api/muse-accounts/${cId}/remote-login/start`, userC, {})).status).toBe(200);
    expect(built.remoteLogin.activeCount()).toBe(3);

    // Sesi ke-4 (user keempat) ditolak.
    const fourth = await api<{ error: string }>('POST', `/api/muse-accounts/${dId}/remote-login/start`, userD, {});
    expect(fourth.status).toBe(429);
    expect(fourth.json.error).toContain('Antrean login penuh');

    // Start ulang akun yang sama menggantikan sesinya sendiri (bukan 429).
    expect((await api('POST', `/api/muse-accounts/${ownerA1}/remote-login/start`, ownerToken, {})).status).toBe(200);
    expect(built.remoteLogin.activeCount()).toBe(3);
  }, 120_000);
});
