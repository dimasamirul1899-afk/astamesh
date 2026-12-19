// Agent gratis ASTAC (Model A): tautan Telegram, provision ASTA Free,
// gerbang saldo fail-closed, debit via outbox, dan peringatan saldo
// DeepSeek. Bot dan DeepSeek diganti stub HTTP lokal; tidak ada layanan
// asli yang disentuh.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp, type BuiltApp } from '../src/app.js';
import { truncateContext } from '../src/brains/astac-free.js';
import { ensureAstacFreeToolCapabilities, hashLinkCode } from '../src/astac-link.js';
import { getAgent, updateAgent } from '../src/store.js';
import type { BrainContext, Message } from '@astamesh/core';

const SECRET = 'rahasia-uji-tautan';

// ---------- stub bot ----------
interface BotState {
  balance: number;
  todayTokens: number;
  linked: boolean;
  status: string;
  balanceStatus: number;
  debitFailures: number;
  debitCalls: { requestId: string; totalTokens: number }[];
  debited: Map<string, number>;
  unlinkCalls: string[];
  notifyCalls: string[];
}

async function startBotStub(state: BotState): Promise<{ server: Server; base: string }> {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.headers['x-asta-secret'] !== SECRET) return (await send(401, { error: 'unauthorized' }));
    if (url.pathname === '/internal/astac/balance') {
      if (state.balanceStatus !== 200) return (await send(state.balanceStatus, { error: 'bot sibuk' }));
      return (await send(200, {
              linked: state.linked,
              status: state.status,
              balance: state.balance,
              today_tokens: state.todayTokens,
              cap: 200000,
              min_charge_astac: 1500,
              tokens_per_astac: 4,
            }));
    }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      const json = body ? (JSON.parse(body) as Record<string, unknown>) : {};
      if (url.pathname === '/internal/astac/debit') {
        const requestId = String(json.request_id);
        const totalTokens = Number(json.total_tokens);
        state.debitCalls.push({ requestId, totalTokens });
        if (state.debitFailures > 0) {
          state.debitFailures--;
          return (await send(500, { error: 'sementara gagal' }));
        }
        if (!state.debited.has(requestId)) {
          const debited = Math.max(1500, Math.ceil(totalTokens / 4));
          state.debited.set(requestId, debited);
          state.balance -= debited;
          state.todayTokens += totalTokens;
        }
        return (await send(200, {
                  ok: true,
                  debited_astac: (await state.debited.get(requestId)),
                  balance_after: state.balance,
                  today_tokens: state.todayTokens,
                  capped: false,
                  shortfall_astac: 0,
                }));
      }
      if (url.pathname === '/internal/link/unlink') {
        state.unlinkCalls.push(String(json.tg));
        return (await send(200, { ok: true }));
      }
      if (url.pathname === '/internal/notify-admin') {
        state.notifyCalls.push(String(json.text));
        return (await send(200, { ok: true }));
      }
      return (await send(404, { error: 'not_found' }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, base: `http://127.0.0.1:${(server.address() as { port: number }).port}` });
    });
  });
}

// ---------- stub DeepSeek ----------
interface DsState {
  calls: { body: Record<string, unknown> }[];
  balanceUsd: number;
  toolMode: boolean;
  /** Gateway mengembalikan finish_reason 'stop' bersama tool_calls. */
  stopWithTools: boolean;
}

function startDeepSeekStub(state: DsState): Promise<{ server: Server; base: string }> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/user/balance') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({
        is_available: true,
        balance_infos: [{ currency: 'USD', total_balance: state.balanceUsd.toFixed(2), granted_balance: '0.00', topped_up_balance: state.balanceUsd.toFixed(2) }],
      }));
    }
    if (url.pathname === '/chat/completions') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const parsed = JSON.parse(body) as { messages?: { role?: string; content?: unknown }[] };
        state.calls.push({ body: parsed as Record<string, unknown> });
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const toolMessage = parsed.messages?.find((m) => m.role === 'tool');
        if (state.toolMode && !toolMessage) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_astac_file', type: 'function', function: { name: 'file_list', arguments: '{}' } }] }, finish_reason: null }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: state.stopWithTools ? 'stop' : 'tool_calls' }], usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 } })}\n\n`);
        } else if (state.toolMode && toolMessage) {
          const content = typeof toolMessage.content === 'string' ? toolMessage.content : '';
          const text = content.includes('"files":[]') ? 'Lampiran workspace: 0 berkas.' : 'Lampiran workspace terbaca.';
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: null }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 } })}\n\n`);
        } else {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Halo dari DeepSeek stub.' }, finish_reason: null }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 } })}\n\n`);
        }
        res.write('data: [DONE]\n\n');
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, base: `http://127.0.0.1:${(server.address() as { port: number }).port}` });
    });
  });
}

