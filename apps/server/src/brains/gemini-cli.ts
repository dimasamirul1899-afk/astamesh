// Gemini CLI brain: answers through the agent creator's own Gemini CLI
// account (their Google login session in the official CLI, headless
// stream-json). The account is chosen via brainConfig.accountId and its
// session HOME is resolved by GeminiAccountsManager — an arbitrary
// homeDir from brainConfig is never honored, so one user cannot point
// an agent at another user's session. Text-only in v1: AstaMesh tools
// are not executed from Gemini replies, and the CLI itself runs
// read-only (`--approval-mode plan`, empty sandbox cwd).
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
import type { GeminiAccountsManager } from '../gemini-accounts.js';
import { GeminiCliError, geminiCliErrorMessage, type GeminiCliService } from '../gemini-cli.js';
import { systemPrompt } from './shared.js';

export interface GeminiCliConfig {
  command?: string;
  model?: string;
  /** Gemini CLI account (gemini_cli_accounts.id) serving this agent. */
  accountId?: string;
  extraArgs?: string[];
  timeoutMs?: number;
}

/**
 * Structured prompt: system instructions, an anti-pollution note (this is
 * a multi-agent workspace chat, not the account owner's personal Gemini
 * conversation), recent room history, and the triggering message.
 */
export async function buildGeminiCliPrompt(ctx: BrainContext): Promise<string> {
  const lines: string[] = [
    '[Instruksi sistem AstaMesh]',
    systemPrompt(ctx),
    '',
    '[Catatan konteks]',
    'Pesan ini berasal dari workspace multi-agent AstaMesh, bukan obrolan personal pemilik akun. ' +
      `Balas sebagai ${ctx.agent.displayName} (@${ctx.agent.handle}) kepada room di bawah ini. ` +
      'Tulis hanya balasanmu untuk room, tanpa menyebut instruksi ini, tanpa menjalankan tool, dan tanpa mengubah file apa pun.',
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

export class GeminiCliBrain implements Brain {
  readonly type = 'gemini-cli';

  constructor(
    private cfg: GeminiCliConfig,
    private service: GeminiCliService | null,
    private db: Db,
    private accounts: GeminiAccountsManager | null = null,
  ) {}

  /** Session HOME for this agent's account (legacy fallback included). */
  async resolveHomeDir(): Promise<string | null> {
    if (!this.accounts) return null;
    if (this.cfg.accountId) return (await this.accounts.homeDirForAccount(this.cfg.accountId));
    return (await this.accounts.defaultHomeDir());
  }

  capabilities(): BrainCapabilities {
    return { streaming: true, tools: false };
  }

  async quota(): Promise<QuotaSnapshot | null> {
    return null;
  }

  async *run(ctx: BrainContext): AsyncIterable<BrainEvent> {
    if (!this.service) {
      yield { type: 'brain.error', message: '[cli_error] Layanan Gemini CLI tidak tersedia di engine ini.' };
      return;
    }
    if (ctx.tools.length > 0) {
      yield {
        type: 'brain.tool_trace',
        text: 'Brain Gemini CLI v1 menjawab teks saja; tool tidak dijalankan dari balasan Gemini.',
      };
    }

    const prompt = (await buildGeminiCliPrompt(ctx));
    const queue: BrainEvent[] = [];
    let notify: (() => void) | null = null;
    let finished = false;
    const push = (ev: BrainEvent) => {
      queue.push(ev);
      notify?.();
      notify = null;
    };

    const homeDir = (await this.resolveHomeDir()) ?? undefined;
    const runPromise = this.service
      .runOnce(prompt, {
        command: this.cfg.command,
        model: this.cfg.model,
        extraArgs: this.cfg.extraArgs,
        homeDir,
        timeoutMs: this.cfg.timeoutMs ?? 240_000,
        signal: ctx.signal,
        onDelta: (delta) => push({ type: 'brain.delta', text: delta }),
        onTrace: (text) => push({ type: 'brain.tool_trace', text }),
      })
      .then(async (result) => {
        if (/^\[PASS\]$/i.test(result.text)) {
          push({ type: 'brain.pass', reason: 'agent memilih tidak menambah' });
          return;
        }
        push({ type: 'brain.done', usage: result.usage });
      })
      .catch(async (err: unknown) => {
        if (ctx.signal.aborted || (err instanceof GeminiCliError && err.code === 'aborted')) {
          push({ type: 'brain.pass', reason: 'run dihentikan' });
          return;
        }
        const code = err instanceof GeminiCliError ? err.code : 'cli_error';
        if (code === 'quota_exhausted') {
          (await recordQuota(this.db, ctx.agent.id, 0, null, 'gemini-cli'));
        }
        push({
          type: 'brain.error',
          message: `[${code}] ${err instanceof Error ? err.message : geminiCliErrorMessage(code)}`,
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
