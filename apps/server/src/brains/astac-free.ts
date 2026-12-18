// Brain agent gratis ASTAC (ASTA Free): DeepSeek Flash dengan kunci
// operator server-side, parameter terkunci (thinking mati, output maks
// 2.000 token, konteks 16 ribu token, maks 4 putaran tool). Setiap
// eksekusi melewati gerbang saldo ASTAC fail-closed dan melaporkan
// pemakaian riil ke bot untuk didebit.
import { messageText, uuidv7, type Brain, type BrainCapabilities, type BrainContext, type BrainEvent, type QuotaSnapshot } from '@astamesh/core';
import { ASTAC_CONTEXT_CAP_TOKENS, ASTAC_MAX_OUTPUT_TOKENS } from '../astac-bot.js';
import { ASTAC_MESSAGES, type AstacService } from '../astac-link.js';
import { OpenAiCompatBrain } from './openai-compat.js';

const SYSTEM_ALLOWANCE_TOKENS = 900;

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Potong konteks agar estimasi token chat ≤ cap: buang pesan tertua
 * lebih dulu (pesan pemicu selalu dipertahankan), lalu pangkas memori
 * dari belakang. Fungsi murni agar mudah dites.
 */
export function truncateContext(ctx: BrainContext, capTokens = ASTAC_CONTEXT_CAP_TOKENS): BrainContext {
  const budget = Math.max(500, capTokens - SYSTEM_ALLOWANCE_TOKENS);
  const memory = [...ctx.memory];
  const history = [...ctx.history];
  const attachmentTokens = (ctx.attachments ?? []).reduce(
    (sum, a) => sum + estimateTokens(a.textExcerpt ?? ''),
    0,
  );
  const toolTokens = estimateTokens(JSON.stringify(ctx.tools));
  const total = () =>
    history.reduce((sum, m) => sum + estimateTokens(messageText(m)), 0) +
    memory.reduce((sum, m) => sum + estimateTokens(m.text), 0) +
    attachmentTokens +
    toolTokens;
  while (history.length > 1 && total() > budget) history.shift();
  while (memory.length > 0 && total() > budget) memory.pop();
  // Pesan pemicu tunggal yang sangat panjang tetap dipangkas isinya oleh
  // provider; di sini cukup pastikan tidak ada yang lain ikut terbawa.
  // Tools dipertahankan; hasil tool dipangkas OpenAiCompatBrain agar
  // prompt tetap dalam cap konteks.
  return { ...ctx, history, memory, tools: ctx.tools };
}

export class AstacFreeBrain implements Brain {
  readonly type = 'astac-free';

  constructor(private readonly astac: AstacService | null) {}

  capabilities(): BrainCapabilities {
    return { streaming: true, tools: true };
  }

  async quota(): Promise<QuotaSnapshot | null> {
    return null;
  }

  async *run(ctx: BrainContext): AsyncIterable<BrainEvent> {
    if (!this.astac) {
      yield { type: 'brain.delta', text: ASTAC_MESSAGES.botDown };
      yield { type: 'brain.done', usage: { tokensIn: 0, tokensOut: 0 } };
      return;
    }
    const gate = await this.astac.preflight(ctx.agent);
    if (!gate.ok) {
      yield { type: 'brain.delta', text: gate.message };
      yield { type: 'brain.done', usage: { tokensIn: 0, tokensOut: 0 } };
      return;
    }
    const operatorKey = this.astac.bot.operatorKey;
    if (!operatorKey) {
      yield { type: 'brain.delta', text: ASTAC_MESSAGES.operatorKeyMissing };
      yield { type: 'brain.done', usage: { tokensIn: 0, tokensOut: 0 } };
      return;
    }

    const inner = new OpenAiCompatBrain({
      baseUrl: this.astac.bot.deepseekBaseUrl,
      model: 'deepseek-flash',
      apiKey: operatorKey,
      maxTokens: ASTAC_MAX_OUTPUT_TOKENS,
      disableThinking: true,
      vision: false, // DeepSeek flash jalur gratis = teks; gambar jadi catatan metadata
      maxToolRounds: 4,
      contextCapTokens: ASTAC_CONTEXT_CAP_TOKENS,
      toolResultMaxChars: 8000,
    });
    const requestId = uuidv7();
    let usage: { tokensIn: number; tokensOut: number; estTokensIn?: number; estTokensOut?: number } | undefined;
    for await (const ev of (await inner.run(truncateContext(ctx)))) {
      if (ev.type === 'brain.done') usage = ev.usage;
      if (ev.type === 'brain.pass' && ev.usage) usage = ev.usage;
      yield ev;
    }
    if (usage) {
      const promptTokens = usage.tokensIn > 0 ? usage.tokensIn : (usage.estTokensIn ?? 0);
      const completionTokens = usage.tokensOut > 0 ? usage.tokensOut : (usage.estTokensOut ?? 0);
      await this.astac.settleDebit({
        agent: ctx.agent,
        telegramId: gate.telegramId,
        requestId,
        promptTokens,
        completionTokens,
      });
    }
  }
}
