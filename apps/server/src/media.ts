// Generate media (v0.18.0): gambar/voice/video via provider BYO key milik
// workspace. Dua adapter: fal.ai (satu key, queue untuk video) dan
// OpenAI-compatible (images/generations + audio/speech; video bila provider
// mendukung endpoint /videos). Tanpa key terkonfigurasi fitur gagal
// tertutup — key operator tidak pernah dipakai di jalur ini.
// Hasil disimpan sebagai lampiran dan diposting sebagai pesan.
import { dirname, join } from 'node:path';
import { nowIso, uuidv7, type Part } from '@astamesh/core';
import type { Db } from './db.js';
import type { Vault } from './vault.js';
import { filePart, saveAttachment, MAX_ATTACHMENT_BYTES, type Attachment } from './attachments.js';
import { DEFAULT_TTS_VOICE, LocalTts } from './tts.js';
import { retryAtIso } from './backoff.js';

/** Batas percobaan poll job media sebelum status failed terminal. */
const MAX_MEDIA_ATTEMPTS = 5;

export type MediaKind = 'image' | 'voice' | 'video';
export type MediaProviderId = 'fal' | 'openai' | 'cloudflare';
export type TtsSource = 'provider' | 'local';

export interface MediaConfig {
  provider: MediaProviderId;
  baseUrl: string | null;
  imageModel: string;
  ttsModel: string;
  videoModel: string;
  cfAccountId: string | null;
  ttsSource: TtsSource;
  ttsVoice: string;
  hasKey: boolean;
}

export const MEDIA_DEFAULTS: Record<MediaProviderId, { imageModel: string; ttsModel: string; videoModel: string }> = {
  fal: {
    imageModel: 'fal-ai/flux/schnell',
    ttsModel: 'fal-ai/kokoro/american-english',
    videoModel: 'fal-ai/minimax/hailuo-02/standard/text-to-video',
  },
  openai: {
    imageModel: 'gpt-image-1-mini',
    ttsModel: 'tts-1',
    videoModel: '',
  },
  cloudflare: {
    imageModel: '@cf/black-forest-labs/flux-1-schnell',
    ttsModel: '',
    videoModel: '',
  },
};

const KEY_NAME = (workspaceId: string) => `media:${workspaceId}:api_key`;

export async function getMediaConfig(db: Db, vault: Vault, workspaceId: string): Promise<MediaConfig> {
  const row = (await db.get('SELECT * FROM media_providers WHERE workspace_id = ?', [workspaceId])) as
    | Record<string, unknown>
    | undefined;
  const provider: MediaProviderId = row?.provider === 'openai' ? 'openai' : row?.provider === 'cloudflare' ? 'cloudflare' : 'fal';
  const d = MEDIA_DEFAULTS[provider];
  return {
    provider,
    baseUrl: row?.base_url ? String(row.base_url) : null,
    imageModel: row?.image_model ? String(row.image_model) : d.imageModel,
    ttsModel: row?.tts_model ? String(row.tts_model) : d.ttsModel,
    videoModel: row?.video_model ? String(row.video_model) : d.videoModel,
    cfAccountId: row?.cf_account_id ? String(row.cf_account_id) : null,
    ttsSource: row?.tts_source === 'local' ? 'local' : 'provider',
    ttsVoice: row?.tts_voice ? String(row.tts_voice) : DEFAULT_TTS_VOICE,
    hasKey: await vault.hasSecret(db, null, KEY_NAME(workspaceId)),
  };
}

export async function setMediaConfig(
  db: Db,
  workspaceId: string,
  input: {
    provider: MediaProviderId;
    baseUrl?: string | null;
    imageModel?: string;
    ttsModel?: string;
    videoModel?: string;
    cfAccountId?: string | null;
    ttsSource?: TtsSource;
    ttsVoice?: string;
  },
): Promise<void> {
  const d = MEDIA_DEFAULTS[input.provider];
  await db.run(
    `INSERT INTO media_providers (workspace_id, provider, base_url, image_model, tts_model, video_model, cf_account_id, tts_source, tts_voice, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(workspace_id) DO UPDATE SET provider = excluded.provider, base_url = excluded.base_url,
       image_model = excluded.image_model, tts_model = excluded.tts_model, video_model = excluded.video_model,
       cf_account_id = excluded.cf_account_id, tts_source = excluded.tts_source, tts_voice = excluded.tts_voice, updated_at = excluded.updated_at`,
    [
      workspaceId,
      input.provider,
      input.baseUrl?.trim() ? input.baseUrl.trim().replace(/\/+$/, '') : null,
      input.imageModel?.trim() || d.imageModel,
      input.ttsModel?.trim() || d.ttsModel,
      input.videoModel?.trim() ?? d.videoModel,
      input.cfAccountId?.trim() ? input.cfAccountId.trim() : null,
      input.ttsSource === 'local' ? 'local' : 'provider',
      input.ttsVoice?.trim() || DEFAULT_TTS_VOICE,
      nowIso(),
    ],
  );
}

