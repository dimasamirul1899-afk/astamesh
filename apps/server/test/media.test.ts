// Generate media v0.18.0 dengan mock provider lokal (tanpa API berbayar):
// fal gambar/TTS/video-async, OpenAI-compatible gambar/TTS/video,
// tanpa key → ditolak jelas, kapabilitas media mati → tool ditolak.
import { createServer, type Server } from 'node:http';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';
import { createAgent, addMember, getRoom } from '../src/store.js';

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);
const MP3 = Buffer.from('ID3-fake-mp3-content');
const MP4 = Buffer.from('ftyp-fake-mp4-content');

let built: BuiltApp;
let base: string;
let attDir: string;
let mock: Server;
let mockBase: string;
let videoStatusHits = 0;

interface AuthPayload { token?: string; activeWorkspaceId: string; agentId: string }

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

let owner: AuthPayload;
let roomId: string;

beforeAll(async () => {
  mock = createServer((req, res) => {
    const url = req.url ?? '';
    const json = (obj: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (url === '/fal-ai/flux/schnell') return json({ images: [{ url: `${mockBase}/files/img.png`, content_type: 'image/png' }] });
    if (url === '/fal-ai/kokoro/american-english') return json({ audio: { url: `${mockBase}/files/voice.mp3`, content_type: 'audio/mpeg' } });
    if (url === '/fal-ai/minimax/hailuo-02/standard/text-to-video') {
      return json({ request_id: 'r1', status_url: `${mockBase}/status/r1`, response_url: `${mockBase}/result/r1` });
    }
    if (url === '/status/r1') {
      videoStatusHits++;
      return json({ status: videoStatusHits >= 2 ? 'COMPLETED' : 'IN_PROGRESS' });
    }
    if (url === '/result/r1') return json({ video: { url: `${mockBase}/files/vid.mp4`, content_type: 'video/mp4' } });
    if (url === '/files/img.png') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG_1PX); }
    if (url === '/files/voice.mp3') { res.writeHead(200, { 'content-type': 'audio/mpeg' }); return res.end(MP3); }
    if (url === '/files/vid.mp4') { res.writeHead(200, { 'content-type': 'video/mp4' }); return res.end(MP4); }
    if (url === '/v1/images/generations') return json({ data: [{ b64_json: PNG_1PX.toString('base64') }] });
    if (url === '/v1/audio/speech') { res.writeHead(200, { 'content-type': 'audio/mpeg' }); return res.end(MP3); }
    if (url === '/v1/videos' && req.method === 'POST') return json({ id: 'v1', status: 'queued' });
    if (url === '/v1/videos/v1') return json({ id: 'v1', status: 'completed' });
    if (url === '/v1/videos/v1/content') { res.writeHead(200, { 'content-type': 'video/mp4' }); return res.end(MP4); }
    if (url === '/client/v4/accounts/acct123/ai/run/@cf/black-forest-labs/flux-1-schnell') {
      return json({ success: true, result: { image: PNG_1PX.toString('base64') } });
    }
    if (url === '/client/v4/accounts/acct-habis/ai/run/@cf/black-forest-labs/flux-1-schnell') {
      res.writeHead(429, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ success: false, errors: [{ code: 3036, message: 'daily limit exceeded' }] }));
    }
    res.writeHead(404);
    res.end('{}');
  });
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', r));
  mockBase = `http://127.0.0.1:${(mock.address() as { port: number }).port}`;

  attDir = mkdtempSync(join(tmpdir(), 'astamesh-media-'));
  built = await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass', attachmentsDir: attDir });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;

  const reg = await api<AuthPayload>('POST', '/api/auth/register', undefined, {
    name: 'Pemilik', email: 'media@example.com', password: 'rahasia-media-1',
  });
  expect(reg.status).toBe(201);
  owner = reg.json;

  const room = await api<{ room: { id: string } }>('POST', '/api/rooms', owner.token, { name: 'Ruang Media' });
  roomId = room.json.room.id;
});

