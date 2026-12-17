// Penghitung token otak API: usage asli dari provider tercatat persis
// (OpenAI-compat gaya DeepSeek, Anthropic, Gemini); tanpa usage dari
// provider, estimasi chars/4 tercatat terpisah dan berlabel estimasi.
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';
import { messageText, type Message } from '@astamesh/core';

let built: BuiltApp;
let base: string;
let ownerToken: string;
let fixture: Server;
let fixtureBase: string;
const agentIds: Record<string, string> = {};
// Satu ruang per agent agar rantai relay tidak menjalankan agent lain.
const roomIds: Record<string, string> = {};

function sse(res: import('node:http').ServerResponse, chunks: unknown[]): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.end('data: [DONE]\n\n');
}

async function api<T = Record<string, unknown>>(
  method: string, path: string, token?: string, body?: unknown,
): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as T };
}

async function waitReply(roomId: string, senderId: string, includes: string, timeoutMs = 20000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { json } = await api<{ messages: Message[] }>('GET', `/api/rooms/${roomId}/messages?limit=100`, ownerToken);
    if (json.messages.some((m) => m.senderId === senderId && messageText(m).includes(includes))) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

interface UsageRow {
  agentId: string;
  tokensIn: number;
  tokensOut: number;
  estTokensIn: number;
  estTokensOut: number;
  estimated: boolean;
  runs: number;
}

async function usageRow(agentId: string): Promise<UsageRow | undefined> {
  const { json } = await api<{ usage: UsageRow[] }>('GET', '/api/usage/summary', ownerToken);
  return json.usage.find((u) => u.agentId === agentId);
}

beforeAll(async () => {
  fixture = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const url = req.url ?? '';
      if (url.endsWith('/chat/completions')) {
        const model = (JSON.parse(body) as { model?: string }).model ?? '';
        const text = 'Jawaban fixture openai.';
        if (model === 'fixture-usage') {
          // Gaya DeepSeek: usage di chunk terakhir, choices kosong,
          // termasuk prompt_cache_hit_tokens.
          sse(res, [
            { choices: [{ delta: { content: text }, finish_reason: null }] },
            { choices: [{ delta: {}, finish_reason: 'stop' }] },
            {
              choices: [],
              usage: {
                prompt_tokens: 111,
                completion_tokens: 22,
                total_tokens: 133,
                prompt_cache_hit_tokens: 50,
                prompt_cache_miss_tokens: 61,
              },
            },
          ]);
        } else {
          sse(res, [
            { choices: [{ delta: { content: text }, finish_reason: null }] },
            { choices: [{ delta: {}, finish_reason: 'stop' }] },
          ]);
        }
        return;
      }
      if (url.endsWith('/v1/messages')) {
        sse(res, [
          { type: 'message_start', message: { usage: { input_tokens: 200, output_tokens: 1 } } },
          { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Jawaban fixture anthropic.' } },
          { type: 'content_block_stop', index: 0 },
          // output_tokens kumulatif: 12 lalu 30 — total benar 30, bukan 42.
          { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 12 } },
          { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 30 } },
          { type: 'message_stop' },
        ]);
        return;
      }
      if (url.includes(':streamGenerateContent')) {
        sse(res, [
          { candidates: [{ content: { parts: [{ text: 'Jawaban fixture gemini.' }] } }] },
          {
            candidates: [{ content: { parts: [] } }],
            usageMetadata: { promptTokenCount: 77, candidatesTokenCount: 9, totalTokenCount: 86 },
          },
        ]);
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => fixture.listen(0, '127.0.0.1', r));
  fixtureBase = `http://127.0.0.1:${(fixture.address() as { port: number }).port}`;

  built = (await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass' }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  ownerToken = (await api<{ token: string }>('POST', '/api/auth/login', undefined, { passphrase: 'uji-pass' })).json.token;

  const mk = async (handle: string, brainType: string, brainConfig: Record<string, unknown>) => {
    const r = await api<{ agent: { id: string } }>('POST', '/api/agents', ownerToken, {
      handle, displayName: handle, brainType, permissionLevel: 3, brainConfig,
    });
    expect(r.status).toBe(201);
    agentIds[handle] = r.json.agent.id;
  };
  await mk('terukur', 'openai-compat', { baseUrl: fixtureBase, model: 'fixture-usage' });
  await mk('tanpausage', 'openai-compat', { baseUrl: fixtureBase, model: 'fixture-nousage' });
  await mk('antro', 'anthropic', { baseUrl: fixtureBase, model: 'fixture-anthropic' });
  await mk('gemini', 'gemini', { baseUrl: fixtureBase, model: 'fixture-gemini' });

  for (const [handle, id] of Object.entries(agentIds)) {
    const room = await api<{ room: { id: string } }>('POST', '/api/rooms', ownerToken, {
      name: `Ruang Token ${handle}`, memberIds: [id],
    });
    expect(room.status).toBe(201);
    roomIds[handle] = room.json.room.id;
  }
});

afterAll(async () => {
  await built.close();
  await new Promise<void>(async (r) => (await fixture.close(() => r())));
});

describe('penghitung token otak API', async () => {
  it('OpenAI-compat dengan usage chunk (gaya DeepSeek) tercatat persis', async () => {
    await api('POST', `/api/rooms/${roomIds.terukur}/messages`, ownerToken, { text: '@terukur halo' });
    expect(await waitReply(roomIds.terukur, agentIds.terukur, 'Jawaban fixture openai.')).toBe(true);
    await built.hub.whenIdle(roomIds.terukur);
    const row = await usageRow(agentIds.terukur);
    expect(row).toBeTruthy();
    expect(row!.tokensIn).toBe(111);
    expect(row!.tokensOut).toBe(22);
    expect(row!.estTokensIn).toBe(0);
    expect(row!.estTokensOut).toBe(0);
    expect(row!.estimated).toBe(false);
    expect(row!.runs).toBe(1);
  });

  it('tanpa usage dari provider: estimasi chars/4 terpisah dan berlabel', async () => {
    await api('POST', `/api/rooms/${roomIds.tanpausage}/messages`, ownerToken, { text: '@tanpausage halo' });
    expect(await waitReply(roomIds.tanpausage, agentIds.tanpausage, 'Jawaban fixture openai.')).toBe(true);
    await built.hub.whenIdle(roomIds.tanpausage);
    const row = await usageRow(agentIds.tanpausage);
    expect(row).toBeTruthy();
    expect(row!.tokensIn).toBe(0);
    expect(row!.tokensOut).toBe(0);
    expect(row!.estTokensIn).toBeGreaterThan(0);
    // "Jawaban fixture openai." = 23 karakter → ceil(23/4) = 6.
    expect(row!.estTokensOut).toBe(6);
    expect(row!.estimated).toBe(true);
  });

  it('Anthropic: input dari message_start, output kumulatif tidak dobel', async () => {
    await api('POST', `/api/rooms/${roomIds.antro}/messages`, ownerToken, { text: '@antro halo' });
    expect(await waitReply(roomIds.antro, agentIds.antro, 'Jawaban fixture anthropic.')).toBe(true);
    await built.hub.whenIdle(roomIds.antro);
    const row = await usageRow(agentIds.antro);
    expect(row).toBeTruthy();
    expect(row!.tokensIn).toBe(200);
    expect(row!.tokensOut).toBe(30);
    expect(row!.estimated).toBe(false);
  });

  it('Gemini: usageMetadata tercatat persis', async () => {
    await api('POST', `/api/rooms/${roomIds.gemini}/messages`, ownerToken, { text: '@gemini halo' });
    expect(await waitReply(roomIds.gemini, agentIds.gemini, 'Jawaban fixture gemini.')).toBe(true);
    await built.hub.whenIdle(roomIds.gemini);
    const row = await usageRow(agentIds.gemini);
    expect(row).toBeTruthy();
    expect(row!.tokensIn).toBe(77);
    expect(row!.tokensOut).toBe(9);
    expect(row!.estimated).toBe(false);
  });

  it('run kedua terakumulasi pada hari yang sama', async () => {
    await api('POST', `/api/rooms/${roomIds.terukur}/messages`, ownerToken, { text: '@terukur halo lagi' });
    await built.hub.whenIdle(roomIds.terukur);
    const row = await usageRow(agentIds.terukur);
    expect(row!.tokensIn).toBe(222);
    expect(row!.tokensOut).toBe(44);
    expect(row!.runs).toBe(2);
  });
});
