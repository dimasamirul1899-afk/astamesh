// Gemini CLI brain: unit tests + E2E against a fixture binary that mimics
// the Gemini CLI headless interface. No real Google account is touched.
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';
import {
  classifyGeminiCliError,
  GeminiCliError,
  GeminiCliService,
  GeminiStreamParser,
  redactCliText,
} from '../src/gemini-cli.js';
import { buildGeminiCliPrompt } from '../src/brains/gemini-cli.js';
import type { BrainContext, Message } from '@astamesh/core';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE_SRC = (await join(here, 'fixtures', 'gemini-fixture.mjs'));

async function makeFixtureBin(dir: string): Promise<string> {
  const bin = (await join(dir, 'gemini-fixture'));
  copyFileSync(FIXTURE_SRC, bin);
  chmodSync(bin, 0o755);
  return bin;
}

function makeService(bin: string, homeDir: string, extraEnv: Record<string, string> = {}): GeminiCliService {
  return new GeminiCliService({
    command: bin,
    homeDir,
    env: { ...process.env, ...extraEnv },
  });
}

// ---------- unit: parser ----------

describe('GeminiStreamParser', async () => {
  it('memparse stream-json: delta assistant + usage dari result', async () => {
    const deltas: string[] = [];
    const parser = new GeminiStreamParser((d) => deltas.push(d), () => {});
    parser.feed('{"type":"init","session_id":"s1","model":"gemini-x"}\n{"type":"message","role":"user","content":"halo"}\n');
    parser.feed('{"type":"message","role":"assistant","content":"Ha","delta":true}\n{"type":"message","role":"assistant","content":"lo","delta":true}\n');
    parser.feed('{"type":"result","status":"success","stats":{"total_tokens":57,"input_tokens":50,"output_tokens":7}}\n');
    const state = (await parser.finish());
    expect((await deltas.join(''))).toBe('Halo');
    expect(state.full).toBe('Halo');
    expect(state.usage).toEqual({ tokensIn: 50, tokensOut: 7 });
    expect(state.sessionId).toBe('s1');
    expect(state.model).toBe('gemini-x');
  });

  it('pesan snapshot tanpa delta: hanya sufiks yang diemit', async () => {
    const deltas: string[] = [];
    const parser = new GeminiStreamParser((d) => deltas.push(d), () => {});
    parser.feed('{"type":"message","role":"assistant","content":"Halo"}\n');
    parser.feed('{"type":"message","role":"assistant","content":"Halo dunia"}\n');
    const state = (await parser.finish());
    expect(deltas).toEqual(['Halo', ' dunia']);
    expect(state.full).toBe('Halo dunia');
  });

  it('objek JSON tunggal: response + usage dari stats.models', async () => {
    const deltas: string[] = [];
    const parser = new GeminiStreamParser((d) => deltas.push(d), () => {});
    parser.feed(JSON.stringify({ response: 'Jawaban.', stats: { models: { m: { tokens: { prompt: 40, candidates: 9 } } } } }) + '\n');
    const state = (await parser.finish());
    expect(state.full).toBe('Jawaban.');
    expect(state.usage).toEqual({ tokensIn: 40, tokensOut: 9 });
  });

  it('fallback teks polos mengalir apa adanya', async () => {
    const deltas: string[] = [];
    const parser = new GeminiStreamParser((d) => deltas.push(d), () => {});
    parser.feed('Baris satu\nBaris dua\n');
    const state = (await parser.finish());
    expect(state.sawJson).toBe(false);
    expect(state.full).toContain('Baris satu');
    expect((await deltas.join(''))).toContain('Baris dua');
  });

  it('event error tercatat dan tool_use menjadi trace', async () => {
    const traces: string[] = [];
    const parser = new GeminiStreamParser(() => {}, (t) => traces.push(t));
    parser.feed('{"type":"tool_use","tool_name":"read_file","tool_id":"t1","parameters":{}}\n');
    parser.feed('{"type":"error","message":"peringatan kecil"}\n');
    const state = (await parser.finish());
    expect(traces[0]).toContain('read_file');
    expect(state.errorText).toContain('peringatan kecil');
  });
});

