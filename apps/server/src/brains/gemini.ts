// Gemini generateContent brain (streaming + function calling loop).
import type {
  Brain,
  BrainCapabilities,
  BrainContext,
  BrainEvent,
  QuotaSnapshot,
} from '@astamesh/core';
import { geminiTools, historyToChat, sseJson } from './shared.js';

export interface GeminiConfig {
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
    const chat = historyToChat(ctx);
    const system = chat.find((m) => m.role === 'system')?.content ?? '';
    const contents: Record<string, unknown>[] = chat
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));
    if (contents.length === 0) contents.push({ role: 'user', parts: [{ text: '(mulai)' }] });
    const tools = geminiTools(ctx.tools);
    const base = (this.cfg.baseUrl ?? 'https://generativelanguage.googleapis.com').replace(/\/$/, '');
    let tokensIn = 0;
    let tokensOut = 0;

    for (let iter = 0; iter < 5; iter++) {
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
          signal: ctx.signal,
        });
      } catch (err) {
        yield { type: 'brain.error', message: `gagal menghubungi Gemini: ${String(err)}` };
        return;
      }
      if (!res.ok || !res.body) {
        const body = await res.text().catch(() => '');
        yield { type: 'brain.error', message: `Gemini HTTP ${res.status}: ${body.slice(0, 300)}` };
        return;
      }

      const functionCalls: { name: string; args: Record<string, unknown> }[] = [];
      const modelParts: Record<string, unknown>[] = [];
      for await (const payload of sseJson(res.body)) {
        const p = payload as {
          candidates?: {
            content?: {
              parts?: { text?: string; functionCall?: { name?: string; args?: Record<string, unknown> } }[];
            };
          }[];
          usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
        };
        if (p.usageMetadata) {
          tokensIn = p.usageMetadata.promptTokenCount ?? tokensIn;
          tokensOut = p.usageMetadata.candidatesTokenCount ?? tokensOut;
        }
        const parts = p.candidates?.[0]?.content?.parts ?? [];
        for (const part of parts) {
          if (part.text) {
            modelParts.push({ text: part.text });
            yield { type: 'brain.delta', text: part.text };
          }
          if (part.functionCall?.name) {
            const fc = { name: part.functionCall.name, args: part.functionCall.args ?? {} };
            functionCalls.push(fc);
            modelParts.push({ functionCall: fc });
          }
        }
      }

      if (functionCalls.length === 0) {
        yield { type: 'brain.done', usage: { tokensIn, tokensOut } };
        return;
      }

      contents.push({ role: 'model', parts: modelParts });
      const responseParts: Record<string, unknown>[] = [];
      for (const fc of functionCalls) {
        yield { type: 'brain.tool_call', callId: `gemini-${fc.name}`, name: fc.name, args: fc.args };
        const result = await ctx.callTool(fc.name, fc.args);
        responseParts.push({
          functionResponse: { name: fc.name, response: { result: JSON.stringify(result).slice(0, 4000) } },
        });
      }
      contents.push({ role: 'user', parts: responseParts });
    }
    yield { type: 'brain.error', message: 'tool loop melebihi 5 iterasi' };
  }
}
