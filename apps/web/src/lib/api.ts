// Klien API AstaMesh — REST + WebSocket sesuai DESIGN.md §7.
// Mode mock (VITE_MOCK=1 atau dipilih di layar koneksi): engine simulasi lokal
// dengan streaming, tool trace, dan perubahan status agent.
import type {
  Agent, Approval, ContextItem, KnowledgeItem, Message, Room, StreamEvent, Task, ToolTrace, UsageSummary,
} from './types';
import { mockAgents, mockApprovals, mockKnowledge, mockMemory, mockMessages, mockReplies, mockRooms, mockTasks, mockUsage, ME_ID } from './mock';

export interface ConnectionConfig {
  mode: 'mock' | 'engine';
  baseUrl: string;
  token: string;
}

const LS_KEY = 'astamesh.connection';

export function loadConnection(): ConnectionConfig {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) return JSON.parse(raw) as ConnectionConfig;
  } catch { /* abaikan */ }
  const mockEnv = import.meta.env.VITE_MOCK === '1';
  return { mode: mockEnv ? 'mock' : 'engine', baseUrl: 'http://localhost:4310', token: '' };
}

export function saveConnection(c: ConnectionConfig) {
  localStorage.setItem(LS_KEY, JSON.stringify(c));
}

export class ApiError extends Error {
  errorId: string;
  constructor(message: string, errorId = `ERR-${Math.random().toString(36).slice(2, 8).toUpperCase()}`) {
    super(message);
    this.errorId = errorId;
  }
}

type Listener = (e: StreamEvent) => void;

export interface AstaClient {
  health(): Promise<{ ok: boolean; latencyMs: number }>;
  listAgents(): Promise<Agent[]>;
  listRooms(): Promise<Room[]>;
  listMessages(roomId: string, afterSeq?: number): Promise<Message[]>;
  sendMessage(roomId: string, text: string, replyTo?: string): Promise<Message>;
  listTasks(): Promise<Task[]>;
  submitEvidence(taskId: string, kind: string, payload: string): Promise<Task>;
  verifyTask(taskId: string): Promise<Task>;
  searchMemory(q: string, scope?: string): Promise<ContextItem[]>;
  listKnowledge(): Promise<KnowledgeItem[]>;
  reviewKnowledge(id: string, approve: boolean): Promise<KnowledgeItem>;
  listApprovals(): Promise<Approval[]>;
  decideApproval(id: string, approve: boolean): Promise<Approval>;
  usage(): Promise<UsageSummary>;
  createAgent(input: Partial<Agent> & { apiKey?: string }): Promise<Agent>;
  testAgent(id: string): Promise<{ ok: boolean; detail: string }>;
  stopRun(roomId: string): Promise<void>;
  subscribe(fn: Listener): () => void;
  setOnline(v: boolean): void;
}

/* ---------------- Mock engine ---------------- */

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
let uid = 1000;
const nextId = (p: string) => `${p}-${++uid}`;

class MockClient implements AstaClient {
  private listeners = new Set<Listener>();
  private agents = structuredClone(mockAgents);
  private rooms = structuredClone(mockRooms);
  private messages = structuredClone(mockMessages);
  private tasks = structuredClone(mockTasks);
  private memory = structuredClone(mockMemory);
  private knowledge = structuredClone(mockKnowledge);
  private approvals = structuredClone(mockApprovals);
  private online = true;
  private stopped = new Set<string>();

  private emit(e: StreamEvent) { this.listeners.forEach((fn) => fn(e)); }
  subscribe(fn: Listener) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  setOnline(v: boolean) { this.online = v; this.emit({ type: 'presence', online: v }); }

  async health() { await delay(180); return { ok: true, latencyMs: 24 }; }
  async listAgents() { await delay(220); return structuredClone(this.agents); }
  async listRooms() { await delay(220); return structuredClone(this.rooms); }
  async listMessages(roomId: string, afterSeq = 0) {
    await delay(200);
    return structuredClone(this.messages.filter((m) => m.roomId === roomId && m.seq > afterSeq));
  }
  async listTasks() { await delay(200); return structuredClone(this.tasks); }
  async searchMemory(q: string, scope?: string) {
    await delay(160);
    const needle = q.trim().toLowerCase();
    return structuredClone(this.memory.filter((m) =>
      (!scope || scope === 'all' || m.scope === scope) &&
      (!needle || m.text.toLowerCase().includes(needle) || m.keywords.some((k) => k.includes(needle)))));
  }
  async listKnowledge() { await delay(160); return structuredClone(this.knowledge); }
  async listApprovals() { await delay(160); return structuredClone(this.approvals); }
  async usage() { await delay(160); return structuredClone(mockUsage); }