// ---------- unit: truncateContext ----------

describe('truncateContext', () => {
  const msg = (id: string, text: string): Message => ({
    id, roomId: 'r', seq: 0, senderId: 'user', kind: 'chat',
    parts: [{ type: 'text', text }], replyTo: null, taskId: null, hop: 0,
    stretchId: null, audience: null, causationId: null, meta: {}, createdAt: '',
  });
  const ctx = (history: Message[]): BrainContext => ({
    agent: {} as BrainContext['agent'],
    room: {} as BrainContext['room'],
    members: [],
    trigger: history[history.length - 1],
    history,
    memory: [],
    tools: [{ name: 'memory.search' } as BrainContext['tools'][number]],
    callTool: async () => ({ ok: true }),
    signal: new AbortController().signal,
  });

  it('membuang pesan tertua, mempertahankan pemicu dan tools', () => {
    const history = Array.from({ length: 20 }, (_, i) => msg(`m${i}`, 'x'.repeat(4000)));
    const out = truncateContext(ctx(history), 16000);
    expect(out.tools).toEqual([{ name: 'memory.search' }]);
    expect(out.history[out.history.length - 1].id).toBe('m19');
    expect(out.history.length).toBeLessThan(20);
    const est = out.history.reduce((s, m) => s + Math.ceil(4000 / 4), 0);
    expect(est).toBeLessThanOrEqual(16000);
  });

  it('konteks kecil tidak berubah dan tools dipertahankan', () => {
    const out = truncateContext(ctx([msg('m0', 'halo')]), 16000);
    expect(out.history).toHaveLength(1);
    expect(out.tools).toEqual([{ name: 'memory.search' }]);
  });
});

// ---------- integrasi ----------

let built: BuiltApp;
let base: string;
let tmp: string;
let botServer: Server;
let dsServer: Server;
const bot: BotState = {
  balance: 250000, todayTokens: 0, linked: true, status: 'active',
  balanceStatus: 200, debitFailures: 0, debitCalls: [], debited: new Map(),
  unlinkCalls: [], notifyCalls: [],
};
const ds: DsState = { calls: [], balanceUsd: 25, toolMode: false, stopWithTools: false };

let ani: { token: string; user: { id: string } };
let budi: { token: string; user: { id: string } };
let freeAgentId: string;
let privateRoomId: string;
let dsBase: string;

async function api<T = Record<string, unknown>>(
  method: string, path: string, token?: string, body?: unknown,
): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = {} as T;
  try { json = JSON.parse(text) as T; } catch { /* kosong */ }
  return { status: res.status, json };
}

async function internal<T = Record<string, unknown>>(
  path: string, body: unknown, secret: string | null = SECRET,
): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(secret ? { 'x-asta-secret': secret } : {}) },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json = {} as T;
  try { json = JSON.parse(text) as T; } catch { /* kosong */ }
  return { status: res.status, json };
}

async function sendAndWaitReply(text: string): Promise<string> {
  const sent = await api<{ message: { id: string } }>('POST', `/api/rooms/${privateRoomId}/messages`, ani.token, { text });
  expect(sent.status).toBe(201);
  const triggerId = sent.json.message.id;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const list = await api<{ messages: { senderId: string; replyTo: string | null; parts: { type: string; text?: string }[] }[] }>(
      'GET', `/api/rooms/${privateRoomId}/messages?limit=50`, ani.token,
    );
    const reply = list.json.messages.find((m) => m.senderId === freeAgentId && m.replyTo === triggerId);
    if (reply) return (await reply.parts.map((p) => p.text ?? '').join(''));
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('balasan agent tidak tiba');
}

