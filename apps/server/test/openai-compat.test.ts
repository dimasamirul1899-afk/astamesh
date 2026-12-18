import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Agent, BrainContext, BrainEvent, Message, Room, ToolSpec } from '@astamesh/core';
import {
  chatCompletionsUrl,
  OpenAiCompatBrain,
  pruneToolResultsForContext,
  summarizeProviderError,
} from '../src/brains/openai-compat.js';
import { buildToolNameMap } from '../src/brains/shared.js';

const TOOL_NAME_RE = /^[a-zA-Z0-9_-]+$/;

const agent = {
  id: 'agent-1',
  workspaceId: 'ws-1',
  userId: null,
  handle: 'opo',
  displayName: 'Opo',
  avatarHue: 10,
  kind: 'ai',
  brainType: 'openai-compat',
  brainConfig: {},
  card: { description: '', skills: [], capabilities: [] },
  status: 'online',
  permissionLevel: 3,
  createdAt: '2026-12-15T00:00:00Z',
} as unknown as Agent;

const room = {
  id: 'room-1',
  workspaceId: 'ws-1',
  name: 'Ruang Kerja',
  topic: '',
  mode: 'open',
  groupMode: 'relay',
  createdBy: 'user',
  createdAt: '2026-12-15T00:00:00Z',
} as unknown as Room;

function triggerMsg(): Message {
  return {
    id: 'msg-1',
    roomId: 'room-1',
    seq: 1,
    senderId: 'user',
    kind: 'chat',
    parts: [{ type: 'text', text: 'cari memori soal pln' }],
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

const tools: ToolSpec[] = [
  {
    name: 'memory.search',
    description: 'Cari memori',
    parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
  },
  {
    name: 'room.post',
    description: 'Kirim pesan',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  },
];

function makeCtx(callTool: BrainContext['callTool'], toolSpecs: ToolSpec[] = tools): BrainContext {
  return {
    agent,
    room,
    members: [{ handle: 'opo', displayName: 'Opo', kind: 'ai' }],
    trigger: triggerMsg(),
    history: [triggerMsg()],
    memory: [],
    tools: toolSpecs,
    callTool,
    signal: new AbortController().signal,
  };
}

async function sseResponse(payloads: unknown[]): Promise<Response> {
  const body = (await payloads.map((p) => `data: ${JSON.stringify(p)}\n\n`).join('')) + 'data: [DONE]\n\n';
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/** Provider fixture that validates tool names exactly like DeepSeek does. */
async function deepSeekLikeProvider() {
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const fetchMock = vi.fn(async (url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as Record<string, unknown>;
    requests.push({ url, body });
    const sentTools = (body.tools ?? []) as { function: { name: string } }[];
    for (const t of sentTools) {
      if (!(await TOOL_NAME_RE.test(t.function.name))) {
        return new Response(
          JSON.stringify({
            error: {
              message: `Invalid 'tools[0].function.name': string does not match pattern '^[a-zA-Z0-9_-]+$'.`,
              type: 'invalid_request_error',
            },
          }),
          { status: 400 },
        );
      }
    }
    if (requests.length === 1) {
      // Thinking-mode stream: reasoning first, then a tool call using the
      // provider (sanitized) name.
      return (await sseResponse([
              { choices: [{ delta: { reasoning_content: 'Saya cari dulu memorinya.' }, finish_reason: null }] },
              {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        { index: 0, id: 'call_1', function: { name: 'memory_search', arguments: '{"q":"pln"}' } },
                      ],
                    },
                    finish_reason: null,
                  },
                ],
              },
              { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 5 } },
            ]));
    }
    // Second iteration must carry reasoning_content back (DeepSeek rule).
    const msgs = body.messages as Record<string, unknown>[];
    const assistant = msgs.find((m) => m.role === 'assistant' && m.tool_calls);
    if (!assistant || assistant.reasoning_content !== 'Saya cari dulu memorinya.') {
      return new Response(
        JSON.stringify({ error: { message: 'reasoning_content is required for tool-calling turns', type: 'invalid_request_error' } }),
        { status: 400 },
      );
    }
    return (await sseResponse([
          { choices: [{ delta: { content: 'Ketemu: harga token PLN naik.' }, finish_reason: null }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 8 } },
        ]));
  });
  return { fetchMock, requests };
}

