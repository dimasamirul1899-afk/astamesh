// Mock brain: deterministic scripted replies + tool traces for tests/demos.
import {
  messageText,
  type Brain,
  type BrainCapabilities,
  type BrainContext,
  type BrainEvent,
  type QuotaSnapshot,
} from '@astamesh/core';

export interface MockScriptEntry {
  /** Substring (case-insensitive) matched against the trigger text. */
  match?: string;
  reply: string;
  toolCalls?: { name: string; args: Record<string, unknown> }[];
  toolTrace?: string;
}

export interface MockConfig {
  script?: MockScriptEntry[];
  replies?: string[];
  defaultReply?: string;
  /** Pass when trigger.hop >= this value (bounds agent chains in tests). */
  passAfterHop?: number;
  delayMs?: number;
  chunkSize?: number;
}

export class MockBrain implements Brain {
  readonly type = 'mock';
  constructor(private cfg: MockConfig) {}

  capabilities(): BrainCapabilities {
    return { streaming: true, tools: true, maxContextTokens: 8192 };
  }

  async quota(): Promise<QuotaSnapshot | null> {
    return null;
  }

  async *run(ctx: BrainContext): AsyncIterable<BrainEvent> {
    const hop = ctx.trigger.hop;
    if (this.cfg.passAfterHop !== undefined && hop >= this.cfg.passAfterHop) {
      yield { type: 'brain.pass', reason: `hop ${hop} >= passAfterHop ${this.cfg.passAfterHop}` };
      return;
    }
    const triggerText = messageText(ctx.trigger);
    const entry =
      this.cfg.script?.find(
        (e) => !e.match || triggerText.toLowerCase().includes(e.match.toLowerCase()),
      ) ?? null;

    let lastToolResult: unknown = null;
    if (entry?.toolCalls) {
      for (const call of entry.toolCalls) {
        yield { type: 'brain.tool_trace', text: entry.toolTrace ?? `memanggil ${call.name}` };
        yield { type: 'brain.tool_call', callId: `mock-${call.name}`, name: call.name, args: call.args };
        const res = await ctx.callTool(call.name, call.args);
        lastToolResult = res;
        yield {
          type: 'brain.tool_trace',
          text: res.ok ? `${call.name} selesai` : `${call.name} gagal: ${res.error ?? res.approvalPending ?? 'unknown'}`,
        };
      }
    }

    let reply: string;
    if (entry) {
      reply = entry.reply;
    } else if (this.cfg.replies && this.cfg.replies.length > 0) {
      const ownCount = ctx.history.filter((m) => m.senderId === ctx.agent.id).length;
      reply = this.cfg.replies[ownCount % this.cfg.replies.length];
    } else {
      reply = this.cfg.defaultReply ?? `(${ctx.agent.displayName}) Siap, saya terima.`;
    }
    if (reply.includes('{toolResult}')) {
      const rendered = JSON.stringify(lastToolResult)?.slice(0, 400) ?? '';
      reply = reply.replace('{toolResult}', rendered);
    }
    if (reply.includes('{trigger}')) {
      reply = reply.replace('{trigger}', triggerText.slice(0, 200));
    }

    const chunkSize = this.cfg.chunkSize ?? 24;
    const delay = this.cfg.delayMs ?? 0;
    for (let i = 0; i < reply.length; i += chunkSize) {
      if (ctx.signal.aborted) return;
      yield { type: 'brain.delta', text: reply.slice(i, i + chunkSize) };
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
    }
    yield {
      type: 'brain.done',
      usage: {
        tokensIn: 0,
        tokensOut: 0,
        estTokensIn: Math.ceil(triggerText.length / 4),
        estTokensOut: Math.ceil(reply.length / 4),
        estimated: true,
      },
    };
  }
}
