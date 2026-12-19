// OpenAI-compatible brain: OpenAI, OpenRouter, DeepSeek, Qwen (DashScope), Ollama /v1, 9Router, LM Studio…
// Streaming SSE + tool-calling loop (max 5 iterations).
import type {
  Brain,
  BrainCapabilities,
  BrainContext,
  BrainEvent,
  QuotaSnapshot,
} from '@astamesh/core';
import {
  BrainDeadline,
  buildToolNameMap,
  historyToChat,
  openAiTools,
  sseJson,
  type BrainTimeoutOptions,
  type ChatMessage,
} from './shared.js';

export interface OpenAiCompatConfig extends BrainTimeoutOptions {
  baseUrl: string;
  model: string;
  apiKey?: string;
  temperature?: number;
  maxTokens?: number;
  /** DeepSeek thinking mode off (body `thinking: {type:'disabled'}`). */
  disableThinking?: boolean;
  /** Kirim lampiran gambar sebagai image_url. Matikan untuk model teks saja. */
  vision?: boolean;
  /** Maks putaran eksekusi tool per run (default 5; ASTA Free 4). */
  maxToolRounds?: number;
  /** Cap estimasi token prompt; hasil tool terpanjang dipangkas lebih dulu. */
  contextCapTokens?: number;
  /** Batas karakter satu hasil tool sebelum pemangkasan konteks. */
  toolResultMaxChars?: number;
}

const TOOL_TRIM_SUFFIX = '\n[hasil tool dipangkas agar muat konteks]';

function estimateMessageTokens(messages: Record<string, unknown>[]): number {
  return Math.ceil(JSON.stringify(messages).length / 4);
}

/**
 * Jaga prompt tetap dalam cap dengan memangkas hasil tool terpanjang
 * lebih dulu. Pesan sistem dan percakapan pengguna tidak disentuh.
 */
export function pruneToolResultsForContext(
  messages: Record<string, unknown>[],
  capTokens: number | undefined,
): void {
  if (!capTokens || capTokens <= 0) return;
  while (estimateMessageTokens(messages) > capTokens) {
    let longest: Record<string, unknown> | null = null;
    let longestLen = 240;
    for (const m of messages) {
      if (m.role !== 'tool' || typeof m.content !== 'string') continue;
      if (m.content.length > longestLen) {
        longest = m;
        longestLen = m.content.length;
      }
    }
    if (!longest || typeof longest.content !== 'string') return;
    const excessChars = (estimateMessageTokens(messages) - capTokens) * 4;
    const nextLen = Math.max(240, longest.content.length - excessChars - TOOL_TRIM_SUFFIX.length);
    if (nextLen >= longest.content.length) return;
    longest.content = longest.content.slice(0, nextLen) + TOOL_TRIM_SUFFIX;
  }
}

/**
 * Normalize a user-entered base URL into the chat-completions endpoint.
 * Accepts the bare host (https://api.deepseek.com), a versioned base
 * (https://api.deepseek.com/v1), or the full endpoint
 * (https://api.deepseek.com/chat/completions) without doubling the path.
 */
export function chatCompletionsUrl(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/.test(base)) return base;
  return `${base}/chat/completions`;
}

/** Turn a provider error body into a short, readable room message. */
export function summarizeProviderError(status: number, bodyText: string): string {
  let detail = '';
  try {
    const parsed = JSON.parse(bodyText) as { error?: { message?: string } | string; message?: string };
    detail =
      (typeof parsed.error === 'object' ? parsed.error?.message : parsed.error) ??
      parsed.message ??
      '';
  } catch {
    detail = bodyText;
  }
  detail = detail.replace(/\s+/g, ' ').trim().slice(0, 160);
  const lower = detail.toLowerCase();
  let summary: string;
  if (status === 404) summary = 'endpoint tidak ditemukan — periksa Base URL';
  else if (status === 400 && (lower.includes('function.name') || lower.includes('tools') || lower.includes('pattern')))
    summary = 'nama tool ditolak provider';
  else if (status === 401 || status === 403) summary = 'API key ditolak provider';
  else if (status === 429) summary = 'provider membatasi laju permintaan (rate limit)';
  else if (status >= 500) summary = 'provider sedang bermasalah';
  else summary = 'permintaan ditolak provider';
  return `endpoint HTTP ${status}: ${summary}${detail ? ` (${detail})` : ''}`;
}

