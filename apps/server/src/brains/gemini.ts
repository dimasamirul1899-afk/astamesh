// Gemini generateContent brain (streaming + function calling loop).
import type {
  Brain,
  BrainCapabilities,
  BrainContext,
  BrainEvent,
  QuotaSnapshot,
} from '@astamesh/core';
import { BrainDeadline, buildToolNameMap, geminiTools, historyToChat, sseJson, type BrainTimeoutOptions } from './shared.js';

export interface GeminiConfig extends BrainTimeoutOptions {
  model: string;
  apiKey?: string;
  baseUrl?: string;
}

export class GeminiBrain implements Brain {
  readonly type = 'gemini';
  constructor(private cfg: GeminiConfig) {}

  capabilities(): BrainCapabilities {
    return { streaming: true, tools: true };
  }

  async quota(): Promise<QuotaSnapshot | null> {
    return null;
  }

  async *run(ctx: BrainContext): AsyncIterable<BrainEvent> {
    const chat = (await historyToChat(ctx, 30, undefined, { vision: true }));
    const system = chat.find((m) => m.role === 'system')?.content ?? '';
    const contents: Record<string, unknown>[] = chat
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [
          ...(m.images ?? []).map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.base64 } })),
          { text: m.content },
        ],
      }));
    if (contents.length === 0) contents.push({ role: 'user', parts: [{ text: '(mulai)' }] });
    const nameMap = buildToolNameMap(ctx.tools);
    const tools = geminiTools(ctx.tools, nameMap);
    const base = (this.cfg.baseUrl ?? 'https://generativelanguage.googleapis.com').replace(/\/$/, '');
    // Measured vs estimated, per iteration (see openai-compat).
    let tokensIn = 0;
    let tokensOut = 0;
    let estTokensIn = 0;
    let estTokensOut = 0;

    const deadline = new BrainDeadline(ctx.signal, this.cfg);
    try {
    for (let iter = 0; iter < 5; iter++) {
      deadline.touch();
      let res: Response;
      try {
        res = await fetch(`${base}/v1beta/models/${this.cfg.model}:streamGenerateContent?alt=sse`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(this.cfg.apiKey ? { 'x-goog-api-key': this.cfg.apiKey } : {}),
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents,
            ...(tools.length > 0 ? { tools } : {}),
          }),
          signal: deadline.signal,
        });
      } catch (err) {
        yield { type: 'brain.error', message: deadline.timeoutMessage('Gemini') ?? `gagal menghubungi Gemini: ${String(err)}` };
        return;
      }
      if (!res.ok || !res.body) {
        const body = await res.text().catch(() => '');
        yield { type: 'brain.error', message: `Gemini HTTP ${res.status}: ${body.slice(0, 300)}` };
        return;
      }

      const functionCalls: { name: string; args: Record<string, unknown> }[] = [];
      const modelParts: Record<string, unknown>[] = [];
      // usageMetadata is cumulative within one request; keep the last
      // values per iteration and add them once the stream ends.
      let iterIn: number | null = null;
      let iterOut: number | null = null;
      let iterTextChars = 0;
      try {
      for await (const payload of sseJson(res.body, () => deadline.touch())) {
        const p = payload as {
          candidates?: {
            content?: {
              parts?: { text?: string; functionCall?: { name?: string; args?: Record<string, unknown> } }[];
            };
          }[];
          usageMetadata?: {
            promptTokenCount?: number;
            candidatesTokenCount?: number;
            totalTokenCount?: number;
          };
        };
        if (p.usageMetadata) {
          iterIn = p.usageMetadata.promptTokenCount ?? iterIn;
          iterOut = p.usageMetadata.candidatesTokenCount ?? iterOut;
        }
        const parts = p.candidates?.[0]?.content?.parts ?? [];
        for (const part of parts) {
          if (part.text) {
            modelParts.push({ text: part.text });
            iterTextChars += part.text.length;
            yield { type: 'brain.delta', text: part.text };
          }
          if (part.functionCall?.name) {
            const fc = { name: part.functionCall.name, args: part.functionCall.args ?? {} };
            functionCalls.push(fc);
            modelParts.push({ functionCall: fc });
          }
        }
      }
      } catch (err) {
        const tm = deadline.timeoutMessage('Gemini');
        if (!tm) throw err;
        yield { type: 'brain.error', message: tm };
        return;
      }

      if (iterIn !== null || iterOut !== null) {
        tokensIn += iterIn ?? 0;
        tokensOut += iterOut ?? 0;
      } else {
        estTokensIn += Math.ceil((system.length + JSON.stringify(contents).length) / 4);
        estTokensOut += Math.ceil(iterTextChars / 4);
      }

      if (functionCalls.length === 0) {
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

      contents.push({ role: 'model', parts: modelParts });
      const responseParts: Record<string, unknown>[] = [];
      for (const fc of functionCalls) {
        const originalName = nameMap.fromProvider.get(fc.name) ?? fc.name;
        yield { type: 'brain.tool_call', callId: `gemini-${fc.name}`, name: originalName, args: fc.args };
        const result = await ctx.callTool(originalName, fc.args);
        deadline.touch();
        responseParts.push({
          functionResponse: { name: fc.name, response: { result: JSON.stringify(result).slice(0, 4000) } },
        });
      }
      contents.push({ role: 'user', parts: responseParts });
    }
    yield { type: 'brain.error', message: 'tool loop melebihi 5 iterasi' };
    } finally {
      deadline.dispose(ctx.signal);
    }
  }
}
