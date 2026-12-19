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
  /**
   * Berkas yang dihasilkan tool (file.write / keluaran code.run):
   * engine menyimpannya sebagai lampiran pesan balasan agent.
   * Tidak diteruskan ke model (hub mencopotnya; model menerima
   * metadata berkas di result).
   */
  files?: { name: string; mimeType: string; dataBase64: string }[];
}

/** Lampiran berkas yang sudah diresolusi engine untuk satu run brain. */
export interface ResolvedAttachment {
  messageId: string;
  attachmentId: string;
  name: string;
  mimeType: string;
  size: number;
  kind: 'image' | 'text' | 'other';
  /** Base64 isi gambar (hanya kind image, dibatasi ukuran oleh engine). */
  base64?: string;
  /** Kutipan isi berkas teks (hanya kind text, dibatasi panjangnya). */
  textExcerpt?: string;
}

export interface BrainContext {
  agent: Agent;
  room: Room;
  /** Lampiran dari pesan-pesan di history (gambar vision / kutipan teks). */
  attachments?: ResolvedAttachment[];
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
