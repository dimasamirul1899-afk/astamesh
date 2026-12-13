// OpenAI-compatible brain: OpenAI, OpenRouter, Ollama /v1, 9Router, LM Studio…
// Streaming SSE + tool-calling loop (max 5 iterations).
import type {
  Brain,
  BrainCapabilities,
  BrainContext,
  BrainEvent,
  QuotaSnapshot,
} from '@astamesh/core';
import { historyToChat, openAiTools, sseJson, type ChatMessage } from './shared.js';

export interface OpenAiCompatConfig {
  baseUrl: string;
  model: string;
  apiKey?: string;
  temperature?: number;
  maxTokens?: number;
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
    const messages: Record<string, unknown>[] = historyToChat(ctx).map((m: ChatMessage) => ({
      role: m.role,
      content: m.content,
    }));
    const tools = openAiTools(ctx.tools);
    let tokensIn = 0;
    let tokensOut = 0;

    for (let iter = 0; iter < 5; iter++) {
      let res: Response;
      try {
        res = await fetch(`${this.cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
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
          }),
          signal: ctx.signal,
        });
      } catch (err) {
        yield { type: 'brain.error', message: `gagal menghubungi endpoint: ${String(err)}` };
        return;
      }
      if (!res.ok || !res.body) {
        const body = await res.text().catch(() => '');
        yield { type: 'brain.error', message: `endpoint HTTP ${res.status}: ${body.slice(0, 300)}` };
        return;
      }

      const toolCalls = new Map<number, ToolCallAcc>();
      let assistantText = '';
      let finishReason: string | null = null;

      for await (const payload of sseJson(res.body)) {
        const p = payload as {
          choices?: {
            delta?: {
              content?: string;
              tool_calls?: {
                index: number;
                id?: string;
                function?: { name?: string; arguments?: string };
              }[];
            };
            finish_reason?: string | null;
          }[];
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        if (p.usage) {
          tokensIn += p.usage.prompt_tokens ?? 0;
          tokensOut += p.usage.completion_tokens ?? 0;
        }
        const choice = p.choices?.[0];
        if (!choice) continue;
        if (choice.finish_reason) finishReason = choice.finish_reason;
        const delta = choice.delta;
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

      if (toolCalls.size === 0 || finishReason !== 'tool_calls') {
        yield { type: 'brain.done', usage: { tokensIn, tokensOut } };
        return;
      }

      // Tool loop: record assistant tool calls, execute, append results.
      const calls = [...toolCalls.values()];
      messages.push({
        role: 'assistant',
        content: assistantText || null,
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
        yield { type: 'brain.tool_call', callId: call.id, name: call.name, args };
        const result = await ctx.callTool(call.name, args);
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify(result).slice(0, 4000),
        });
      }
    }
    yield { type: 'brain.error', message: 'tool loop melebihi 5 iterasi' };
  }
}
