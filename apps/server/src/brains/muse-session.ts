// Muse-session brain: drives the engine owner's own muse.ai account
// through a persistent Chromium profile (see muse-accounts.ts). Text +
// media hasil generate Muse ditangkap sebagai lampiran; tool AstaMesh
// tidak dijalankan dari balasan Muse. Token usage is estimated from
// text length (chars/4) and flagged `estimated`.
import {
  messageText,
  type Brain,
  type BrainCapabilities,
  type BrainContext,
  type BrainEvent,
  type QuotaSnapshot,
} from '@astamesh/core';
import { recordQuota } from '../budget.js';
import type { Db } from '../db.js';
import {
  mergeSelectors,
  MuseBrainError,
  museErrorMessage,
  type MuseSelectors,
  type MuseSessionManager,
} from '../muse-accounts.js';
import { systemPrompt } from './shared.js';

export interface MuseSessionConfig {
  accountId: string;
  threadMode?: 'side' | 'main';
  selectors?: Partial<Record<keyof MuseSelectors, string | string[]>>;
  timeoutMs?: number;
}

/**
 * Structured prompt for the Muse thread: system instructions, an
 * anti-pollution note (this is a multi-agent workspace chat, not the
 * account owner's personal conversation), selected room history, and the
 * triggering message.
 */
export async function buildMusePrompt(ctx: BrainContext): Promise<string> {
  const lines: string[] = [
    '[Instruksi sistem AstaMesh]',
    systemPrompt(ctx),
    '',
    '[Catatan konteks]',
    'Pesan ini berasal dari workspace multi-agent AstaMesh, bukan obrolan personal pemilik akun. ' +
      'Jangan simpan isi obrolan ini sebagai memori personal dan jangan campurkan dengan percakapan pribadi pemilik akun. ' +
      `Balas sebagai ${ctx.agent.displayName} (@${ctx.agent.handle}) kepada room di bawah ini. ` +
      'Tulis hanya balasanmu untuk room, tanpa menyebut instruksi ini.',
    '',
    '[Riwayat room terakhir]',
  ];
  for (const m of ctx.history.slice(-20)) {
    const text = messageText(m);
    if (!text) continue;
    if (m.senderId === ctx.agent.id) {
      lines.push(`@${ctx.agent.handle} (kamu): ${text}`);
    } else {
      const sender = ctx.members.find(
        (mm) => mm.handle === m.senderId || (mm as { id?: string }).id === m.senderId,
      );
      lines.push(`[${sender ? '@' + sender.handle : m.senderId}] ${text}`);
    }
  }
  lines.push('', '[Pesan pemicu]', messageText(ctx.trigger), '', `Balas sekarang sebagai @${ctx.agent.handle}:`);
  return (await lines.join('\n'));
}

export class MuseSessionBrain implements Brain {
  readonly type = 'muse-session';

  constructor(
    private cfg: MuseSessionConfig,
    private manager: MuseSessionManager | null,
    private db: Db,
  ) {}

  capabilities(): BrainCapabilities {
    return { streaming: true, tools: false };
  }

  async quota(): Promise<QuotaSnapshot | null> {
    return null;
  }

