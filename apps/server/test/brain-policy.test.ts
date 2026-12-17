// Kebijakan kemampuan host + isolasi secret (spec 2026-12-15 §A):
// CLI host hanya pemilik engine (create/update/runtime, termasuk
// konfigurasi legacy), override Gemini tenant ditolak, API key tenant
// hanya dari secret agent sendiri, secret internal tidak dapat
// dipilih, dan cookie Muse bermigrasi ke namespace vault internal
// secara transaksional + idempoten. Semua nilai di sini dummy tes.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Agent, BrainContext, BrainEvent, Message, Room } from '@astamesh/core';
import { buildApp, type BuiltApp } from '../src/app.js';
import {
  brainConfigPolicyError,
  geminiCliRuntimeConfig,
  isInternalSecretName,
  resolveBrainApiKey,
} from '../src/brain-policy.js';
import { createBrain } from '../src/brains/index.js';
import { MuseSessionManager } from '../src/muse-accounts.js';
import { getAgent } from '../src/store.js';

let built: BuiltApp;
let base: string;
let tmp: string;
let owner: { token: string; user: { id: string }; activeWorkspaceId: string; agentId: string };
let tenant: { token: string; user: { id: string }; activeWorkspaceId: string; agentId: string };
let tenantGeminiAccountId: string;
let tenantApiAgentId: string;
let ownerApiAgentId: string;

async function api<T = Record<string, unknown>>(
  method: string, path: string, token?: string, body?: unknown,
): Promise<{ status: number; json: T; text: string }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = {} as T;
  try { json = JSON.parse(text) as T; } catch { /* kosong */ }
  return { status: res.status, json, text };
}

function triggerMessage(roomId: string, senderId: string): Message {
  return {
    id: 'msg-policy-1',
    roomId,
    seq: 1,
    senderId,
    kind: 'chat',
    parts: [{ type: 'text', text: 'halo' }],
    replyTo: null,
    taskId: null,
    hop: 0,
    stretchId: null,
    audience: null,
    causationId: null,
    meta: {},
    createdAt: '2026-12-15T00:00:00Z',
  } as unknown as Message;
}

async function runBrain(agent: Agent): Promise<{ events: BrainEvent[]; authHeaders: (string | undefined)[] }> {
  const authHeaders: (string | undefined)[] = [];
  const fetchMock = vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
    authHeaders.push(init.headers.Authorization ?? init.headers.authorization);
    const body =
      'data: {"choices":[{"delta":{"content":"siap"},"finish_reason":null}]}\n\n' +
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":1}}\n\n' +
      'data: [DONE]\n\n';
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  try {
    const brain = (await createBrain(agent, {
          db: built.db,
          vault: built.vault,
          muse: built.muse,
          geminiCli: built.geminiCli,
          geminiAccounts: built.geminiAccounts,
        }));
    const room = { id: 'room-policy' } as unknown as Room;
    const ctx: BrainContext = {
      agent,
      room,
      members: [{ handle: 'tenant', displayName: 'Tenant', kind: 'human' }],
      trigger: triggerMessage(room.id, tenant.agentId),
      history: [triggerMessage(room.id, tenant.agentId)],
      memory: [],
      tools: [],
      callTool: async () => ({ ok: true }),
      signal: new AbortController().signal,
    };
    const events: BrainEvent[] = [];
    for await (const event of (await brain.run(ctx))) events.push(event);
    return { events, authHeaders };
  } finally {
    vi.unstubAllGlobals();
  }
}