  async sendMessage(roomId: string, text: string, replyTo?: string): Promise<Message> {
    if (!this.online) throw new ApiError('Tidak ada koneksi ke engine. Pesan masuk antrean lokal.');
    const seq = Math.max(0, ...this.messages.filter((m) => m.roomId === roomId).map((m) => m.seq)) + 1;
    const msg: Message = {
      id: nextId('m'), roomId, seq, senderId: ME_ID, kind: 'chat', text,
      createdAt: new Date().toISOString(), replyTo, sendState: 'sent',
    };
    this.messages.push(msg);
    this.emit({ type: 'message.created', message: msg });
    const room = this.rooms.find((r) => r.id === roomId);
    if (room) { room.stretchCount = 0; room.lastActivity = msg.createdAt; }
    void this.simulateReply(roomId, text);
    return structuredClone(msg);
  }

  private pickResponder(roomId: string, text: string): Agent | undefined {
    const mention = text.match(/@([a-z0-9_-]+)/i)?.[1]?.toLowerCase();
    const room = this.rooms.find((r) => r.id === roomId);
    const candidates = this.agents.filter((a) => a.kind !== 'human' && a.status !== 'offline' && room?.memberIds.includes(a.id));
    if (mention) return candidates.find((a) => a.handle === `@${mention}`) ?? candidates[0];
    return candidates.find((a) => a.id === 'malika') ?? candidates[0];
  }

  private setAgentState(agentId: string, aiState: Agent['aiState'], status?: Agent['status'], task?: string) {
    const a = this.agents.find((x) => x.id === agentId);
    if (!a) return;
    a.aiState = aiState;
    if (status) a.status = status;
    if (task !== undefined) a.currentTask = task || undefined;
    this.emit({ type: 'agent.status', agentId, status: a.status, aiState, currentTask: a.currentTask });
  }

  private async simulateReply(roomId: string, userText: string) {
    const agent = this.pickResponder(roomId, userText);
    if (!agent) return;
    this.stopped.delete(roomId);
    const replies = mockReplies[agent.id] ?? mockReplies.malika;
    const fullText = replies[Math.floor(Math.random() * replies.length)];

    await delay(350);
    this.setAgentState(agent.id, 'thinking', 'busy', 'Menyiapkan jawaban');
    await delay(1400);
    if (this.stopped.has(roomId)) { this.setAgentState(agent.id, 'idle', 'online', ''); return; }

    const seq = Math.max(0, ...this.messages.filter((m) => m.roomId === roomId).map((m) => m.seq)) + 1;
    const msg: Message = {
      id: nextId('m'), roomId, seq, senderId: agent.id, kind: 'chat', text: '',
      createdAt: new Date().toISOString(), streaming: true, toolTraces: [],
    };
    this.messages.push(msg);
    this.emit({ type: 'message.created', message: structuredClone(msg) });

    // Tool trace pertama
    this.setAgentState(agent.id, 'tool-calling', 'busy', 'Membaca memori room');
    const trace: ToolTrace = { id: nextId('t'), title: 'Mencari memori', target: `scope /room/${roomId}`, status: 'running' };
    msg.toolTraces = [trace];
    this.emit({ type: 'tool.trace', messageId: msg.id, roomId, trace: structuredClone(trace) });
    await delay(900);
    trace.status = 'ok'; trace.durationMs = 874; trace.detail = '3 context item relevan (skor komposit tertinggi 8,4)';
    this.emit({ type: 'tool.trace', messageId: msg.id, roomId, trace: structuredClone(trace) });

    // Streaming token
    this.setAgentState(agent.id, 'streaming', 'busy', 'Menulis jawaban');
    const words = fullText.split(' ');
    for (let i = 0; i < words.length; i += 2) {
      if (this.stopped.has(roomId)) break;
      const chunk = words.slice(i, i + 2).join(' ') + (i + 2 < words.length ? ' ' : '');
      msg.text += chunk;
      this.emit({ type: 'message.delta', messageId: msg.id, roomId, delta: chunk });
      await delay(55);
    }
    msg.streaming = false;
    this.emit({ type: 'message.done', messageId: msg.id, roomId });
    this.setAgentState(agent.id, 'complete', 'online', '');
    const room = this.rooms.find((r) => r.id === roomId);
    if (room) room.stretchCount += 1;
    await delay(600);
    this.setAgentState(agent.id, 'idle', 'online', '');
  }

