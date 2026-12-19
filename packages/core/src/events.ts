// StreamEvent: the single client contract. Everything realtime flows as
// typed events over WebSocket. Brain adapters yield the `brain.*` subset;
// the hub translates them into client-facing events.
import type {
  AgentStatus,
  Approval,
  ContextItem,
  DeviceExecInfo,
  Handoff,
  Message,
  RoutingCandidate,
  Task,
} from './types.js';

export interface TokenUsage {
  /** Provider-measured prompt tokens (0 when the provider reported none). */
  tokensIn: number;
  /** Provider-measured completion tokens (0 when the provider reported none). */
  tokensOut: number;
  /** Estimated prompt tokens (chars/4 fallback) — kept separate from measured. */
  estTokensIn?: number;
  /** Estimated completion tokens (chars/4 fallback) — kept separate from measured. */
  estTokensOut?: number;
  /** True when any part of the count is estimated rather than measured. */
  estimated?: boolean;
}

export type StreamEvent =
  // --- client-facing events (server → client) ---
  | { type: 'message.created'; roomId: string; message: Message }
  | {
      type: 'message.delta';
      roomId: string;
      messageId: string; // provisional id of the streaming reply
      agentId: string;
      delta: string;
    }
  | {
      // B06: hasil terminal satu run agen — dikirim sekali setelah pesan
      // final tersimpan (atau kegagalan ditetapkan), agar klien selalu
      // bisa membersihkan bubble provisional.
      type: 'message.done';
      roomId: string;
      agentId: string;
      messageId: string; // provisional id
      outcome: 'completed' | 'passed' | 'stopped' | 'failed';
      finalMessageId?: string;
    }
  | { type: 'agent.status'; agentId: string; status: AgentStatus }
  | { type: 'agent.created'; agentId: string }
  | { type: 'agent.updated'; agentId: string }
  | { type: 'agent.deleted'; agentId: string; privateRoomIds: string[] }
  | { type: 'room.created'; roomId: string }
  | { type: 'room.deleted'; roomId: string; name: string }
  | { type: 'task.updated'; roomId: string; task: Task }
  | { type: 'handoff.updated'; roomId: string; handoff: Handoff }
  | { type: 'member.paused'; roomId: string; agentId: string; paused: boolean }
  | { type: 'approval.requested'; roomId: string | null; approval: Approval }
  | { type: 'approval.decided'; roomId: string | null; approval: Approval }
  | { type: 'memory.written'; item: ContextItem }
  | {
      type: 'routing.decided';
      roomId: string;
      messageId: string;
      candidates: RoutingCandidate[];
      chosen: string[];
    }
  | { type: 'presence'; agents: { agentId: string; status: AgentStatus }[] }
  // --- perangkat & remote (hanya ke sesi pemilik perangkat) ---
  | { type: 'device.presence'; deviceId: string; online: boolean; lastSeenAt: string | null }
  | { type: 'device.exec.updated'; exec: DeviceExecInfo }
  | {
      type: 'device.exec.output';
      deviceId: string;
      requestId: string;
      stream: 'stdout' | 'stderr';
      data: string;
    }
  | { type: 'room.typing'; roomId: string; agentId: string; typing: boolean }
  /** Ack langganan ruang: setelah ini event ruang dijamin mengalir. */
  | { type: 'room.subscribed'; roomId: string }
  | { type: 'error'; roomId: string | null; message: string }
  // --- brain-facing events (brain → hub) ---
  | { type: 'brain.delta'; text: string }
  | { type: 'brain.tool_trace'; text: string }
  | { type: 'brain.tool_call'; callId: string; name: string; args: Record<string, unknown> }
  | { type: 'brain.pass'; reason?: string; usage?: TokenUsage }
  | { type: 'brain.done'; usage?: TokenUsage }
  | { type: 'brain.error'; message: string }
  /** Media hasil generate brain (mis. gambar Muse): hub menyimpannya
   * sebagai lampiran pesan balasan. dataBase64 dibatasi hub 25MB. */
  | { type: 'brain.media'; name: string; mimeType: string; dataBase64: string };

export type BrainEvent = Extract<StreamEvent, { type: `brain.${string}` }>;
export type ClientEvent = Exclude<StreamEvent, BrainEvent>;
