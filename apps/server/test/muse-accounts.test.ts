// Per-user Muse accounts: every user manages their own Muse account;
// foreign accounts are invisible and unusable; agent API tokens cannot
// manage Muse accounts; Gemini CLI stays engine-owner-only.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp, type BuiltApp } from '../src/app.js';
import { bootstrapOwnerId, openDb } from '../src/db.js';

let built: BuiltApp;
let base: string;
let tmp: string;

interface AuthPayload {
  token?: string;
  user: { id: string; email: string; displayName: string };
  activeWorkspaceId: string;
  agentId: string;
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

let ani: AuthPayload;
let budi: AuthPayload;
let aniAccountId: string;
let aniLegacyAccountId: string;
let budiAccountId: string;
let budiAgentId: string;
let aniAgentToken: string;

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'astamesh-muse-accounts-'));
  built = buildApp({
    dbPath: ':memory:',
    passphrase: 'uji-pass',
    muse: { profileRoot: join(tmp, 'profiles'), headless: true },
  });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;

  const regA = await api<AuthPayload>('POST', '/api/auth/register', undefined, {
    name: 'Ani', email: 'ani@example.com', password: 'rahasia-ani-123',
  });
  expect(regA.status).toBe(201);
  ani = regA.json;

  const regB = await api<AuthPayload>('POST', '/api/auth/register', undefined, {
    name: 'Budi', email: 'budi@example.com', password: 'rahasia-budi-123',
  });
  expect(regB.status).toBe(201);
  budi = regB.json;
});