  async stopRun(roomId: string) {
    this.stopped.add(roomId);
    const streaming = this.messages.find((m) => m.roomId === roomId && m.streaming);
    if (streaming) {
      streaming.streaming = false;
      this.emit({ type: 'message.done', messageId: streaming.id, roomId });
      this.setAgentState(streaming.senderId, 'idle', 'online', '');
    }
  }

  async submitEvidence(taskId: string, kind: string, payload: string): Promise<Task> {
    await delay(200);
    const t = this.tasks.find((x) => x.id === taskId);
    if (!t) throw new ApiError('Tugas tidak ditemukan.');
    t.evidence.push({ id: nextId('ev'), taskId, agentId: ME_ID, kind: kind as never, payload, createdAt: new Date().toISOString() });
    t.updatedAt = new Date().toISOString();
    this.emit({ type: 'task.updated', task: structuredClone(t) });
    return structuredClone(t);
  }

  async verifyTask(taskId: string): Promise<Task> {
    await delay(240);
    const t = this.tasks.find((x) => x.id === taskId);
    if (!t) throw new ApiError('Tugas tidak ditemukan.');
    if (t.ownerId === ME_ID) throw new ApiError('Owner tidak dapat memverifikasi tugasnya sendiri.');
    t.status = 'completed';
    t.verifiedBy = ME_ID;
    t.updatedAt = new Date().toISOString();
    this.emit({ type: 'task.updated', task: structuredClone(t) });
    return structuredClone(t);
  }

  async reviewKnowledge(id: string, approve: boolean): Promise<KnowledgeItem> {
    await delay(180);
    const k = this.knowledge.find((x) => x.id === id);
    if (!k) throw new ApiError('Knowledge tidak ditemukan.');
    k.status = approve ? 'approved' : 'rejected';
    return structuredClone(k);
  }

  async decideApproval(id: string, approve: boolean): Promise<Approval> {
    await delay(200);
    const a = this.approvals.find((x) => x.id === id);
    if (!a) throw new ApiError('Approval tidak ditemukan.');
    a.status = approve ? 'approved' : 'rejected';
    return structuredClone(a);
  }

  async createAgent(input: Partial<Agent> & { apiKey?: string }): Promise<Agent> {
    await delay(300);
    const agent: Agent = {
      id: nextId('agent'),
      handle: input.handle ?? '@agent-baru',
      displayName: input.displayName ?? 'Agent baru',
      hue: input.hue ?? 210,
      kind: input.kind ?? 'api',
      status: 'online',
      aiState: 'idle',
      model: input.model,
      card: input.card ?? { skills: [], tags: [], capabilities: [] },
      tokensToday: 0,
      secretStored: Boolean(input.apiKey),
    };
    this.agents.push(agent);
    return structuredClone(agent);
  }

  async testAgent(id: string) {
    await delay(500);
    const a = this.agents.find((x) => x.id === id);
    if (!a) return { ok: false, detail: 'Agent tidak ditemukan.' };
    if (a.status === 'offline') return { ok: false, detail: 'Agent offline — endpoint tidak menjawab dalam 5 detik.' };
    return { ok: true, detail: `Terhubung ke ${a.model ?? a.kind} · latensi 182 ms` };
  }
}

/* ---------------- Engine nyata (REST + WS) ---------------- */

class EngineClient implements AstaClient {
  private listeners = new Set<Listener>();
  private ws: WebSocket | null = null;
  constructor(private cfg: ConnectionConfig) { this.connectWs(); }

