// Timeout keras brain API (audit v22): provider yang menggantung
// menghasilkan brain.error jujur dalam batas, bukan mengunci ruang.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Agent, BrainContext, BrainEvent, Message, Room } from '@astamesh/core';
import { OpenAiCompatBrain } from '../src/brains/openai-compat.js';
import { AnthropicBrain } from '../src/brains/anthropic.js';

const agent = {
  id: 'agent-1', workspaceId: 'ws-1', userId: null, handle: 'opo', displayName: 'Opo',
  avatarHue: 10, kind: 'ai', brainType: 'openai-compat', brainConfig: {},
  card: { description: '', skills: [], capabilities: [] }, status: 'online',
  permissionLevel: 3, createdAt: '2026-12-15T00:00:00Z',
} as unknown as Agent;

const room = {
  id: 'room-1', workspaceId: 'ws-1', name: 'Ruang Kerja', topic: '', mode: 'open',
  groupMode: 'relay', createdBy: 'user', createdAt: '2026-12-15T00:00:00Z',
} as unknown as Room;

function triggerMsg(): Message {
  return {
    id: 'msg-1', roomId: 'room-1', seq: 1, senderId: 'user', kind: 'chat',
    parts: [{ type: 'text', text: 'halo' }], replyTo: null, taskId: null, hop: 0,
    stretchId: null, audience: null, causationId: null, meta: {},
    createdAt: '2026-12-15T00:00:00Z',
  } as unknown as Message;
}

function makeCtx(): BrainContext {
  return {
    agent, room,
    members: [{ handle: 'opo', displayName: 'Opo', kind: 'ai' }],
    trigger: triggerMsg(), history: [triggerMsg()], memory: [], tools: [],
    callTool: async () => ({ ok: true }),
    signal: new AbortController().signal,
  };
}

async function collect(run: AsyncIterable<BrainEvent>): Promise<BrainEvent[]> {
  const events: BrainEvent[] = [];
  for await (const e of run) events.push(e);
  return events;
}

/** Fetch yang tidak pernah menjawab sampai sinyal abort. */
function hangingFetch() {
  return vi.fn((_url: string, init: { signal: AbortSignal }) =>
    new Promise<Response>((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
    }),
  );
}

/** Fetch menjawab header, lalu stream SSE menggantung selamanya. */
function hangingStreamFetch() {
  return vi.fn(async (_url: string, init: { signal: AbortSignal }) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        init.signal.addEventListener('abort', () => {
          try { controller.error(init.signal.reason); } catch { /* sudah tertutup */ }
        }, { once: true });
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('timeout brain API', () => {
  it('fetch menggantung → brain.error timeout dalam batas', async () => {
    vi.stubGlobal('fetch', hangingFetch());
    const brain = new OpenAiCompatBrain({ baseUrl: 'https://api.example.com', model: 'm', timeoutMs: 150, idleTimeoutMs: 5_000 });
    const t0 = Date.now();
    const events = await collect(brain.run(makeCtx()));
    const elapsed = Date.now() - t0;
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('brain.error');
    expect((events[0] as { message: string }).message).toContain('timeout');
    expect(elapsed).toBeLessThan(2_000);
  });

  it('stream SSE diam → timeout idle, bukan menunggu total', async () => {
    vi.stubGlobal('fetch', hangingStreamFetch());
    const brain = new OpenAiCompatBrain({ baseUrl: 'https://api.example.com', model: 'm', timeoutMs: 10_000, idleTimeoutMs: 120 });
    const t0 = Date.now();
    const events = await collect(brain.run(makeCtx()));
    const elapsed = Date.now() - t0;
    expect(events[0].type).toBe('brain.error');
    expect((events[0] as { message: string }).message).toContain('timeout idle');
    expect(elapsed).toBeLessThan(2_000);
  });

  it('chunk lambat tapi hidup tidak kena timeout idle', async () => {
    const enc = new TextEncoder();
    vi.stubGlobal('fetch', vi.fn(async () => {
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          for (let i = 0; i < 5; i++) {
            await new Promise((r) => setTimeout(r, 40));
            controller.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: 'x' }, finish_reason: null }] })}\n\n`));
          }
          controller.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 5 } })}\n\n`));
          controller.close();
        },
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }));
    const brain = new OpenAiCompatBrain({ baseUrl: 'https://api.example.com', model: 'm', timeoutMs: 5_000, idleTimeoutMs: 150 });
    const events = await collect(brain.run(makeCtx()));
    expect(events.some((e) => e.type === 'brain.done')).toBe(true);
    expect(events.some((e) => e.type === 'brain.error')).toBe(false);
  });

  it('Anthropic: fetch menggantung → timeout jujur', async () => {
    vi.stubGlobal('fetch', hangingFetch());
    const brain = new AnthropicBrain({ model: 'claude-x', timeoutMs: 150, idleTimeoutMs: 5_000 });
    const events = await collect(brain.run(makeCtx()));
    expect(events[0].type).toBe('brain.error');
    expect((events[0] as { message: string }).message).toContain('Anthropic');
    expect((events[0] as { message: string }).message).toContain('timeout');
  });

  it('Stop pengguna tetap dibedakan dari timeout', async () => {
    vi.stubGlobal('fetch', hangingFetch());
    const controller = new AbortController();
    const ctx = { ...makeCtx(), signal: controller.signal };
    const brain = new OpenAiCompatBrain({ baseUrl: 'https://api.example.com', model: 'm', timeoutMs: 10_000, idleTimeoutMs: 10_000 });
    const runP = collect(brain.run(ctx));
    setTimeout(() => controller.abort(new Error('stop')), 50);
    const events = await runP;
    expect(events[0].type).toBe('brain.error');
    expect((events[0] as { message: string }).message).not.toContain('timeout total');
    expect((events[0] as { message: string }).message).not.toContain('timeout idle');
  });
});