afterAll(async () => {
  await built.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('akun Muse per-user', () => {
  it('user biasa bisa membuat akun Muse dan hanya melihat miliknya', async () => {
    const created = await api<{ account: { id: string; label: string } }>(
      'POST', '/api/muse-accounts', ani.token, { label: 'Muse Ani' },
    );
    expect(created.status).toBe(201);
    aniAccountId = created.json.account.id;
    expect(aniAccountId).toBeTruthy();

    const aniList = await api<{ accounts: { id: string }[] }>('GET', '/api/muse-accounts', ani.token);
    expect(aniList.status).toBe(200);
    expect(aniList.json.accounts.map((a) => a.id)).toContain(aniAccountId);

    const budiList = await api<{ accounts: { id: string }[] }>('GET', '/api/muse-accounts', budi.token);
    expect(budiList.status).toBe(200);
    expect(budiList.json.accounts.map((a) => a.id)).not.toContain(aniAccountId);
  });

  it('user B tidak bisa connect/cookies/test/delete akun user A (404)', async () => {
    const connect = await api('POST', `/api/muse-accounts/${aniAccountId}/connect`, budi.token, {});
    expect(connect.status).toBe(404);

    const cookies = await api('POST', `/api/muse-accounts/${aniAccountId}/cookies`, budi.token, {
      cookies: JSON.stringify([{ name: 'hatch_sess', value: 'x', domain: '.muse.ai' }]),
    });
    expect(cookies.status).toBe(404);

    const test = await api('POST', `/api/muse-accounts/${aniAccountId}/test`, budi.token, {});
    expect(test.status).toBe(404);

    const del = await api('DELETE', `/api/muse-accounts/${aniAccountId}`, budi.token);
    expect(del.status).toBe(404);

    // Akun Ani tetap ada.
    const aniList = await api<{ accounts: { id: string }[] }>('GET', '/api/muse-accounts', ani.token);
    expect(aniList.json.accounts.map((a) => a.id)).toContain(aniAccountId);
  });

  it('endpoint login dibatasi pada engine lokal opt-in, dan jalur cookie/test ditutup', async () => {
    const config = await api<{ manualLoginAvailable: boolean }>('GET', '/api/muse-accounts/config', ani.token);
    expect(config.status).toBe(200);
    expect(config.json.manualLoginAvailable).toBe(false);
    expect((await api('POST', `/api/muse-accounts/${aniAccountId}/connect`, ani.token, {})).status).toBe(403);
    expect((await api('POST', `/api/muse-accounts/${aniAccountId}/cookies`, ani.token, {})).status).toBe(410);
    expect((await api('POST', `/api/muse-accounts/${aniAccountId}/test`, ani.token, {})).status).toBe(410);
  });

  it('engine owner opt-in membuka hanya dari origin lokal langsung (tanpa Launcher asli)', async () => {
    const owner = await api<AuthPayload>('POST', '/api/auth/login', undefined, { passphrase: 'uji-pass' });
    expect(owner.status).toBe(200);
    const slot = await api<{ account: { id: string } }>('POST', '/api/muse-accounts', owner.json.token, { label: 'Fixture opt-in' });
    const id = slot.json.account.id;
    const enabled = vi.spyOn(built.muse, 'manualLoginEnabled').mockReturnValue(true);
    const open = vi.spyOn(built.muse, 'openManualProfile').mockImplementation(async (accountId, userId) =>
      built.muse.getAccount(accountId, userId)!);
    const request = (accountId: string, token: string | undefined, headers: Record<string, string>) =>
      fetch(`${base}/api/muse-accounts/${accountId}/connect`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers },
        body: '{}',
      });
    try {
      const config = async (headers: Record<string, string>) => {
        const response = await fetch(`${base}/api/muse-accounts/config`, { headers: { authorization: `Bearer ${owner.json.token}`, ...headers } });
        return response.json() as Promise<{ manualLoginAvailable: boolean }>;
      };
      expect((await config({ origin: base })).manualLoginAvailable).toBe(true);
      expect((await config({ origin: 'https://remote.example.test' })).manualLoginAvailable).toBe(false);
      expect((await config({ origin: base, 'x-forwarded-for': '192.0.2.1' })).manualLoginAvailable).toBe(false);
      expect((await request(id, owner.json.token, { origin: 'https://remote.example.test' })).status).toBe(403);
      expect((await request(id, owner.json.token, { origin: base, 'x-forwarded-for': '192.0.2.1' })).status).toBe(403);
      expect((await request(aniAccountId, ani.token, { origin: base })).status).toBe(403);
      expect(open).not.toHaveBeenCalled();
      expect((await request(id, owner.json.token, { origin: base })).status).toBe(200);
      expect(open).toHaveBeenCalledOnce();
    } finally {
      open.mockRestore();
      enabled.mockRestore();
    }
  });

  it('slot manual tidak dapat menjadi brain; fixture legacy milik sendiri tetap bisa dipilih', async () => {
    const blocked = await api('POST', '/api/agents', ani.token, {
      handle: 'muse-ani', displayName: 'Muse Ani', kind: 'muse-session', brainType: 'muse-session',
      brainConfig: { accountId: aniAccountId },
    });
    expect(blocked.status).toBe(400);
    await expect(built.muse.quickCheck(aniAccountId)).rejects.toThrow('Slot login manual');
    aniLegacyAccountId = built.muse.createAccount('Fixture legacy Ani', ani.user.id).id;
    const agent = await api<{ agent: { id: string; brainType: string } }>('POST', '/api/agents', ani.token, {
      handle: 'muse-ani',
      displayName: 'Muse Ani',
      kind: 'muse-session',
      brainType: 'muse-session',
      brainConfig: { accountId: aniLegacyAccountId },
    });
    expect(agent.status).toBe(201);
    expect(agent.json.agent.brainType).toBe('muse-session');

    // Token agent untuk tes berikutnya.
    const tok = await api<{ token: string }>('POST', `/api/agents/${agent.json.agent.id}/token`, ani.token, {});
    expect(tok.status).toBe(201);
    aniAgentToken = tok.json.token;
  });

  it('user B tidak bisa memakai akun Muse user A untuk agent-nya', async () => {
    const foreign = await api('POST', '/api/agents', budi.token, {
      handle: 'muse-budi',
      displayName: 'Muse Budi',
      kind: 'muse-session',
      brainType: 'muse-session',
      brainConfig: { accountId: aniAccountId },
    });
    expect(foreign.status).toBe(400);

    const missing = await api('POST', '/api/agents', budi.token, {
      handle: 'muse-budi',
      displayName: 'Muse Budi',
      kind: 'muse-session',
      brainType: 'muse-session',
      brainConfig: {},
    });
    expect(missing.status).toBe(400);
  });

  it('edit agent: ganti akun ke milik orang lain ditolak, rename saja lolos', async () => {
    budiAccountId = built.muse.createAccount('Muse Budi', budi.user.id).id;
    const agent = await api<{ agent: { id: string } }>('POST', '/api/agents', budi.token, {
      handle: 'muse-budi',
      displayName: 'Muse Budi',
      kind: 'muse-session',
      brainType: 'muse-session',
      brainConfig: { accountId: budiAccountId },
    });
    expect(agent.status).toBe(201);
    budiAgentId = agent.json.agent.id;

    const steal = await api('PATCH', `/api/agents/${budiAgentId}`, budi.token, {
      brainConfig: { accountId: aniAccountId },
    });
    expect(steal.status).toBe(400);

    const rename = await api<{ agent: { displayName: string } }>('PATCH', `/api/agents/${budiAgentId}`, budi.token, {
      displayName: 'Muse Budi Baru',
    });
    expect(rename.status).toBe(200);
    expect(rename.json.agent.displayName).toBe('Muse Budi Baru');
  });

  it('token agent API ditolak mengelola akun Muse (403)', async () => {
    const list = await api('GET', '/api/muse-accounts', aniAgentToken);
    expect(list.status).toBe(403);

    const create = await api('POST', '/api/muse-accounts', aniAgentToken, { label: 'Jahat' });
    expect(create.status).toBe(403);

    const del = await api('DELETE', `/api/muse-accounts/${aniAccountId}`, aniAgentToken);
    expect(del.status).toBe(403);
  });

  it('Gemini CLI per-user: akun sendiri boleh, tanpa akun ditolak', async () => {
    const list = await api<{ accounts: unknown[] }>('GET', '/api/gemini-cli/accounts', budi.token);
    expect(list.status).toBe(200);
    expect(list.json.accounts).toHaveLength(0);

    const noAccount = await api('POST', '/api/agents', budi.token, {
      handle: 'gemini-budi',
      displayName: 'Gemini Budi',
      kind: 'cli',
      brainType: 'gemini-cli',
      brainConfig: {},
    });
    expect(noAccount.status).toBe(400);

    const acc = await api<{ account: { id: string } }>('POST', '/api/gemini-cli/accounts', budi.token, {
      label: 'Akun Budi',
    });
    expect(acc.status).toBe(201);

    const agent = await api('POST', '/api/agents', budi.token, {
      handle: 'gemini-budi',
      displayName: 'Gemini Budi',
      kind: 'cli',
      brainType: 'gemini-cli',
      brainConfig: { accountId: acc.json.account.id },
    });
    expect(agent.status).toBe(201);
  });

  it('tanpa token tetap 401', async () => {
    const list = await api('GET', '/api/muse-accounts');
    expect(list.status).toBe(401);
  });
});

