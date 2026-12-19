// Leak-guard + audit akun Muse: verdict 3 lapis, gerbang kirim
// (warn bawaan, block via env), audit semua akun berurutan, migrasi
// kolom egress, dan probe browser nyata lewat proxy fixture.
// Tidak ada akun Muse asli yang disentuh.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { createServer, type Server } from 'node:http';
import { connect as netConnect, createServer as createNetServer, type Server as NetServer, type Socket } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp, type BuiltApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import {
  egressUrlCandidates,
  egressVerdict,
  extractEgressIp,
  findChromiumPath,
  leakGuardMode,
  MuseBrainError,
} from '../src/muse-accounts.js';

// ---------- unit: verdict murni ----------

describe('egressVerdict (tabel spec)', () => {
  const base = { directIp: '198.51.100.7', routeIp: '203.0.113.99', browserIp: '203.0.113.99' };

  it('mode direct → direct, apa pun IP-nya', () => {
    expect(egressVerdict({ mode: 'direct', ...base })).toBe('direct');
    expect(egressVerdict({ mode: 'direct', directIp: null, routeIp: null, browserIp: null })).toBe('direct');
  });

  it('browser == rute dan ≠ langsung → ok', () => {
    expect(egressVerdict({ mode: 'proxy', ...base })).toBe('ok');
    expect(egressVerdict({ mode: 'server-proxy', ...base })).toBe('ok');
    expect(egressVerdict({ mode: 'vpn', ...base })).toBe('ok');
  });

  it('browser == langsung dan ≠ rute → leak', () => {
    expect(egressVerdict({ mode: 'proxy', ...base, browserIp: '198.51.100.7' })).toBe('leak');
  });

  it('browser ≠ rute dan ≠ langsung → warn', () => {
    expect(egressVerdict({ mode: 'proxy', ...base, browserIp: '192.0.2.55' })).toBe('warn');
  });

  it('probe gagal → error', () => {
    expect(egressVerdict({ mode: 'proxy', ...base, browserIp: null })).toBe('error');
    expect(egressVerdict({ mode: 'proxy', ...base, routeIp: null })).toBe('error');
  });

  it('rute tidak mengubah IP keluar (semua sama) → warn, bukan ok', () => {
    expect(egressVerdict({
      mode: 'proxy', directIp: '203.0.113.99', routeIp: '203.0.113.99', browserIp: '203.0.113.99',
    })).toBe('warn');
  });

  it('baseline langsung gagal tetapi browser == rute → ok (bukti utama utuh)', () => {
    expect(egressVerdict({ mode: 'proxy', directIp: null, routeIp: '203.0.113.99', browserIp: '203.0.113.99' })).toBe('ok');
  });
});

describe('helper egress', () => {
  it('extractEgressIp membaca JSON dan teks polos, menolak sampah', () => {
    expect(extractEgressIp('{"ip":"203.0.113.99"}')).toBe('203.0.113.99');
    expect(extractEgressIp(' 203.0.113.99\n')).toBe('203.0.113.99');
    expect(extractEgressIp('bukan ip')).toBeNull();
    expect(extractEgressIp('{"ip":"999.1.1.1"}')).toBeNull();
  });

  it('egressUrlCandidates: env eksplisit menang, selain itu fallback 3 URL', () => {
    expect(egressUrlCandidates({ ASTAMESH_MUSE_EGRESS_URL: 'http://echo.test/ip' })).toEqual(['http://echo.test/ip']);
    const fallback = egressUrlCandidates({});
    expect(fallback).toHaveLength(3);
    expect(fallback[0]).toContain('ipify');
    expect(fallback[1]).toContain('icanhazip');
    expect(fallback[2]).toContain('ifconfig.me');
  });

  it('leakGuardMode: bawaan warn, hanya "block" yang memblokir', () => {
    expect(leakGuardMode({})).toBe('warn');
    expect(leakGuardMode({ ASTAMESH_LEAK_GUARD: 'warn' })).toBe('warn');
    expect(leakGuardMode({ ASTAMESH_LEAK_GUARD: 'block' })).toBe('block');
    expect(leakGuardMode({ ASTAMESH_LEAK_GUARD: 'BLOCK' })).toBe('block');
    expect(leakGuardMode({ ASTAMESH_LEAK_GUARD: 'ngawur' })).toBe('warn');
  });
});

