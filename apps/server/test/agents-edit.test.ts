import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Agent, BrainContext, BrainEvent, Message, Room } from '@astamesh/core';
import { buildApp, type BuiltApp } from '../src/app.js';
import { createBrain } from '../src/brains/index.js';
import { addMember, createRoom, getAgent, getRoom } from '../src/store.js';

let built: BuiltApp;
let base: string;

interface AuthPayload {
  token?: string;
  user: { id: string; email: string; displayName: string };
  workspaces: { id: string; name: string; role: string }[];
  activeWorkspaceId: string;
  agentId: string;
  role: string;
}

interface AgentPayload {
  id: string;
  handle: string;
  displayName: string;
  brainType: string;
  brainConfig: Record<string, unknown>;
  card: { name: string; handle: string; skills: { id: string; name: string }[]; soul?: string; instructions?: string; guardrails?: string; tags?: string[]; description?: string };
  permissionLevel: number;
  hasApiKey?: boolean;
}

async function api<T = Record<string, unknown>>(
  method: string,
  path: string,
  token?: string,
  body?: unknown,
): Promise<{ status: number; json: T; text: string }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const json = (text ? JSON.parse(text) : {}) as T;
  return { status: res.status, json, text };
}

let owner: AuthPayload;
let foreign: AuthPayload;
let opoId: string;
let privateRoomId: string;

const OLD_KEY = 'sk-old-secret-123';
const NEW_KEY = 'sk-new-secret-456';

