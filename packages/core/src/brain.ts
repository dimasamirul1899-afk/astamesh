// Brain adapter contract: one engine, many brains.
import type { BrainEvent, TokenUsage } from './events.js';
import type { Agent, ContextItem, Message, QuotaSnapshot, Room } from './types.js';

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema
}

export interface ToolCallResult {
  ok: boolean;
  result?: unknown;
  error?: string;
  /** Set when the action needs owner approval; the tool did not execute. */
  approvalPending?: string;
}

export interface BrainContext {
  agent: Agent;
  room: Room;
  /** Room members (handle + display name) so the agent can @mention peers. */
  members: { handle: string; displayName: string; kind: string }[];
  /** The message that triggered this run. */
  trigger: Message;
  /** Recent room history, oldest first, including the trigger. */
  history: Message[];
  /** Memory items retrieved for this run (already scored). */
  memory: ContextItem[];
  tools: ToolSpec[];
  /** Executes a tool through the Tool Gateway (scope-checked per call). */
  callTool: (name: string, args: Record<string, unknown>) => Promise<ToolCallResult>;
  signal: AbortSignal;
}

export interface BrainCapabilities {
  streaming: boolean;
  tools: boolean;
  maxContextTokens?: number;
}

export interface Brain {
  readonly type: string;
  run(ctx: BrainContext): AsyncIterable<BrainEvent>;
  capabilities(): BrainCapabilities;
  quota(): Promise<QuotaSnapshot | null>;
}

export type { TokenUsage };
