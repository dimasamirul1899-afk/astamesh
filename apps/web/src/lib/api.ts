// Klien API AstaMesh — REST + WebSocket sesuai DESIGN.md §7 dan kontrak
// server terverifikasi (packages/core events/types, apps/server routes).
// Mode mock (VITE_MOCK=1 atau dipilih di layar koneksi): engine simulasi lokal.
import type {
  Agent, Approval, ContextItem, KnowledgeItem, MeInfo, Message, MuseAccount, Room, StreamEvent, Task, ToolTrace, UsageSummary, WorkspaceMember,
} from './types';
import { mockAgents, mockApprovals, mockKnowledge, mockMemory, mockMessages, mockReplies, mockRooms, mockTasks, mockUsage, ME_ID } from './mock';

export interface ConnectionConfig {
  mode: 'mock' | 'engine';
  baseUrl: string;
  token: string;
}

const LS_KEY = 'astamesh.connection';
export const DEFAULT_ENGINE_URL =
  (import.meta.env.VITE_ENGINE_URL as string | undefined) ?? 'http://127.0.0.1:8787';

export function loadConnection(): ConnectionConfig {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) return JSON.parse(raw) as ConnectionConfig;
  } catch { /* abaikan */ }
  const mockEnv = import.meta.env.VITE_MOCK === '1';
  return { mode: mockEnv ? 'mock' : 'engine', baseUrl: DEFAULT_ENGINE_URL, token: '' };
}

export function saveConnection(c: ConnectionConfig) {
  localStorage.setItem(LS_KEY, JSON.stringify(c));
}

export class ApiError extends Error {
  errorId: string;
  status?: number;
  constructor(message: string, errorId = `ERR-${Math.random().toString(36).slice(2, 8).toUpperCase()}`, status?: number) {
    super(message);
    this.errorId = errorId;
    this.status = status;
  }
}

export interface AuthResult extends MeInfo {
  token: string;
}

function mapMe(raw: Record<string, unknown>): MeInfo {
  const user = (raw.user ?? {}) as Record<string, unknown>;
  const workspaces = Array.isArray(raw.workspaces) ? (raw.workspaces as Record<string, unknown>[]) : [];
  return {
    user: {
      id: String(user.id ?? ''),
      email: String(user.email ?? ''),
      displayName: String(user.displayName ?? ''),
      emailVerified: user.emailVerified === true,
    },
    workspaces: workspaces.map((w) => ({
      id: String(w.id ?? ''),
      name: String(w.name ?? ''),
      role: w.role === 'owner' ? 'owner' : 'member',
    })),
    activeWorkspaceId: String(raw.activeWorkspaceId ?? ''),
    agentId: String(raw.agentId ?? ''),
    role: raw.role === 'owner' ? 'owner' : 'member',
  };
}

async function authRequest(baseUrl: string, path: string, body: unknown, token?: string): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl.replace(/\/$/, '')}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError(`Engine di ${baseUrl} tidak terjangkau. Periksa alamat dan jaringan.`);
  }
  const parsed = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(
      typeof parsed.error === 'string' ? parsed.error : `Permintaan gagal (${res.status}).`,
      undefined,
      res.status,
    );
  }
  return parsed;
}

export async function loginWithEmail(baseUrl: string, email: string, password: string, turnstileToken?: string): Promise<AuthResult> {
  const body = await authRequest(baseUrl, '/api/auth/login', { email, password, turnstileToken });
  if (typeof body.token !== 'string') throw new ApiError('Login gagal: engine tidak menerbitkan token.');
  return { ...mapMe(body), token: body.token };
}

export async function registerWithEmail(baseUrl: string, name: string, email: string, password: string, turnstileToken?: string): Promise<AuthResult> {
  const body = await authRequest(baseUrl, '/api/auth/register', { name, email, password, turnstileToken });
  if (typeof body.token !== 'string') throw new ApiError('Pendaftaran gagal: engine tidak menerbitkan token.');
  return { ...mapMe(body), token: body.token };
}