export async function setMediaKey(db: Db, vault: Vault, workspaceId: string, apiKey: string): Promise<void> {
  await vault.setSecret(db, null, KEY_NAME(workspaceId), apiKey);
}

export async function deleteMediaKey(db: Db, vault: Vault, workspaceId: string): Promise<void> {
  await vault.deleteSecret(db, null, KEY_NAME(workspaceId));
}

interface GeneratedBytes {
  data: Buffer;
  mimeType: string;
  name: string;
}

interface VideoJobRef {
  statusUrl?: string;
  responseUrl?: string;
  externalId?: string;
}

async function fetchBytes(url: string, headers: Record<string, string> = {}): Promise<Buffer> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`unduh hasil media gagal: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_ATTACHMENT_BYTES) throw new Error('hasil media melebihi batas 25MB');
  return buf;
}

function extForMime(mime: string): string {
  const map: Record<string, string> = {
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp',
    'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/ogg': 'ogg',
    'video/mp4': 'mp4', 'video/webm': 'webm',
  };
  return map[mime.toLowerCase()] ?? 'bin';
}

class FalAdapter {
  constructor(private cfg: MediaConfig, private key: string) {}
  private syncBase(): string { return this.cfg.baseUrl ?? 'https://fal.run'; }
  private queueBase(): string { return this.cfg.baseUrl ?? 'https://queue.fal.run'; }
  private headers(): Record<string, string> {
    return { Authorization: `Key ${this.key}`, 'Content-Type': 'application/json' };
  }

  private async runSync(model: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const res = await fetch(`${this.syncBase()}/${model}`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(180_000),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(`fal.ai HTTP ${res.status}: ${String(body.detail ?? body.error ?? '').slice(0, 200)}`);
    return body;
  }

  async image(prompt: string): Promise<GeneratedBytes> {
    const body = await this.runSync(this.cfg.imageModel, { prompt });
    const images = body.images as { url?: string; content_type?: string }[] | undefined;
    const single = body.image as { url?: string; content_type?: string } | undefined;
    const hit = images?.[0] ?? single;
    if (!hit?.url) throw new Error('fal.ai tidak mengembalikan URL gambar');
    const mimeType = hit.content_type ?? 'image/jpeg';
    return { data: await fetchBytes(hit.url), mimeType, name: `gambar.${extForMime(mimeType)}` };
  }

  async voice(text: string): Promise<GeneratedBytes> {
    const body = await this.runSync(this.cfg.ttsModel, { text });
    const audio = body.audio as { url?: string; content_type?: string } | undefined;
    if (!audio?.url) throw new Error('fal.ai tidak mengembalikan URL audio');
    const mimeType = audio.content_type ?? 'audio/mpeg';
    return { data: await fetchBytes(audio.url), mimeType, name: `suara.${extForMime(mimeType)}` };
  }

  async videoStart(prompt: string): Promise<VideoJobRef> {
    const res = await fetch(`${this.queueBase()}/${this.cfg.videoModel}`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ prompt }),
      signal: AbortSignal.timeout(60_000),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(`fal.ai queue HTTP ${res.status}: ${String(body.detail ?? '').slice(0, 200)}`);
    const statusUrl = String(body.status_url ?? '');
    const responseUrl = String(body.response_url ?? '');
    if (!statusUrl || !responseUrl) throw new Error('fal.ai queue tidak mengembalikan URL status');
    return { statusUrl, responseUrl, externalId: String(body.request_id ?? '') };
  }

  async videoPoll(ref: VideoJobRef): Promise<'pending' | GeneratedBytes> {
    const res = await fetch(ref.statusUrl!, { headers: this.headers(), signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`fal.ai status HTTP ${res.status}`);
    const status = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const state = String(status.status ?? '');
    if (state !== 'COMPLETED') {
      if (state === 'FAILED' || state === 'ERROR') throw new Error('fal.ai menyatakan job video gagal');
      return 'pending';
    }
    const out = await fetch(ref.responseUrl!, { headers: this.headers(), signal: AbortSignal.timeout(60_000) });
    if (!out.ok) throw new Error(`fal.ai hasil HTTP ${out.status}`);
    const body = (await out.json().catch(() => ({}))) as Record<string, unknown>;
    const video = body.video as { url?: string; content_type?: string } | undefined;
    if (!video?.url) throw new Error('fal.ai tidak mengembalikan URL video');
    const mimeType = video.content_type ?? 'video/mp4';
    return { data: await fetchBytes(video.url), mimeType, name: `video.${extForMime(mimeType)}` };
  }
}

class OpenAiAdapter {
  constructor(private cfg: MediaConfig, private key: string) {}
  private base(): string { return this.cfg.baseUrl ?? 'https://api.openai.com/v1'; }
  private headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json' };
  }

  async image(prompt: string): Promise<GeneratedBytes> {
    const res = await fetch(`${this.base()}/images/generations`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ model: this.cfg.imageModel, prompt, response_format: 'b64_json' }),
      signal: AbortSignal.timeout(180_000),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(`provider gambar HTTP ${res.status}: ${JSON.stringify(body.error ?? '').slice(0, 200)}`);
    const first = (body.data as { b64_json?: string; url?: string }[] | undefined)?.[0];
    if (first?.b64_json) return { data: Buffer.from(first.b64_json, 'base64'), mimeType: 'image/png', name: 'gambar.png' };
    if (first?.url) return { data: await fetchBytes(first.url), mimeType: 'image/png', name: 'gambar.png' };
    throw new Error('provider tidak mengembalikan gambar');
  }

  async voice(text: string): Promise<GeneratedBytes> {
    const res = await fetch(`${this.base()}/audio/speech`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ model: this.cfg.ttsModel, input: text, voice: 'alloy', response_format: 'mp3' }),
      signal: AbortSignal.timeout(180_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`provider TTS HTTP ${res.status}: ${body.slice(0, 200)}`);
    }
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length > MAX_ATTACHMENT_BYTES) throw new Error('hasil media melebihi batas 25MB');
    return { data, mimeType: res.headers.get('content-type')?.split(';')[0] ?? 'audio/mpeg', name: 'suara.mp3' };
  }

  async videoStart(prompt: string): Promise<VideoJobRef> {
    if (!this.cfg.videoModel) {
      throw new Error('provider OpenAI-compatible ini tidak dikonfigurasi untuk video (model video kosong)');
    }
    const res = await fetch(`${this.base()}/videos`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ model: this.cfg.videoModel, prompt }),
      signal: AbortSignal.timeout(60_000),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(`provider video HTTP ${res.status}: ${JSON.stringify(body.error ?? '').slice(0, 200)}`);
    const id = String(body.id ?? '');
    if (!id) throw new Error('provider video tidak mengembalikan id job');
    return { externalId: id };
  }

  async videoPoll(ref: VideoJobRef): Promise<'pending' | GeneratedBytes> {
    const res = await fetch(`${this.base()}/videos/${ref.externalId}`, { headers: this.headers(), signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`provider video status HTTP ${res.status}`);
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const state = String(body.status ?? '');
    if (state === 'failed' || state === 'error') throw new Error('provider menyatakan job video gagal');
    if (state !== 'completed') return 'pending';
    const data = await fetchBytes(`${this.base()}/videos/${ref.externalId}/content`, { Authorization: `Bearer ${this.key}` });
    return { data, mimeType: 'video/mp4', name: 'video.mp4' };
  }
}

/**
 * Cloudflare Workers AI (preset gratis, gambar saja): FLUX.1 Schnell via
 * /accounts/{id}/ai/run/{model}. Kuota gratis 10.000 neurons/hari per akun;
 * habis → HTTP 429 error 3036. TTS/video tidak disediakan preset ini.
 */
class CloudflareAdapter {
  constructor(private cfg: MediaConfig, private key: string) {}
  private base(): string { return this.cfg.baseUrl ?? 'https://api.cloudflare.com/client/v4'; }

  async image(prompt: string): Promise<GeneratedBytes> {
    if (!this.cfg.cfAccountId) {
      throw new Error('Cloudflare Account ID belum diisi di Pengaturan → Media');
    }
    const res = await fetch(`${this.base()}/accounts/${this.cfg.cfAccountId}/ai/run/${this.cfg.imageModel}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, steps: 4 }),
      signal: AbortSignal.timeout(180_000),
    });
    const contentType = res.headers.get('content-type') ?? '';
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { errors?: { code?: number; message?: string }[] };
      const code = body.errors?.[0]?.code;
      if (res.status === 429 || code === 3036) {
        throw new Error('kuota gratis Cloudflare hari ini habis, reset 00:00 UTC');
      }
      throw new Error(`Cloudflare Workers AI HTTP ${res.status}: ${String(body.errors?.[0]?.message ?? '').slice(0, 200)}`);
    }
    if (contentType.startsWith('image/')) {
      const data = Buffer.from(await res.arrayBuffer());
      if (data.length > MAX_ATTACHMENT_BYTES) throw new Error('hasil media melebihi batas 25MB');
      const mimeType = contentType.split(';')[0];
      return { data, mimeType, name: `gambar.${extForMime(mimeType)}` };
    }
    const body = (await res.json().catch(() => ({}))) as { result?: { image?: string } };
    if (body.result?.image) {
      return { data: Buffer.from(body.result.image, 'base64'), mimeType: 'image/jpeg', name: 'gambar.jpg' };
    }
    throw new Error('Cloudflare tidak mengembalikan gambar');
  }

  async voice(): Promise<GeneratedBytes> {
    throw new Error('preset Cloudflare hanya untuk gambar — pakai TTS lokal Piper atau provider fal/OpenAI-compatible untuk suara');
  }

  async videoStart(): Promise<VideoJobRef> {
    throw new Error('preset Cloudflare hanya untuk gambar — video butuh provider fal/OpenAI-compatible');
  }

  async videoPoll(): Promise<'pending' | GeneratedBytes> {
    throw new Error('preset Cloudflare tidak mendukung video');
  }
}