describe('proxy per slot Muse (API)', () => {
  it('PATCH proxy menyimpan konfigurasi; password tidak pernah bocor di respons', async () => {
    const patched = await api<{ account: { proxy: Record<string, unknown> } }>(
      'PATCH', `/api/muse-accounts/${aniAccountId}/proxy`, ani.token,
      { mode: 'proxy', scheme: 'socks5', host: '127.0.0.1', port: 1080, username: 'pengguna', password: 'rahasia-api-uji' },
    );
    expect(patched.status).toBe(200);
    expect(patched.json.account.proxy).toMatchObject({
      mode: 'proxy', scheme: 'socks5', host: '127.0.0.1', port: 1080, username: 'pengguna', hasPassword: true,
    });
    expect(JSON.stringify(patched.json)).not.toContain('rahasia-api-uji');
    const list = await api<{ accounts: unknown[] }>('GET', '/api/muse-accounts', ani.token);
    expect(JSON.stringify(list.json)).not.toContain('rahasia-api-uji');
  });

  it('user lain tidak bisa mengubah/menguji proxy slot orang lain (404)', async () => {
    expect((await api('PATCH', `/api/muse-accounts/${aniAccountId}/proxy`, budi.token, { mode: 'direct' })).status).toBe(404);
    expect((await api('POST', `/api/muse-accounts/${aniAccountId}/proxy/test`, budi.token, {})).status).toBe(404);
  });

  it('mode proxy tanpa host/port ditolak validasi', async () => {
    expect((await api('PATCH', `/api/muse-accounts/${aniAccountId}/proxy`, ani.token, { mode: 'proxy' })).status).toBe(400);
  });

  it('tes egress lewat proxy palsu lokal mengembalikan IP keluar; proxy mati gagal jujur', async () => {
    const { createServer: createHttp } = await import('node:http');
    const { connect, createServer } = await import('node:net');
    const echo = createHttp((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ip: '203.0.113.77' }));
    });
    const echoPort = await new Promise<number>((r) => echo.listen(0, '127.0.0.1', () => r((echo.address() as { port: number }).port)));
    // Minimal no-auth SOCKS5 upstream.
    const upstream = createServer((client) => {
      let stage = 0;
      let data = Buffer.alloc(0);
      client.on('data', (chunk: Buffer) => {
        data = Buffer.concat([data, chunk]);
        if (stage === 0) {
          if (data.length < 2 + data[1]) return;
          data = data.subarray(2 + data[1]);
          client.write(Buffer.from([0x05, 0x00]));
          stage = 1;
          if (data.length === 0) return;
        }
        if (stage === 1) {
          if (data.length < 4) return;
          const atyp = data[3];
          let host: string; let off: number;
          if (atyp === 0x01) { host = [...data.subarray(4, 8)].join('.'); off = 8; }
          else { const len = data[4]; host = data.subarray(5, 5 + len).toString(); off = 5 + len; }
          if (data.length < off + 2) return;
          const port = data.readUInt16BE(off);
          stage = 2;
          const up = connect(port, host, () => {
            client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
            const rest = data.subarray(off + 2);
            if (rest.length > 0) up.write(rest);
            client.pipe(up);
            up.pipe(client);
          });
          up.on('error', () => client.destroy());
        }
      });
      client.on('error', () => client.destroy());
    });
    const upPort = await new Promise<number>((r) => upstream.listen(0, '127.0.0.1', () => r((upstream.address() as { port: number }).port)));
    try {
      vi.stubEnv('ASTAMESH_PROXY_EGRESS_URL', `http://127.0.0.1:${echoPort}/`);
      await api('PATCH', `/api/muse-accounts/${aniAccountId}/proxy`, ani.token,
        { mode: 'proxy', scheme: 'socks5', host: '127.0.0.1', port: upPort, username: '', clearPassword: true });
      const ok = await api<{ mode: string; egressIp: string }>('POST', `/api/muse-accounts/${aniAccountId}/proxy/test`, ani.token, {});
      expect(ok.status).toBe(200);
      expect(ok.json).toMatchObject({ mode: 'proxy', egressIp: '203.0.113.77' });
      await api('PATCH', `/api/muse-accounts/${aniAccountId}/proxy`, ani.token,
        { mode: 'proxy', scheme: 'socks5', host: '127.0.0.1', port: 1 });
      const dead = await api('POST', `/api/muse-accounts/${aniAccountId}/proxy/test`, ani.token, {});
      expect(dead.status).toBe(400);
    } finally {
      vi.unstubAllEnvs();
      await new Promise<void>((r) => upstream.close(() => r()));
      await new Promise<void>((r) => echo.close(() => r()));
      await api('PATCH', `/api/muse-accounts/${aniAccountId}/proxy`, ani.token, { mode: 'direct' });
    }
  });
});

