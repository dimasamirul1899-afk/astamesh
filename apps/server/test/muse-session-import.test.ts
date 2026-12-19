// Login Muse lokal dari aplikasi: impor cookie sesi + sinkron profil.
// E2E terhadap fixture lokal yang meniru muse.ai. Tidak ada akun
// Muse asli yang disentuh; cookie fixture tidak pernah dicetak.
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';
import { findChromiumPath } from '../src/muse-accounts.js';

const LOGIN_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Masuk — Muse Fixture</title></head>
<body>
<input id="email" type="email" placeholder="Email" />
<button id="login">Log in</button>
<script>
document.getElementById('login').addEventListener('click', () => {
  // Cookie persisten seperti login asli: harus bertahan melewati
  // penutupan browser agar sinkron profil bermakna.
  document.cookie = 'hatch_sess=fixture-valid; path=/; max-age=86400';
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
    password: 'uji-sandi-123',
  });
  expect(reg.status).toBe(201);
  return reg.json.token;
}

async function createBrainAccount(token: string, label: string): Promise<string> {
  const created = await api<{ account: { id: string } }>('POST', '/api/muse-accounts', token, { label, mode: 'brain' });
  expect(created.status).toBe(201);
  return created.json.account.id;
}

interface AccountView {
  id: string;
  status: string;
  sessionMode: string;
  lastError: string | null;
}

async function importSession(token: string, id: string, cookies: unknown) {
  return api<{ account: AccountView; error?: string }>('POST', `/api/muse-accounts/${id}/session-import`, token, { cookies });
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

async function syncProfile(token: string, id: string, archive: Buffer) {
  const res = await fetch(`${base}/api/muse-accounts/${id}/profile-sync`, {
    method: 'POST',
    headers: { 'content-type': 'application/gzip', authorization: `Bearer ${token}` },
    body: new Uint8Array(archive),
  });
  const json = (await res.json().catch(() => ({}))) as { account?: AccountView; error?: string };
  return { status: res.status, json };
}

// ---- tar writer minimal untuk fixture (ustar, tanpa dependensi) ----

function tarHeader(name: string, size: number, type: string): Buffer {
  const header = Buffer.alloc(512);
  header.write(name.slice(0, 100), 0, 100, 'utf8');
  header.write('0000600\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
  header.write('00000000000\0', 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header.write(type, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const b of header) sum += b;
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return header;
}

function tarFile(name: string, data: Buffer): Buffer {
  const pad = (512 - (data.length % 512)) % 512;
  return Buffer.concat([tarHeader(name, data.length, '0'), data, Buffer.alloc(pad)]);
}

function tarDir(name: string): Buffer {
  return tarHeader(name.endsWith('/') ? name : `${name}/`, 0, '5');
}

function makeTarGz(entries: Array<{ name: string; data?: Buffer }>): Buffer {
  const parts = entries.map((e) => (e.data ? tarFile(e.name, e.data) : tarDir(e.name)));
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts));
}

const SKIP_DIRS = new Set(['Cache', 'Code Cache', 'GPUCache', 'Crashpad', 'ShaderCache', 'GrShaderCache']);
const SKIP_FILES = new Set(['SingletonLock', 'SingletonCookie', 'SingletonSocket', 'lockfile']);

/** Arsipkan direktori profil Chromium nyata menjadi tar.gz. */
async function archiveProfileDir(profileDir: string): Promise<Buffer> {
  const entries: Array<{ name: string; data?: Buffer }> = [];
  const walk = async (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
      if (entry.isFile() && SKIP_FILES.has(entry.name)) continue;
      const full = (await join(dir, entry.name));
      const rel = (await relative(profileDir, full).split(sep).join('/'));
      if (entry.isDirectory()) {
        entries.push({ name: rel });
        (await walk(full));
      } else if (entry.isFile()) {
        entries.push({ name: rel, data: readFileSync(full) });
      }
    }
  };
  (await walk(profileDir));
  return makeTarGz(entries);
}