beforeAll(async () => {
  built = (await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass-edit' }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;

  const regOwner = await api<AuthPayload>('POST', '/api/auth/register', undefined, {
    name: 'Ani',
    email: 'ani-edit@example.com',
    password: 'rahasia-ani-1',
  });
  expect(regOwner.status).toBe(201);
  owner = regOwner.json;

  const regForeign = await api<AuthPayload>('POST', '/api/auth/register', undefined, {
    name: 'Budi',
    email: 'budi-edit@example.com',
    password: 'rahasia-budi-1',
  });
  expect(regForeign.status).toBe(201);
  foreign = regForeign.json;

  const created = await api<{ agent: AgentPayload }>('POST', '/api/agents', owner.token, {
    handle: 'opo',
    displayName: 'Opo',
    brainType: 'openai-compat',
    brainConfig: { baseUrl: 'https://old.example/v1', model: 'old-model' },
    card: {
      name: 'Opo',
      handle: 'opo',
      skills: [{ id: 'riset', name: 'riset' }],
    },
    permissionLevel: 3,
  });
  expect(created.status).toBe(201);
  opoId = created.json.agent.id;

  const other = await api<{ agent: AgentPayload }>('POST', '/api/agents', owner.token, {
    handle: 'kilua',
    displayName: 'Kilua',
    brainType: 'mock',
    brainConfig: {},
  });
  expect(other.status).toBe(201);

  const secret = await api('POST', '/api/secrets', owner.token, {
    agentId: opoId,
    name: 'api_key',
    value: OLD_KEY,
  });
  expect(secret.status).toBe(201);

  const room = (await createRoom(built.db, {
      workspaceId: owner.activeWorkspaceId,
      name: 'Ruang @opo',
      createdBy: owner.agentId,
    }));
  privateRoomId = room.id;
  (await addMember(built.db, room.id, owner.agentId, 'lead', false));
  (await addMember(built.db, room.id, opoId, 'member', true));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await built.close();
});

function trigger(roomId: string): Message {
  return {
    id: 'msg-edit-1',
    roomId,
    seq: 1,
    senderId: owner.agentId,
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

async function runEditedBrain(): Promise<{
  events: BrainEvent[];
  requests: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[];
}> {
  const agent = (await getAgent(built.db, opoId)) as Agent;
  const room = (await getRoom(built.db, privateRoomId)) as Room;
  const requests: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  const fetchMock = vi.fn(async (url: string, init: { headers: Record<string, string>; body: string }) => {
    requests.push({ url, headers: init.headers, body: JSON.parse(init.body) as Record<string, unknown> });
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
    const ctx: BrainContext = {
      agent,
      room,
      members: [
        { handle: owner.agentId, displayName: 'Ani', kind: 'human' },
        { handle: agent.handle, displayName: agent.displayName, kind: 'ai' },
      ],
      trigger: trigger(room.id),
      history: [trigger(room.id)],
      memory: [],
      tools: [],
      callTool: async () => ({ ok: true }),
      signal: new AbortController().signal,
    };
    const events: BrainEvent[] = [];
    for await (const event of (await brain.run(ctx))) events.push(event);
    return { events, requests };
  } finally {
    vi.unstubAllGlobals();
  }
}

describe('edit agent terdaftar', async () => {
  it('API key tidak pernah muncul di respons list/detail dan hasApiKey akurat', async () => {
    const list = await api<{ agents: AgentPayload[] }>('GET', '/api/agents', owner.token);
    expect(list.status).toBe(200);
    expect(list.text).not.toContain(OLD_KEY);
    expect(list.json.agents.find((a) => a.id === opoId)?.hasApiKey).toBe(true);

    const detail = await api<{ agent: AgentPayload }>('GET', `/api/agents/${opoId}`, owner.token);
    expect(detail.status).toBe(200);
    expect(detail.text).not.toContain(OLD_KEY);
    expect(detail.json.agent.hasApiKey).toBe(true);
    expect(detail.json.agent.brainConfig).not.toHaveProperty('apiKey');
  });

  it('asing mendapat 404 dan tidak bisa mengubah agent workspace lain', async () => {
    const res = await api('PATCH', `/api/agents/${opoId}`, foreign.token, {
      displayName: 'Dibajak',
    });
    expect(res.status).toBe(404);
    const detail = await api<{ agent: AgentPayload }>('GET', `/api/agents/${opoId}`, owner.token);
    expect(detail.json.agent.displayName).toBe('Opo');
  });

  it('menolak brainType baru, Base URL invalid, dan handle yang bentrok', async () => {
    const brain = await api<{ error: string }>('PATCH', `/api/agents/${opoId}`, owner.token, {
      brainType: 'anthropic',
      brainConfig: { model: 'claude-sonnet-4-5' },
    });
    expect(brain.status).toBe(400);
    expect(brain.json.error).toContain('jenis otak tidak bisa diganti');

    const badUrl = await api<{ error: string }>('PATCH', `/api/agents/${opoId}`, owner.token, {
      brainConfig: { baseUrl: 'bukan-url', model: 'deepseek-flash' },
    });
    expect(badUrl.status).toBe(400);
    expect(badUrl.json.error).toContain('Base URL tidak valid');

    const clash = await api<{ error: string }>('PATCH', `/api/agents/${opoId}`, owner.token, {
      handle: 'kilua',
    });
    expect(clash.status).toBe(409);
    expect(clash.json.error).toContain('sudah dipakai');
  });

  it('handle dapat diganti dan ruang pribadi mengikuti handle baru', async () => {
    const res = await api<{ agent: AgentPayload }>('PATCH', `/api/agents/${opoId}`, owner.token, {
      handle: '@opo-baru',
    });
    expect(res.status).toBe(200);
    expect(res.json.agent.handle).toBe('opo-baru');
    expect(res.json.agent.card.handle).toBe('opo-baru');
    expect((await getRoom(built.db, privateRoomId))?.name).toBe('Ruang @opo-baru');
  });

  it('edit Base URL + model dipakai run berikutnya; API key kosong mempertahankan key lama', async () => {
    const res = await api<{ agent: AgentPayload }>('PATCH', `/api/agents/${opoId}`, owner.token, {
      displayName: 'Opo DeepSeek',
      brainConfig: {
        baseUrl: 'https://api.deepseek.com/chat/completions',
        model: 'deepseek-v4-pro',
      },
      card: {
        name: 'Opo DeepSeek',
        handle: 'opo-baru',
        skills: [
          { id: 'riset', name: 'riset' },
          { id: 'coding', name: 'coding' },
        ],
      },
      permissionLevel: 4,
      apiKey: '',
    });
    expect(res.status).toBe(200);
    expect(res.text).not.toContain(OLD_KEY);
    expect(res.json.agent.hasApiKey).toBe(true);
    expect(res.json.agent.brainConfig.baseUrl).toBe('https://api.deepseek.com/chat/completions');
    expect(res.json.agent.brainConfig.model).toBe('deepseek-v4-pro');
    expect(res.json.agent.card.skills.map((s) => s.name)).toEqual(['riset', 'coding']);
    expect(res.json.agent.permissionLevel).toBe(4);

    const run = await runEditedBrain();
    expect(run.requests).toHaveLength(1);
    expect(run.requests[0].url).toBe('https://api.deepseek.com/chat/completions');
    expect(run.requests[0].body.model).toBe('deepseek-v4-pro');
    expect(run.requests[0].headers.authorization).toBe(`Bearer ${OLD_KEY}`);
    expect(run.events.at(-1)).toMatchObject({ type: 'brain.done' });
  });

  it('API key baru mengganti key lama tanpa bocor di respons', async () => {
    const res = await api<{ agent: AgentPayload }>('PATCH', `/api/agents/${opoId}`, owner.token, {
      apiKey: NEW_KEY,
    });
    expect(res.status).toBe(200);
    expect(res.text).not.toContain(NEW_KEY);
    expect(res.text).not.toContain(OLD_KEY);
    expect(res.json.agent.hasApiKey).toBe(true);

    const detail = await api<{ agent: AgentPayload }>('GET', `/api/agents/${opoId}`, owner.token);
    expect(detail.text).not.toContain(NEW_KEY);
    expect(detail.json.agent.hasApiKey).toBe(true);

    const run = await runEditedBrain();
    expect(run.requests[0].headers.authorization).toBe(`Bearer ${NEW_KEY}`);
  });

  it('PATCH card menyimpan soul/instruksi/guardrail dan menolak teks kepanjangan', async () => {
    const res = await api<{ agent: AgentPayload }>('PATCH', `/api/agents/${opoId}`, owner.token, {
      card: {
        soul: 'Tegas tapi hangat.',
        instructions: 'Prioritaskan ringkasan eksekutif.',
        guardrails: 'Tidak boleh membocorkan data workspace lain.',
        tags: ['riset'],
        description: 'Agent riset pasar.',
      },
    });
    expect(res.status).toBe(200);
    expect(res.json.agent.card.soul).toBe('Tegas tapi hangat.');
    expect(res.json.agent.card.instructions).toBe('Prioritaskan ringkasan eksekutif.');
    expect(res.json.agent.card.guardrails).toBe('Tidak boleh membocorkan data workspace lain.');
    expect(res.json.agent.card.tags).toEqual(['riset']);
    // Field card lama (skills) tidak hilang oleh patch parsial.
    expect(res.json.agent.card.skills.map((s) => s.name)).toEqual(['riset', 'coding']);

    const tooLong = await api('PATCH', `/api/agents/${opoId}`, owner.token, {
      card: { soul: 'x'.repeat(4001) },
    });
    expect(tooLong.status).toBe(400);
  });
});