async function collect(brain: OpenAiCompatBrain, ctx: BrainContext): Promise<BrainEvent[]> {
  const events: BrainEvent[] = [];
  for await (const e of (await brain.run(ctx))) events.push(e);
  return events;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('chatCompletionsUrl', async () => {
  it('bare host gains /chat/completions', async () => {
    expect((await chatCompletionsUrl('https://api.deepseek.com'))).toBe('https://api.deepseek.com/chat/completions');
  });
  it('versioned base gains /chat/completions', async () => {
    expect((await chatCompletionsUrl('https://api.deepseek.com/v1'))).toBe('https://api.deepseek.com/v1/chat/completions');
  });
  it('full endpoint is not doubled (with or without trailing slash)', async () => {
    expect((await chatCompletionsUrl('https://api.deepseek.com/chat/completions'))).toBe('https://api.deepseek.com/chat/completions');
    expect((await chatCompletionsUrl('https://api.deepseek.com/chat/completions/'))).toBe('https://api.deepseek.com/chat/completions');
  });
  it('Qwen DashScope compatible-mode base gains /chat/completions', async () => {
    expect((await chatCompletionsUrl('https://dashscope-intl.aliyuncs.com/compatible-mode/v1'))).toBe(
      'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions',
    );
    expect((await chatCompletionsUrl('https://dashscope-intl.aliyuncs.com/compatible-mode/v1/'))).toBe(
      'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions',
    );
  });
});

describe('buildToolNameMap', async () => {
  it('sanitizes dotted names and round-trips', async () => {
    const map = buildToolNameMap(tools);
    expect((await map.toProvider.get('memory.search'))).toBe('memory_search');
    expect((await map.fromProvider.get('memory_search'))).toBe('memory.search');
    for (const safe of map.toProvider.values()) expect(safe).toMatch(TOOL_NAME_RE);
  });
  it('handles collisions between a.b and a_b', async () => {
    const colliding: ToolSpec[] = [
      { name: 'a.b', description: '', parameters: {} },
      { name: 'a_b', description: '', parameters: {} },
      { name: 'a-b', description: '', parameters: {} },
    ];
    const map = buildToolNameMap(colliding);
    const safes = [...map.toProvider.values()];
    expect(new Set(safes).size).toBe(3);
    for (const s of safes) expect(s).toMatch(TOOL_NAME_RE);
    expect((await map.fromProvider.get((await map.toProvider.get('a.b'))!))).toBe('a.b');
    expect((await map.fromProvider.get((await map.toProvider.get('a_b'))!))).toBe('a_b');
  });
});

describe('pruneToolResultsForContext', () => {
  it('memangkas hasil tool terpanjang lebih dulu sampai muat cap', () => {
    const messages: Record<string, unknown>[] = [
      { role: 'system', content: 'sistem' },
      { role: 'tool', content: 'a'.repeat(4000) },
      { role: 'tool', content: 'b'.repeat(12000) },
      { role: 'user', content: 'pertanyaan' },
    ];
    pruneToolResultsForContext(messages, 1200);
    expect(Math.ceil(JSON.stringify(messages).length / 4)).toBeLessThanOrEqual(1200);
    expect(String(messages[2].content)).toContain('[hasil tool dipangkas agar muat konteks]');
    expect(String(messages[1].content)).toHaveLength(4000);
    expect(messages[3].content).toBe('pertanyaan');
  });
});

describe('OpenAiCompatBrain tool rounds', () => {
  it('berhenti setelah maks putaran tool dan memangkas hasil tool besar', async () => {
    let requestCount = 0;
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
      requestCount++;
      bodies.push(JSON.parse(init.body) as Record<string, unknown>);
      return sseResponse([
        {
          choices: [{
            delta: { tool_calls: [{ index: 0, id: `call_${requestCount}`, function: { name: 'memory_search', arguments: '{"q":"pln"}' } }] },
            finish_reason: null,
          }],
        },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 5 } },
      ]);
    }));
    let executions = 0;
    const brain = new OpenAiCompatBrain({
      baseUrl: 'https://provider.example/v1',
      model: 'mock',
      maxToolRounds: 2,
      contextCapTokens: 1200,
      toolResultMaxChars: 8000,
    });
    const events = await collect(brain, makeCtx(async () => {
      executions++;
      return { ok: true, result: 'x'.repeat(8000) };
    }));
    expect(executions).toBe(2);
    expect(requestCount).toBe(3);
    expect(events.at(-1)).toMatchObject({ type: 'brain.error', message: 'tool loop melebihi 2 putaran' });
    const secondMessages = bodies[1].messages as Record<string, unknown>[];
    const toolMessage = secondMessages.find((m) => m.role === 'tool');
    expect(String(toolMessage?.content)).toContain('[hasil tool dipangkas agar muat konteks]');
    expect(Math.ceil(JSON.stringify(secondMessages).length / 4)).toBeLessThanOrEqual(1200);
  });
});