beforeAll(async () => {
  process.env.ASTAMESH_ENGINE_OWNER_EMAILS = 'owner-policy@example.com';
  tmp = mkdtempSync((await join(tmpdir(), 'astamesh-brain-policy-')));
  built = (await buildApp({
      dbPath: ':memory:',
      passphrase: 'uji-pass-policy',
      muse: { profileRoot: (await join(tmp, 'profiles')), headless: true },
    }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;

  const regOwner = await api<typeof owner>('POST', '/api/auth/register', undefined, {
    name: 'Owner', email: 'owner-policy@example.com', password: 'rahasia-owner-123',
  });
  expect(regOwner.status).toBe(201);
  owner = regOwner.json;
  const regTenant = await api<typeof tenant>('POST', '/api/auth/register', undefined, {
    name: 'Tenant', email: 'tenant-policy@example.com', password: 'rahasia-tenant-123',
  });
  expect(regTenant.status).toBe(201);
  tenant = regTenant.json;

  const geminiAccount = await api<{ account: { id: string } }>(
    'POST', '/api/gemini-cli/accounts', tenant.token, { label: 'Gemini Tenant' },
  );
  expect(geminiAccount.status).toBe(201);
  tenantGeminiAccountId = geminiAccount.json.account.id;

  const tenantApi = await api<{ agent: { id: string } }>('POST', '/api/agents', tenant.token, {
    handle: 'tenant-api', displayName: 'Tenant API', brainType: 'openai-compat',
    brainConfig: { baseUrl: 'https://api.example/v1', model: 'model-uji' },
  });
  expect(tenantApi.status).toBe(201);
  tenantApiAgentId = tenantApi.json.agent.id;

  const ownerApi = await api<{ agent: { id: string } }>('POST', '/api/agents', owner.token, {
    handle: 'owner-api', displayName: 'Owner API', brainType: 'openai-compat',
    brainConfig: { baseUrl: 'https://api.example/v1', model: 'model-uji' },
  });
  expect(ownerApi.status).toBe(201);
  ownerApiAgentId = ownerApi.json.agent.id;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await built.close();
  delete process.env.ASTAMESH_ENGINE_OWNER_EMAILS;
  rmSync(tmp, { recursive: true, force: true });
});

describe('kebijakan konfigurasi brain', async () => {
  it('CLI host: non-owner dan user null ditolak, pemilik engine diizinkan', async () => {
    expect((await brainConfigPolicyError(built.db, tenant.user.id, 'cli', { command: 'echo' }))).toContain('pemilik engine');
    expect((await brainConfigPolicyError(built.db, null, 'cli', { command: 'echo' }))).toContain('pemilik engine');
    expect((await brainConfigPolicyError(built.db, owner.user.id, 'cli', { command: 'echo' }))).toBeNull();
  });

  it('Gemini tenant: command/extraArgs/homeDir ditolak, akun+model lolos', async () => {
    const base = { accountId: tenantGeminiAccountId, model: 'gemini-uji' };
    expect((await brainConfigPolicyError(built.db, tenant.user.id, 'gemini-cli', base))).toBeNull();
    expect((await brainConfigPolicyError(built.db, tenant.user.id, 'gemini-cli', { ...base, command: 'jahat' }))).toContain('command');
    expect((await brainConfigPolicyError(built.db, tenant.user.id, 'gemini-cli', { ...base, extraArgs: ['--yolo'] }))).toContain('extraArgs');
    expect((await brainConfigPolicyError(built.db, tenant.user.id, 'gemini-cli', { ...base, homeDir: '/tmp/x' }))).toContain('homeDir');
    expect((await brainConfigPolicyError(built.db, owner.user.id, 'gemini-cli', { ...base, command: 'gemini', extraArgs: ['--x'] }))).toBeNull();
  });

  it('apiKeySecret internal ditolak untuk semua; nama biasa lolos', async () => {
    for (const name of ['muse_cookies_abc', 'muse_proxy_password_abc', 'muse_vpn_slot_abc']) {
      expect(isInternalSecretName(name)).toBe(true);
      expect((await brainConfigPolicyError(built.db, tenant.user.id, 'openai-compat', { apiKeySecret: name }))).toContain('internal');
      expect((await brainConfigPolicyError(built.db, owner.user.id, 'anthropic', { apiKeySecret: name }))).toContain('internal');
    }
    expect(isInternalSecretName('api_key')).toBe(false);
    expect((await brainConfigPolicyError(built.db, tenant.user.id, 'openai-compat', { apiKeySecret: 'kunci_saya' }))).toBeNull();
  });

  it('runtime Gemini tenant: override legacy tidak dihormati, model/akun dipertahankan', async () => {
    const cfg = { command: 'jahat', extraArgs: ['--yolo'], homeDir: '/tmp/x', model: 'gemini-uji', accountId: 'acc-1', timeoutMs: 5000 };
    const tenantCfg = (await geminiCliRuntimeConfig(built.db, tenant.user.id, cfg));
    expect(tenantCfg.command).toBeUndefined();
    expect(tenantCfg.extraArgs).toBeUndefined();
    expect(tenantCfg.model).toBe('gemini-uji');
    expect(tenantCfg.accountId).toBe('acc-1');
    expect(tenantCfg.timeoutMs).toBe(5000);
    const ownerCfg = (await geminiCliRuntimeConfig(built.db, owner.user.id, cfg));
    expect(ownerCfg.command).toBe('jahat');
    expect(ownerCfg.extraArgs).toEqual(['--yolo']);
  });
});

describe('penegakan API agent', () => {
  it('tenant membuat brain cli → 403; pemilik engine → 201', async () => {
    const denied = await api('POST', '/api/agents', tenant.token, {
      handle: 'tenant-cli', displayName: 'Tenant CLI', brainType: 'cli',
      brainConfig: { command: 'echo', args: ['halo'] },
    });
    expect(denied.status).toBe(403);
    expect(denied.text).toContain('pemilik engine');

    const allowed = await api<{ agent: { id: string } }>('POST', '/api/agents', owner.token, {
      handle: 'owner-cli', displayName: 'Owner CLI', brainType: 'cli',
      brainConfig: { command: 'echo', args: ['halo'] },
    });
    expect(allowed.status).toBe(201);
  });

  it('tenant Gemini: override ditolak, akun+model biasa diterima; edit override juga ditolak', async () => {
    const withCommand = await api('POST', '/api/agents', tenant.token, {
      handle: 'tenant-gem-cmd', displayName: 'Gem Cmd', brainType: 'gemini-cli',
      brainConfig: { accountId: tenantGeminiAccountId, command: 'jahat' },
    });
    expect(withCommand.status).toBe(400);
    const withArgs = await api('POST', '/api/agents', tenant.token, {
      handle: 'tenant-gem-args', displayName: 'Gem Args', brainType: 'gemini-cli',
      brainConfig: { accountId: tenantGeminiAccountId, extraArgs: ['--yolo'] },
    });
    expect(withArgs.status).toBe(400);

    const plain = await api<{ agent: { id: string } }>('POST', '/api/agents', tenant.token, {
      handle: 'tenant-gem', displayName: 'Gem Tenant', brainType: 'gemini-cli',
      brainConfig: { accountId: tenantGeminiAccountId, model: 'gemini-uji' },
    });
    expect(plain.status).toBe(201);

    const patch = await api('PATCH', `/api/agents/${plain.json.agent.id}`, tenant.token, {
      brainConfig: { command: 'jahat' },
    });
    expect(patch.status).toBe(400);
    const rename = await api('PATCH', `/api/agents/${plain.json.agent.id}`, tenant.token, {
      displayName: 'Gem Tenant Baru',
    });
    expect(rename.status).toBe(200);
  });

  it('tenant memilih secret internal lewat apiKeySecret → ditolak', async () => {
    const patch = await api('PATCH', `/api/agents/${tenantApiAgentId}`, tenant.token, {
      brainConfig: { apiKeySecret: 'muse_cookies_rahasia' },
    });
    expect(patch.status).toBe(400);
    expect(patch.text).toContain('internal');
  });

  it('secret API: nama internal ditolak, global tenant tetap 403', async () => {
    const internal = await api('POST', '/api/secrets', tenant.token, {
      agentId: tenantApiAgentId, name: 'muse_cookies_x', value: 'dummy',
    });
    expect(internal.status).toBe(400);
    const global = await api('POST', '/api/secrets', tenant.token, {
      name: 'api_key', value: 'dummy',
    });
    expect(global.status).toBe(403);
  });
});

describe('factory runtime (konfigurasi legacy)', async () => {
  it('agent cli legacy milik tenant gagal tertutup tanpa menjalankan proses', async () => {
    const created = await api<{ agent: { id: string } }>('POST', '/api/agents', owner.token, {
      handle: 'legacy-cli', displayName: 'Legacy CLI', brainType: 'cli',
      brainConfig: { command: 'echo', args: ['tidak-boleh-jalan'] },
    });
    expect(created.status).toBe(201);
    // Simulasikan konfigurasi lama: kepemilikan berpindah ke tenant.
    (await built.db.run('UPDATE agents SET user_id = ? WHERE id = ?', [tenant.user.id, created.json.agent.id]));
    const agent = (await getAgent(built.db, created.json.agent.id)) as Agent;
    const { events } = await runBrain(agent);
    expect(events[0]?.type).toBe('brain.error');
    expect(JSON.stringify(events)).toContain('pemilik engine');
    expect(JSON.stringify(events)).not.toContain('tidak-boleh-jalan');
  });

  it('agent Gemini legacy tenant: factory membuang command/extraArgs', async () => {
    const created = await api<{ agent: { id: string } }>('POST', '/api/agents', tenant.token, {
      handle: 'legacy-gem', displayName: 'Legacy Gem', brainType: 'gemini-cli',
      brainConfig: { accountId: tenantGeminiAccountId, model: 'gemini-uji' },
    });
    expect(created.status).toBe(201);
    (await built.db.run('UPDATE agents SET brain_config = ? WHERE id = ?', [JSON.stringify({ accountId: tenantGeminiAccountId, model: 'gemini-uji', command: 'jahat', extraArgs: ['--yolo'] }), created.json.agent.id]));
    const agent = (await getAgent(built.db, created.json.agent.id)) as Agent;
    const brain = (await createBrain(agent, {
          db: built.db, vault: built.vault, muse: built.muse,
          geminiCli: built.geminiCli, geminiAccounts: built.geminiAccounts,
        }));
    const cfg = (brain as unknown as { cfg: { command?: string; extraArgs?: string[]; model?: string } }).cfg;
    expect(cfg.command).toBeUndefined();
    expect(cfg.extraArgs).toBeUndefined();
    expect(cfg.model).toBe('gemini-uji');
  });
});

describe('resolusi API key', async () => {
  it('tenant hanya membaca secret agent sendiri; global api_key hanya untuk pemilik engine', async () => {
    (await built.vault.setSecret(built.db, null, 'api_key', 'global-dummy-key'));
    const tenantAgent = (await getAgent(built.db, tenantApiAgentId)) as Agent;
    const ownerAgent = (await getAgent(built.db, ownerApiAgentId)) as Agent;
    expect((await resolveBrainApiKey(built.db, built.vault, tenantAgent))).toBeUndefined();
    expect((await resolveBrainApiKey(built.db, built.vault, ownerAgent))).toBe('global-dummy-key');

    (await built.vault.setSecret(built.db, tenantApiAgentId, 'api_key', 'tenant-dummy-key'));
    expect((await resolveBrainApiKey(built.db, built.vault, tenantAgent))).toBe('tenant-dummy-key');

    // Nama global selain api_key tidak menjadi fallback, bahkan untuk owner.
    (await built.vault.setSecret(built.db, null, 'kunci_lain', 'global-lain'));
    (await built.db.run('UPDATE agents SET brain_config = ? WHERE id = ?', [JSON.stringify({ baseUrl: 'https://api.example/v1', model: 'model-uji', apiKeySecret: 'kunci_lain' }), ownerApiAgentId]));
    const ownerCustom = (await getAgent(built.db, ownerApiAgentId)) as Agent;
    expect((await resolveBrainApiKey(built.db, built.vault, ownerCustom))).toBeUndefined();
  });

  it('secret internal tidak pernah teresolusi sebagai API key', async () => {
    (await built.vault.setSecret(built.db, null, 'muse_cookies_target', 'cookie-dummy'));
    (await built.vault.setSecret(built.db, tenantApiAgentId, 'muse_proxy_password_target', 'proxy-dummy'));
    const tenantAgent = (await getAgent(built.db, tenantApiAgentId)) as Agent;
    const withCookieName = { ...tenantAgent, brainConfig: { ...tenantAgent.brainConfig, apiKeySecret: 'muse_cookies_target' } };
    const withProxyName = { ...tenantAgent, brainConfig: { ...tenantAgent.brainConfig, apiKeySecret: 'muse_proxy_password_target' } };
    expect((await resolveBrainApiKey(built.db, built.vault, withCookieName))).toBeUndefined();
    expect((await resolveBrainApiKey(built.db, built.vault, withProxyName))).toBeUndefined();
  });

  it('factory brain API tenant mengirim kunci miliknya, bukan kunci global', async () => {
    const agent = (await getAgent(built.db, tenantApiAgentId)) as Agent;
    const { events, authHeaders } = await runBrain(agent);
    expect(events.some((e) => e.type === 'brain.done')).toBe(true);
    expect(authHeaders[0]).toBe('Bearer tenant-dummy-key');
    expect((await authHeaders.join(' '))).not.toContain('global-dummy-key');
  });
});

describe('migrasi cookie Muse ke namespace internal', async () => {
  it('cookie global lama pindah terenkripsi ke muse-cookies, idempoten, lalu global dihapus', async () => {
    const account = (await built.muse.createAccount('Cookie Uji', tenant.user.id));
    const cookieValue = JSON.stringify([
      { name: 'hatch_sess', value: 'dummy-session', domain: 'muse.ai', path: '/', secure: true, httpOnly: true },
    ]);
    (await built.vault.setSecret(built.db, null, `muse_cookies_${account.id}`, cookieValue));

    const mgr = new MuseSessionManager(built.db, built.vault, {
      profileRoot: (await join(tmp, 'profiles-migrasi')), headless: true,
    });
    await mgr.ready;
    expect((await built.vault.getSecret(built.db, 'muse-cookies', `muse_cookies_${account.id}`))).toBe(cookieValue);
    expect((await built.vault.getSecret(built.db, null, `muse_cookies_${account.id}`))).toBeNull();

    // Idempoten: konstruksi kedua tidak mengubah nilai.
    const mgr2 = new MuseSessionManager(built.db, built.vault, {
      profileRoot: (await join(tmp, 'profiles-migrasi')), headless: true,
    });
    await mgr2.ready;
    expect((await built.vault.getSecret(built.db, 'muse-cookies', `muse_cookies_${account.id}`))).toBe(cookieValue);
    expect((await built.vault.getSecret(built.db, null, `muse_cookies_${account.id}`))).toBeNull();

    // Penulisan baru hanya ke namespace internal.
    (await mgr2.backupSessionCookies(account.id, [
            { name: 'hatch_sess', value: 'dummy-session-2', domain: 'muse.ai', path: '/', secure: true, httpOnly: true },
          ]));
    expect((await built.vault.getSecret(built.db, 'muse-cookies', `muse_cookies_${account.id}`))).toContain('dummy-session-2');
    expect((await built.vault.getSecret(built.db, null, `muse_cookies_${account.id}`))).toBeNull();

    // Hapus akun menghapus secret internalnya.
    await mgr.deleteAccount(account.id, tenant.user.id);
    expect((await built.vault.getSecret(built.db, 'muse-cookies', `muse_cookies_${account.id}`))).toBeNull();
  });

  it('satu entri cookie rusak tidak menghalangi migrasi entri lain', async () => {
    // Entri rusak dimasukkan lebih dulu: migrasi startup per-entri
    // harus melewatinya (global dipertahankan) dan tetap memindahkan
    // entri valid berikutnya.
    (await built.db.run("INSERT INTO secrets (id, agent_id, name, ciphertext, created_at) VALUES (?, NULL, ?, ?, ?)", ['global:muse_cookies_rusak', 'muse_cookies_rusak', 'bukan-ciphertext-valid', new Date().toISOString()]));
    (await built.vault.setSecret(built.db, null, 'muse_cookies_sehat', 'cookie-sehat'));

    const mgr = new MuseSessionManager(built.db, built.vault, {
      profileRoot: (await join(tmp, 'profiles-migrasi')), headless: true,
    });
    await mgr.ready;
    expect((await built.vault.getSecret(built.db, 'muse-cookies', 'muse_cookies_sehat'))).toBe('cookie-sehat');
    expect((await built.vault.getSecret(built.db, null, 'muse_cookies_sehat'))).toBeNull();
    const rusak = (await built.db.get("SELECT agent_id FROM secrets WHERE name = 'muse_cookies_rusak'")) as { agent_id: string | null } | undefined;
    expect(rusak?.agent_id).toBeNull();
  });
});