/** Konfigurasi auth publik engine (site key Turnstile; null = nonaktif). */
export async function fetchAuthConfig(baseUrl: string): Promise<{ turnstileSiteKey: string | null }> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl.replace(/\/$/, '')}/api/auth/config`);
  } catch {
    return { turnstileSiteKey: null };
  }
  if (!res.ok) return { turnstileSiteKey: null };
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { turnstileSiteKey: typeof body.turnstileSiteKey === 'string' ? body.turnstileSiteKey : null };
}

export async function requestPasswordReset(baseUrl: string, email: string, turnstileToken?: string): Promise<void> {
  await authRequest(baseUrl, '/api/auth/forgot', { email, turnstileToken });
}

export async function verifyEmailToken(baseUrl: string, token: string): Promise<void> {
  await authRequest(baseUrl, '/api/auth/verify', { token });
}

export async function resetPasswordWithToken(baseUrl: string, token: string, newPassword: string): Promise<void> {
  await authRequest(baseUrl, '/api/auth/reset', { token, newPassword });
}

/** Login kompatibilitas untuk engine lama / sidecar desktop (passphrase owner). */
export async function loginEngine(baseUrl: string, passphrase: string): Promise<{ token: string; agentId: string }> {
  const body = await authRequest(baseUrl, '/api/auth/login', { passphrase });
  if (typeof body.token !== 'string') throw new ApiError('Login gagal: engine tidak menerbitkan token.');
  return { token: body.token, agentId: typeof body.agentId === 'string' ? body.agentId : 'user' };
}

type Listener = (e: StreamEvent) => void;

export interface CreateAgentInput {
  displayName: string;
  handle: string;
  kind: 'api' | 'cli' | 'mock' | 'muse-session';
  brainType: 'openai-compat' | 'anthropic' | 'gemini' | 'cli' | 'mock' | 'muse-session';
  endpoint?: string;
  model?: string;
  command?: string;
  museAccountId?: string;
  threadMode?: 'side' | 'main';
  skills: string[];
  apiKey?: string;
}

export interface AstaClient {
  health(): Promise<{ ok: boolean; latencyMs: number }>;
  me(): Promise<MeInfo>;
  logout(): Promise<void>;
  switchWorkspace(workspaceId: string): Promise<MeInfo>;
  createWorkspace(name: string): Promise<MeInfo>;
  renameWorkspace(workspaceId: string, name: string): Promise<void>;
  listMembers(workspaceId: string): Promise<WorkspaceMember[]>;
  inviteMember(workspaceId: string, email: string): Promise<WorkspaceMember>;
  updateProfile(displayName: string): Promise<MeInfo>;
  changePassword(currentPassword: string, newPassword: string): Promise<void>;
  resendVerification(): Promise<{ alreadyVerified: boolean }>;
  listAgents(): Promise<Agent[]>;
  listRooms(): Promise<Room[]>;
  createRoom(name: string, topic: string, memberIds: string[]): Promise<Room>;
  listMessages(roomId: string, afterSeq?: number): Promise<Message[]>;
  sendMessage(roomId: string, text: string, replyTo?: string): Promise<Message>;
  listTasks(): Promise<Task[]>;
  getTask(id: string): Promise<Task>;
  submitEvidence(taskId: string, kind: string, payload: string): Promise<Task>;
  verifyTask(taskId: string): Promise<Task>;
  searchMemory(q: string, scope?: string): Promise<ContextItem[]>;
  listKnowledge(): Promise<KnowledgeItem[]>;
  proposeKnowledge(title: string, body: string): Promise<KnowledgeItem>;
  reviewKnowledge(id: string, approve: boolean): Promise<KnowledgeItem>;
  listApprovals(): Promise<Approval[]>;
  decideApproval(id: string, approve: boolean): Promise<Approval>;
  usage(): Promise<UsageSummary>;
  createAgent(input: CreateAgentInput): Promise<Agent>;
  testAgent(id: string): Promise<{ ok: boolean; detail: string }>;
  listMuseAccounts(): Promise<MuseAccount[]>;
  createMuseAccount(label: string): Promise<MuseAccount>;
  connectMuseAccount(id: string): Promise<MuseAccount>;
  importMuseCookies(id: string, cookies: string): Promise<MuseAccount>;
  testMuseAccount(id: string): Promise<MuseAccount>;
  deleteMuseAccount(id: string): Promise<void>;
  stopRun(roomId: string): Promise<void>;
  subscribe(fn: Listener): () => void;
  subscribeRooms(ids: string[]): void;
  setOnline(v: boolean): void;
  dispose(): void;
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
  subscribeRooms() { /* mock: semua room disiarkan */ }
  setOnline(v: boolean) { this.online = v; this.emit({ type: 'presence', online: v }); }
  dispose() { this.listeners.clear(); }

  async health() { await delay(180); return { ok: true, latencyMs: 24 }; }

  private mockMe: MeInfo = {
    user: { id: 'mock-user', email: 'bung@astastore.id', displayName: 'Bung Asta', emailVerified: true },
    workspaces: [{ id: 'mock-ws', name: 'Workspace ASTA (mock)', role: 'owner' }],
    activeWorkspaceId: 'mock-ws',
    agentId: ME_ID,
    role: 'owner',
  };
  async me() { await delay(80); return structuredClone(this.mockMe); }
  async logout() { await delay(60); }
  async switchWorkspace() { await delay(80); return structuredClone(this.mockMe); }
  async createWorkspace(name: string) {
    await delay(120);
    const ws = { id: nextId('ws'), name, role: 'owner' as const };
    this.mockMe.workspaces.push(ws);
    this.mockMe.activeWorkspaceId = ws.id;
    return structuredClone(this.mockMe);
  }
  async renameWorkspace(workspaceId: string, name: string) {
    await delay(80);
    const ws = this.mockMe.workspaces.find((w) => w.id === workspaceId);
    if (ws) ws.name = name;
  }
  async listMembers(): Promise<WorkspaceMember[]> {
    await delay(80);
    return [{ userId: 'mock-user', email: 'bung@astastore.id', displayName: 'Bung Asta', role: 'owner', agentId: ME_ID, handle: 'bung' }];
  }
  async inviteMember(): Promise<WorkspaceMember> {
    throw new ApiError('Mode mock tidak mendukung undang member.');
  }
  async updateProfile(displayName: string) {
    await delay(80);
    this.mockMe.user.displayName = displayName;
    return structuredClone(this.mockMe);
  }
  async changePassword() { await delay(80); }
  async resendVerification() { await delay(80); return { alreadyVerified: true }; }
  async listAgents() { await delay(220); return structuredClone(this.agents); }
  async listRooms() { await delay(220); return structuredClone(this.rooms); }
  async createRoom(name: string, topic: string, memberIds: string[]): Promise<Room> {
    await delay(200);
    const room: Room = { id: nextId('room'), name, topic, mode: 'open', memberIds: [ME_ID, ...memberIds], unread: 0, lastActivity: new Date().toISOString(), stretchCount: 0, budgetUsed: 0 };
    this.rooms.push(room);
    return structuredClone(room);
  }
  async listMessages(roomId: string, afterSeq = 0) {
    await delay(200);
    return structuredClone(this.messages.filter((m) => m.roomId === roomId && m.seq > afterSeq));
  }
  async listTasks() { await delay(200); return structuredClone(this.tasks); }
  async getTask(id: string): Promise<Task> {
    await delay(120);
    const t = this.tasks.find((x) => x.id === id);
    if (!t) throw new ApiError('Tugas tidak ditemukan.');
    return structuredClone(t);
  }
  async searchMemory(q: string, scope?: string) {
    await delay(160);
    const needle = q.trim().toLowerCase();
    return structuredClone(this.memory.filter((m) =>
      (!scope || scope === 'all' || m.scope === scope) &&
      (!needle || m.text.toLowerCase().includes(needle) || m.keywords.some((k) => k.includes(needle)))));
  }
  async listKnowledge() { await delay(160); return structuredClone(this.knowledge); }
  async proposeKnowledge(title: string, body: string): Promise<KnowledgeItem> {
    await delay(180);
    const k: KnowledgeItem = { id: nextId('kn'), title, body, status: 'proposed', proposedBy: ME_ID, createdAt: new Date().toISOString() };
    this.knowledge.unshift(k);
    return structuredClone(k);
  }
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

    this.setAgentState(agent.id, 'tool-calling', 'busy', 'Membaca memori room');
    const trace: ToolTrace = { id: nextId('t'), title: 'Mencari memori', target: `scope /room/${roomId}`, status: 'running' };
    msg.toolTraces = [trace];
    this.emit({ type: 'tool.trace', messageId: msg.id, roomId, trace: structuredClone(trace) });
    await delay(900);
    trace.status = 'ok'; trace.durationMs = 874; trace.detail = '3 context item relevan (skor komposit tertinggi 8,4)';
    this.emit({ type: 'tool.trace', messageId: msg.id, roomId, trace: structuredClone(trace) });

    this.setAgentState(agent.id, 'streaming', 'busy', 'Menulis jawaban');
    const words = fullText.split(' ');
    for (let i = 0; i < words.length; i += 2) {
      if (this.stopped.has(roomId)) break;
      const chunk = words.slice(i, i + 2).join(' ') + (i + 2 < words.length ? ' ' : '');
      msg.text += chunk;
      this.emit({ type: 'message.delta', messageId: msg.id, roomId, agentId: agent.id, delta: chunk });
      await delay(110);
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
    this.emit({ type: 'approval.decided', approval: structuredClone(a) });
    return structuredClone(a);
  }

  async createAgent(input: CreateAgentInput): Promise<Agent> {
    await delay(300);
    const agent: Agent = {
      id: nextId('agent'),
      handle: input.handle.startsWith('@') ? input.handle : `@${input.handle}`,
      displayName: input.displayName,
      hue: 210,
      kind: input.kind === 'mock' ? 'api' : input.kind,
      status: 'online',
      aiState: 'idle',
      model: input.brainType === 'muse-session' ? 'Sesi Muse' : input.model ?? input.brainType,
      card: { skills: input.skills, tags: [], capabilities: ['memory.search'] },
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

  private museAccounts: MuseAccount[] = [
    {
      id: 'mock-muse-1',
      label: 'Akun Muse (mock)',
      status: 'connected',
      lastCheckedAt: new Date().toISOString(),
      lastError: null,
      createdAt: new Date().toISOString(),
    },
  ];
  async listMuseAccounts() { await delay(120); return structuredClone(this.museAccounts); }
  async createMuseAccount(label: string): Promise<MuseAccount> {
    await delay(200);
    const acc: MuseAccount = {
      id: nextId('muse'), label, status: 'connecting',
      lastCheckedAt: null, lastError: null, createdAt: new Date().toISOString(),
    };
    this.museAccounts.push(acc);
    return structuredClone(acc);
  }
  async connectMuseAccount(id: string): Promise<MuseAccount> {
    await delay(200);
    const acc = this.museAccounts.find((a) => a.id === id);
    if (!acc) throw new ApiError('Akun Muse tidak ditemukan.');
    acc.status = 'connecting';
    return structuredClone(acc);
  }
  async importMuseCookies(id: string, cookies: string): Promise<MuseAccount> {
    await delay(300);
    const acc = this.museAccounts.find((a) => a.id === id);
    if (!acc) throw new ApiError('Akun Muse tidak ditemukan.');
    if (!cookies.includes('hatch_sess')) throw new ApiError('Cookie sesi hatch_sess untuk muse.ai tidak ditemukan di impor.');
    acc.status = 'connected';
    acc.lastCheckedAt = new Date().toISOString();
    acc.lastError = null;
    return structuredClone(acc);
  }
  async testMuseAccount(id: string): Promise<MuseAccount> {
    await delay(300);
    const acc = this.museAccounts.find((a) => a.id === id);
    if (!acc) throw new ApiError('Akun Muse tidak ditemukan.');
    acc.lastCheckedAt = new Date().toISOString();
    return structuredClone(acc);
  }
  async deleteMuseAccount(id: string): Promise<void> {
    await delay(150);
    this.museAccounts = this.museAccounts.filter((a) => a.id !== id);
  }
}

/* ---------------- Pemetaan payload server → model UI ---------------- */

type Raw = Record<string, unknown>;
const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
const num = (v: unknown, d = 0) => (typeof v === 'number' ? v : d);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function mapAgent(raw: Raw, tokensToday = 0): Agent {
  const card = (raw.card ?? {}) as Raw;
  const caps = (card.capabilities ?? {}) as Raw;
  const brainConfig = (raw.brainConfig ?? {}) as Raw;
  const status = str(raw.status, 'offline') as Agent['status'];
  return {
    id: str(raw.id),
    handle: `@${str(raw.handle)}`,
    displayName: str(raw.displayName, str(raw.handle)),
    hue: num(raw.avatarHue, 210),
    kind: str(raw.kind, 'api') as Agent['kind'],
    status,
    aiState: status === 'busy' ? 'thinking' : 'idle',
    model: str(raw.brainType) === 'muse-session' ? 'Sesi Muse' : str(brainConfig.model) || str(raw.brainType),
    card: {
      skills: arr(card.skills).map((s) => str((s as Raw).name)).filter(Boolean),
      tags: arr(card.tags).map((t) => str(t)),
      capabilities: Object.entries(caps).filter(([, v]) => v === true).map(([k]) => k),
      description: str(card.description) || undefined,
    },
    tokensToday,
    secretStored: str(raw.brainType) === 'mock' ? false : undefined,
  };
}

function mapRoom(raw: Raw): Room {
  const members = arr(raw.members) as Raw[];
  return {
    id: str(raw.id),
    name: str(raw.name),
    topic: str(raw.topic),
    mode: str(raw.mode, 'open') as Room['mode'],
    memberIds: members.map((m) => str(m.agentId)),
    unread: 0,
    lastActivity: str(raw.createdAt, new Date().toISOString()),
    stretchCount: 0,
    budgetUsed: 0,
  };
}

function partsText(parts: unknown): string {
  return arr(parts)
    .filter((p) => (p as Raw).type === 'text')
    .map((p) => str((p as Raw).text))
    .join('\n');
}

function mapMessage(raw: Raw): Message {
  const kind = str(raw.kind, 'chat') as Message['kind'];
  const text = partsText(raw.parts);
  const m: Message = {
    id: str(raw.id),
    roomId: str(raw.roomId),
    seq: num(raw.seq),
    senderId: str(raw.senderId),
    kind,
    text,
    createdAt: str(raw.createdAt, new Date().toISOString()),
    replyTo: typeof raw.replyTo === 'string' ? raw.replyTo : undefined,
    taskId: typeof raw.taskId === 'string' ? raw.taskId : undefined,
    sendState: 'sent',
  };
  if (kind === 'tool_trace') {
    m.toolTraces = text.split('\n').filter(Boolean).map((line, i) => {
      const toolMatch = line.match(/^tool:\s*([a-zA-Z0-9_.-]+)\((.*)\)$/);
      if (toolMatch) {
        return { id: `${m.id}-t${i}`, title: `Menjalankan ${toolMatch[1]}`, target: toolMatch[2].slice(0, 120), status: 'ok' as const, detail: line };
      }
      const named = line.match(/\b(memory|task|handoff|room|approval)\.[a-z_]+\b/);
      if (named) {
        return { id: `${m.id}-t${i}`, title: `Menjalankan ${named[0]}`, target: line.replace(named[0], '').trim().slice(0, 120) || named[0], status: 'ok' as const, detail: line };
      }
      return { id: `${m.id}-t${i}`, title: 'Jejak alat', target: line.slice(0, 120), status: 'ok' as const, detail: line };
    });
  }
  return m;
}

function contractInputs(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x));
  if (typeof v === 'string') return [v];
  if (v && typeof v === 'object') return [JSON.stringify(v).slice(0, 200)];
  return [];
}

function mapTask(raw: Raw, evidence: Task['evidence'] = []): Task {
  const contract = (raw.contract ?? {}) as Raw;
  return {
    id: str(raw.id),
    roomId: str(raw.roomId),
    title: str(raw.title),
    status: str(raw.status, 'submitted') as Task['status'],
    ownerId: str(raw.ownerAgent),
    verifierId: typeof raw.verifierAgent === 'string' ? raw.verifierAgent : undefined,
    contract: {
      inputs: contractInputs(contract.inputs),
      expectedOutputs: arr(contract.expectedOutputs).map((x) => str(x)),
      acceptanceCriteria: arr(contract.acceptanceCriteria).map((x) => str(x)),
      requiredCommands: arr(contract.requiredCommands).map((x) => str(x)),
    },
    evidence,
    createdAt: str(raw.createdAt),
    updatedAt: str(raw.updatedAt),
  };
}

function mapEvidence(raw: Raw): Task['evidence'][number] {
  return {
    id: str(raw.id),
    taskId: str(raw.taskId),
    agentId: str(raw.agentId),
    kind: str(raw.kind, 'note') as Task['evidence'][number]['kind'],
    payload: str(raw.payload),
    createdAt: str(raw.createdAt),
  };
}

function scopeCategory(scope: string): ContextItem['scope'] {
  if (scope.startsWith('/room/')) return 'room';
  if (scope.startsWith('/agent/')) return 'agent';
  if (scope.startsWith('/user/')) return 'user';
  return 'global';
}

function mapMemory(raw: Raw): ContextItem {
  const scope = str(raw.scope, '/global');
  return {
    id: str(raw.id),
    scope: scopeCategory(scope),
    scopeLabel: scope,
    kind: str(raw.kind, 'observation') as ContextItem['kind'],
    text: str(raw.text),
    evidenceRank: str(raw.evidenceRank, 'agent') as ContextItem['evidenceRank'],
    importance: num(raw.importance, 5),
    keywords: arr(raw.keywords).map((k) => str(k)),
    createdAt: str(raw.createdAt),
    feedback: (raw.feedback as ContextItem['feedback']) ?? null,
  };
}

function mapKnowledge(raw: Raw): KnowledgeItem {
  return {
    id: str(raw.id),
    title: str(raw.title),
    body: str(raw.body),
    status: str(raw.status, 'proposed') as KnowledgeItem['status'],
    proposedBy: str(raw.proposedBy),
    createdAt: str(raw.createdAt),
  };
}

function mapApproval(raw: Raw): Approval {
  const action = (raw.action ?? {}) as Raw;
  const params = (action.params ?? {}) as Raw;
  return {
    id: str(raw.id),
    roomId: typeof raw.roomId === 'string' ? raw.roomId : '',
    requestedBy: str(raw.requestedBy),
    actionTitle: str(action.summary, str(action.type, 'Aksi')),
    consequence: `Jenis aksi: ${str(action.type, '—')}. Dieksekusi persis sekali setelah disetujui.`,
    detail: JSON.stringify(params),
    status: str(raw.status, 'pending') as Approval['status'],
    createdAt: str(raw.createdAt),
    expiresAt: typeof raw.expiresAt === 'string' ? raw.expiresAt : new Date(Date.now() + 15 * 60_000).toISOString(),
  };
}

/* ---------------- Engine nyata (REST + WS) ---------------- */

class EngineClient implements AstaClient {
  private listeners = new Set<Listener>();
  private ws: WebSocket | null = null;
  private roomIds = new Set<string>();
  private closed = false;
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
    const body = (await res.json().catch(() => ({}))) as Raw;
    if (!res.ok) throw new ApiError(str(body.error) || `Engine menolak permintaan (${res.status}).`, undefined, res.status);
    return body as T;
  }

  private connectWs() {
    if (this.closed || !this.cfg.token) return; // tanpa token: WS pasti 401, tunggu login
    try {
      const tokenQs = this.cfg.token ? `?token=${encodeURIComponent(this.cfg.token)}` : '';
      const url = this.cfg.baseUrl
        ? this.cfg.baseUrl.replace(/^http/, 'ws').replace(/\/$/, '') + `/ws${tokenQs}`
        : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws${tokenQs}`;
      this.ws = new WebSocket(url);
      this.ws.onopen = () => {
        this.listeners.forEach((fn) => fn({ type: 'presence', online: true }));
        this.roomIds.forEach((id) => this.sendSubscribe(id));
      };
      this.ws.onmessage = (ev) => {
        try { this.dispatch(JSON.parse(ev.data as string) as Raw); } catch { /* abaikan frame rusak */ }
      };
      this.ws.onclose = () => {
        this.listeners.forEach((fn) => fn({ type: 'presence', online: false }));
        if (!this.closed) setTimeout(() => this.connectWs(), 3000);
      };
      this.ws.onerror = () => { try { this.ws?.close(); } catch { /* abaikan */ } };
    } catch { /* WS gagal — REST tetap jalan */ }
  }

  private sendSubscribe(roomId: string) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'room.subscribe', roomId }));
  }

  subscribeRooms(ids: string[]) {
    ids.forEach((id) => { if (!this.roomIds.has(id)) { this.roomIds.add(id); this.sendSubscribe(id); } });
  }

  private dispatch(raw: Raw) {
    const type = str(raw.type);
    const emit = (e: StreamEvent) => this.listeners.forEach((fn) => fn(e));
    switch (type) {
      case 'message.created':
        emit({ type: 'message.created', message: mapMessage((raw.message ?? {}) as Raw) });
        break;
      case 'message.delta':
        emit({ type: 'message.delta', messageId: str(raw.messageId), roomId: str(raw.roomId), agentId: str(raw.agentId), delta: str(raw.delta) });
        break;
      case 'agent.status': {
        const status = str(raw.status, 'online') as Agent['status'];
        emit({ type: 'agent.status', agentId: str(raw.agentId), status, aiState: status === 'busy' ? 'thinking' : 'idle' });
        break;
      }
      case 'presence':
        for (const a of arr(raw.agents) as Raw[]) {
          const status = str(a.status, 'offline') as Agent['status'];
          emit({ type: 'agent.status', agentId: str(a.agentId), status, aiState: status === 'busy' ? 'thinking' : 'idle' });
        }
        emit({ type: 'presence', online: true });
        break;
      case 'task.updated':
        emit({ type: 'task.updated', task: mapTask((raw.task ?? {}) as Raw) });
        break;
      case 'approval.requested':
        emit({ type: 'approval.requested', approval: mapApproval((raw.approval ?? {}) as Raw) });
        break;
      case 'approval.decided':
        emit({ type: 'approval.decided', approval: mapApproval((raw.approval ?? {}) as Raw) });
        break;
      case 'memory.written':
        emit({ type: 'memory.written', item: mapMemory((raw.item ?? {}) as Raw) });
        break;
      case 'room.typing':
        emit({ type: 'room.typing', roomId: str(raw.roomId), agentId: str(raw.agentId), typing: raw.typing === true });
        break;
      case 'error':
        emit({ type: 'error', message: str(raw.message, 'Engine melaporkan kesalahan.') });
        break;
      default:
        break; // routing.decided dll. tidak ditampilkan
    }
  }

  subscribe(fn: Listener) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  setOnline() { /* kehadiran ditentukan WS */ }
  dispose() {
    this.closed = true;
    this.listeners.clear();
    try { this.ws?.close(); } catch { /* abaikan */ }
    this.ws = null;
  }

  async health() { const t = performance.now(); await this.req('/api/health'); return { ok: true, latencyMs: Math.round(performance.now() - t) }; }

  async me(): Promise<MeInfo> {
    return mapMe(await this.req<Raw>('/api/auth/me'));
  }

  async logout(): Promise<void> {
    await this.req('/api/auth/logout', { method: 'POST', body: '{}' }).catch(() => undefined);
  }

  async switchWorkspace(workspaceId: string): Promise<MeInfo> {
    return mapMe(await this.req<Raw>('/api/auth/switch-workspace', { method: 'POST', body: JSON.stringify({ workspaceId }) }));
  }

  async createWorkspace(name: string): Promise<MeInfo> {
    return mapMe(await this.req<Raw>('/api/workspaces', { method: 'POST', body: JSON.stringify({ name }) }));
  }

  async renameWorkspace(workspaceId: string, name: string): Promise<void> {
    await this.req(`/api/workspaces/${workspaceId}`, { method: 'PATCH', body: JSON.stringify({ name }) });
  }

  async listMembers(workspaceId: string): Promise<WorkspaceMember[]> {
    const r = await this.req<{ members: Raw[] }>(`/api/workspaces/${workspaceId}/members`);
    return r.members.map((m) => ({
      userId: str(m.userId),
      email: str(m.email),
      displayName: str(m.displayName),
      role: str(m.role) === 'owner' ? 'owner' : 'member',
      agentId: str(m.agentId),
      handle: str(m.handle),
    }));
  }

  async inviteMember(workspaceId: string, email: string): Promise<WorkspaceMember> {
    const r = await this.req<{ member: Raw }>(`/api/workspaces/${workspaceId}/members`, {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    const m = r.member;
    return {
      userId: str(m.userId),
      email: str(m.email),
      displayName: str(m.displayName),
      role: str(m.role) === 'owner' ? 'owner' : 'member',
      agentId: str(m.agentId),
      handle: str(m.handle),
    };
  }

  async updateProfile(displayName: string): Promise<MeInfo> {
    return mapMe(await this.req<Raw>('/api/auth/me', { method: 'PATCH', body: JSON.stringify({ displayName }) }));
  }

  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    await this.req('/api/auth/change-password', { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) });
  }

  async resendVerification(): Promise<{ alreadyVerified: boolean }> {
    const r = await this.req<{ alreadyVerified?: unknown }>('/api/auth/resend-verification', { method: 'POST', body: '{}' });
    return { alreadyVerified: r.alreadyVerified === true };
  }

  async listAgents(): Promise<Agent[]> {
    const [agentsRes, usage] = await Promise.all([
      this.req<{ agents: Raw[] }>('/api/agents'),
      this.usage().catch(() => ({ tokensToday: 0, costToday: 0, perAgent: [] })),
    ]);
    const tokens = new Map(usage.perAgent.map((p) => [p.agentId, p.tokens]));
    const agents = agentsRes.agents.map((a) => mapAgent(a, tokens.get(str(a.id)) ?? 0));
    // Kuota per agent (snapshot terakhir) — best effort
    await Promise.all(agents.filter((a) => a.kind !== 'human').map(async (a) => {
      try {
        const r = await this.req<{ quota: Raw | null }>(`/api/agents/${a.id}`);
        const rem = r.quota?.remaining;
        if (typeof rem === 'number' && rem >= 0 && rem <= 100) a.quotaRemaining = rem;
        if (typeof r.quota?.resetAt === 'string') a.quotaResetAt = r.quota.resetAt;
      } catch { /* kuota opsional */ }
    }));
    return agents;
  }

  async listRooms(): Promise<Room[]> {
    const r = await this.req<{ rooms: Raw[] }>('/api/rooms');
    return r.rooms.map(mapRoom);
  }

  async createRoom(name: string, topic: string, memberIds: string[]): Promise<Room> {
    const r = await this.req<{ room: Raw; members: Raw[] }>('/api/rooms', {
      method: 'POST',
      body: JSON.stringify({ name, topic, mode: 'open', groupMode: 'relay', memberIds }),
    });
    return mapRoom({ ...r.room, members: r.members });
  }

  async listMessages(roomId: string, afterSeq = 0): Promise<Message[]> {
    const r = await this.req<{ messages: Raw[] }>(`/api/rooms/${roomId}/messages?after_seq=${afterSeq}&limit=200`);
    return r.messages.map(mapMessage);
  }

  async sendMessage(roomId: string, text: string, replyTo?: string): Promise<Message> {
    const r = await this.req<{ message: Raw }>(`/api/rooms/${roomId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ text, replyTo: replyTo ?? null }),
    });
    return mapMessage(r.message);
  }

  async listTasks(): Promise<Task[]> {
    const r = await this.req<{ tasks: Raw[] }>('/api/tasks');
    return r.tasks.map((t) => mapTask(t));
  }

  async getTask(id: string): Promise<Task> {
    const r = await this.req<{ task: Raw; evidence: Raw[] }>(`/api/tasks/${id}`);
    return mapTask(r.task, r.evidence.map(mapEvidence));
  }

  async submitEvidence(taskId: string, kind: string, payload: string): Promise<Task> {
    await this.req(`/api/tasks/${taskId}/evidence`, { method: 'POST', body: JSON.stringify({ kind, payload }) });
    return this.getTask(taskId);
  }

  async verifyTask(taskId: string): Promise<Task> {
    await this.req(`/api/tasks/${taskId}/verify`, { method: 'POST', body: JSON.stringify({ decision: 'approve' }) });
    return this.getTask(taskId);
  }

  async searchMemory(q: string, scope?: string): Promise<ContextItem[]> {
    const p = new URLSearchParams({ q, limit: '50' });
    const r = await this.req<{ results: Raw[] }>(`/api/memory/search?${p}`);
    const items = r.results.map(mapMemory);
    return scope && scope !== 'all' ? items.filter((i) => i.scope === scope) : items;
  }

  async listKnowledge(): Promise<KnowledgeItem[]> {
    const r = await this.req<{ knowledge: Raw[] }>('/api/knowledge');
    return r.knowledge.map(mapKnowledge);
  }

  async proposeKnowledge(title: string, body: string): Promise<KnowledgeItem> {
    const r = await this.req<{ knowledge: Raw }>('/api/knowledge', { method: 'POST', body: JSON.stringify({ title, body }) });
    return mapKnowledge(r.knowledge);
  }

  async reviewKnowledge(id: string, approve: boolean): Promise<KnowledgeItem> {
    const r = await this.req<{ knowledge: Raw }>(`/api/knowledge/${id}/review`, {
      method: 'POST',
      body: JSON.stringify({ decision: approve ? 'approve' : 'reject' }),
    });
    return mapKnowledge(r.knowledge);
  }

  async listApprovals(): Promise<Approval[]> {
    const r = await this.req<{ approvals: Raw[] }>('/api/approvals');
    return r.approvals.map(mapApproval);
  }

  async decideApproval(id: string, approve: boolean): Promise<Approval> {
    const r = await this.req<{ approval: Raw }>(`/api/approvals/${id}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision: approve ? 'approve' : 'reject' }),
    });
    return mapApproval(r.approval);
  }

  async usage(): Promise<UsageSummary> {
    const r = await this.req<{ usage: Raw[] }>('/api/usage/summary');
    const perAgent = r.usage.map((u) => ({ agentId: str(u.agentId), tokens: num(u.tokensIn) + num(u.tokensOut) }));
    return { tokensToday: perAgent.reduce((n, p) => n + p.tokens, 0), costToday: 0, perAgent };
  }

  async createAgent(input: CreateAgentInput): Promise<Agent> {
    const handle = input.handle.replace(/^@/, '');
    const brainConfig: Record<string, unknown> = {};
    if (input.brainType === 'cli') brainConfig.command = input.command ?? '';
    else if (input.brainType === 'muse-session') {
      brainConfig.accountId = input.museAccountId ?? '';
      brainConfig.threadMode = input.threadMode ?? 'side';
    } else if (input.brainType !== 'mock') {
      brainConfig.baseUrl = input.endpoint || 'https://api.openai.com/v1';
      brainConfig.model = input.model || 'gpt-4o-mini';
    }
    const r = await this.req<{ agent: Raw }>('/api/agents', {
      method: 'POST',
      body: JSON.stringify({
        handle,
        displayName: input.displayName,
        kind: input.kind === 'mock' ? 'api' : input.kind,
        brainType: input.brainType,
        brainConfig,
        card: {
          name: input.displayName,
          handle,
          version: '1.0.0',
          brainType: input.brainType,
          skills: input.skills.map((s) => ({ id: s.toLowerCase().replace(/\s+/g, '-'), name: s })),
          tags: [],
          capabilities: { streaming: true, tools: true, handoff: true, memory: true },
          security: { schemes: ['bearer'] },
        },
        permissionLevel: 3,
      }),
    });
    const agent = mapAgent(r.agent);
    if (input.apiKey) {
      await this.req('/api/secrets', { method: 'POST', body: JSON.stringify({ agentId: agent.id, name: 'api_key', value: input.apiKey }) });
      agent.secretStored = true;
    }
    return agent;
  }

  async testAgent(id: string) {
    const r = await this.req<{ ok: boolean; brainType: string; capabilities: Raw; quota: Raw | null }>(`/api/agents/${id}/test`, { method: 'POST', body: '{}' });
    const caps = Object.entries(r.capabilities ?? {}).filter(([, v]) => v === true).map(([k]) => k).join(', ');
    return { ok: r.ok, detail: `Otak ${r.brainType} siap · kapabilitas: ${caps || '—'}` };
  }

  async stopRun(roomId: string): Promise<void> {
    await this.req(`/api/rooms/${roomId}/stop`, { method: 'POST', body: '{}' });
  }

  private mapMuseAccount(raw: Raw): MuseAccount {
    return {
      id: str(raw.id),
      label: str(raw.label),
      status: str(raw.status, 'disconnected') as MuseAccount['status'],
      lastCheckedAt: typeof raw.lastCheckedAt === 'string' ? raw.lastCheckedAt : null,
      lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
      createdAt: str(raw.createdAt),
    };
  }

  async listMuseAccounts(): Promise<MuseAccount[]> {
    const r = await this.req<{ accounts: Raw[] }>('/api/muse-accounts');
    return r.accounts.map((a) => this.mapMuseAccount(a));
  }

  async createMuseAccount(label: string): Promise<MuseAccount> {
    const r = await this.req<{ account: Raw }>('/api/muse-accounts', {
      method: 'POST',
      body: JSON.stringify({ label }),
    });
    return this.mapMuseAccount(r.account);
  }

  async connectMuseAccount(id: string): Promise<MuseAccount> {
    const r = await this.req<{ account: Raw }>(`/api/muse-accounts/${id}/connect`, { method: 'POST', body: '{}' });
    return this.mapMuseAccount(r.account);
  }

  async importMuseCookies(id: string, cookies: string): Promise<MuseAccount> {
    const r = await this.req<{ account: Raw }>(`/api/muse-accounts/${id}/cookies`, {
      method: 'POST',
      body: JSON.stringify({ cookies }),
    });
    return this.mapMuseAccount(r.account);
  }

  async testMuseAccount(id: string): Promise<MuseAccount> {
    const r = await this.req<{ account: Raw }>(`/api/muse-accounts/${id}/test`, { method: 'POST', body: '{}' });
    return this.mapMuseAccount(r.account);
  }

  async deleteMuseAccount(id: string): Promise<void> {
    await this.req(`/api/muse-accounts/${id}`, { method: 'DELETE' });
  }
}

export function createClient(cfg: ConnectionConfig): AstaClient {
  return cfg.mode === 'mock' ? new MockClient() : new EngineClient(cfg);
}