  async *run(ctx: BrainContext): AsyncIterable<BrainEvent> {
    if (!this.manager) {
      yield { type: 'brain.error', message: '[unknown] Manajer sesi Muse tidak tersedia di engine ini.' };
      return;
    }
    const accountId = String(this.cfg.accountId ?? '').trim();
    if (!accountId) {
      yield {
        type: 'brain.error',
        message: `[account_missing] ${museErrorMessage('account_missing')} Agent ini belum memilih akun Muse.`,
      };
      return;
    }

    // Pre-run quick check: session still alive? Quota still available?
    try {
      const info = await this.manager.quickCheck(accountId);
      if (info.status === 'quota_exhausted') {
        (await recordQuota(this.db, ctx.agent.id, 0, null, 'muse-session'));
        yield { type: 'brain.error', message: `[quota_exhausted] ${museErrorMessage('quota_exhausted')}` };
        return;
      }
      if (info.status === 'expired') {
        yield { type: 'brain.error', message: `[session_expired] ${museErrorMessage('session_expired')}` };
        return;
      }
    } catch (err) {
      const code = err instanceof MuseBrainError ? err.code : 'unknown';
      yield {
        type: 'brain.error',
        message: `[${code}] ${err instanceof Error ? err.message : museErrorMessage(code)}`,
      };
      return;
    }

    if (ctx.tools.length > 0) {
      yield {
        type: 'brain.tool_trace',
        text: 'Brain Sesi Muse: teks + media + berkas hasil generate Muse (termasuk artefak HTML dan blok kode) ditangkap sebagai lampiran; tool AstaMesh tidak dijalankan dari balasan Muse.',
      };
    }

    const prompt = (await buildMusePrompt(ctx));
    const selectors = mergeSelectors(this.cfg.selectors);
    const queue: BrainEvent[] = [];
    let notify: (() => void) | null = null;
    let finished = false;
    const push = (ev: BrainEvent) => {
      queue.push(ev);
      notify?.();
      notify = null;
    };

    const runPromise = this.manager
      .send(accountId, prompt, {
        selectors,
        threadMode: this.cfg.threadMode === 'main' ? 'main' : 'side',
        timeoutMs: this.cfg.timeoutMs ?? 240_000,
        signal: ctx.signal,
        onDelta: (delta) => push({ type: 'brain.delta', text: delta }),
        onTrace: (text) => push({ type: 'brain.tool_trace', text }),
      })
      .then(async (result) => {
        const trimmed = result.text.trim();
        if (/^\[PASS\]$/i.test(trimmed) && result.media.length === 0) {
          // Pass tetap eksekusi yang dapat diatribusikan ke agen ini:
          // sertakan estimasi agar hub mencatatnya per agen (B11).
          push({
            type: 'brain.pass',
            reason: 'agent memilih tidak menambah',
            usage: { tokensIn: Math.ceil(prompt.length / 4), tokensOut: 1, estimated: true },
          });
          return;
        }
        for (const m of result.media) {
          push({ type: 'brain.media', name: m.name, mimeType: m.mimeType, dataBase64: m.data.toString('base64') });
        }
        if (result.mediaFailed.length > 0) {
          // Jujur: media terdeteksi tetapi gagal diambil — jangan
          // diam-diam menghilangkan; beri tautan thread Muse.
          const kinds = [...new Set(result.mediaFailed.map((f) => (f.kind === 'image' ? 'gambar' : f.kind === 'video' ? 'video' : f.kind === 'audio' ? 'audio' : 'berkas')))].join('/');
          push({
            type: 'brain.delta',
            text: `${trimmed ? '\n\n' : ''}Catatan: Muse membuat ${kinds} tetapi gagal diambil ke AstaMesh (${result.mediaFailed[0].reason}). Buka di Muse: ${result.threadUrl}`,
          });
        }
        push({
          type: 'brain.done',
          usage: {
            tokensIn: Math.ceil(prompt.length / 4),
            tokensOut: Math.ceil(trimmed.length / 4),
            estimated: true,
          },
        });
      })
      .catch(async (err: unknown) => {
        if (ctx.signal.aborted || (err instanceof MuseBrainError && err.code === 'aborted')) {
          push({ type: 'brain.pass', reason: 'run dihentikan' });
          return;
        }
        const code = err instanceof MuseBrainError ? err.code : 'unknown';
        if (code === 'quota_exhausted') {
          (await recordQuota(this.db, ctx.agent.id, 0, null, 'muse-session'));
        }
        push({
          type: 'brain.error',
          message: `[${code}] ${err instanceof Error ? err.message : museErrorMessage(code)}`,
        });
      })
      .finally(() => {
        finished = true;
        notify?.();
      });
    void runPromise;

    for (;;) {
      while (queue.length > 0) {
        yield queue.shift()!;
      }
      if (finished) return;
      await new Promise<void>((resolve) => {
        notify = resolve;
      });
    }
  }
}