export interface GenerateInput {
  workspaceId: string;
  roomId: string;
  senderId: string;
  kind: MediaKind;
  prompt: string;
}

export interface GenerateResult {
  status: 'done' | 'processing';
  attachment?: Attachment;
  jobId?: string;
}

type Poster = (roomId: string, senderId: string, parts: Part[]) => Promise<void>;

const KIND_LABEL: Record<MediaKind, string> = { image: 'Gambar', voice: 'Suara', video: 'Video' };

export class MediaService {
  private timer: ReturnType<typeof setInterval> | null = null;
  private polling = false;

  private localTts: LocalTts | null = null;

  constructor(
    private db: Db,
    private vault: Vault,
    private root: string,
    private poster: Poster,
  ) {}

  private tts(): LocalTts {
    if (!this.localTts) {
      const root = process.env.ASTAMESH_TTS_ROOT ?? join(dirname(this.root), 'tts-models');
      this.localTts = new LocalTts(root);
    }
    return this.localTts;
  }

  start(): void {
    if (this.timer) return;
    const ms = Number(process.env.ASTAMESH_MEDIA_POLL_MS ?? 20_000);
    this.timer = setInterval(() => { void this.pollJobs(); }, Math.max(1000, ms));
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async adapter(workspaceId: string): Promise<FalAdapter | OpenAiAdapter | CloudflareAdapter> {
    const cfg = await getMediaConfig(this.db, this.vault, workspaceId);
    const key = await this.vault.getSecret(this.db, null, KEY_NAME(workspaceId));
    if (!key) {
      throw new Error('provider media belum dikonfigurasi: isi API key di Pengaturan → Media (BYO key milik workspace)');
    }
    if (cfg.provider === 'openai') return new OpenAiAdapter(cfg, key);
    if (cfg.provider === 'cloudflare') return new CloudflareAdapter(cfg, key);
    return new FalAdapter(cfg, key);
  }

  async generate(input: GenerateInput): Promise<GenerateResult> {
    const prompt = input.prompt.trim();
    if (!prompt) throw new Error('prompt kosong');
    // TTS lokal Piper tidak butuh key provider.
    if (input.kind === 'voice') {
      const cfg = await getMediaConfig(this.db, this.vault, input.workspaceId);
      if (cfg.ttsSource === 'local') {
        const bytes = await this.tts().synthesize(prompt, cfg.ttsVoice);
        const att = await saveAttachment(this.db, this.root, {
          workspaceId: input.workspaceId,
          roomId: input.roomId,
          uploaderId: input.senderId,
          name: bytes.name,
          mimeType: bytes.mimeType,
          data: bytes.data,
          source: 'generated',
        });
        await this.poster(input.roomId, input.senderId, [
          { type: 'text', text: `${KIND_LABEL.voice} selesai dibuat.` },
          filePart(att),
        ]);
        return { status: 'done', attachment: att };
      }
    }
    const adapter = await this.adapter(input.workspaceId);
    if (input.kind === 'video') {
      const ref = await adapter.videoStart(prompt);
      const cfg = await getMediaConfig(this.db, this.vault, input.workspaceId);
      const jobId = uuidv7();
      await this.db.run(
        `INSERT INTO media_jobs (id, workspace_id, room_id, sender_id, kind, prompt, provider, external_id, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'video', ?, ?, ?, 'pending', ?, ?)`,
        [jobId, input.workspaceId, input.roomId, input.senderId, prompt, cfg.provider, JSON.stringify(ref), nowIso(), nowIso()],
      );
      return { status: 'processing', jobId };
    }
    const bytes = input.kind === 'image' ? await adapter.image(prompt) : await adapter.voice(prompt);
    const att = await saveAttachment(this.db, this.root, {
      workspaceId: input.workspaceId,
      roomId: input.roomId,
      uploaderId: input.senderId,
      name: bytes.name,
      mimeType: bytes.mimeType,
      data: bytes.data,
      source: 'generated',
    });
    await this.poster(input.roomId, input.senderId, [
      { type: 'text', text: `${KIND_LABEL[input.kind]} selesai dibuat.` },
      filePart(att),
    ]);
    return { status: 'done', attachment: att };
  }

  async pollJobs(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const rows = (await this.db.all(
        "SELECT * FROM media_jobs WHERE status = 'pending' AND (next_retry_at IS NULL OR next_retry_at <= ?) ORDER BY created_at ASC LIMIT 20",
        [nowIso()],
      )) as Record<string, unknown>[];
      for (const row of rows) {
        await this.pollOne(row);
      }
    } finally {
      this.polling = false;
    }
  }