  private headers() {
    return { 'Content-Type': 'application/json', ...(this.cfg.token ? { Authorization: `Bearer ${this.cfg.token}` } : {}) };
  }
  private async req<T>(path: string, init?: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.cfg.baseUrl.replace(/\/$/, '')}${path}`, { ...init, headers: { ...this.headers(), ...(init?.headers ?? {}) } });
    } catch {
      throw new ApiError(`Engine di ${this.cfg.baseUrl} tidak terjangkau. Periksa alamat dan jaringan.`);
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new ApiError(`Engine menolak permintaan (${res.status}). ${body.slice(0, 160)}`);
    }
    return res.json() as Promise<T>;
  }
  private connectWs() {
    try {
      const url = this.cfg.baseUrl.replace(/^http/, 'ws').replace(/\/$/, '') + `/ws${this.cfg.token ? `?token=${encodeURIComponent(this.cfg.token)}` : ''}`;
      this.ws = new WebSocket(url);
      this.ws.onmessage = (ev) => {
        try { const e = JSON.parse(ev.data as string) as StreamEvent; this.listeners.forEach((fn) => fn(e)); } catch { /* abaikan frame rusak */ }
      };
      this.ws.onclose = () => { this.listeners.forEach((fn) => fn({ type: 'presence', online: false })); setTimeout(() => this.connectWs(), 3000); };
      this.ws.onopen = () => this.listeners.forEach((fn) => fn({ type: 'presence', online: true }));
    } catch { /* WS gagal — REST tetap jalan */ }
  }
  subscribe(fn: Listener) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  setOnline() { /* kehadiran ditentukan WS */ }

  async health() { const t = performance.now(); await this.req('/api/health'); return { ok: true, latencyMs: Math.round(performance.now() - t) }; }
  listAgents() { return this.req<Agent[]>('/api/agents'); }
  listRooms() { return this.req<Room[]>('/api/rooms'); }
  listMessages(roomId: string, afterSeq = 0) { return this.req<Message[]>(`/api/rooms/${roomId}/messages?after_seq=${afterSeq}`); }
  sendMessage(roomId: string, text: string, replyTo?: string) {
    return this.req<Message>(`/api/rooms/${roomId}/messages`, { method: 'POST', body: JSON.stringify({ text, reply_to: replyTo }) });
  }
  listTasks() { return this.req<Task[]>('/api/tasks'); }
  submitEvidence(taskId: string, kind: string, payload: string) {
    return this.req<Task>(`/api/tasks/${taskId}/evidence`, { method: 'POST', body: JSON.stringify({ kind, payload }) });
  }
  verifyTask(taskId: string) { return this.req<Task>(`/api/tasks/${taskId}/verify`, { method: 'POST', body: '{}' }); }
  searchMemory(q: string, scope?: string) {
    const p = new URLSearchParams({ q }); if (scope && scope !== 'all') p.set('scope', scope);
    return this.req<ContextItem[]>(`/api/memory/search?${p}`);
  }
  listKnowledge() { return this.req<KnowledgeItem[]>('/api/memory/knowledge'); }
  reviewKnowledge(id: string, approve: boolean) {
    return this.req<KnowledgeItem>(`/api/memory/knowledge/${id}/review`, { method: 'POST', body: JSON.stringify({ approve }) });
  }
  listApprovals() { return this.req<Approval[]>('/api/approvals'); }
  decideApproval(id: string, approve: boolean) {
    return this.req<Approval>(`/api/approvals/${id}/decide`, { method: 'POST', body: JSON.stringify({ approve }) });
  }
  usage() { return this.req<UsageSummary>('/api/usage/summary'); }
  createAgent(input: Partial<Agent> & { apiKey?: string }) {
    return this.req<Agent>('/api/agents', { method: 'POST', body: JSON.stringify(input) });
  }
  testAgent(id: string) { return this.req<{ ok: boolean; detail: string }>(`/api/agents/${id}/test`, { method: 'POST', body: '{}' }); }
  async stopRun(roomId: string) { await this.req(`/api/rooms/${roomId}/stop`, { method: 'POST', body: '{}' }); }
}

export function createClient(cfg: ConnectionConfig): AstaClient {
  return cfg.mode === 'mock' ? new MockClient() : new EngineClient(cfg);
}