describe('usage token per akun Muse', () => {
  it('run sukses dan gagal tercatat sebagai estimasi harian', async () => {
    const muse = built.muse as unknown as { doSend: (id: string, prompt: string) => Promise<string> };
    const original = muse.doSend.bind(built.muse);
    muse.doSend = async () => 'jawaban fixture yang cukup panjang';
    try {
      await built.muse.send(aniLegacyAccountId, 'prompt uji satu');
    } finally {
      muse.doSend = original;
    }
    muse.doSend = async () => { throw new Error('fixture gagal'); };
    try {
      await expect(built.muse.send(aniLegacyAccountId, 'prompt uji dua yang lebih panjang')).rejects.toThrow('fixture gagal');
    } finally {
      muse.doSend = original;
    }
    const usage = built.muse.usageSummary(aniLegacyAccountId, ani.user.id);
    expect(usage.today.messages).toBe(2);
    expect(usage.today.tokensIn).toBe(Math.ceil('prompt uji satu'.length / 4) + Math.ceil('prompt uji dua yang lebih panjang'.length / 4));
    expect(usage.today.tokensOut).toBe(Math.ceil('jawaban fixture yang cukup panjang'.length / 4));
    expect(usage.last7Days.messages).toBe(2);
    expect(usage.total.messages).toBe(2);
    expect(usage.lastActiveAt).toBeTruthy();
  });

  it('API usage hanya milik sendiri; sisa tidak dikarang', async () => {
    const ok = await api<{ usage: { today: { messages: number } }; remaining: unknown; remainingNote: string }>(
      'GET', `/api/muse-accounts/${aniLegacyAccountId}/usage`, ani.token,
    );
    expect(ok.status).toBe(200);
    expect(ok.json.usage.today.messages).toBe(2);
    expect(ok.json.remaining).toBeNull();
    expect(ok.json.remainingNote).toContain('tidak disediakan Muse');
    expect((await api('GET', `/api/muse-accounts/${aniLegacyAccountId}/usage`, budi.token)).status).toBe(404);
    expect((await api('GET', `/api/muse-accounts/${aniLegacyAccountId}/usage`, aniAgentToken)).status).toBe(403);
  });
});

describe('migrasi muse_accounts lama', () => {
  it('baris lama tanpa user_id diadopsi bootstrap owner', () => {
    const dir = mkdtempSync(join(tmpdir(), 'astamesh-muse-mig-'));
    const path = join(dir, 'legacy.db');
    try {
      const db1 = openDb(path, { ownerPassphrase: 'uji-pass' });
      const ownerId = bootstrapOwnerId(db1);
      expect(ownerId).toBeTruthy();
      // Simulasikan baris era engine-owner: user_id kosong.
      db1.prepare(
        "INSERT INTO muse_accounts (id, user_id, label, status, profile_dir, created_at) VALUES (?, NULL, 'Lama', 'disconnected', ?, ?)",
      ).run('legacy-acc-1', join(dir, 'p1'), new Date().toISOString());
      db1.close();

      const db2 = openDb(path, { ownerPassphrase: 'uji-pass' });
      const row = db2.prepare('SELECT user_id FROM muse_accounts WHERE id = ?').get('legacy-acc-1') as { user_id: string };
      expect(row.user_id).toBe(ownerId);
      db2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
