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
  tmp = mkdtempSync((await join(tmpdir(), 'astamesh-muse-accounts-')));
  built = (await buildApp({
      dbPath: ':memory:',
      passphrase: 'uji-pass',
      muse: { profileRoot: (await join(tmp, 'profiles')), headless: true },
    }));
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

describe('akun Muse per-user', async () => {
  it('user biasa bisa membuat akun Muse dan hanya melihat miliknya', async () => {
    const created = await api<{ account: { id: string; label: string; manualOnly: boolean } }>(
      'POST', '/api/muse-accounts', ani.token, { label: 'Muse Ani' },
    );
    expect(created.status).toBe(201);
    // Bawaan mode brain: akun otak agent, bukan slot manual.
    expect(created.json.account.manualOnly).toBe(false);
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

  it('mode manual membuat slot manual; gerbang login lokal dan adopsi ditegakkan', async () => {
    const manual = await api<{ account: { id: string; manualOnly: boolean } }>(
      'POST', '/api/muse-accounts', ani.token, { label: 'Slot Ani', mode: 'manual' },
    );
    expect(manual.status).toBe(201);
    expect(manual.json.account.manualOnly).toBe(true);
    const manualId = manual.json.account.id;

    const config = await api<{ manualLoginAvailable: boolean }>('GET', '/api/muse-accounts/config', ani.token);
    expect(config.status).toBe(200);
    expect(config.json.manualLoginAvailable).toBe(false);
    // Slot manual: connect butuh engine lokal pemilik; cookies/test/adopsi 410.
    expect((await api('POST', `/api/muse-accounts/${manualId}/connect`, ani.token, {})).status).toBe(403);
    expect((await api('POST', `/api/muse-accounts/${manualId}/cookies`, ani.token, { cookies: 'hatch_sess=x' })).status).toBe(410);
    expect((await api('POST', `/api/muse-accounts/${manualId}/test`, ani.token, {})).status).toBe(410);
    expect((await api('POST', `/api/muse-accounts/${manualId}/adopt-manual`, ani.token, {})).status).toBe(410);
    // Akun otak: cookies dengan body tidak valid → 400 (bukan 410); adopsi
    // di web publik → 403; akun asing → 404.
    expect((await api('POST', `/api/muse-accounts/${aniAccountId}/cookies`, ani.token, {})).status).toBe(400);
    expect((await api('POST', `/api/muse-accounts/${aniAccountId}/adopt-manual`, ani.token, {})).status).toBe(403);
    expect((await api('POST', `/api/muse-accounts/${aniAccountId}/adopt-manual`, budi.token, {})).status).toBe(404);
    // Connect akun otak di web publik memulai sesi engine (startConnect).
    const start = vi.spyOn(built.muse, 'startConnect').mockImplementation(async (accountId, userId) =>
      (await built.muse.getAccount(accountId, userId))!);
    try {
      expect((await api('POST', `/api/muse-accounts/${aniAccountId}/connect`, ani.token, {})).status).toBe(200);
      expect(start).toHaveBeenCalledOnce();
    } finally { start.mockRestore(); }
    await api('DELETE', `/api/muse-accounts/${manualId}`, ani.token);
  });

  it('engine owner opt-in membuka hanya dari origin lokal langsung (tanpa Launcher asli)', async () => {
    const owner = await api<AuthPayload>('POST', '/api/auth/login', undefined, { passphrase: 'uji-pass' });
    expect(owner.status).toBe(200);
    const slot = await api<{ account: { id: string } }>('POST', '/api/muse-accounts', owner.json.token, { label: 'Fixture opt-in' });
    const id = slot.json.account.id;
    const enabled = vi.spyOn(built.muse, 'manualLoginEnabled').mockReturnValue(true);
    const open = vi.spyOn(built.muse, 'openManualProfile').mockImplementation(async (accountId, userId) =>
      (await built.muse.getAccount(accountId, userId))!);
    const start = vi.spyOn(built.muse, 'startConnect').mockImplementation(async (accountId, userId) =>
      (await built.muse.getAccount(accountId, userId))!);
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
      expect((await request(id, owner.json.token, { origin: 'https://remote.example.test' })).status).toBe(200);
      // Origin jauh: akun otak jatuh ke sesi engine (startConnect), bukan
      // browser slot lokal.
      expect(start).toHaveBeenCalledOnce();
      expect((await request(id, owner.json.token, { origin: base, 'x-forwarded-for': '192.0.2.1' })).status).toBe(200);
      expect(start).toHaveBeenCalledTimes(2);
      expect((await request(aniAccountId, ani.token, { origin: base })).status).toBe(200);
      expect(start).toHaveBeenCalledTimes(3);
      expect(open).not.toHaveBeenCalled();
      expect((await request(id, owner.json.token, { origin: base })).status).toBe(200);
      expect(open).toHaveBeenCalledOnce();
      // Adopsi tanpa sesi login di profil manual → error jelas.
      const adopt = await fetch(`${base}/api/muse-accounts/${id}/adopt-manual`, {
        method: 'POST',
        headers: { authorization: `Bearer ${owner.json.token}`, 'content-type': 'application/json', origin: base },
        body: '{}',
      });
      expect(adopt.status).toBe(400);
      expect(JSON.stringify(await adopt.json())).toContain('Belum ada sesi login di browser slot');
    } finally {
      open.mockRestore();
      start.mockRestore();
      enabled.mockRestore();
    }
  });

  it('slot manual tidak dapat menjadi brain; akun otak milik sendiri bisa dipilih', async () => {
    const manualId = (await built.muse.createAccount('Slot Manual Ani', ani.user.id, true)).id;
    const blocked = await api('POST', '/api/agents', ani.token, {
      handle: 'muse-ani', displayName: 'Muse Ani', kind: 'muse-session', brainType: 'muse-session',
      brainConfig: { accountId: manualId },
    });
    expect(blocked.status).toBe(400);
    expect(JSON.stringify(blocked.json)).toContain('mode otak agent');
    await expect(built.muse.quickCheck(manualId)).rejects.toThrow('Slot login manual');
    aniLegacyAccountId = (await built.muse.createAccount('Fixture legacy Ani', ani.user.id)).id;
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
    budiAccountId = (await built.muse.createAccount('Muse Budi', budi.user.id)).id;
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

describe('VPN per slot Muse (API)', async () => {
  it('slot default VPN, profil wajib dan pengaturan lokal dibatasi pemilik', async () => {
    // Akun otak mulai langsung; slot manual mempertahankan bawaan VPN.
    expect((await built.muse.getAccount(aniAccountId))?.network).toEqual({ mode: 'direct', profile: null, proxy: { profileId: null, source: null, label: null } });
    const slotId = (await built.muse.createAccount('Slot VPN Ani', ani.user.id, true)).id;
    expect((await built.muse.getAccount(slotId))?.network).toEqual({ mode: 'vpn', profile: null, proxy: { profileId: null, source: null, label: null } });
    await expect(built.muse.testNetwork(slotId, ani.user.id)).rejects.toThrow('Impor file');
    const path = `/api/muse-accounts/${aniAccountId}/network`;
    expect((await api('PATCH', path, budi.token, { mode: 'direct' })).status).toBe(404);
    expect((await api('POST', path + '/test', budi.token, {})).status).toBe(404);
    expect((await api('PATCH', path, aniAgentToken, { mode: 'direct' })).status).toBe(403);
    expect((await api('POST', '/api/muse-accounts/vpn', ani.token, { config: 'x' })).status).toBe(403);
    // v0.11.0: proxy/langsung berlaku di semua engine; memasang VPN
    // tetap khusus pemilik engine desktop lokal.
    expect((await api('PATCH', path, ani.token, { mode: 'direct' })).status).toBe(200);
    expect((await api('PATCH', path, ani.token, { mode: 'vpn' })).status).toBe(403);
    expect((await api('PATCH', `/api/muse-accounts/${slotId}/network`, ani.token, { mode: 'direct' })).status).toBe(403);
  });

  it('profil utama dan khusus terenkripsi, rotasi, pencabutan, isolasi, dan hapus slot', async () => {
    const owner = await api<AuthPayload>('POST', '/api/auth/login', undefined, { passphrase: 'uji-pass' });
    const token = owner.json.token;
    const slot = await api<{ account: { id: string } }>('POST', '/api/muse-accounts', token, { label: 'VPN' });
    const id = slot.json.account.id;
    const path = `/${id}/network`;
    const key = Buffer.alloc(32, 42).toString('base64');
    const config = (await ['[Interface]', 'Address=10.0.0.1/32', 'DNS=10.0.0.2', 'PrivateKey=' + key,
          '[Peer]', 'PublicKey=' + Buffer.alloc(32, 8).toString('base64'), 'AllowedIPs=0.0.0.0/0', 'Endpoint=127.0.0.1:51820'].join('\n'));
    const request = async (suffix: string, body: unknown, origin = base) => {
      const res = await fetch(base + '/api/muse-accounts' + suffix, {
        method: suffix.endsWith('/network') ? 'PATCH' : 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', origin },
        body: JSON.stringify(body),
      });
      const data = await res.text();
      expect(data).not.toContain(key);
      return { status: res.status, ...JSON.parse(data) };
    };
    const enabled = vi.spyOn(built.muse, 'manualLoginEnabled').mockReturnValue(true);
    try {
      expect((await request('/vpn', { config }, 'https://remote.invalid')).status).toBe(403);
      expect((await request(path, { mode: 'proxy', host: 'localhost' })).status).toBe(400);
      expect((await request(path, { mode: 'vpn', config: key })).status).toBe(400);
      expect((await request('/vpn', { config })).hasDefaultVpn).toBe(true);
      expect((await request('/vpn', { config })).status).toBe(200);
      expect((await built.muse.getAccount(id))?.network.profile).toBe('default');
      expect((await built.muse.getAccount(aniAccountId))?.network.profile).toBeNull();
      expect((await request(path, { mode: 'vpn', config })).account.network.profile).toBe('slot');
      const rows = async () => (await built.db.all("SELECT * FROM secrets WHERE agent_id = 'muse-vpn'"));
      expect((await rows())).toHaveLength(2);
      expect(JSON.stringify((await rows()))).not.toContain(key);
      expect((await request('/vpn', { config: null })).hasDefaultVpn).toBe(false);
      expect((await request(path, { mode: 'direct' })).account.network.mode).toBe('direct');
      expect((await request(path, { mode: 'vpn', useDefault: true })).account.network.profile).toBeNull();
      expect((await request(path + '/test', {})).status).toBe(400);
      const userId = (await built.muse.accountOwnerId(id))!;
      const test = built.muse.testNetwork(id, userId);
      // Pasang penangkap sejak awal: penolakan tiba sebelum expect di
      // bawah sempat menempel, tanpa ini Vitest mencatat unhandled rejection.
      test.catch(() => {});
      await expect(built.muse.updateNetwork(id, userId, { mode: 'direct' })).rejects.toThrow('Tunggu tes');
      await expect(built.muse.setDefaultVpn(userId, config)).rejects.toThrow('Tunggu tes');
      await expect(test).rejects.toThrow('Impor file');
      expect((await rows())).toHaveLength(0);
      await request(path, { mode: 'vpn', config });
      expect((await api('DELETE', '/api/muse-accounts/' + id, token)).status).toBe(200);
      expect((await rows())).toHaveLength(0);
    } finally { enabled.mockRestore(); }
  });
});

describe('usage token per akun Muse', async () => {
  it('run sukses dan gagal tercatat sebagai estimasi harian', async () => {
    const muse = built.muse as unknown as { doSend: (id: string, prompt: string) => Promise<{ text: string; media: never[]; mediaFailed: never[]; threadUrl: string }> };
    const original = (await muse.doSend.bind(built.muse));
    muse.doSend = async () => ({ text: 'jawaban fixture yang cukup panjang', media: [], mediaFailed: [], threadUrl: 'https://muse.ai/' });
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
    const usage = (await built.muse.usageSummary(aniLegacyAccountId, ani.user.id));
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

describe('migrasi muse_accounts lama', async () => {
  it('baris lama tanpa user_id diadopsi bootstrap owner', async () => {
    const dir = mkdtempSync((await join(tmpdir(), 'astamesh-muse-mig-')));
    const path = (await join(dir, 'legacy.db'));
    try {
      const db1 = (await openDb(path, { ownerPassphrase: 'uji-pass' }));
      const ownerId = (await bootstrapOwnerId(db1));
      expect(ownerId).toBeTruthy();
      (await db1.exec("ALTER TABLE muse_accounts DROP COLUMN network_mode"));
      (await db1.exec("ALTER TABLE muse_accounts ADD COLUMN proxy_mode TEXT DEFAULT 'proxy'"));
      (await db1.exec(`INSERT INTO muse_accounts (id, user_id, label, status, profile_dir, created_at, proxy_mode)
        VALUES ('other', 'user2', 'Other', 'disconnected', 'p2', '2025', 'direct'),
               ('proxied', 'user2', 'Proxy', 'disconnected', 'p3', '2025', 'proxy')`));
      // Simulasikan baris era engine-owner: user_id kosong.
      (await db1.run("INSERT INTO muse_accounts (id, user_id, label, status, profile_dir, created_at) VALUES (?, NULL, 'Lama', 'disconnected', ?, ?)", ['legacy-acc-1', join(dir, 'p1'), new Date().toISOString()]));
      (await db1.close());

      const db2 = (await openDb(path, { ownerPassphrase: 'uji-pass' }));
      const row = (await db2.get('SELECT user_id FROM muse_accounts WHERE id = ?', ['legacy-acc-1'])) as { user_id: string };
      expect(row.user_id).toBe(ownerId);
      expect((await db2.get('SELECT network_mode FROM muse_accounts WHERE id = ?', ['legacy-acc-1']))).toMatchObject({ network_mode: 'vpn' });
      expect((await db2.get('SELECT network_mode FROM muse_accounts WHERE id = ?', ['proxied']))).toMatchObject({ network_mode: 'vpn' });
      expect((await db2.get('SELECT network_mode FROM muse_accounts WHERE id = ?', ['other']))).toMatchObject({ network_mode: 'direct' });
      (await db2.close());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