// ---------- migrasi ----------

describe('migrasi leak-guard', async () => {
  it.skipIf(process.env.ASTAMESH_PG_TEST === '1')('DB lama tanpa kolom egress → kolom muncul, akun lama verdict null', async () => {
    const dir = mkdtempSync((await join(tmpdir(), 'astamesh-leak-migrasi-')));
    const path = (await join(dir, 'old.db'));
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
    const raw = new DatabaseSync(path);
    raw.exec(`
      CREATE TABLE muse_accounts (
        id TEXT PRIMARY KEY, user_id TEXT, label TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'disconnected', profile_dir TEXT NOT NULL,
        last_checked_at TEXT, last_error TEXT, created_at TEXT NOT NULL
      );
      INSERT INTO muse_accounts (id, label, profile_dir, created_at)
        VALUES ('acc-old', 'Akun Lama', '/tmp/profil-lama', '2026-01-01T00:00:00.000Z');
    `);
    (await raw.close());

    const db = (await openDb(path, { ownerPassphrase: 'uji-pass' }));
    try {
      const cols = ((await db.all('PRAGMA table_info(muse_accounts)')) as { name: string }[]).map((r) => r.name);
      for (const col of ['egress_ip', 'egress_verdict', 'egress_checked_at', 'egress_detail']) {
        expect(cols).toContain(col);
      }
      const row = (await db.get('SELECT egress_ip, egress_verdict, egress_checked_at, egress_detail FROM muse_accounts WHERE id = ?', ['acc-old'])) as Record<string, unknown>;
      expect(row.egress_ip).toBeNull();
      expect(row.egress_verdict).toBeNull();
      expect(row.egress_checked_at).toBeNull();
      expect(row.egress_detail).toBeNull();
    } finally {
      (await db.close());
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------- fixture: halaman Muse + proxy HTTP ----------

const FIXTURE_HTML = `<!doctype html>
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
  else if (prompt.includes('halo')) reply = 'Halo dari fixture Muse.';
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

const HOST_MAP: Record<string, { host: string; port?: number }> = {};

function mapTarget(host: string, port: number): { host: string; port: number } {
  const mapped = HOST_MAP[host];
  return mapped ? { host: mapped.host, port: mapped.port ?? port } : { host, port };
}

/** Proxy HTTP fixture: CONNECT + bentuk absolut, auth rotator/rahasia-1. */
function startHttpProxy(): Promise<{ server: NetServer; port: number; connects: string[] }> {
  const connects: string[] = [];
  const server = createNetServer((client: Socket) => {
    client.on('error', () => {});
    let buffer = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf('\r\n\r\n');
      if (end === -1) return;
      client.removeListener('data', onData);
      const head = buffer.subarray(0, end).toString('latin1');
      const rest = buffer.subarray(end + 4);
      const auth = /proxy-authorization: Basic ([A-Za-z0-9+/=]+)/i.exec(head)?.[1] ?? '';
      const decoded = Buffer.from(auth, 'base64').toString('utf8');
      const authOk = decoded === 'rotator:rahasia-1';
      const connect = /^CONNECT ([^:\s]+):(\d+) HTTP/.exec(head);
      if (connect) {
        connects.push(`${connect[1]}:${connect[2]}`);
        if (!authOk) {
          client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="fixture"\r\n\r\n');
          return;
        }
        const dest = mapTarget(connect[1], Number(connect[2]));
        const upstream = netConnect(dest.port, dest.host, () => {
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (rest.length > 0) upstream.write(rest);
          upstream.pipe(client);
          client.pipe(upstream);
        });
        upstream.on('error', () => client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
        return;
      }
      const absolute = /^[A-Z]+ (https?:\/\/[^/\s]+)(\/\S*)? HTTP/.exec(head);
      if (!absolute) { client.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
      const target = new URL(absolute[1] + (absolute[2] ?? '/'));
      connects.push(`${target.hostname}:${target.port || 80}`);
      if (!authOk) {
        client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="fixture"\r\n\r\n');
        return;
      }
      const dest = mapTarget(target.hostname, Number(target.port || 80));
      const upstream = netConnect(dest.port, dest.host, () => {
        upstream.write(head.replace(absolute[1], '') + '\r\n\r\n');
        if (rest.length > 0) upstream.write(rest);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on('error', () => client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
    };
    client.on('data', onData);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as { port: number }).port, connects }));
  });
}

async function waitFor<T>(fn: () => Promise<T | null> | T | null, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, 300));
  }
}

// ---------- integrasi: probe ter-mock ----------

const DIRECT_IP = '198.51.100.7';
const ROUTE_IP = '203.0.113.99';

interface ProbePlan {
  browser?: string | Error;
  route?: string | Error;
}

let built: BuiltApp;
let base: string;
let tmp: string;
let fixture: Server;
let fixtureRequests = 0;
let ani: { token: string; user: { id: string } };
let accountA: string; // proxy, verdict diatur per tes
let accountDirect: string;
let accountLeak: string;
let accountError: string;
const plans = new Map<string, ProbePlan>();
const browserProbeOrder: string[] = [];
let browserActive = 0;
let browserMaxActive = 0;

async function api<T = Record<string, unknown>>(
  method: string, path: string, token?: string, body?: unknown,
): Promise<{ status: number; json: T; raw: string }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await res.text();
  let json = {} as T;
  try { json = JSON.parse(raw) as T; } catch { /* kosong */ }
  return { status: res.status, json, raw };
}

async function connectAccount(id: string): Promise<void> {
  const imported = await built.muse.importCookies(id, JSON.stringify([
    { name: 'hatch_sess', value: 'fixture-valid', domain: '127.0.0.1', path: '/' },
  ]));
  expect(imported.status).toBe('verifying');
  const deadline = Date.now() + 90_000;
  for (;;) {
    const info = await built.muse.getAccount(id);
    if (info?.status === 'connected') return;
    if (Date.now() > deadline) throw new Error(`akun ${id} tidak connected (terakhir: ${info?.status})`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

beforeAll(async () => {
  fixture = createServer((req, res) => {
    fixtureRequests++;
    if (req.url === '/api/session') {
      const cookie = req.headers.cookie ?? '';
      if (cookie.includes('hatch_sess=')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } else {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
      }
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(FIXTURE_HTML);
  });
  await new Promise<void>((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  const fixtureBase = `http://127.0.0.1:${(fixture.address() as { port: number }).port}`;

  const proxy = await startHttpProxy();
  tmp = mkdtempSync((await join(tmpdir(), 'astamesh-leak-')));
  built = (await buildApp({
      dbPath: (await join(tmp, 'test.db')),
      passphrase: 'uji-pass',
      muse: {
        profileRoot: (await join(tmp, 'profiles')),
        baseUrl: fixtureBase,
        headless: true,
        pollMs: 120,
        chromiumPath: findChromiumPath(),
        egressProbes: {
          direct: async () => DIRECT_IP,
          route: async (id) => {
            const plan = (await plans.get(id));
            if (plan?.route instanceof Error) throw plan.route;
            return plan?.route ?? ROUTE_IP;
          },
          browser: async (id) => {
            browserActive++;
            browserMaxActive = Math.max(browserMaxActive, browserActive);
            browserProbeOrder.push(id);
            await new Promise((r) => setTimeout(r, 25));
            browserActive--;
            const plan = (await plans.get(id));
            if (plan?.browser instanceof Error) throw plan.browser;
            return plan?.browser ?? ROUTE_IP;
          },
        },
      },
    }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;

  const reg = await api<{ token: string; user: { id: string } }>('POST', '/api/auth/register', undefined, {
    name: 'Ani', email: 'ani-leak@example.com', password: 'rahasia-ani-123',
  });
  expect(reg.status).toBe(201);
  ani = reg.json;

  const profile = await api('POST', '/api/proxy-profiles', ani.token, {
    name: 'Rotator Fixture', protocol: 'http', host: '127.0.0.1', port: proxy.port,
    username: 'rotator', password: 'rahasia-1', isDefault: true,
  });
  expect(profile.status).toBe(201);

  accountA = (await built.muse.createAccount('Akun A', ani.user.id)).id;
  expect((await built.muse.getAccount(accountA, ani.user.id))?.network.mode).toBe('proxy');
  await connectAccount(accountA);

  accountDirect = (await built.muse.createAccount('Akun Langsung', ani.user.id)).id;
  (await built.muse.updateNetwork(accountDirect, ani.user.id, { mode: 'direct' }));
  await connectAccount(accountDirect);

  accountLeak = (await built.muse.createAccount('Akun Bocor', ani.user.id)).id;
  plans.set(accountLeak, { browser: DIRECT_IP });
  await connectAccount(accountLeak);

  accountError = (await built.muse.createAccount('Akun Error', ani.user.id)).id;
  plans.set(accountError, { browser: new Error('probe browser timeout') });
  await connectAccount(accountError);
}, 180_000);

afterAll(async () => {
  delete process.env.ASTAMESH_LEAK_GUARD;
  await built?.close();
  await new Promise<void>(async (resolve) => (await fixture?.close(() => resolve())));
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe('auditAccount (probe ter-mock)', async () => {
  it('lapis 3 == lapis 2 → verdict ok tersimpan ke DB', async () => {
    plans.set(accountA, {});
    const entry = await built.muse.auditAccount(accountA, ani.user.id);
    expect(entry.verdict).toBe('ok');
    expect(entry.egressIp).toBe(ROUTE_IP);
    const info = (await built.muse.getAccount(accountA, ani.user.id))!;
    expect(info.egress.verdict).toBe('ok');
    expect(info.egress.ip).toBe(ROUTE_IP);
    expect(info.egress.checkedAt).toBeTruthy();
    expect(info.egress.detail).toMatchObject({ directIp: DIRECT_IP, routeIp: ROUTE_IP, browserIp: ROUTE_IP, mode: 'proxy' });
  });

  it('lapis 3 == lapis 1 → verdict leak tersimpan', async () => {
    plans.set(accountA, { browser: DIRECT_IP });
    const entry = await built.muse.auditAccount(accountA, ani.user.id);
    expect(entry.verdict).toBe('leak');
    expect(entry.egressIp).toBe(DIRECT_IP);
    expect((await built.muse.getAccount(accountA, ani.user.id))?.egress.verdict).toBe('leak');
  });

  it('probe browser gagal → verdict error + penyebab di detail', async () => {
    plans.set(accountA, { browser: new Error('net::ERR_PROXY_CONNECTION_FAILED') });
    const entry = await built.muse.auditAccount(accountA, ani.user.id);
    expect(entry.verdict).toBe('error');
    expect(entry.detail.error).toContain('browser');
    expect(entry.detail.error).toContain('ERR_PROXY_CONNECTION_FAILED');
    plans.set(accountA, {});
  });

  it('akun direct → verdict direct', async () => {
    const entry = await built.muse.auditAccount(accountDirect, ani.user.id);
    expect(entry.verdict).toBe('direct');
  });
});

describe('gerbang kirim leak-guard', async () => {
  it('bawaan warn: verdict leak tetap mengirim + peringatan tercatat', async () => {
    plans.set(accountA, { browser: DIRECT_IP });
    await built.muse.auditAccount(accountA, ani.user.id);
    expect((await built.muse.getAccount(accountA, ani.user.id))?.egress.verdict).toBe('leak');

    const reply = await built.muse.send(accountA, 'halo');
    expect(reply.text).toContain('Halo dari fixture Muse.');

    const info = (await built.muse.getAccount(accountA, ani.user.id))!;
    expect(info.egress.detail?.warnedAt).toBeTruthy();
  }, 90_000);

  it('warn + verdict basi >1 jam → audit latar belakang memperbarui verdict', async () => {
    plans.set(accountA, { browser: DIRECT_IP });
    await built.muse.auditAccount(accountA, ani.user.id);
    const old = new Date(Date.now() - 2 * 3600_000).toISOString();
    (await built.db.run('UPDATE muse_accounts SET egress_checked_at = ? WHERE id = ?', [old, accountA]));
    // Proxy "diperbaiki": probe berikutnya menunjukkan rute benar.
    plans.set(accountA, {});

    const reply = await built.muse.send(accountA, 'halo');
    expect(reply.text).toContain('Halo dari fixture Muse.');

    const verdict = await waitFor(async () => {
      const v = (await built.muse.getAccount(accountA, ani.user.id))?.egress.verdict;
      return v === 'ok' ? v : null;
    });
    expect(verdict).toBe('ok');
  }, 90_000);

  it('ASTAMESH_LEAK_GUARD=block: verdict leak menolak kirim tanpa menyentuh halaman Muse', async () => {
    plans.set(accountA, { browser: DIRECT_IP });
    await built.muse.auditAccount(accountA, ani.user.id);
    process.env.ASTAMESH_LEAK_GUARD = 'block';
    try {
      fixtureRequests = 0;
      await expect(built.muse.send(accountA, 'halo')).rejects.toMatchObject({ code: 'proxy_leak' });
      expect(fixtureRequests).toBe(0);
    } finally {
      delete process.env.ASTAMESH_LEAK_GUARD;
      plans.set(accountA, {});
    }
  }, 90_000);

  it('mode direct tidak pernah digerbang, verdict apa pun', async () => {
    const now = new Date().toISOString();
    (await built.db.run('UPDATE muse_accounts SET egress_verdict = ?, egress_checked_at = ? WHERE id = ?', ['leak', now, accountDirect]));
    process.env.ASTAMESH_LEAK_GUARD = 'block';
    try {
      const reply = await built.muse.send(accountDirect, 'halo');
      expect(reply.text).toContain('Halo dari fixture Muse.');
    } finally {
      delete process.env.ASTAMESH_LEAK_GUARD;
    }
  }, 90_000);
});

describe('rute network/test + audit-all', async () => {
  it('network/test mengembalikan field lama + verdict 3 lapis', async () => {
    plans.set(accountA, {});
    const test = await api<{
      mode: string; egressIp: string; elapsedMs: number; verdict: string;
      directIp: string; routeIp: string; browserIp: string; checkedAt: string;
    }>('POST', `/api/muse-accounts/${accountA}/network/test`, ani.token, {});
    expect(test.status).toBe(200);
    expect(test.json.mode).toBe('proxy');
    expect(test.json.egressIp).toBe(ROUTE_IP);
    expect(typeof test.json.elapsedMs).toBe('number');
    expect(test.json.verdict).toBe('ok');
    expect(test.json.directIp).toBe(DIRECT_IP);
    expect(test.json.routeIp).toBe(ROUTE_IP);
    expect(test.json.browserIp).toBe(ROUTE_IP);
    expect(test.json.checkedAt).toBeTruthy();
  });

  it('kegagalan rute tetap 400 proxy_auth_failed (perilaku lama) + verdict error tersimpan', async () => {
    plans.set(accountA, { route: new MuseBrainError('proxy_auth_failed', 'proxy_auth_failed: auth ditolak fixture') });
    const test = await api('POST', `/api/muse-accounts/${accountA}/network/test`, ani.token, {});
    expect(test.status).toBe(400);
    expect(test.raw).toContain('proxy_auth_failed');
    expect((await built.muse.getAccount(accountA, ani.user.id))?.egress.verdict).toBe('error');
    plans.set(accountA, {});
  });

  it('audit-all: ringkasan benar, berurutan, satu error tidak menggagalkan sisanya', async () => {
    plans.set(accountA, {});
    plans.set(accountLeak, { browser: DIRECT_IP });
    plans.set(accountError, { browser: new Error('probe browser timeout') });
    browserProbeOrder.length = 0;
    browserMaxActive = 0;

    const res = await api<{
      accounts: { id: string; verdict: string; sessionStatus: string; egressIp: string | null }[];
      summary: { total: number; ok: number; leak: number; warn: number; error: number; direct: number; expired: number };
    }>('POST', '/api/muse-accounts/audit-all', ani.token, {});
    expect(res.status).toBe(200);
    expect(res.json.summary).toEqual({ total: 4, ok: 1, leak: 1, warn: 0, error: 1, direct: 1, expired: 0 });

    const byId = new Map(res.json.accounts.map((a) => [a.id, a]));
    expect((await byId.get(accountA))?.verdict).toBe('ok');
    expect((await byId.get(accountLeak))?.verdict).toBe('leak');
    expect((await byId.get(accountError))?.verdict).toBe('error');
    expect((await byId.get(accountDirect))?.verdict).toBe('direct');
    for (const a of res.json.accounts) expect(a.sessionStatus).toBe('connected');

    // Berurutan: probe browser tidak pernah tumpang tindih dan
    // mengikuti urutan pembuatan akun.
    expect(browserMaxActive).toBe(1);
    expect(browserProbeOrder).toEqual([accountA, accountDirect, accountLeak, accountError]);
  }, 90_000);

  it('audit-all menolak token agent (sessionOnly)', async () => {
    const agent = await api<{ agent: { id: string } }>('POST', '/api/agents', ani.token, {
      handle: 'penjaga-leak', displayName: 'Penjaga Leak', brainType: 'mock', permissionLevel: 3,
      brainConfig: { defaultReply: 'siap' },
    });
    expect(agent.status).toBe(201);
    const issued = await api<{ token: string }>('POST', `/api/agents/${agent.json.agent.id}/token`, ani.token, {});
    const res = await api('POST', '/api/muse-accounts/audit-all', issued.json.token, {});
    expect(res.status).toBe(403);
  });
});

// ---------- probe browser nyata (Chromium + proxy fixture) ----------

describe('probe lapis 3 nyata', async () => {
  let realBuilt: BuiltApp;
  let realTmp: string;
  let echo: Server;

  beforeAll(async () => {
    echo = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ip":"203.0.113.99"}');
    });
    await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', resolve));
    const echoPort = (echo.address() as { port: number }).port;
    HOST_MAP['echo.test'] = { host: '127.0.0.1' };
    // prepareNetwork memeriksa target baseUrl lewat proxy: arahkan
    // muse.test ke server fixture agar CONNECT fixture berhasil.
    const fixturePort = (fixture.address() as { port: number }).port;
    HOST_MAP['muse.test'] = { host: '127.0.0.1' };

    const proxy = await startHttpProxy();
    process.env.ASTAMESH_MUSE_EGRESS_URL = `http://echo.test:${echoPort}/ip`;
    realTmp = mkdtempSync((await join(tmpdir(), 'astamesh-leak-real-')));
    realBuilt = (await buildApp({
          dbPath: ':memory:',
          passphrase: 'uji-pass',
          muse: {
            profileRoot: (await join(realTmp, 'profiles')),
            baseUrl: `http://muse.test:${fixturePort}`,
            headless: true,
            chromiumPath: findChromiumPath(),
            // Hanya baseline yang di-mock; lapis 2 (measureRoute) dan
            // lapis 3 (Chromium) berjalan nyata lewat proxy fixture.
            egressProbes: { direct: async () => DIRECT_IP },
          },
        }));
    await realBuilt.app.listen({ port: 0, host: '127.0.0.1' });
    const realBase = `http://127.0.0.1:${(realBuilt.app.server.address() as { port: number }).port}`;
    const res = await fetch(`${realBase}/api/auth/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Rani', email: 'rani-leak@example.com', password: 'rahasia-rani-123' }),
    });
    const reg = (await res.json()) as { token: string; user: { id: string } };
    const profile = await fetch(`${realBase}/api/proxy-profiles`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${reg.token}` },
      body: JSON.stringify({
        name: 'Rotator Nyata', protocol: 'http', host: '127.0.0.1', port: proxy.port,
        username: 'rotator', password: 'rahasia-1', isDefault: true,
      }),
    });
    expect(profile.status).toBe(201);
    const account = (await realBuilt.muse.createAccount('Akun Nyata', reg.user.id));
    const entry = await realBuilt.muse.auditAccount(account.id, reg.user.id);
    expect(entry.detail.routeIp, entry.detail.error ?? '').toBe(ROUTE_IP);
    expect(entry.detail.browserIp, entry.detail.error ?? '').toBe(ROUTE_IP);
    expect(entry.verdict).toBe('ok');
    expect(proxy.connects.some((c) => c.startsWith('echo.test'))).toBe(true);
  }, 180_000);

  afterAll(async () => {
    delete process.env.ASTAMESH_MUSE_EGRESS_URL;
    await realBuilt?.close();
    await new Promise<void>(async (resolve) => (await echo?.close(() => resolve())));
    if (realTmp) rmSync(realTmp, { recursive: true, force: true });
  });

  it('audit nyata selesai (bukti di beforeAll)', () => {
    expect(realBuilt).toBeTruthy();
  });
});