describe('OpenAiCompatBrain against a DeepSeek-like provider', async () => {
  it('sends sanitized tool names, maps tool calls back, echoes reasoning_content', async () => {
    const { fetchMock, requests } = (await deepSeekLikeProvider());
    vi.stubGlobal('fetch', fetchMock);
    const executed: string[] = [];
    const brain = new OpenAiCompatBrain({ baseUrl: 'https://api.deepseek.com/chat/completions', model: 'deepseek-flash' });
    const events = await collect(brain, makeCtx(async (name) => {
      executed.push(name);
      return { ok: true, result: 'harga token PLN naik seribu' };
    }));

    // URL normalized, not doubled.
    expect(requests[0].url).toBe('https://api.deepseek.com/chat/completions');
    // Provider received only pattern-safe names.
    const sent = (requests[0].body.tools as { function: { name: string } }[]).map((t) => t.function.name);
    expect(sent).toEqual(['memory_search', 'room_post']);
    // Tool executed under its original dotted name.
    expect(executed).toEqual(['memory.search']);
    const toolEvent = events.find((e) => e.type === 'brain.tool_call');
    expect(toolEvent).toMatchObject({ name: 'memory.search' });
    // Final answer is content only — reasoning never streamed to the room.
    const deltas = (await events.filter((e) => e.type === 'brain.delta').map((e) => (e as { text: string }).text).join(''));
    expect(deltas).toBe('Ketemu: harga token PLN naik.');
    expect(deltas).not.toContain('Saya cari dulu');
    expect(events.at(-1)).toMatchObject({ type: 'brain.done' });
  });

  it('reports a readable 404 summary instead of raw JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(
        JSON.stringify({ error: { message: 'Not Found (request_id: abc)', type: 'not_found_error' } }),
        { status: 404 },
      ),
    ));
    const brain = new OpenAiCompatBrain({ baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' });
    const events = await collect(brain, makeCtx(async () => ({ ok: true })));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'brain.error' });
    const msg = (events[0] as { message: string }).message;
    expect(msg).toContain('HTTP 404');
    expect(msg).toContain('endpoint tidak ditemukan — periksa Base URL');
    expect(msg).not.toContain('"error"');
  });
});

describe('OpenAiCompatBrain against a Qwen (DashScope) endpoint', async () => {
  it('posts to compatible-mode chat completions with the Qwen model and counts usage', async () => {
    const requests: { url: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body: string; headers: Record<string, string> }) => {
      requests.push({ url, body: JSON.parse(init.body) as Record<string, unknown> });
      expect(init.headers.authorization).toBe('Bearer sk-qwen-test');
      return (await sseResponse([
              { choices: [{ delta: { content: 'Siap, saya bantu dalam Bahasa Indonesia.' }, finish_reason: null }] },
              { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 42, completion_tokens: 9 } },
            ]));
    }));
    const brain = new OpenAiCompatBrain({
      baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
      model: 'qwen3-coder-plus',
      apiKey: 'sk-qwen-test',
    });
    const events = await collect(brain, makeCtx(async () => ({ ok: true }), []));
    expect(requests[0].url).toBe('https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions');
    expect(requests[0].body.model).toBe('qwen3-coder-plus');
    const deltas = (await events.filter((e) => e.type === 'brain.delta').map((e) => (e as { text: string }).text).join(''));
    expect(deltas).toBe('Siap, saya bantu dalam Bahasa Indonesia.');
    expect(events.at(-1)).toMatchObject({ type: 'brain.done', usage: { tokensIn: 42, tokensOut: 9, estimated: false } });
  });
});

describe('summarizeProviderError', () => {
  it('names the tool-name rejection for DeepSeek-style 400', () => {
    const msg = summarizeProviderError(
      400,
      JSON.stringify({ error: { message: "Invalid 'tools[0].function.name': string does not match pattern '^[a-zA-Z0-9_-]+$'." } }),
    );
    expect(msg).toContain('HTTP 400');
    expect(msg).toContain('nama tool ditolak provider');
  });
  it('summarizes auth and rate-limit failures', () => {
    expect(summarizeProviderError(401, '{"error":{"message":"bad key"}}')).toContain('API key ditolak provider');
    expect(summarizeProviderError(429, '{"error":{"message":"slow down"}}')).toContain('rate limit');
  });
  it('truncates long provider details', () => {
    const msg = summarizeProviderError(500, JSON.stringify({ error: { message: 'x'.repeat(500) } }));
    expect(msg.length).toBeLessThan(260);
  });
});