beforeAll(async () => {
  const botStub = await startBotStub(bot);
  botServer = botStub.server;
  const dsStub = await startDeepSeekStub(ds);
  dsServer = dsStub.server;
  dsBase = dsStub.base;
  tmp = mkdtempSync((await join(tmpdir(), 'astamesh-astac-')));
  const secretFile = (await join(tmp, 'link-secret'));
  writeFileSync(secretFile, SECRET, { mode: 0o600 });
  built = (await buildApp({
      dbPath: (await join(tmp, 'test.db')),
      passphrase: 'uji-pass',
      astac: {
        botBaseUrl: botStub.base,
        secretFile,
        operatorKey: 'kunci-operator-uji',
        deepseekBaseUrl: dsStub.base,
        intervals: false,
      },
    }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;

  const regA = await api<{ token: string; user: { id: string } }>('POST', '/api/auth/register', undefined, {
    name: 'Ani', email: 'ani-astac@example.com', password: 'rahasia-ani-123',
  });
  expect(regA.status).toBe(201);
  ani = regA.json;
  const regB = await api<{ token: string; user: { id: string } }>('POST', '/api/auth/register', undefined, {
    name: 'Budi', email: 'budi-astac@example.com', password: 'rahasia-budi-123',
  });
  expect(regB.status).toBe(201);
  budi = regB.json;
}, 120_000);

afterAll(async () => {
  await built.close();
  (await botServer.close());
  (await dsServer.close());
  rmSync(tmp, { recursive: true, force: true });
});

describe('tautan Telegram', async () => {
  let code: string;

  it('issue menerbitkan kode + deep link; status awal not_linked', async () => {
    const status = await api<{ status: string }>('GET', '/api/link/telegram/status', ani.token);
    expect(status.json.status).toBe('not_linked');
    const issued = await api<{ linked: boolean; code: string; deep_link: string; expires_at: string }>(
      'POST', '/api/link/telegram/issue', ani.token, {},
    );
    expect(issued.status).toBe(200);
    expect(issued.json.linked).toBe(false);
    expect(issued.json.code).toMatch(/^[A-Z0-9]{8}$/);
    expect(issued.json.deep_link).toBe(`https://t.me/astastore_orderbot?start=mesh_${issued.json.code}`);
    code = issued.json.code;
  });

  it('verify tanpa rahasia yang benar ditolak 401', async () => {
    const res = await internal('/api/internal/link/verify', { code, telegram_id: '111' }, 'salah');
    expect(res.status).toBe(401);
    const res2 = await internal('/api/internal/link/verify', { code, telegram_id: '111' }, null);
    expect(res2.status).toBe(401);
  });

  it('verify kode salah → invalid_code; kode benar → pending + sekali pakai', async () => {
    const bad = await internal<{ error: string }>('/api/internal/link/verify', { code: 'XXXXXXXX', telegram_id: '111' });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toBe('invalid_code');
    const ok = await internal<{ mesh_user_id: string; mesh_name: string }>(
      '/api/internal/link/verify', { code, telegram_id: '111', telegram_username: 'ani_tg' },
    );
    expect(ok.status).toBe(200);
    expect(ok.json.mesh_user_id).toBe(ani.user.id);
    expect(ok.json.mesh_name).toBe('Ani');
    const again = await internal<{ error: string }>('/api/internal/link/verify', { code, telegram_id: '222' });
    expect(again.json.error).toBe('invalid_code');
    const status = await api<{ status: string; telegram_username: string }>('GET', '/api/link/telegram/status', ani.token);
    expect(status.json.status).toBe('pending');
    expect(status.json.telegram_username).toBe('ani_tg');
  });

  it('telegram yang sudah dipakai pengguna lain → telegram_taken', async () => {
    const issued = await api<{ code: string }>('POST', '/api/link/telegram/issue', budi.token, {});
    const res = await internal<{ error: string }>('/api/internal/link/verify', { code: issued.json.code, telegram_id: '111' });
    expect(res.status).toBe(400);
    expect(res.json.error).toBe('telegram_taken');
  });

  it('kode kedaluwarsa → expired; pengguna tertaut → already_linked', async () => {
    const issued = await api<{ code: string }>('POST', '/api/link/telegram/issue', budi.token, {});
    (await built.db.run('UPDATE astac_link_codes SET expires_at = ? WHERE code_hash = ?', [new Date(Date.now() - 1000).toISOString(), hashLinkCode(issued.json.code)]));
    const expired = await internal<{ error: string }>('/api/internal/link/verify', { code: issued.json.code, telegram_id: '333' });
    expect(expired.json.error).toBe('expired');

    // Kode baru untuk Ani (sudah tertaut) disisipkan manual → already_linked.
    (await built.db.run('INSERT INTO astac_link_codes (id, user_id, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)', ['kode-manual-1', ani.user.id, hashLinkCode('MANUAL01'), new Date(Date.now() + 600_000).toISOString(), new Date().toISOString()]));
    const dup = await internal<{ error: string }>('/api/internal/link/verify', { code: 'MANUAL01', telegram_id: '444' });
    expect(dup.json.error).toBe('already_linked');
  });
});

describe('provision ASTA Free', async () => {
  it('provision menyiarkan agent.created + room.created ke klien workspace', async () => {
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws?token=' + ani.token);
    const events: Record<string, unknown>[] = [];
    ws.on('message', (raw) => events.push(JSON.parse(String(raw))));
    try {
      await new Promise<void>((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
      });
      await (await expect.poll(() => events.some((e) => e.type === 'presence'))).toBe(true);
      events.length = 0;

      const res = await internal<{ agent_id: string }>(
        '/api/internal/free-agent/provision', { mesh_user_id: ani.user.id, telegram_id: '111' },
      );
      expect(res.status).toBe(200);
      await (await expect.poll(() => events.some((e) => e.type === 'agent.created' && e.agentId === res.json.agent_id))).toBe(true);
      await (await expect.poll(() => events.some((e) => e.type === 'room.created'))).toBe(true);
    } finally {
      ws.terminate();
    }
  });

  it('provision membuat agent + ruang pribadi, idempoten, status aktif', async () => {
    const res = await internal<{ agent_id: string; agent_name: string }>(
      '/api/internal/free-agent/provision', { mesh_user_id: ani.user.id, telegram_id: '111' },
    );
    expect(res.status).toBe(200);
    expect(res.json.agent_name).toBe('ASTA Free');
    freeAgentId = res.json.agent_id;

    const again = await internal<{ agent_id: string }>(
      '/api/internal/free-agent/provision', { mesh_user_id: ani.user.id, telegram_id: '111' },
    );
    expect(again.json.agent_id).toBe(freeAgentId);

    const status = await api<{ status: string; agent_id: string }>('GET', '/api/link/telegram/status', ani.token);
    expect(status.json.status).toBe('active');
    expect(status.json.agent_id).toBe(freeAgentId);

    const rooms = await api<{ rooms: { id: string; name: string }[] }>('GET', '/api/rooms', ani.token);
    const priv = rooms.json.rooms.find((r) => r.name.startsWith('Ruang @asta-free'));
    expect(priv).toBeTruthy();
    privateRoomId = priv!.id;

    const agents = await api<{ agents: { id: string; source: string | null; permissionLevel: number; card: { description?: string; capabilities: Record<string, boolean> }; astac?: { balance: number | null } }[] }>('GET', '/api/agents', ani.token);
    const free = agents.json.agents.find((a) => a.id === freeAgentId);
    expect(free?.source).toBe('astac-free');
    expect(free?.astac).toBeTruthy();
    expect(free?.permissionLevel).toBe(3);
    expect(free?.card.description).toContain('tools web, file, dan kode sandbox');
    expect(free?.card.capabilities).toMatchObject({ tools: true, web: true, files: true, code: true });
  });

  it('backfill kapabilitas ASTA Free lama idempoten', async () => {
    const current = await getAgent(built.db, freeAgentId);
    expect(current).toBeTruthy();
    await updateAgent(built.db, freeAgentId, {
      permissionLevel: 1,
      card: {
        ...current!.card,
        description: 'Agent gratis berbahan ASTAC — DeepSeek Flash, chat polos tanpa tools. Pemakaian token didebit dari saldo ASTAC.',
        capabilities: { streaming: true, tools: false, handoff: true, memory: true },
      },
    });
    const downgraded = await getAgent(built.db, freeAgentId);
    const once = await ensureAstacFreeToolCapabilities(built.db, downgraded!);
    const twice = await ensureAstacFreeToolCapabilities(built.db, once);
    expect(twice.permissionLevel).toBe(3);
    expect(twice.card.description).toContain('tools web, file, dan kode sandbox');
    expect(twice.card.capabilities).toMatchObject({ tools: true, web: true, files: true, code: true });
    expect(twice).toEqual(once);
  });

  it('provision telegram tidak cocok → 409; pengguna tanpa tautan → 409', async () => {
    const mismatch = await internal<{ error: string }>(
      '/api/internal/free-agent/provision', { mesh_user_id: ani.user.id, telegram_id: '999' },
    );
    expect(mismatch.status).toBe(409);
    const unlinked = await internal<{ error: string }>(
      '/api/internal/free-agent/provision', { mesh_user_id: budi.user.id, telegram_id: '555' },
    );
    expect(unlinked.status).toBe(409);
    expect(unlinked.json.error).toBe('not_linked');
  });

  it('tanpa kunci operator provision → 503 operator_key_missing', async () => {
    const tmp2 = mkdtempSync((await join(tmpdir(), 'astamesh-astac-nokey-')));
    const secretFile = (await join(tmp2, 'link-secret'));
    writeFileSync(secretFile, SECRET, { mode: 0o600 });
    const noKey = (await buildApp({
          dbPath: (await join(tmp2, 'test.db')),
          passphrase: 'uji-pass',
          astac: { secretFile, operatorKey: '', intervals: false },
        }));
    await noKey.app.listen({ port: 0, host: '127.0.0.1' });
    const base2 = `http://127.0.0.1:${(noKey.app.server.address() as { port: number }).port}`;
    try {
      const res = await fetch(`${base2}/api/internal/free-agent/provision`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-asta-secret': SECRET },
        body: JSON.stringify({ mesh_user_id: ani.user.id, telegram_id: '111' }),
      });
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: string }).error).toBe('operator_key_missing');
    } finally {
      await noKey.close();
      rmSync(tmp2, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('eksekusi agent gratis', async () => {
  it('sukses: DeepSeek dipanggil terkunci, debit terkirim dengan usage riil', async () => {
    const reply = await sendAndWaitReply('Halo ASTA Free');
    expect(reply).toContain('Halo dari DeepSeek stub');
    expect(ds.calls).toHaveLength(1);
    const body = ds.calls[0].body;
    expect(body.model).toBe('deepseek-flash');
    expect(body.max_tokens).toBe(2000);
    expect(body.thinking).toEqual({ type: 'disabled' });
    const toolNames = (body.tools as { function: { name: string } }[]).map((t) => t.function.name);
    expect(toolNames).toEqual(expect.arrayContaining(['web_search', 'web_fetch', 'file_list', 'file_read', 'code_run']));
    expect(toolNames).not.toContain('media_image');
    expect(body.tool_choice).toBe('auto');
    const systemText = String((body.messages as { role: string; content: unknown }[])[0].content);
    expect(systemText).toContain('Tool tersedia dan AKTIF');
    expect(systemText).toContain('Jangan pernah mengaku tidak punya tools');
    expect(systemText).toContain('WAJIB: untuk pertanyaan berita');
    expect(systemText).toContain('web.search TERLEBIH DAHULU');
    expect(systemText).not.toContain('chat polos tanpa tools');
    expect(bot.debitCalls).toHaveLength(1);
    expect(bot.debitCalls[0].totalTokens).toBe(150);
    expect((await bot.debited.get(bot.debitCalls[0].requestId))).toBe(1500);

    const status = await api<{ meter: { balance: number; today_tokens: number; last_debit_astac: number } }>(
      'GET', '/api/link/telegram/status', ani.token,
    );
    expect(status.json.meter.balance).toBe(250000 - 1500);
    expect(status.json.meter.today_tokens).toBe(150);
    expect(status.json.meter.last_debit_astac).toBe(1500);
  }, 60_000);

  it('tool-calling: hasil tool masuk jawaban dan debit tetap sekali per run', async () => {
    ds.toolMode = true;
    const callsBefore = ds.calls.length;
    const debitsBefore = bot.debitCalls.length;
    try {
      const reply = await sendAndWaitReply('Ada lampiran apa di workspace ini?');
      expect(reply).toContain('Lampiran workspace: 0 berkas');
      expect(ds.calls).toHaveLength(callsBefore + 2);
      expect(bot.debitCalls).toHaveLength(debitsBefore + 1);
      const debit = bot.debitCalls[bot.debitCalls.length - 1];
      expect(debit.totalTokens).toBe(250);
      expect(bot.debited.get(debit.requestId)).toBe(1500);
      const usage = await built.db.get(
        "SELECT count FROM tool_usage_daily WHERE user_id = ? AND tool = 'files'",
        [ani.user.id],
      ) as { count: number } | undefined;
      expect(Number(usage?.count)).toBe(1);
    } finally {
      ds.toolMode = false;
    }
  }, 60_000);

  it('tool-calling tetap jalan walau finish_reason stop (gateway quirk)', async () => {
    ds.toolMode = true;
    ds.stopWithTools = true;
    try {
      const reply = await sendAndWaitReply('Cek lampiran lagi dong');
      expect(reply).toContain('Lampiran workspace: 0 berkas');
    } finally {
      ds.toolMode = false;
      ds.stopWithTools = false;
    }
  }, 60_000);

  it('saldo tidak cukup → pesan panduan, DeepSeek tidak dipanggil', async () => {
    bot.balance = 100;
    const before = ds.calls.length;
    const reply = await sendAndWaitReply('Tolong jawab lagi');
    expect(reply).toContain('tidak cukup');
    expect(reply).toContain('/beliastac');
    expect(reply).toContain('Rp5.000');
    expect(ds.calls).toHaveLength(before);
    bot.balance = 250000;
  }, 60_000);

  it('batas harian tercapai → pesan batas, DeepSeek tidak dipanggil', async () => {
    bot.todayTokens = 200000;
    const before = ds.calls.length;
    const reply = await sendAndWaitReply('Satu lagi');
    expect(reply).toContain('Batas harian');
    expect(ds.calls).toHaveLength(before);
    bot.todayTokens = 150;
  }, 60_000);

  it('bot gagal (500) → pesan layanan tidak tersedia, DeepSeek tidak dipanggil', async () => {
    bot.balanceStatus = 500;
    const before = ds.calls.length;
    const reply = await sendAndWaitReply('Halo?');
    expect(reply).toContain('tidak tersedia');
    expect(ds.calls).toHaveLength(before);
    bot.balanceStatus = 200;
  }, 60_000);

  it('outbox: debit gagal sekali lalu berhasil tanpa debit ganda', async () => {
    bot.debitFailures = 1;
    const callsBefore = bot.debitCalls.length;
    const reply = await sendAndWaitReply('Debit gagal dulu');
    expect(reply).toContain('Halo dari DeepSeek stub');
    const pending = (await built.db.all("SELECT request_id, status FROM astac_debit_outbox WHERE status = 'pending'")) as { request_id: string }[];
    expect(pending).toHaveLength(1);
    const requestId = pending[0].request_id;

    (await built.db.run("UPDATE astac_debit_outbox SET next_retry_at = ? WHERE request_id = ?", [new Date(Date.now() - 1000).toISOString(), requestId]));
    const done = await built.astac.retryOutboxOnce();
    expect(done).toBe(1);
    const row = (await built.db.get('SELECT status FROM astac_debit_outbox WHERE request_id = ?', [requestId])) as { status: string };
    expect(row.status).toBe('done');
    const sameId = bot.debitCalls.slice(callsBefore).filter((c) => c.requestId === requestId);
    expect(sameId).toHaveLength(2); // percobaan awal + retry, request_id sama
    expect((await bot.debited.get(requestId))).toBe(1500); // terdebit tepat sekali
  }, 60_000);

  it('disable memblokir eksekusi; provision mengaktifkan lagi agent yang sama', async () => {
    const dis = await internal<{ ok: boolean }>('/api/internal/free-agent/disable', { mesh_user_id: ani.user.id });
    expect(dis.json.ok).toBe(true);
    const before = ds.calls.length;
    const reply = await sendAndWaitReply('Masih bisa?');
    expect(reply).toContain('dinonaktifkan');
    expect(ds.calls).toHaveLength(before);

    const res = await internal<{ agent_id: string }>(
      '/api/internal/free-agent/provision', { mesh_user_id: ani.user.id, telegram_id: '111' },
    );
    expect(res.json.agent_id).toBe(freeAgentId);
    const reply2 = await sendAndWaitReply('Aktif lagi?');
    expect(reply2).toContain('Halo dari DeepSeek stub');
  }, 90_000);
});

describe('kunci edit + putuskan + peringatan saldo', async () => {
  it('PATCH nama/otak ASTA Free ditolak; persona (card) boleh', async () => {
    const rename = await api<{ error: string }>('PATCH', `/api/agents/${freeAgentId}`, ani.token, { displayName: 'Nama Baru' });
    expect(rename.status).toBe(400);
    const brain = await api<{ error: string }>('PATCH', `/api/agents/${freeAgentId}`, ani.token, {
      brainConfig: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
    });
    expect(brain.status).toBe(400);
    // brainConfig identik (pola simpan persona klien) tetap diterima.
    const sameBrain = await api('PATCH', `/api/agents/${freeAgentId}`, ani.token, {
      brainConfig: { baseUrl: dsBase, model: 'deepseek-flash' },
    });
    expect(sameBrain.status).toBe(200);
    const persona = await api<{ agent: { card: { soul?: string } } }>('PATCH', `/api/agents/${freeAgentId}`, ani.token, {
      card: { soul: 'Ramah dan ringkas.' },
    });
    expect(persona.status).toBe(200);
    expect(persona.json.agent.card.soul).toBe('Ramah dan ringkas.');
    const caps = await api<{ agent: { permissionLevel: number; card: { capabilities: Record<string, boolean> } } }>('PATCH', `/api/agents/${freeAgentId}`, ani.token, {
      card: { capabilities: { streaming: true, tools: false, handoff: true, memory: true, web: false, files: false, code: false } },
    });
    expect(caps.status).toBe(200);
    expect(caps.json.agent.permissionLevel).toBe(3);
    expect(caps.json.agent.card.capabilities).toMatchObject({ tools: true, web: true, files: true, code: true });
  });

  it('peringatan saldo DeepSeek < $2 terkirim sekali per nilai', async () => {
    ds.balanceUsd = 1.5;
    const first = await built.astac.checkDeepSeekBalanceOnce();
    expect(first.alerted).toBe(true);
    expect(bot.notifyCalls).toHaveLength(1);
    expect(bot.notifyCalls[0]).toContain('$1.50');
    const second = await built.astac.checkDeepSeekBalanceOnce();
    expect(second.alerted).toBe(false);
    expect(bot.notifyCalls).toHaveLength(1);
    ds.balanceUsd = 25;
    const healthy = await built.astac.checkDeepSeekBalanceOnce();
    expect(healthy.alerted).toBe(false);
  });

  it('putuskan: bot diberi tahu, status disconnected, eksekusi berhenti', async () => {
    const res = await api<{ ok: boolean; bot_notified: boolean }>('POST', '/api/link/telegram/unlink', ani.token, {});
    expect(res.json.ok).toBe(true);
    expect(res.json.bot_notified).toBe(true);
    expect(bot.unlinkCalls).toContain('111');
    const status = await api<{ status: string }>('GET', '/api/link/telegram/status', ani.token);
    expect(status.json.status).toBe('disconnected');
    const before = ds.calls.length;
    const reply = await sendAndWaitReply('Setelah putus?');
    expect(reply).toContain('belum aktif');
    expect(ds.calls).toHaveLength(before);
  }, 60_000);
});
