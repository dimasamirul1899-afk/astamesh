// Anthropic Messages API brain (native streaming + tool loop).
import type {
  Brain,
  BrainCapabilities,
  BrainContext,
  BrainEvent,
  QuotaSnapshot,
} from '@astamesh/core';
import { anthropicTools, BrainDeadline, buildToolNameMap, historyToChat, sseJson, type BrainTimeoutOptions } from './shared.js';

export interface AnthropicConfig extends BrainTimeoutOptions {
  model: string;
  apiKey?: string;
  baseUrl?: string;
  maxTokens?: number;
}

interface Block {
  type: string;
  id?: string;
  name?: string;
  text?: string;
  inputJson?: string;
}

export class AnthropicBrain implements Brain {
  readonly type = 'anthropic';
  constructor(private cfg: AnthropicConfig) {}

  capabilities(): BrainCapabilities {
    return { streaming: true, tools: true };
  }

  async quota(): Promise<QuotaSnapshot | null> {
    return null;
  }

  async *run(ctx: BrainContext): AsyncIterable<BrainEvent> {
    const chat = (await historyToChat(ctx, 30, undefined, { vision: true }));
    const system = chat.find((m) => m.role === 'system')?.content ?? '';
    const messages: Record<string, unknown>[] = chat
      .filter((m) => m.role !== 'system')
      .map((m) => (m.images?.length
        ? {
            role: m.role,
            content: [
              ...m.images.map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.mimeType, data: img.base64 } })),
              { type: 'text', text: m.content },
            ],
          }
        : { role: m.role, content: m.content }));
    if (messages.length === 0) messages.push({ role: 'user', content: '(mulai)' });
    const nameMap = buildToolNameMap(ctx.tools);
    const tools = anthropicTools(ctx.tools, nameMap);
    // Measured vs estimated, per iteration (see openai-compat).
    let tokensIn = 0;
    let tokensOut = 0;
    let estTokensIn = 0;
    let estTokensOut = 0;
    const base = (this.cfg.baseUrl ?? 'https://api.anthropic.com').replace(/\/$/, '');

    const deadline = new BrainDeadline(ctx.signal, this.cfg);
    try {
    for (let iter = 0; iter < 5; iter++) {
      deadline.touch();
      let res: Response;
      try {
        res = await fetch(`${base}/v1/messages`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'anthropic-version': '2023-06-01',
            ...(this.cfg.apiKey ? { 'x-api-key': this.cfg.apiKey } : {}),
          },
          body: JSON.stringify({
            model: this.cfg.model,
            max_tokens: this.cfg.maxTokens ?? 4096,
            system,
            messages,
            stream: true,
            ...(tools.length > 0 ? { tools } : {}),
          }),
          signal: deadline.signal,
        });
      } catch (err) {
        yield { type: 'brain.error', message: deadline.timeoutMessage('Anthropic') ?? `gagal menghubungi Anthropic: ${String(err)}` };
        return;
      }
      if (!res.ok || !res.body) {
        const body = await res.text().catch(() => '');
        yield { type: 'brain.error', message: `Anthropic HTTP ${res.status}: ${body.slice(0, 300)}` };
        return;
      }

      const blocks = new Map<number, Block>();
      let stopReason: string | null = null;
      // Anthropic usage: input_tokens on message_start; output_tokens is
      // cumulative within the message (message_start seeds it, each
      // message_delta carries the running total) — take the max per
      // iteration instead of summing deltas.
      let iterIn: number | null = null;
      let iterOut: number | null = null;
      let iterTextChars = 0;
      try {
      for await (const payload of sseJson(res.body, () => deadline.touch())) {
        const p = payload as {
          type?: string;
          index?: number;
          content_block?: { type?: string; id?: string; name?: string };
          delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: string };
          message?: { usage?: { input_tokens?: number; output_tokens?: number } };
          usage?: { output_tokens?: number };
        };
        if (p.type === 'message_start' && p.message?.usage) {
          iterIn = p.message.usage.input_tokens ?? 0;
          iterOut = Math.max(iterOut ?? 0, p.message.usage.output_tokens ?? 0);
        }
        if (p.type === 'content_block_start' && p.index !== undefined) {
          blocks.set(p.index, {
            type: p.content_block?.type ?? 'text',
            id: p.content_block?.id,
            name: p.content_block?.name,
            text: '',
            inputJson: '',
          });
        }
        if (p.type === 'content_block_delta' && p.index !== undefined) {
          const block = blocks.get(p.index);
          if (block) {
            if (p.delta?.type === 'text_delta' && p.delta.text) {
              block.text = (block.text ?? '') + p.delta.text;
              iterTextChars += p.delta.text.length;
              yield { type: 'brain.delta', text: p.delta.text };
            }
            if (p.delta?.type === 'input_json_delta' && p.delta.partial_json) {
              block.inputJson = (block.inputJson ?? '') + p.delta.partial_json;
            }
          }
        }
        if (p.type === 'message_delta') {
          if (p.delta?.stop_reason) stopReason = p.delta.stop_reason;
          if (p.usage?.output_tokens !== undefined) {
            iterOut = Math.max(iterOut ?? 0, p.usage.output_tokens);
          }
        }
      }
      } catch (err) {
        const tm = deadline.timeoutMessage('Anthropic');
        if (!tm) throw err;
        yield { type: 'brain.error', message: tm };
        return;
      }

      if (iterIn !== null || iterOut !== null) {
        tokensIn += iterIn ?? 0;
        tokensOut += iterOut ?? 0;
      } else {
        estTokensIn += Math.ceil((system.length + JSON.stringify(messages).length) / 4);
        estTokensOut += Math.ceil(iterTextChars / 4);
      }

      const toolUses = [...blocks.values()].filter((b) => b.type === 'tool_use');
      if (stopReason !== 'tool_use' || toolUses.length === 0) {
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

      const assistantContent: Record<string, unknown>[] = [];
      for (const b of blocks.values()) {
        if (b.type === 'text' && b.text) assistantContent.push({ type: 'text', text: b.text });
        if (b.type === 'tool_use') {
          let input: Record<string, unknown> = {};
          try {
            input = JSON.parse(b.inputJson || '{}') as Record<string, unknown>;
          } catch {
            input = {};
          }
          assistantContent.push({ type: 'tool_use', id: b.id, name: b.name, input });
        }
      }
      messages.push({ role: 'assistant', content: assistantContent });
      const results: Record<string, unknown>[] = [];
      for (const b of toolUses) {
        let input: Record<string, unknown> = {};
        try {
          input = JSON.parse(b.inputJson || '{}') as Record<string, unknown>;
        } catch {
          input = {};
        }
        const originalName = nameMap.fromProvider.get(b.name ?? '') ?? b.name ?? '';
        yield { type: 'brain.tool_call', callId: b.id ?? 'tool', name: originalName, args: input };
        const result = await ctx.callTool(originalName, input);
        deadline.touch();
        results.push({
          type: 'tool_result',
          tool_use_id: b.id,
          content: JSON.stringify(result).slice(0, 4000),
          is_error: !result.ok,
        });
      }
      messages.push({ role: 'user', content: results });
    }
    yield { type: 'brain.error', message: 'tool loop melebihi 5 iterasi' };
    } finally {
      deadline.dispose(ctx.signal);
    }
  }
}