interface ToolCallAcc {
  id: string;
  name: string;
  argsText: string;
}

export class OpenAiCompatBrain implements Brain {
  readonly type = 'openai-compat';
  constructor(private cfg: OpenAiCompatConfig) {}

  capabilities(): BrainCapabilities {
    return { streaming: true, tools: true };
  }

  async quota(): Promise<QuotaSnapshot | null> {
    return null;
  }

  async *run(ctx: BrainContext): AsyncIterable<BrainEvent> {
    const nameMap = buildToolNameMap(ctx.tools);
    const providerToolNames = ctx.tools.map((t) => nameMap.toProvider.get(t.name) ?? t.name);
    const messages: Record<string, unknown>[] = (await historyToChat(ctx, 30, providerToolNames, { vision: this.cfg.vision !== false })).map(
      (m: ChatMessage) => (m.images?.length
        ? {
            role: m.role,
            content: [
              { type: 'text', text: m.content },
              ...m.images.map((img) => ({ type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.base64}` } })),
            ],
          }
        : { role: m.role, content: m.content }),
    );
    const tools = (await openAiTools(ctx.tools, nameMap));
    const url = (await chatCompletionsUrl(this.cfg.baseUrl));
    // Measured provider usage vs chars/4 fallback, tracked per iteration:
    // an iteration whose stream carries no usage chunk is estimated.
    let tokensIn = 0;
    let tokensOut = 0;
    let estTokensIn = 0;
    let estTokensOut = 0;

    const maxToolRounds = Math.max(0, Math.floor(this.cfg.maxToolRounds ?? 5));
    let toolRounds = 0;
    // Timeout keras: provider yang menggantung tidak boleh mengunci
    // antrean ruang selamanya (total 120 dtk, idle SSE 30 dtk).
    const deadline = new BrainDeadline(ctx.signal, this.cfg);
    try {
    for (;;) {
      pruneToolResultsForContext(messages, this.cfg.contextCapTokens);
      deadline.touch();
      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(this.cfg.apiKey ? { authorization: `Bearer ${this.cfg.apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: this.cfg.model,
            messages,
            stream: true,
            stream_options: { include_usage: true },
            ...(tools.length > 0 ? { tools, tool_choice: 'auto' } : {}),
            ...(this.cfg.temperature !== undefined ? { temperature: this.cfg.temperature } : {}),
            ...(this.cfg.maxTokens !== undefined ? { max_tokens: this.cfg.maxTokens } : {}),
            ...(this.cfg.disableThinking ? { thinking: { type: 'disabled' } } : {}),
          }),
          signal: deadline.signal,
        });
      } catch (err) {
        yield { type: 'brain.error', message: deadline.timeoutMessage('endpoint') ?? `gagal menghubungi endpoint: ${String(err)}` };
        return;
      }
      if (!res.ok || !res.body) {
        const body = await res.text().catch(() => '');
        yield { type: 'brain.error', message: summarizeProviderError(res.status, body) };
        return;
      }

      const toolCalls = new Map<number, ToolCallAcc>();
      let assistantText = '';
      let assistantReasoning = '';
      // Providers report usage once per request (final chunk, choices may
      // be empty). DeepSeek also sends prompt_cache_hit_tokens; the measured
      // prompt/completion counts are what we record.
      let iterUsage: { prompt: number; completion: number } | null = null;

      try {
      for await (const payload of sseJson(res.body, () => deadline.touch())) {
        const p = payload as {
          choices?: {
            delta?: {
              content?: string;
              reasoning_content?: string;
              tool_calls?: {
                index: number;
                id?: string;
                function?: { name?: string; arguments?: string };
              }[];
            };
            finish_reason?: string | null;
          }[];
          usage?: {
            prompt_tokens?: number;
            completion_tokens?: number;
            total_tokens?: number;
            prompt_cache_hit_tokens?: number;
          } | null;
        };
        if (p.usage) {
          iterUsage = {
            prompt: p.usage.prompt_tokens ?? 0,
            completion: p.usage.completion_tokens ?? 0,
          };
        }
        const choice = p.choices?.[0];
        if (!choice) continue;
        const delta = choice.delta;
        // Thinking-mode reasoning (DeepSeek V4 default) is kept for the tool
        // loop only — never streamed to the room as the answer.
        if (delta?.reasoning_content) assistantReasoning += delta.reasoning_content;
        if (delta?.content) {
          assistantText += delta.content;
          yield { type: 'brain.delta', text: delta.content };
        }
        for (const tc of delta?.tool_calls ?? []) {
          const acc = toolCalls.get(tc.index) ?? { id: tc.id ?? `call-${tc.index}`, name: '', argsText: '' };
          if (tc.id) acc.id = tc.id;
          if (tc.function?.name) acc.name += tc.function.name;
          if (tc.function?.arguments) acc.argsText += tc.function.arguments;
          toolCalls.set(tc.index, acc);
        }
      }
      } catch (err) {
        const tm = deadline.timeoutMessage('endpoint');
        if (!tm) throw err;
        yield { type: 'brain.error', message: tm };
        return;
      }

      if (iterUsage) {
        tokensIn += iterUsage.prompt;
        tokensOut += iterUsage.completion;
      } else {
        // Provider sent no usage chunk: estimate this iteration (chars/4).
        estTokensIn += Math.ceil(JSON.stringify(messages).length / 4);
        estTokensOut += Math.ceil((assistantText.length + assistantReasoning.length) / 4);
      }

      // Tool loop berjalan bila provider mengirim tool_calls, apa pun
      // finish_reason-nya (sebagian gateway mengembalikan 'stop'
      // bersama tool_calls; mengabaikannya membuang panggilan tool).
      if (toolCalls.size === 0) {
        yield {
          type: 'brain.done',
          usage: {
            tokensIn,
            tokensOut,
            estTokensIn,
            estTokensOut,
            estimated: estTokensIn + estTokensOut > 0,
          },
        };
        return;
      }
      if (toolRounds >= maxToolRounds) {
        yield { type: 'brain.error', message: `tool loop melebihi ${maxToolRounds} putaran` };
        return;
      }

      // Tool loop: record assistant tool calls, execute, append results.
      // DeepSeek thinking mode requires reasoning_content to be passed back
      // on the assistant message that carries tool_calls.
      const calls = [...toolCalls.values()];
      messages.push({
        role: 'assistant',
        content: assistantText || null,
        ...(assistantReasoning ? { reasoning_content: assistantReasoning } : {}),
        tool_calls: calls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: c.argsText },
        })),
      });
      for (const call of calls) {
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(call.argsText || '{}') as Record<string, unknown>;
        } catch {
          args = {};
        }
        const originalName = (await nameMap.fromProvider.get(call.name)) ?? call.name;
        yield { type: 'brain.tool_call', callId: call.id, name: originalName, args };
        const result = await ctx.callTool(originalName, args);
        // Waktu eksekusi tool bukan diam provider: geser tenggat idle.
        deadline.touch();
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify(result).slice(0, this.cfg.toolResultMaxChars ?? 4000),
        });
      }
      toolRounds++;
    }
    } finally {
      deadline.dispose(ctx.signal);
    }
  }
}