describe('classifyGeminiCliError + redactCliText', () => {
  it('memetakan sinyal ke kode terstruktur', () => {
    expect(classifyGeminiCliError({ spawnErrorCode: 'ENOENT' })).toBe('not_installed');
    expect(classifyGeminiCliError({ exitCode: 41, text: 'Please set an Auth method' })).toBe('not_logged_in');
    expect(classifyGeminiCliError({ exitCode: 1, text: 'RESOURCE_EXHAUSTED quota 429' })).toBe('quota_exhausted');
    expect(classifyGeminiCliError({ exitCode: 1, text: 'invalid_grant: token expired' })).toBe('not_logged_in');
    expect(classifyGeminiCliError({ exitCode: 1, text: 'boom tidak dikenal' })).toBe('cli_error');
  });

  it('meredaksi token dan kunci dari keluaran', () => {
    const out = redactCliText('gagal ya29.A0ARrdaM-abc123 dan AIzaSyD1234567890abcdef Bearer xyz.123');
    expect(out).not.toContain('ya29.');
    expect(out).not.toContain('AIza');
    expect(out).not.toContain('xyz.123');
  });
});

describe('buildGeminiCliPrompt', async () => {
  it('memuat instruksi sistem, riwayat, dan pemicu', async () => {
    const msg = (id: string, senderId: string, text: string): Message =>
      ({
        id,
        roomId: 'r1',
        seq: 1,
        kind: 'chat',
        senderId,
        parts: [{ type: 'text', text }],
        createdAt: '',
      }) as Message;
    const ctx = {
      agent: { id: 'a1', displayName: 'Gemi', handle: 'gemi', card: { description: '', skills: [] } },
      room: { name: 'Ruang Uji', topic: 'tes' },
      members: [{ handle: 'bung', displayName: 'Bung', kind: 'human' }],
      trigger: msg('m2', 'bung', 'apa kabar?'),
      history: [msg('m1', 'a1', 'halo'), msg('m2', 'bung', 'apa kabar?')],
      memory: [],
      tools: [],
      callTool: async () => ({ ok: true }),
      signal: new AbortController().signal,
    } as unknown as BrainContext;
    const prompt = (await buildGeminiCliPrompt(ctx));
    expect(prompt).toContain('[Instruksi sistem AstaMesh]');
    expect(prompt).toContain('@gemi (kamu): halo');
    expect(prompt).toContain('[Pesan pemicu]');
    expect(prompt).toContain('apa kabar?');
  });
});

// ---------- unit: service against fixture binary ----------