  private async pollOne(row: Record<string, unknown>): Promise<void> {
    const jobId = String(row.id);
    const workspaceId = String(row.workspace_id);
    const roomId = String(row.room_id);
    const senderId = String(row.sender_id);
    try {
      const adapter = await this.adapter(workspaceId);
      const ref = JSON.parse(String(row.external_id ?? '{}')) as VideoJobRef;
      const result = await adapter.videoPoll(ref);
      if (result === 'pending') {
        await this.db.run('UPDATE media_jobs SET updated_at = ? WHERE id = ?', [nowIso(), jobId]);
        return;
      }
      const att = await saveAttachment(this.db, this.root, {
        workspaceId,
        roomId,
        uploaderId: senderId,
        name: result.name,
        mimeType: result.mimeType,
        data: result.data,
        source: 'generated',
      });
      const done = await this.db.run(
        "UPDATE media_jobs SET status = 'done', attachment_id = ?, next_retry_at = NULL, updated_at = ? WHERE id = ? AND status = 'pending'",
        [att.id, nowIso(), jobId],
      );
      // Instance lain sudah menyelesaikan job ini: jangan poster ganda.
      if (!done.changes) return;
      await this.poster(roomId, senderId, [
        { type: 'text', text: 'Video selesai dibuat.' },
        filePart(att),
      ]);
    } catch (err) {
      const message = String((err as Error)?.message ?? err).slice(0, 300);
      // Kegagalan poll sesaat (provider/jaringan) dicoba lagi dengan
      // backoff; status failed + poster hanya sesudah batas percobaan.
      const attempts = Number(row.attempts ?? 0) + 1;
      if (attempts < MAX_MEDIA_ATTEMPTS) {
        await this.db.run(
          "UPDATE media_jobs SET attempts = ?, next_retry_at = ?, error = ?, updated_at = ? WHERE id = ? AND status = 'pending'",
          [attempts, retryAtIso(nowIso(), attempts - 1), message, nowIso(), jobId],
        );
        return;
      }
      const failed = await this.db.run(
        "UPDATE media_jobs SET status = 'failed', attempts = ?, next_retry_at = NULL, error = ?, updated_at = ? WHERE id = ? AND status = 'pending'",
        [attempts, message, nowIso(), jobId],
      );
      if (!failed.changes) return;
      await this.poster(roomId, senderId, [{ type: 'text', text: `Generate video gagal: ${message}` }]).catch(() => undefined);
    }
  }
}