/** Buat profil Chromium yang sudah login fixture (seperti browser user). */
async function makeLoggedInProfile(): Promise<string> {
  const { chromium } = await import('playwright-core');
  const profileDir = (await join(tmp, `user-profile-${Math.random().toString(36).slice(2)}`));
  const executablePath = findChromiumPath();
  const context = await chromium.launchPersistentContext(profileDir, {
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(`${fixtureBase}/`, { waitUntil: 'domcontentloaded' });
    await page.fill('#email', 'bung@example.com');
    await page.click('#login');
    await page.waitForSelector('#composer', { timeout: 15_000 });
  } finally {
    await context.close();
  }
  return profileDir;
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

  tmp = mkdtempSync((await join(tmpdir(), 'astamesh-session-import-')));
  built = (await buildApp({
      dbPath: (await join(tmp, 'test.db')),
      passphrase: 'uji-pass',
      muse: {
        profileRoot: (await join(tmp, 'profiles')),
        baseUrl: fixtureBase,
        headless: true,
        pollMs: 120,
      },
    }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;

  const login = await api<{ token: string }>('POST', '/api/auth/login', undefined, { passphrase: 'uji-pass' });
  ownerToken = login.json.token;
  expect(ownerToken).toBeTruthy();
}, 60_000);

afterAll(async () => {
  await built?.close();
  await new Promise<void>(async (resolve) => (await fixture?.close(() => resolve())));
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe('impor sesi dari aplikasi (mode cookie)', async () => {
  it('cookie valid → connected, mode cookie, kirim efemeral berhasil tanpa profil persisten', async () => {
    const accountId = await createBrainAccount(ownerToken, 'Impor Utama');
    const imported = await importSession(ownerToken, accountId, [
      { name: 'hatch_sess', value: 'fixture-valid', domain: '127.0.0.1', path: '/', secure: false, httpOnly: true },
      { name: 'hatch_native_auth_x', value: 'abaikan', domain: '127.0.0.1', path: '/' },
    ]);
    expect(imported.status).toBe(200);
    expect(imported.json.account.status).toBe('verifying');
    expect(imported.json.account.sessionMode).toBe('cookie');
    expect(JSON.stringify(imported.json)).not.toContain('fixture-valid');
    expect((await waitAccount(ownerToken, accountId)).status).toBe('connected');

    // Kirim pesan lewat brain efemeral.
    const reply = await built.muse.send(accountId, 'Balas persis: OK', { timeoutMs: 60_000 });
    expect(reply.text).toContain('OK');

    // Mode cookie tidak membuat profil Chromium persisten di engine.
    const profileDir = (await join(tmp, 'profiles', accountId));
    expect(existsSync((await join(profileDir, 'Default')))).toBe(false);
    expect(existsSync((await join(profileDir, 'Local State')))).toBe(false);

    await api('DELETE', `/api/muse-accounts/${accountId}`, ownerToken);
  }, 120_000);

  it('cookie kedaluwarsa → status expired (bukan error HTTP)', async () => {
    const accountId = await createBrainAccount(ownerToken, 'Impor Kedaluwarsa');
    const imported = await importSession(ownerToken, accountId, [
      { name: 'hatch_sess', value: 'fixture-salah', domain: '127.0.0.1', path: '/', secure: false },
    ]);
    expect(imported.status).toBe(200);
    expect(imported.json.account.status).toBe('verifying');
    expect(imported.json.account.sessionMode).toBe('cookie');
    expect((await waitAccount(ownerToken, accountId)).status).toBe('expired');
    await api('DELETE', `/api/muse-accounts/${accountId}`, ownerToken);
  }, 120_000);

  it('tanpa hatch_sess → 400 jujur', async () => {
    const accountId = await createBrainAccount(ownerToken, 'Impor Kosong');
    const imported = await importSession(ownerToken, accountId, [
      { name: 'lainnya', value: 'x', domain: '127.0.0.1', path: '/' },
    ]);
    expect(imported.status).toBe(400);
    await api('DELETE', `/api/muse-accounts/${accountId}`, ownerToken);
  }, 60_000);
});

describe('sinkron profil dari aplikasi (mode profile)', async () => {
  it('profil Chromium login fixture → connected, mode profile', async () => {
    const accountId = await createBrainAccount(ownerToken, 'Sinkron Utama');
    const userProfile = await makeLoggedInProfile();
    const archive = (await archiveProfileDir(userProfile));
    const synced = await syncProfile(ownerToken, accountId, archive);
    expect(synced.status).toBe(200);
    expect(synced.json.account?.status).toBe('verifying');
    expect(synced.json.account?.sessionMode).toBe('profile');
    expect((await waitAccount(ownerToken, accountId)).status).toBe('connected');

    const reply = await built.muse.send(accountId, 'Balas persis: OK', { timeoutMs: 60_000 });
    expect(reply.text).toContain('OK');
    await api('DELETE', `/api/muse-accounts/${accountId}`, ownerToken);
  }, 180_000);

  it('arsip path traversal ditolak dan tidak menulis di luar profil', async () => {
    const accountId = await createBrainAccount(ownerToken, 'Sinkron Jahat');
    const evil = makeTarGz([
      { name: '../evil.txt', data: Buffer.from('jahat') },
      { name: 'Default/Cookies', data: Buffer.from('x') },
    ]);
    const synced = await syncProfile(ownerToken, accountId, evil);
    expect(synced.status).toBe(400);
    expect(existsSync((await join(tmp, 'profiles', 'evil.txt')))).toBe(false);
    expect(existsSync((await join(tmp, 'evil.txt')))).toBe(false);
    await api('DELETE', `/api/muse-accounts/${accountId}`, ownerToken);
  }, 60_000);

  it('arsip bukan profil Chromium ditolak', async () => {
    const accountId = await createBrainAccount(ownerToken, 'Sinkron Bukan Profil');
    const notProfile = makeTarGz([{ name: 'readme.txt', data: Buffer.from('halo') }]);
    const synced = await syncProfile(ownerToken, accountId, notProfile);
    expect(synced.status).toBe(400);
    await api('DELETE', `/api/muse-accounts/${accountId}`, ownerToken);
  }, 60_000);
});

describe('gerbang impor sesi & sinkron profil', async () => {
  it('asing 404, manual 410 untuk kedua endpoint', async () => {
    const otherToken = await registerUser('Orang Lain', 'lain-sesi@example.com');
    const mineId = await createBrainAccount(ownerToken, 'Gerbang Sesi');

    const foreignImport = await importSession(otherToken, mineId, [
      { name: 'hatch_sess', value: 'fixture-valid', domain: '127.0.0.1', path: '/' },
    ]);
    expect(foreignImport.status).toBe(404);
    const foreignSync = await syncProfile(otherToken, mineId, makeTarGz([{ name: 'Default/x', data: Buffer.from('x') }]));
    expect(foreignSync.status).toBe(404);

    const manual = await api<{ account: { id: string } }>('POST', '/api/muse-accounts', ownerToken, { label: 'Manual Sesi', mode: 'manual' });
    expect(manual.status).toBe(201);
    const manualImport = await importSession(ownerToken, manual.json.account.id, [
      { name: 'hatch_sess', value: 'fixture-valid', domain: '127.0.0.1', path: '/' },
    ]);
    expect(manualImport.status).toBe(410);
    const manualSync = await syncProfile(ownerToken, manual.json.account.id, makeTarGz([{ name: 'Default/x', data: Buffer.from('x') }]));
    expect(manualSync.status).toBe(410);

    await api('DELETE', `/api/muse-accounts/${mineId}`, ownerToken);
    await api('DELETE', `/api/muse-accounts/${manual.json.account.id}`, ownerToken);
  }, 60_000);
});