describe('GeminiCliService + fixture', async () => {
  let tmp: string;
  let bin: string;
  let home: string;

  beforeAll(async () => {
    tmp = mkdtempSync((await join(tmpdir(), 'astamesh-gemini-')));
    bin = (await makeFixtureBin(tmp));
    home = (await join(tmp, 'home'));
    mkdirSync(home, { recursive: true });
  });

  afterAll(() => {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  it('status: terpasang + versi; login terdeteksi dari keberadaan file kredensial', async () => {
    const svc = makeService(bin, home);
    const before = await svc.status();
    expect(before.installed).toBe(true);
    expect(before.version).toContain('fixture');
    expect(before.loggedIn).toBe(false);
    expect(before.loginCommand).toContain(home);

    mkdirSync((await join(home, '.gemini')), { recursive: true });
    writeFileSync((await join(home, '.gemini', 'oauth_creds.json')), '{"fixture":true}');
    const after = await svc.status();
    expect(after.loggedIn).toBe(true);
  });

  it('runOnce ok: teks + usage nyata dari result stats', async () => {
    const svc = makeService(bin, home, { GEMINI_FIXTURE_MODE: 'ok' });
    const deltas: string[] = [];
    const result = await svc.runOnce('halo', { onDelta: (d) => deltas.push(d) });
    expect(result.text).toBe('Halo dari fixture Gemini.');
    expect((await deltas.join(''))).toBe('Halo dari fixture Gemini.');
    expect(result.usage).toEqual({ tokensIn: 50, tokensOut: 7 });
    expect(result.sessionId).toBe('fixture-session');
  });

  it('delivers multiline prompts verbatim on stdin, outside the command arguments', async () => {
    const prompt = 'Baris pertama\n"quoted" & echo nope | more > marker %PATH% !literal!\n' + 'long context '.repeat(1000);
    const svc = makeService(bin, home, { GEMINI_FIXTURE_MODE: 'input' });
    const result = JSON.parse((await svc.runOnce(prompt)).text) as { stdin: string; args: string[] };
    expect(result.stdin).toBe(prompt);
    expect(result.args).not.toContain(prompt);
  });

  it.runIf(process.platform === 'win32')('launches a Windows cmd shim from a path with spaces', async () => {
    const dir = (await join(tmp, 'npm bin with spaces'));
    mkdirSync(dir, { recursive: true });
    const shim = (await join(dir, 'gemini.cmd'));
    writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${FIXTURE_SRC}" %*\r\n`);
    const svc = makeService(shim, home, { GEMINI_FIXTURE_MODE: 'input' });
    expect((await svc.status()).installed).toBe(true);
    const prompt = 'line 1\r\nline 2 "quotes" & | > %PATH% !literal!';
    const result = JSON.parse((await svc.runOnce(prompt)).text) as { stdin: string; args: string[] };
    expect(result.stdin).toBe(prompt);
    expect(result.args).toContain('--approval-mode');
    expect(result.args).not.toContain(prompt);
  });

  it.runIf(process.platform === 'win32')('timeout stops the CLI descendant of a cmd shim', async () => {
    const shim = (await join(tmp, 'slow-gemini.cmd'));
    const logPath = (await join(tmp, 'cmd-timeout.jsonl'));
    writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${FIXTURE_SRC}" %*\r\n`);
    const svc = makeService(shim, home, { GEMINI_FIXTURE_MODE: 'slow', GEMINI_FIXTURE_LOG: logPath });
    const started = Date.now();
    await expect(svc.runOnce('timeout', { timeoutMs: 1000 })).rejects.toMatchObject({ code: 'timeout' });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(existsSync(logPath)).toBe(false);
  });

  it('runOnce json + text: parser menangani kedua format', async () => {
    const svcJson = makeService(bin, home, { GEMINI_FIXTURE_MODE: 'json' });
    const rj = await svcJson.runOnce('halo');
    expect(rj.text).toBe('Jawaban JSON dari fixture.');
    expect(rj.usage).toEqual({ tokensIn: 40, tokensOut: 9 });

    const svcText = makeService(bin, home, { GEMINI_FIXTURE_MODE: 'text' });
    const rt = await svcText.runOnce('halo');
    expect(rt.text).toContain('Jawaban teks polos');
    expect(rt.usage.estimated).toBe(true);
  });

  it('lingkungan anak: HOME sesi, API key dibuang, flag baca-saja terpasang', async () => {
    const svc = makeService(bin, home, { GEMINI_FIXTURE_MODE: 'echo', GEMINI_API_KEY: 'kunci-rahasia-uji' });
    const result = await svc.runOnce('halo', { model: 'gemini-uji' });
    expect(result.text).toContain(`HOME:${home}`);
    expect(result.text).toContain('KEY:absent');
    expect(result.text).toContain('--approval-mode plan');
    expect(result.text).toContain('--output-format stream-json');
    expect(result.text).toContain('-m gemini-uji');
  });

  it('error terstruktur: belum login, kuota, tidak terpasang, timeout', async () => {
    const svcOut = makeService(bin, home, { GEMINI_FIXTURE_MODE: 'notlogged' });
    await expect(svcOut.runOnce('halo')).rejects.toMatchObject({ code: 'not_logged_in' });

    const svcQuota = makeService(bin, home, { GEMINI_FIXTURE_MODE: 'quota' });
    await expect(svcQuota.runOnce('halo')).rejects.toMatchObject({ code: 'quota_exhausted' });

    const svcMissing = makeService((await join(tmp, 'tidak-ada-binary')), home);
    await expect(svcMissing.runOnce('halo')).rejects.toMatchObject({ code: 'not_installed' });
    const st = await svcMissing.status();
    expect(st.installed).toBe(false);

    const svcSlow = makeService(bin, home, { GEMINI_FIXTURE_MODE: 'slow' });
    await expect(svcSlow.runOnce('halo', { timeoutMs: 400 })).rejects.toMatchObject({ code: 'timeout' });
  });

  it('antrean serial per HOME: dua run tidak tumpang tindih', async () => {
    const logPath = (await join(tmp, 'fixture-log.jsonl'));
    const svc = makeService(bin, home, { GEMINI_FIXTURE_MODE: 'slow', GEMINI_FIXTURE_LOG: logPath });
    const [a, b] = await Promise.all([svc.runOnce('satu'), svc.runOnce('dua')]);
    expect(a.text).toContain('lambat');
    expect(b.text).toContain('lambat');
    const lines = readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { t0: number; t1: number });
    expect(lines).toHaveLength(2);
    const [first, second] = lines.sort((x, y) => x.t0 - y.t0);
    expect(second.t0).toBeGreaterThanOrEqual(first.t1 - 50);
  }, 30_000);

  it('test(): jujur pada mode ok dan belum login', async () => {
    const svc = makeService(bin, home, { GEMINI_FIXTURE_MODE: 'ok' });
    const ok = await svc.test();
    expect(ok.ok).toBe(true);

    const svcOut = makeService(bin, home, { GEMINI_FIXTURE_MODE: 'notlogged' });
    const bad = await svcOut.test();
    expect(bad.ok).toBe(false);
    expect(bad.code).toBe('not_logged_in');
    expect(bad.detail).toContain('Edit agent');
  });
});

// ---------- unit: accounts manager ----------

describe('GeminiAccountsManager', async () => {
  it('adopsi sesi lama menjadi akun pertama bootstrap owner (idempotent)', async () => {
    const { openDb } = await import('../src/db.js');
    const { GeminiAccountsManager } = await import('../src/gemini-accounts.js');
    const tmp = mkdtempSync((await join(tmpdir(), 'astamesh-gemini-acct-')));
    try {
      const bin = (await makeFixtureBin(tmp));
      const base = (await join(tmp, 'gemini-cli-home'));
      mkdirSync((await join(base, '.gemini')), { recursive: true });
      writeFileSync((await join(base, '.gemini', 'oauth_creds.json')), '{"fixture":true}');
      const db = (await openDb((await join(tmp, 't.db')), { ownerPassphrase: 'uji' }));
      const { bootstrapOwnerId } = await import('../src/db.js');
      const ownerId = (await bootstrapOwnerId(db))!;
      const svc = makeService(bin, base);
      const mgr = new GeminiAccountsManager(db, svc, { baseDir: base, legacyOwnerId: ownerId });
      await mgr.ready;

      const accounts = await mgr.listAccounts(ownerId);
      expect(accounts).toHaveLength(1);
      expect(accounts[0].label).toBe('Akun utama');
      expect(accounts[0].status.loggedIn).toBe(true);
      expect(accounts[0].status.homeDir).toBe((await join(base, accounts[0].id)));
      expect(existsSync((await join(base, '.gemini')))).toBe(false);
      expect((await mgr.homeDirForAccount(accounts[0].id))).toBe(accounts[0].status.homeDir);
      expect((await mgr.defaultHomeDir())).toBe(accounts[0].status.homeDir);

      // Boot kedua tidak mengadopsi ulang.
      const mgr2 = new GeminiAccountsManager(db, svc, { baseDir: base, legacyOwnerId: ownerId });
      await mgr2.ready;
      expect(await mgr2.listAccounts(ownerId)).toHaveLength(1);
      (await db.close());
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('dua akun per user terpisah; scope user menolak akun asing', async () => {
    const { openDb } = await import('../src/db.js');
    const { GeminiAccountsManager } = await import('../src/gemini-accounts.js');
    const tmp = mkdtempSync((await join(tmpdir(), 'astamesh-gemini-acct2-')));
    try {
      const bin = (await makeFixtureBin(tmp));
      const base = (await join(tmp, 'gemini-cli-home'));
      const db = (await openDb((await join(tmp, 't.db')), { ownerPassphrase: 'uji' }));
      const svc = makeService(bin, base);
      const mgr = new GeminiAccountsManager(db, svc, { baseDir: base, legacyOwnerId: null });

      const a1 = await mgr.createAccount('Satu', 'user-a');
      const a2 = await mgr.createAccount('Dua', 'user-a');
      expect(a1.id).not.toBe(a2.id);
      expect(a1.status.homeDir).toBe((await join(base, a1.id)));
      expect(a2.status.homeDir).toBe((await join(base, a2.id)));
      expect(await mgr.listAccounts('user-a')).toHaveLength(2);
      expect(await mgr.listAccounts('user-b')).toHaveLength(0);
      expect(await mgr.getAccount(a1.id, 'user-b')).toBeNull();
      expect(await mgr.statusOf(a1.id, 'user-b')).toBeNull();
      expect((await mgr.deleteAccount(a1.id, 'user-b'))).toBe(false);
      expect((await mgr.deleteAccount(a1.id, 'user-a'))).toBe(true);
      expect(existsSync(a1.status.homeDir)).toBe(false);
      (await db.close());
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('brain memilih HOME akun pilihannya, bukan akun lain', async () => {
    const { openDb } = await import('../src/db.js');
    const { GeminiAccountsManager } = await import('../src/gemini-accounts.js');
    const { GeminiCliBrain } = await import('../src/brains/gemini-cli.js');
    const tmp = mkdtempSync((await join(tmpdir(), 'astamesh-gemini-acct3-')));
    try {
      const bin = (await makeFixtureBin(tmp));
      const base = (await join(tmp, 'gemini-cli-home'));
      const db = (await openDb((await join(tmp, 't.db')), { ownerPassphrase: 'uji' }));
      const svc = makeService(bin, base);
      const mgr = new GeminiAccountsManager(db, svc, { baseDir: base, legacyOwnerId: null });
      const a1 = await mgr.createAccount('Satu', 'user-a');
      const a2 = await mgr.createAccount('Dua', 'user-a');
      const brain = new GeminiCliBrain({ accountId: a2.id }, svc, db, mgr);
      expect((await brain.resolveHomeDir())).toBe(a2.status.homeDir);
      expect((await brain.resolveHomeDir())).not.toBe(a1.status.homeDir);
      const legacy = new GeminiCliBrain({}, svc, db, mgr);
      expect((await legacy.resolveHomeDir())).toBe(base);
      (await db.close());
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

// ---------- E2E ----------

let built: BuiltApp;
let base: string;
let ownerToken: string;
let e2eTmp: string;
let modeFile: string;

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

async function waitFor<T>(fn: () => Promise<T | null>, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, 300));
  }
}

function messageTextOf(m: { parts?: { type: string; text?: string }[] }): string {
  return (m.parts ?? []).filter((p) => p.type === 'text').map((p) => p.text ?? '').join('');
}

beforeAll(async () => {
  e2eTmp = mkdtempSync((await join(tmpdir(), 'astamesh-gemini-e2e-')));
  const bin = (await makeFixtureBin(e2eTmp));
  const home = (await join(e2eTmp, 'home'));
  mkdirSync((await join(home, '.gemini')), { recursive: true });
  writeFileSync((await join(home, '.gemini', 'oauth_creds.json')), '{"fixture":true}');
  modeFile = (await join(e2eTmp, 'mode.txt'));
  writeFileSync(modeFile, 'ok');

  built = (await buildApp({
      dbPath: (await join(e2eTmp, 'test.db')),
      passphrase: 'uji-pass',
      geminiCli: {
        command: bin,
        homeDir: home,
        env: { ...process.env, GEMINI_FIXTURE_MODE_FILE: modeFile },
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
  if (e2eTmp) rmSync(e2eTmp, { recursive: true, force: true });
});

describe('E2E fixture gemini-cli', async () => {
  it('endpoint akun menolak tanpa sesi dan token agent; user biasa mengelola akunnya sendiri', async () => {
    const noAuth = await api('GET', '/api/gemini-cli/accounts');
    expect(noAuth.status).toBe(401);

    const agent = await api<{ agent: { id: string } }>('POST', '/api/agents', ownerToken, {
      handle: 'penjaga-gemini',
      displayName: 'Penjaga',
      brainType: 'mock',
      permissionLevel: 3,
      brainConfig: { defaultReply: 'siap' },
    });
    const issued = await api<{ token: string }>('POST', `/api/agents/${agent.json.agent.id}/token`, ownerToken, {});
    const asAgent = await api('GET', '/api/gemini-cli/accounts', issued.json.token);
    expect(asAgent.status).toBe(403);

    const other = await api<{ token: string; user: { id: string } }>('POST', '/api/auth/register', undefined, {
      name: 'Pengguna Lain',
      email: 'lain@example.com',
      password: 'rahasia-uji-1',
    });
    expect(other.status).toBe(201);
    const otherToken = other.json.token;

    // Daftar akun user biasa kosong dan scoped: akun owner tidak terlihat.
    const empty = await api<{ accounts: { id: string }[] }>('GET', '/api/gemini-cli/accounts', otherToken);
    expect(empty.status).toBe(200);
    expect(empty.json.accounts).toHaveLength(0);

    // Tanpa accountId -> 400; dengan akun milik owner -> 400.
    const ownerAccounts = await api<{ accounts: { id: string }[] }>('GET', '/api/gemini-cli/accounts', ownerToken);
    const ownerAccountId = ownerAccounts.json.accounts[0].id;
    const noAccount = await api('POST', '/api/agents', otherToken, {
      handle: 'gemi-tanpa-akun',
      displayName: 'Tanpa Akun',
      brainType: 'gemini-cli',
      permissionLevel: 3,
      brainConfig: {},
    });
    expect(noAccount.status).toBe(400);
    const foreign = await api('POST', '/api/agents', otherToken, {
      handle: 'gemi-bajakan',
      displayName: 'Bajakan',
      brainType: 'gemini-cli',
      permissionLevel: 3,
      brainConfig: { accountId: ownerAccountId },
    });
    expect(foreign.status).toBe(400);

    // Status akun orang lain -> 404 (tidak bocor).
    const foreignStatus = await api('GET', `/api/gemini-cli/accounts/${ownerAccountId}/status`, otherToken);
    expect(foreignStatus.status).toBe(404);
  }, 30_000);

  it('sesi lama teradopsi menjadi akun pertama owner; status + tes OK', async () => {
    const list = await api<{ accounts: { id: string; label: string; status: { loggedIn: boolean; version: string; homeDir: string } }[] }>(
      'GET',
      '/api/gemini-cli/accounts',
      ownerToken,
    );
    expect(list.status).toBe(200);
    expect(list.json.accounts).toHaveLength(1);
    const acc = list.json.accounts[0];
    expect(acc.label).toBe('Akun utama');
    expect(acc.status.loggedIn).toBe(true);
    expect(acc.status.version).toContain('fixture');
    expect(acc.status.homeDir.endsWith(acc.id)).toBe(true);

    const st = await api<{ status: { installed: boolean; loggedIn: boolean } }>(
      'GET',
      `/api/gemini-cli/accounts/${acc.id}/status`,
      ownerToken,
    );
    expect(st.json.status.installed).toBe(true);
    expect(st.json.status.loggedIn).toBe(true);

    const test = await api<{ result: { ok: boolean } }>('POST', `/api/gemini-cli/accounts/${acc.id}/test`, ownerToken, {});
    expect(test.json.result.ok).toBe(true);
  }, 30_000);

  it('agent gemini-cli menjawab di room lewat akun pilihannya', async () => {
    const list = await api<{ accounts: { id: string }[] }>('GET', '/api/gemini-cli/accounts', ownerToken);
    const accountId = list.json.accounts[0].id;
    const agent = await api<{ agent: { id: string } }>('POST', '/api/agents', ownerToken, {
      handle: 'gemi',
      displayName: 'Gemi',
      brainType: 'gemini-cli',
      permissionLevel: 3,
      brainConfig: { accountId },
    });
    expect(agent.status).toBe(201);
    const agentId = agent.json.agent.id;

    const room = await api<{ room: { id: string } }>('POST', '/api/rooms', ownerToken, {
      name: 'Ruang Gemini',
      topic: 'uji',
      memberIds: [agentId],
    });
    const roomId = room.json.room.id;
    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@gemi halo fixture' });

    const reply = await waitFor(async () => {
      const msgs = await api<{ messages: { senderId: string; parts?: { type: string; text?: string }[] }[] }>(
        'GET',
        `/api/rooms/${roomId}/messages`,
        ownerToken,
      );
      const found = msgs.json.messages.find(
        (m) => m.senderId === agentId && messageTextOf(m).includes('dari fixture'),
      );
      return found ?? null;
    });
    expect(messageTextOf(reply)).toContain('Halo dari fixture Gemini.');
  }, 60_000);

  it('user biasa punya 2 akun; agent memakai HOME akun pilihannya', async () => {
    const other = await api<{ token: string }>('POST', '/api/auth/login', undefined, {
      email: 'lain@example.com',
      password: 'rahasia-uji-1',
    });
    const otherToken = other.json.token;
    const a1 = await api<{ account: { id: string; status: { homeDir: string; loggedIn: boolean } } }>(
      'POST', '/api/gemini-cli/accounts', otherToken, { label: 'Akun Satu' },
    );
    const a2 = await api<{ account: { id: string; status: { homeDir: string; loggedIn: boolean } } }>(
      'POST', '/api/gemini-cli/accounts', otherToken, { label: 'Akun Dua' },
    );
    expect(a1.status).toBe(201);
    expect(a2.status).toBe(201);
    expect(a1.json.account.status.homeDir).not.toBe(a2.json.account.status.homeDir);
    expect(a1.json.account.status.loggedIn).toBe(false);

    const agent = await api<{ agent: { id: string } }>('POST', '/api/agents', otherToken, {
      handle: 'gemi-dua',
      displayName: 'Gemi Dua',
      brainType: 'gemini-cli',
      permissionLevel: 3,
      brainConfig: { accountId: a2.json.account.id },
    });
    expect(agent.status).toBe(201);
    const agentId = agent.json.agent.id;

    writeFileSync(modeFile, 'echo');
    try {
      const room = await api<{ room: { id: string } }>('POST', '/api/rooms', otherToken, {
        name: 'Ruang Dua Akun',
        topic: 'uji',
        memberIds: [agentId],
      });
      const roomId = room.json.room.id;
      await api('POST', `/api/rooms/${roomId}/messages`, otherToken, { text: '@gemi-dua cek home' });
      const reply = await waitFor(async () => {
        const msgs = await api<{ messages: { senderId: string; parts?: { type: string; text?: string }[] }[] }>(
          'GET',
          `/api/rooms/${roomId}/messages`,
          otherToken,
        );
        const found = msgs.json.messages.find(
          (m) => m.senderId === agentId && messageTextOf(m).includes('HOME:'),
        );
        return found ?? null;
      });
      expect((await messageTextOf(reply))).toContain(`HOME:${a2.json.account.status.homeDir}`);
      expect((await messageTextOf(reply))).not.toContain(`HOME:${a1.json.account.status.homeDir}`);
    } finally {
      writeFileSync(modeFile, 'ok');
    }
  }, 60_000);

  it('belum login tampil jujur sebagai pesan error di room', async () => {
    writeFileSync(modeFile, 'notlogged');
    try {
      const list = await api<{ agents: { id: string; handle: string }[] }>('GET', '/api/agents', ownerToken);
      const gemi = list.json.agents.find((a) => a.handle === 'gemi');
      expect(gemi).toBeTruthy();
      const rooms = await api<{ rooms: { id: string; name: string }[] }>('GET', '/api/rooms', ownerToken);
      const roomId = rooms.json.rooms.find((r) => r.name === 'Ruang Gemini')!.id;
      await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@gemi coba lagi' });
      const errMsg = await waitFor(async () => {
        const msgs = await api<{ messages: { kind: string; parts?: { type: string; text?: string }[] }[] }>(
          'GET',
          `/api/rooms/${roomId}/messages`,
          ownerToken,
        );
        const found = msgs.json.messages.find(
          (m) => m.kind === 'error' && messageTextOf(m).includes('not_logged_in'),
        );
        return found ?? null;
      });
      expect((await messageTextOf(errMsg))).toContain('Edit agent');
    } finally {
      writeFileSync(modeFile, 'ok');
    }
  }, 60_000);
});