afterAll(async () => {
  await built.close();
  await new Promise<void>((r) => mock.close(() => r()));
  rmSync(attDir, { recursive: true, force: true });
});

async function roomMessages(): Promise<{ parts: { type: string; uri?: string; text?: string }[] }[]> {
  const r = await api<{ messages: { parts: { type: string; uri?: string; text?: string }[] }[] }>(
    'GET', `/api/rooms/${roomId}/messages`, owner.token,
  );
  return r.json.messages;
}

describe('generate media', () => {
  it('tanpa key: generate ditolak jelas (fail-closed)', async () => {
    const cfg = await api<{ config: { hasKey: boolean } }>('GET', '/api/media/config', owner.token);
    expect(cfg.json.config.hasKey).toBe(false);
    const gen = await api('POST', `/api/rooms/${roomId}/media/generate`, owner.token, { kind: 'image', prompt: 'kucing' });
    expect(gen.status).toBe(502);
    expect(String(gen.json.error)).toContain('belum dikonfigurasi');
  });

  it('fal: gambar sukses → lampiran + pesan berisi part file', async () => {
    const put = await api('PUT', '/api/media/config', owner.token, { provider: 'fal', baseUrl: mockBase });
    expect(put.status).toBe(200);
    const key = await api('POST', '/api/media/config/key', owner.token, { apiKey: 'fal-test-key' });
    expect(key.status).toBe(200);

    const gen = await api<{ status: string; attachment: { id: string; mimeType: string } }>(
      'POST', `/api/rooms/${roomId}/media/generate`, owner.token, { kind: 'image', prompt: 'kucing oranye' },
    );
    expect(gen.status).toBe(201);
    expect(gen.json.status).toBe('done');
    expect(gen.json.attachment.mimeType).toBe('image/png');

    const dl = await fetch(`${base}/api/attachments/${gen.json.attachment.id}`, { headers: { authorization: `Bearer ${owner.token}` } });
    expect(Buffer.from(await dl.arrayBuffer())).toEqual(PNG_1PX);

    const msgs = await roomMessages();
    expect(msgs.some((m) => m.parts.some((p) => p.type === 'file' && p.uri === `/api/attachments/${gen.json.attachment.id}`))).toBe(true);
  });

  it('fal: TTS sukses → lampiran audio', async () => {
    const gen = await api<{ attachment: { id: string; mimeType: string } }>(
      'POST', `/api/rooms/${roomId}/media/generate`, owner.token, { kind: 'voice', prompt: 'halo dunia' },
    );
    expect(gen.status).toBe(201);
    expect(gen.json.attachment.mimeType).toBe('audio/mpeg');
  });

  it('fal: video async → processing → polling selesai → pesan video', async () => {
    const gen = await api<{ status: string; jobId: string }>(
      'POST', `/api/rooms/${roomId}/media/generate`, owner.token, { kind: 'video', prompt: 'ombak pantai' },
    );
    expect(gen.status).toBe(202);
    expect(gen.json.status).toBe('processing');
    expect(gen.json.jobId).toBeTruthy();

    await built.media.pollJobs(); // status IN_PROGRESS
    await built.media.pollJobs(); // COMPLETED → unduh + posting

    const msgs = await roomMessages();
    const videoMsg = msgs.find((m) => m.parts.some((p) => p.type === 'file' && p.uri?.startsWith('/api/attachments/')));
    expect(videoMsg).toBeTruthy();
    const job = (await built.db.get('SELECT status, attachment_id FROM media_jobs WHERE id = ?', [gen.json.jobId])) as { status: string; attachment_id: string };
    expect(job.status).toBe('done');
    expect(job.attachment_id).toBeTruthy();
  });

  it('openai-compatible: gambar + TTS + video via /videos', async () => {
    await api('PUT', '/api/media/config', owner.token, { provider: 'openai', baseUrl: `${mockBase}/v1`, videoModel: 'sora-mock' });
    await api('POST', '/api/media/config/key', owner.token, { apiKey: 'sk-test' });

    const img = await api<{ attachment: { mimeType: string } }>(
      'POST', `/api/rooms/${roomId}/media/generate`, owner.token, { kind: 'image', prompt: 'gunung' },
    );
    expect(img.status).toBe(201);
    expect(img.json.attachment.mimeType).toBe('image/png');

    const tts = await api<{ attachment: { mimeType: string } }>(
      'POST', `/api/rooms/${roomId}/media/generate`, owner.token, { kind: 'voice', prompt: 'selamat pagi' },
    );
    expect(tts.status).toBe(201);

    const vid = await api<{ status: string; jobId: string }>(
      'POST', `/api/rooms/${roomId}/media/generate`, owner.token, { kind: 'video', prompt: 'kota malam' },
    );
    expect(vid.status).toBe(202);
    await built.media.pollJobs();
    const job = (await built.db.get('SELECT status FROM media_jobs WHERE id = ?', [vid.json.jobId])) as { status: string };
    expect(job.status).toBe('done');
  });

  it('openai tanpa model video → dinyatakan tidak tersedia', async () => {
    await api('PUT', '/api/media/config', owner.token, { provider: 'openai', baseUrl: `${mockBase}/v1`, videoModel: '' });
    const gen = await api('POST', `/api/rooms/${roomId}/media/generate`, owner.token, { kind: 'video', prompt: 'x' });
    expect(gen.status).toBe(502);
    expect(String(gen.json.error)).toContain('tidak dikonfigurasi untuk video');
  });

  it('tool gateway: kapabilitas media mati → ditolak; aktif → gambar terposting', async () => {
    await api('PUT', '/api/media/config', owner.token, { provider: 'fal', baseUrl: mockBase });
    const room = (await getRoom(built.db, roomId))!;
    const mkAgent = async (handle: string, media: boolean) => {
      const agent = await createAgent(built.db, {
        workspaceId: owner.activeWorkspaceId,
        handle,
        displayName: handle,
        brainType: 'mock',
        brainConfig: {},
        permissionLevel: 3,
        card: { capabilities: { streaming: true, tools: true, handoff: true, memory: true, media } },
      } as Parameters<typeof createAgent>[1]);
      await addMember(built.db, roomId, agent.id, 'member', true);
      return agent;
    };

    const off = await mkAgent('media-off', false);
    expect(built.hub.tools.specsFor(off).some((t) => t.name === 'media.image')).toBe(false);
    const denied = await built.hub.tools.execute(off, room, 'media.image', { prompt: 'kucing' });
    expect(denied.ok).toBe(false);
    expect(String(denied.error)).toContain('kapabilitas media');

    const on = await mkAgent('media-on', true);
    expect(built.hub.tools.specsFor(on).some((t) => t.name === 'media.image')).toBe(true);
    const ok = await built.hub.tools.execute(on, room, 'media.image', { prompt: 'kucing' });
    expect(ok.ok).toBe(true);
    const msgs = await roomMessages();
    expect(msgs.some((m) => m.parts.some((p) => p.type === 'text' && p.text?.includes('Gambar selesai')))).toBe(true);
  });

  it('cloudflare: gambar gratis sukses; kuota habis → pesan reset 00:00 UTC; suara/video ditolak jelas', async () => {
    const put = await api<{ config: { provider: string; cfAccountId: string } }>('PUT', '/api/media/config', owner.token, {
      provider: 'cloudflare', baseUrl: `${mockBase}/client/v4`, cfAccountId: 'acct123',
    });
    expect(put.status).toBe(200);
    expect(put.json.config.cfAccountId).toBe('acct123');

    const gen = await api<{ status: string; attachment: { mimeType: string } }>(
      'POST', `/api/rooms/${roomId}/media/generate`, owner.token, { kind: 'image', prompt: 'gunung' },
    );
    expect(gen.status).toBe(201);
    expect(gen.json.attachment.mimeType).toBe('image/jpeg');

    await api('PUT', '/api/media/config', owner.token, { provider: 'cloudflare', baseUrl: `${mockBase}/client/v4`, cfAccountId: 'acct-habis' });
    const quota = await api('POST', `/api/rooms/${roomId}/media/generate`, owner.token, { kind: 'image', prompt: 'gunung' });
    expect(quota.status).toBe(502);
    expect(String(quota.json.error)).toContain('kuota gratis Cloudflare hari ini habis, reset 00:00 UTC');

    const voice = await api('POST', `/api/rooms/${roomId}/media/generate`, owner.token, { kind: 'voice', prompt: 'halo' });
    expect(voice.status).toBe(502);
    expect(String(voice.json.error)).toContain('hanya untuk gambar');

    const video = await api('POST', `/api/rooms/${roomId}/media/generate`, owner.token, { kind: 'video', prompt: 'ombak' });
    expect(video.status).toBe(502);
    expect(String(video.json.error)).toContain('hanya untuk gambar');
  });

  it('TTS lokal Piper (mock binary): teks Indonesia → WAV valid terposting', async () => {
    // WAV fixture: 0,5 detik hening 22050Hz mono 16-bit.
    const rate = 22050;
    const frames = Math.floor(rate / 2);
    const wav = Buffer.alloc(44 + frames * 2);
    wav.write('RIFF', 0); wav.writeUInt32LE(36 + frames * 2, 4); wav.write('WAVE', 8);
    wav.write('fmt ', 12); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
    wav.write('data', 36); wav.writeUInt32LE(frames * 2, 40);
    const fixture = join(attDir, 'fixture.wav');
    writeFileSync(fixture, wav);
    const bin = join(attDir, 'piper-mock.sh');
    writeFileSync(bin, `#!/bin/sh\ncat >/dev/null\nwhile [ $# -gt 0 ]; do if [ "$1" = "--output_file" ]; then shift; cp "${fixture}" "$1"; fi; shift; done\n`);
    chmodSync(bin, 0o755);
    process.env.ASTAMESH_PIPER_BIN = bin;
    process.env.ASTAMESH_TTS_ROOT = join(attDir, 'tts-models');
    process.env.ASTAMESH_TTS_SKIP_DOWNLOAD = '1';
    try {
      const put = await api('PUT', '/api/media/config', owner.token, {
        provider: 'cloudflare', cfAccountId: 'acct123', ttsSource: 'local', ttsVoice: 'id_ID-news_tts-medium',
      });
      expect(put.status).toBe(200);
      const gen = await api<{ status: string; attachment: { id: string; mimeType: string } }>(
        'POST', `/api/rooms/${roomId}/media/generate`, owner.token, { kind: 'voice', prompt: 'Halo, ini uji suara Bahasa Indonesia.' },
      );
      expect(gen.status).toBe(201);
      expect(gen.json.attachment.mimeType).toBe('audio/wav');
      const dl = await fetch(`${base}/api/attachments/${gen.json.attachment.id}`, { headers: { authorization: `Bearer ${owner.token}` } });
      const bytes = Buffer.from(await dl.arrayBuffer());
      expect(bytes.subarray(0, 4).toString('ascii')).toBe('RIFF');
      const msgs = await roomMessages();
      expect(msgs.some((m) => m.parts.some((p) => p.type === 'text' && p.text?.includes('Suara selesai')))).toBe(true);
    } finally {
      delete process.env.ASTAMESH_PIPER_BIN;
      delete process.env.ASTAMESH_TTS_ROOT;
      delete process.env.ASTAMESH_TTS_SKIP_DOWNLOAD;
    }
  });
});
