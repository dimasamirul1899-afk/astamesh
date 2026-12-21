// Klien API AstaMesh — REST + WebSocket sesuai DESIGN.md §7 dan kontrak
// server terverifikasi (packages/core events/types, apps/server routes).
import type {
  Agent, Approval, ContextItem, Device, DeviceExec, GeminiCliAccount, GeminiCliStatus, GeminiCliTestResult, Handoff, HandoffIntent, KnowledgeItem, MeInfo, Message, MuseAccount, ProxyProfile, ProxyProfileInput, Room, StreamEvent, Task, UsageHistory, UsageSummary, WorkspaceMember,
} from './types';

export type ConnectorKind = 'whatsapp' | 'telegram_bot' | 'youtube' | 'github' | 'facebook_page';
export type ConnectorStatus = 'disconnected' | 'connecting' | 'pairing' | 'connected' | 'error';
export interface ConnectorKindDefinition { kind: ConnectorKind; label: string; description: string; credentialFields: string[]; }
export interface Connector {
  id: string; kind: ConnectorKind; label: string; status: ConnectorStatus;
  hasCredentials: boolean; lastError: string | null; lastCheckedAt: string | null;
  createdAt: string; config: Record<string, unknown>; qr?: string | null;
}
export interface ConnectorCredentials { [key: string]: string; }
export interface ConnectorTestResult { connected: boolean; summary?: Record<string, unknown>; error?: string; }
export interface WhatsAppConnectorState { connector: Connector; qr: string | null; status: ConnectorStatus; }

/** Teman/peminta: hanya nama + id pihak lain, tanpa email (privasi). */
export interface FriendEntry {
  friendshipId: string;
  userId: string;
  name: string;
  presence: 'online' | 'offline';
  lastActiveAt: string | null;
}
export interface FriendsList {
  friends: FriendEntry[];
  incoming: FriendEntry[];
  outgoing: FriendEntry[];
}

/** Agent terjadwal (v0.23.0). */
export type SchedulePattern = 'once' | 'daily' | 'weekly' | 'interval';
export interface AgentSchedule {
  id: string;
  workspaceId: string;
  userId: string;
  agentId: string;
  roomId: string;
  name: string;
  prompt: string;
  pattern: SchedulePattern;
  timeOfDay: string | null;
  weekdays: number[] | null;
  intervalMinutes: number | null;
  runAt: string | null;
  timezone: string;
  active: boolean;
  endsAt: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastMessageId: string | null;
  summary: string;
  createdAt: string;
  updatedAt: string;
}
export interface ScheduleInput {
  name: string;
  prompt: string;
  roomId: string;
  pattern: SchedulePattern;
  timeOfDay?: string | null;
  weekdays?: number[] | null;
  intervalMinutes?: number | null;
  runAt?: string | null;
  timezone?: string;
  endsAt?: string | null;
}
export interface ScheduleRun {
  id: string;
  scheduleId: string;
  firedAt: string;
  status: string;
  messageId: string | null;
  detail: string;
}

/** Notifikasi push (v0.24.0). */
export type PushSubscriptionKind = 'webpush' | 'fcm';
export interface PushSubscriptionInfo {
  id: string;
  kind: PushSubscriptionKind;
  endpoint: string;
  userAgent: string;
  createdAt: string;
  lastSeenAt: string;
}
export interface PushPreferences {
  agentReply: boolean;
  dm: boolean;
  friendRequest: boolean;
  scheduledRun: boolean;
  marketplaceSale: boolean;
  quietStart: string | null;
  quietEnd: string | null;
  timezone: string;
}
export type PushSubscriptionInput =
  | { kind: 'webpush'; endpoint: string; keys: { p256dh: string; auth: string }; userAgent?: string }
  | { kind: 'fcm'; token: string; userAgent?: string };

export function mapFriendEntry(raw: Record<string, unknown>): FriendEntry {
  return {
    friendshipId: typeof raw.friendshipId === 'string' ? raw.friendshipId : '',
    userId: typeof raw.userId === 'string' ? raw.userId : '',
    name: typeof raw.name === 'string' ? raw.name : 'Pengguna',
    presence: raw.presence === 'online' ? 'online' : 'offline',
    lastActiveAt: typeof raw.lastActiveAt === 'string' ? raw.lastActiveAt : null,
  };
}

const connectorKinds = new Set<ConnectorKind>(['whatsapp', 'telegram_bot', 'youtube', 'github', 'facebook_page']);
const connectorStatuses = new Set<ConnectorStatus>(['disconnected', 'connecting', 'pairing', 'connected', 'error']);
export function mapConnector(raw: Record<string, unknown>): Connector {
  return {
    id: typeof raw.id === 'string' ? raw.id : '',
    kind: connectorKinds.has(raw.kind as ConnectorKind) ? raw.kind as ConnectorKind : 'github',
    label: typeof raw.label === 'string' ? raw.label : '',
    status: connectorStatuses.has(raw.status as ConnectorStatus) ? raw.status as ConnectorStatus : 'disconnected',
    hasCredentials: raw.hasCredentials === true,
    lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
    lastCheckedAt: typeof raw.lastCheckedAt === 'string' ? raw.lastCheckedAt : null,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    config: typeof raw.config === 'object' && raw.config !== null ? raw.config as Record<string, unknown> : {},
    qr: typeof raw.qr === 'string' ? raw.qr : null,
  };
}

export interface MuseLoginConfig {
  manualLoginAvailable: boolean;
  hasDefaultVpn: boolean;
  hasDefaultProxy: boolean;
  defaultProxy: { protocol: 'http' | 'socks5'; hostMasked: string; port: number } | null;
  defaultProxyInvalid: boolean;
  hasDefaultProxyProfile: boolean;
  /** Proxy server terkelola operator; hanya boolean, tanpa kredensial. */
  hasServerProxy: boolean;
  serverProxyInvalid: boolean;
}

export interface ConnectionConfig {
  baseUrl: string;
  token: string;
}

const LS_KEY = 'astamesh.connection';

export function isNativeShell(): boolean {
  const w = window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } };
  return w.Capacitor?.isNativePlatform?.() === true;
}

/** Shell desktop Tauri (Rust): origin webview bukan origin engine, jadi
 *  perlakukan seperti native — engine bawaan mesh, kolom alamat tampil,
 *  dan URL engine lokal dari sidecar tidak dimigrasi ke origin webview. */
function isTauriShell(): boolean {
  const w = window as unknown as { __TAURI_INTERNALS__?: unknown; __TAURI__?: unknown };
  return w.__TAURI_INTERNALS__ !== undefined || w.__TAURI__ !== undefined;
}

/** Engine bawaan: origin yang sama bila UI disajikan engine (web publik &
 *  desktop), mesh.astastore.id di aplikasi native, lokal untuk pengembangan. */
export const DEFAULT_ENGINE_URL: string = (() => {
  const env = import.meta.env.VITE_ENGINE_URL as string | undefined;
  if (env) return env;
  if (typeof window !== 'undefined' && /^https?:$/.test(window.location.protocol)) {
    if (isNativeShell() || isTauriShell()) return 'https://mesh.astastore.id';
    return window.location.origin;
  }
  return 'http://127.0.0.1:8787';
})();

/** True bila kolom "Alamat engine" perlu ditampilkan (hanya shell lokal/native). */
export const SHOW_ENGINE_FIELD: boolean = (() => {
  if (typeof window === 'undefined') return true;
  if (isNativeShell() || isTauriShell()) return true;
  const h = window.location.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h === '';
})();

/** Token sesi dari fragment hasil login Google (#token=ams_…): ambil sekali, bersihkan URL. */
function takeFragmentToken(): string | null {
  if (typeof window === 'undefined' || !window.location.hash) return null;
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const token = params.get('token');
  if (!token || !token.startsWith('ams_')) return null;
  params.delete('token');
  const rest = params.toString();
  window.history.replaceState(
    null,
    '',
    `${window.location.pathname}${window.location.search}${rest ? `#${rest}` : ''}`,
  );
  return token;
}

export function loadConnection(): ConnectionConfig {
  const fragmentToken = takeFragmentToken();
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ConnectionConfig>;
      let baseUrl = parsed.baseUrl ?? DEFAULT_ENGINE_URL;
      // Migrasi: konfigurasi lama menunjuk engine lokal padahal UI kini
      // disajikan dari origin publik — pakai origin yang sama.
      if (!SHOW_ENGINE_FIELD && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(baseUrl)) {
        baseUrl = window.location.origin;
      }
      const connection = { baseUrl, token: fragmentToken ?? parsed.token ?? '' };
      if (fragmentToken) saveConnection(connection);
      return connection;
    }
  } catch { /* abaikan */ }
  const connection = { baseUrl: DEFAULT_ENGINE_URL, token: fragmentToken ?? '' };
  if (fragmentToken) saveConnection(connection);
  return connection;
}

export function saveConnection(c: ConnectionConfig) {
  localStorage.setItem(LS_KEY, JSON.stringify(c));
}

export class ApiError extends Error {
  errorId: string;
  status?: number;
  /** Kode mesin dari engine (mis. otp_wrong) bila dikirim. */
  code?: string;
  /** Sisa percobaan OTP dari engine bila dikirim. */
  attemptsLeft?: number;
  /** Tipe error upstream (mis. invalidCode) bila dikirim engine. */
  upstreamType?: string | null;
  constructor(message: string, errorId = `ERR-${Math.random().toString(36).slice(2, 8).toUpperCase()}`, status?: number, code?: string, attemptsLeft?: number, upstreamType?: string | null) {
    super(message);
    this.errorId = errorId;
    this.status = status;
    this.code = code;
    this.attemptsLeft = attemptsLeft;
    this.upstreamType = upstreamType;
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

/** Tukar kode deep link login Google aplikasi native → sesi. Kode sekali
 *  pakai dari engine; nonce membuktikan aplikasi ini yang memulai login. */
export async function exchangeGoogleMobileCode(baseUrl: string, code: string, nonce: string): Promise<AuthResult> {
  const body = await authRequest(baseUrl, '/api/auth/google/mobile/exchange', { code, nonce });
  if (typeof body.token !== 'string') throw new ApiError('Login Google gagal: engine tidak menerbitkan token.');
  return { ...mapMe(body), token: body.token };
}

export interface AuthConfig {
  turnstileSiteKey: string | null;
  googleLogin: boolean;
}

/** Konfigurasi auth publik engine (site key Turnstile; null = nonaktif). */
export async function fetchAuthConfig(baseUrl: string): Promise<AuthConfig> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl.replace(/\/$/, '')}/api/auth/config`);
  } catch {
    return { turnstileSiteKey: null, googleLogin: false };
  }
  if (!res.ok) return { turnstileSiteKey: null, googleLogin: false };
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return {
    turnstileSiteKey: typeof body.turnstileSiteKey === 'string' ? body.turnstileSiteKey : null,
    googleLogin: body.googleLogin === true,
  };
}

export type DownloadPlatform = 'windows' | 'linux-appimage' | 'linux-deb' | 'android';

export interface DownloadFileInfo {
  platform: DownloadPlatform;
  label: string;
  file: string;
  size: number;
  url: string;
}

export interface DownloadsInfo {
  version: string | null;
  files: DownloadFileInfo[];
}

/** Daftar installer aplikasi dari engine (publik; kosong bila belum ada rilis). */
export async function fetchDownloads(baseUrl: string): Promise<DownloadsInfo> {
  const empty: DownloadsInfo = { version: null, files: [] };
  let res: Response;
  try {
    res = await fetch(`${baseUrl.replace(/\/$/, '')}/api/downloads`);
  } catch {
    return empty;
  }
  if (!res.ok) return empty;
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const files = Array.isArray(body.files)
    ? body.files.filter(
        (f): f is DownloadFileInfo =>
          typeof f === 'object' && f !== null &&
          typeof (f as DownloadFileInfo).file === 'string' &&
          typeof (f as DownloadFileInfo).url === 'string' &&
          typeof (f as DownloadFileInfo).size === 'number',
      )
    : [];
  return { version: typeof body.version === 'string' ? body.version : null, files };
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
  kind: 'api' | 'cli' | 'muse-session';
  brainType: 'openai-compat' | 'anthropic' | 'gemini' | 'cli' | 'muse-session' | 'gemini-cli';
  endpoint?: string;
  model?: string;
  command?: string;
  museAccountId?: string;
  geminiAccountId?: string;
  threadMode?: 'side' | 'main';
  skills: string[];
  apiKey?: string;
}

export interface UpdateAgentInput {
  displayName: string;
  handle: string;
  /** Brain type saat ini (tidak diganti lewat edit) — menentukan bentuk brainConfig. */
  brainType: string;
  endpoint?: string;
  model?: string;
  command?: string;
  accountId?: string;
  threadMode?: 'side' | 'main';
  skills: string[];
  /** Skill dokumen (.md) — digabung ke card.skills dengan isi markdown. */
  skillDocs?: Array<{ name: string; content: string }>;
  permissionLevel: number;
  /** Write-only: kosong = key lama dipertahankan. */
  apiKey?: string;
  /** Field halaman agent (opsional; tidak diisi = tidak diubah). */
  avatarHue?: number;
  description?: string;
  tags?: string[];
  soul?: string;
  instructions?: string;
  guardrails?: string;
  capabilities?: { streaming: boolean; tools: boolean; handoff: boolean; memory: boolean; media?: boolean; web?: boolean; files?: boolean; code?: boolean };
}

export interface MessagePageResult {
  messages: Message[];
  page: { oldestSeq: number | null; newestSeq: number | null; hasMore: boolean };
}

export interface ListMessagesOpts {
  mode?: 'after' | 'latest' | 'before';
  cursor?: number;
  limit?: number;
  seen?: boolean;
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
  listConnectorKinds(): Promise<ConnectorKindDefinition[]>;
  listConnectors(): Promise<Connector[]>;
  createConnector(kind: ConnectorKind, label: string, credentials: ConnectorCredentials): Promise<Connector>;
  validateConnector(kind: ConnectorKind, credentials: ConnectorCredentials): Promise<ConnectorTestResult>;
  testConnector(id: string): Promise<ConnectorTestResult>;
  deleteConnector(id: string): Promise<void>;
  startWhatsAppConnector(id: string): Promise<WhatsAppConnectorState>;
  logoutWhatsAppConnector(id: string): Promise<WhatsAppConnectorState>;
  whatsappStatusConnector(id: string): Promise<WhatsAppConnectorState>;
  sendWhatsAppTest(id: string, to: string, text: string): Promise<ConnectorTestResult>;
  sendTelegramTest(id: string, chatId: string, text: string): Promise<ConnectorTestResult>;
  listFriends(): Promise<FriendsList>;
  requestFriend(email: string): Promise<FriendEntry>;
  acceptFriend(friendshipId: string): Promise<FriendEntry>;
  declineFriend(friendshipId: string): Promise<void>;
  blockFriend(friendshipId: string): Promise<void>;
  removeFriend(friendshipId: string): Promise<void>;
  openDmRoom(friendshipId: string): Promise<Room>;
  listSchedules(agentId: string): Promise<AgentSchedule[]>;
  createSchedule(agentId: string, input: ScheduleInput): Promise<AgentSchedule>;
  updateSchedule(id: string, patch: Partial<ScheduleInput> & { active?: boolean }): Promise<AgentSchedule>;
  deleteSchedule(id: string): Promise<void>;
  runScheduleNow(id: string): Promise<{ run: ScheduleRun; schedule: AgentSchedule | null }>;
  listScheduleRuns(id: string): Promise<ScheduleRun[]>;
  getVapidPublicKey(): Promise<{ publicKey: string; fcmConfigured: boolean }>;
  listPushSubscriptions(): Promise<{ subscriptions: PushSubscriptionInfo[]; fcmConfigured: boolean }>;
  registerPushSubscription(input: PushSubscriptionInput): Promise<PushSubscriptionInfo>;
  deletePushSubscription(id: string): Promise<void>;
  unsubscribePushEndpoint(endpoint: string): Promise<void>;
  getPushPreferences(): Promise<PushPreferences>;
  updatePushPreferences(prefs: Partial<PushPreferences>): Promise<PushPreferences>;
  sendTestPush(): Promise<{ subscriptions: number; sent: number; failed: number; fcmConfigured: boolean }>;
  listAgents(): Promise<Agent[]>;
  listRooms(): Promise<Room[]>;
  createRoom(name: string, topic: string, memberIds: string[], privateAgentId?: string): Promise<Room>;
  addRoomMember(roomId: string, agentId: string): Promise<void>;
  removeRoomMember(roomId: string, agentId: string): Promise<void>;
  roomDeleteInfo(roomId: string): Promise<{ kind: 'room' | 'dm'; name: string; canDelete: boolean; canHide: boolean; messageCount: number; attachmentCount: number; taskCount: number }>;
  deleteRoom(roomId: string): Promise<{ ok: boolean; hidden?: boolean; deleted?: { messages: number; attachments: number; tasks: number } }>;
  updateRoomHopLimit(roomId: string, hopLimit: number): Promise<Room>;
  listMessages(roomId: string, opts?: ListMessagesOpts): Promise<MessagePageResult>;
  sendMessage(roomId: string, text: string, replyTo?: string, clientMessageId?: string): Promise<Message>;
  uploadAttachment(roomId: string, file: File): Promise<GalleryAttachment>;
  sendMessageWithAttachments(roomId: string, text: string, attachments: { id: string; name: string; mimeType: string; size: number }[], clientMessageId?: string): Promise<Message>;
  attachmentBlob(id: string, opts?: { thumb?: boolean }): Promise<Blob>;
  listAttachments(kind?: string): Promise<GalleryAttachment[]>;
  getMediaConfig(): Promise<MediaConfig>;
  updateMediaConfig(input: { provider: 'fal' | 'openai' | 'cloudflare'; baseUrl?: string; imageModel?: string; ttsModel?: string; videoModel?: string; cfAccountId?: string; ttsSource?: 'provider' | 'local'; ttsVoice?: string }): Promise<MediaConfig>;
  setMediaKey(apiKey: string): Promise<void>;
  deleteMediaKey(): Promise<void>;
  generateMedia(roomId: string, kind: 'image' | 'voice' | 'video', prompt: string): Promise<{ status: 'done' | 'processing'; jobId: string | null }>;
}

export interface GalleryAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: 'image' | 'audio' | 'video' | 'text' | 'html' | 'other';
  source: 'upload' | 'generated';
  roomId: string | null;
  uploaderId: string;
  hasThumb: boolean;
  createdAt: string;
}

export interface MediaConfig {
  provider: 'fal' | 'openai' | 'cloudflare';
  baseUrl: string | null;
  imageModel: string;
  ttsModel: string;
  videoModel: string;
  cfAccountId: string | null;
  ttsSource: 'provider' | 'local';
  ttsVoice: string;
  hasKey: boolean;
  localVoices?: LocalVoice[];
}

export interface LocalVoice {
  id: string;
  label: string;
  lang: string;
}

export interface AstaClient {
  listTasks(): Promise<Task[]>;
  createTask(input: {
    roomId: string;
    title: string;
    ownerAgent?: string | null;
    verifierAgent?: string | null;
    acceptanceCriteria?: string[];
    expectedOutputs?: string[];
  }): Promise<Task>;
  getTask(id: string): Promise<Task>;
  submitEvidence(taskId: string, kind: string, payload: string): Promise<Task>;
  startTask(taskId: string): Promise<Task>;
  submitTaskForVerification(taskId: string): Promise<Task>;
  cancelTask(taskId: string): Promise<Task>;
  verifyTask(taskId: string, decision?: 'approve' | 'reject', note?: string): Promise<Task>;
  createHandoff(input: {
    roomId: string;
    toAgent: string;
    intent: HandoffIntent;
    taskId?: string | null;
    sourceMessageId?: string | null;
    text: string;
  }): Promise<{ handoff?: Handoff; approval?: Approval }>;
  listHandoffs(roomId: string): Promise<Handoff[]>;
  setMemberPaused(roomId: string, agentId: string, paused: boolean): Promise<{ agentId: string; paused: boolean }>;
  searchMemory(q: string, category?: string): Promise<{ items: ContextItem[]; hint: 'no-terms' | null }>;
  listKnowledge(): Promise<KnowledgeItem[]>;
  proposeKnowledge(title: string, body: string): Promise<KnowledgeItem>;
  reviewKnowledge(id: string, approve: boolean): Promise<KnowledgeItem>;
  listApprovals(): Promise<Approval[]>;
  decideApproval(id: string, approve: boolean): Promise<Approval>;
  usage(): Promise<UsageSummary>;
  usageHistory(days: 7 | 30, agentId?: string): Promise<UsageHistory>;
  createAgent(input: CreateAgentInput): Promise<Agent>;
  updateAgent(id: string, input: UpdateAgentInput): Promise<Agent>;
  deleteAgentPreview(id: string): Promise<{ privateRooms: { id: string; name: string }[]; keptSoleRooms: { id: string; name: string }[] }>;
  deleteAgent(id: string): Promise<{ privateRooms: number; privateRoomIds: string[]; canceledTasks: number; canceledApprovals: number }>;
  testAgent(id: string): Promise<{ ok: boolean; detail: string }>;
  listMuseAccounts(): Promise<MuseAccount[]>;
  museLoginConfig(): Promise<MuseLoginConfig>;
  listProxyProfiles(): Promise<ProxyProfile[]>;
  createProxyProfile(input: ProxyProfileInput): Promise<ProxyProfile>;
  updateProxyProfile(id: string, input: Partial<ProxyProfileInput>): Promise<ProxyProfile>;
  deleteProxyProfile(id: string): Promise<void>;
  testProxyProfile(id: string): Promise<{ egressIp: string; elapsedMs: number }>;
  createMuseAccount(label: string, mode?: 'brain' | 'manual'): Promise<MuseAccount>;
  startMuseOtp(email: string, accountId?: string): Promise<{ pendingId: string; expiresInSec: number; sentAt: string | null; account: MuseAccount }>;
  confirmMuseOtp(pendingId: string, code: string): Promise<MuseAccount>;
  heartbeatMuseAccount(id: string): Promise<MuseAccount>;
  connectMuseAccount(id: string): Promise<MuseAccount>;
  startRemoteMuseLogin(id: string): Promise<void>;
  museRemoteLoginWsUrl(id: string): string;
  adoptManualMuse(id: string): Promise<MuseAccount>;
  importMuseCookies(id: string, cookies: string): Promise<MuseAccount>;
  importMuseSession(id: string, cookies: import('./native-login').NativeCookie[]): Promise<MuseAccount>;
  engineConnection(): { baseUrl: string; token: string };
  testMuseAccount(id: string): Promise<MuseAccount>;
  setMuseDefaultVpn(config: string | null): Promise<{ accounts: MuseAccount[]; hasDefaultVpn: boolean }>;
  updateMuseNetwork(id: string, update: import('./types').MuseNetworkUpdate): Promise<MuseAccount>;
  testMuseNetwork(id: string): Promise<import('./types').MuseNetworkTestResult>;
  auditAllMuseAccounts(): Promise<import('./types').MuseAuditAllResult>;
  telegramLinkStatus(): Promise<import('./types').TelegramLinkInfo>;
  issueTelegramLink(): Promise<import('./types').TelegramLinkIssue>;
  listSkillListings(params?: import('./types').ListingSearchParams): Promise<{ listings: import('./types').SkillListing[]; total: number }>;
  getSkillListing(id: string): Promise<import('./types').SkillListing>;
  listSkillReviews(id: string): Promise<import('./types').SkillReview[]>;
  submitSkillReview(id: string, input: { rating: number; body: string }): Promise<{ review: { rating: number; body: string }; avg_rating: number | null; review_count: number }>;
  getSellerProfile(id: string): Promise<import('./types').SellerProfile>;
  createSkillListing(input: { title: string; description: string; filename: string; skill_md: string; price_astac: number }): Promise<import('./types').SkillListing>;
  buySkillListing(id: string): Promise<import('./types').SkillPurchase>;
  unlistSkillListing(id: string): Promise<import('./types').SkillListing>;
  myMarketplace(): Promise<{ listings: import('./types').SkillListing[]; purchases: import('./types').SkillPurchase[] }>;
  installSkill(purchaseId: string, agentId: string): Promise<{ truncated: boolean; original_length: number; installed_length: number }>;
  getWallet(): Promise<import('./types').WalletInfo>;
  mergeWallet(): Promise<import('./types').WalletInfo>;
  createTopup(amountRp: number, requestId: string): Promise<import('./types').TopupInvoice>;
  topupStatus(invoiceId: string): Promise<{ invoice: import('./types').TopupInvoice; refreshed: boolean }>;
  listTopups(): Promise<import('./types').TopupInvoice[]>;
  unlinkTelegram(): Promise<{ ok: boolean; botNotified: boolean }>;
  getMuseUsage(id: string): Promise<{ usage: import('./types').MuseUsage; status: string; quota: import('./types').MuseQuotaInfo | null; remaining: number | null; remainingNote: string }>;
  deleteMuseAccount(id: string): Promise<void>;
  listGeminiAccounts(): Promise<GeminiCliAccount[]>;
  createGeminiAccount(label: string): Promise<GeminiCliAccount>;
  geminiAccountStatus(id: string): Promise<GeminiCliStatus>;
  testGeminiAccount(id: string): Promise<{ result: GeminiCliTestResult; status: GeminiCliStatus }>;
  deleteGeminiAccount(id: string): Promise<void>;
  listDevices(): Promise<Device[]>;
  createDevicePairing(): Promise<{ code: string; expiresAt: string }>;
  updateDevice(id: string, patch: { name?: string; autoApprove?: boolean }): Promise<Device>;
  deleteDevice(id: string): Promise<void>;
  deviceExec(deviceId: string, command: string, cwd?: string): Promise<DeviceExec>;
  listDeviceExecs(deviceId: string): Promise<DeviceExec[]>;
  approveDeviceExec(deviceId: string, execId: string): Promise<DeviceExec>;
  rejectDeviceExec(deviceId: string, execId: string): Promise<DeviceExec>;
  cancelDeviceExec(deviceId: string, execId: string): Promise<DeviceExec>;
  stopRun(roomId: string): Promise<void>;
  subscribe(fn: Listener): () => void;
  subscribeRooms(ids: string[]): void;
  /** Laporkan ruang yang sedang dibuka (null = tidak melihat ruang); push menahan notifikasi ruang itu. */
  setActiveRoom(roomId: string | null): void;
  setOnline(v: boolean): void;
  dispose(): void;
}

/* ---------------- Pemetaan payload server → model UI ---------------- */

type Raw = Record<string, unknown>;
const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
const num = (v: unknown, d = 0) => (typeof v === 'number' ? v : d);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function mapAgent(raw: Raw, tokensToday = 0, tokensEstimated = false): Agent {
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
    model: str(raw.kind) === 'human' ? undefined : str(raw.brainType) === 'muse-session' ? 'Sesi Muse' : str(raw.brainType) === 'gemini-cli' ? str(brainConfig.model) || 'Gemini CLI' : str(brainConfig.model) || str(raw.brainType),
    brainType: str(raw.brainType) || undefined,
    museAccountId: str(raw.brainType) === 'muse-session' ? str(brainConfig.accountId) || undefined : undefined,
    brainConfig: {
      baseUrl: str(brainConfig.baseUrl) || undefined,
      model: str(brainConfig.model) || undefined,
      command: str(brainConfig.command) || undefined,
      accountId: str(brainConfig.accountId) || undefined,
      threadMode: str(brainConfig.threadMode) || undefined,
    },
    permissionLevel: typeof raw.permissionLevel === 'number' ? raw.permissionLevel : undefined,
    card: {
      skills: arr(card.skills).map((s) => str((s as Raw).name)).filter(Boolean),
      skillDocs: arr(card.skills)
        .map((s) => ({ name: str((s as Raw).name), content: str((s as Raw).content) }))
        .filter((s) => s.name && s.content),
      tags: arr(card.tags).map((t) => str(t)),
      capabilities: Object.entries(caps).filter(([, v]) => v === true).map(([k]) => k),
      description: str(card.description) || undefined,
      soul: str(card.soul) || undefined,
      instructions: str(card.instructions) || undefined,
      guardrails: str(card.guardrails) || undefined,
    },
    tokensToday,
    tokensEstimated,
    secretStored: raw.hasApiKey === true ? true : str(raw.brainType) === 'mock' ? false : undefined,
    source: typeof raw.source === 'string' ? raw.source : null,
    astac: mapAstacMeter(raw.astac),
  };
}

function mapAstacMeter(raw: unknown): Agent['astac'] {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Raw;
  const nn = (v: unknown): number | null => (typeof v === 'number' ? v : null);
  return {
    balance: nn(r.balance),
    todayTokens: nn(r.todayTokens),
    cap: num(r.cap, 200000),
    lastDebitAstac: nn(r.lastDebitAstac),
    lastDebitAt: typeof r.lastDebitAt === 'string' ? r.lastDebitAt : null,
    checkedAt: typeof r.checkedAt === 'string' ? r.checkedAt : null,
  };
}

function mapRoom(raw: Raw): Room {
  const members = arr(raw.members) as Raw[];
  const dmPeerRaw = (raw.dmPeer ?? null) as Raw | null;
  const dmPeer = dmPeerRaw && typeof dmPeerRaw.userId === 'string'
    ? { userId: dmPeerRaw.userId, name: str(dmPeerRaw.name, 'Pengguna') }
    : null;
  const kind = raw.kind === 'dm' ? 'dm' as const : 'room' as const;
  return {
    id: str(raw.id),
    // DM tampil dengan nama lawan bicara, bukan nama netral tersimpan.
    name: kind === 'dm' && dmPeer ? dmPeer.name : str(raw.name),
    topic: str(raw.topic),
    mode: str(raw.mode, 'open') as Room['mode'],
    kind,
    dmPeer,
    dmCanSend: raw.dmCanSend === true,
    canDelete: raw.canDelete === true,
    hopLimit: typeof raw.hopLimit === 'number' ? raw.hopLimit : 3,
    memberIds: members.map((m) => str(m.agentId)),
    pausedMemberIds: members.filter((m) => m.paused === true).map((m) => str(m.agentId)),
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
  const attachments = arr(raw.parts)
    .filter((p) => (p as Raw).type === 'file')
    .map((p) => {
      const part = p as Raw;
      const m = String(part.uri ?? '').match(/^\/api\/attachments\/([A-Za-z0-9-]+)$/);
      return m
        ? { id: m[1], name: str(part.name, 'berkas'), mimeType: str(part.mimeType, 'application/octet-stream'), size: num(part.size) }
        : null;
    })
    .filter((a): a is NonNullable<typeof a> => a !== null);
  const dataPart = arr(raw.parts).find((p) => (p as Raw).type === 'data') as Raw | undefined;
  const data = (dataPart?.data ?? {}) as Raw;
  const m: Message = {
    id: str(raw.id),
    roomId: str(raw.roomId),
    seq: num(raw.seq),
    senderId: str(raw.senderId),
    kind,
    text,
    ...(attachments.length ? { attachments } : {}),
    createdAt: str(raw.createdAt, new Date().toISOString()),
    replyTo: typeof raw.replyTo === 'string' ? raw.replyTo : undefined,
    taskId: typeof raw.taskId === 'string' ? raw.taskId : undefined,
    sendState: 'sent',
    handoffTo: kind === 'handoff' && typeof data.toAgent === 'string' ? data.toAgent : undefined,
    pass: (raw.meta as Raw | undefined)?.pass === true || text.trim() === '[PASS]',
    scheduleName: (() => {
      const sched = (raw.meta as Raw | undefined)?.schedule as Raw | undefined;
      return sched && typeof sched.name === 'string' ? sched.name : undefined;
    })(),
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

function mapVerification(raw: Raw): Task['verifications'][number] {
  return {
    id: str(raw.id),
    taskId: str(raw.taskId),
    agentId: str(raw.agentId),
    decision: str(raw.decision, 'approve') as 'approve' | 'reject',
    note: typeof raw.note === 'string' ? raw.note : null,
    createdAt: str(raw.createdAt),
  };
}

function mapTask(raw: Raw, evidence: Task['evidence'] = [], verifications: Task['verifications'] = []): Task {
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
    verifications,
    verifiedBy: [...verifications].reverse().find((v) => v.decision === 'approve')?.agentId,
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

export function mapHandoff(raw: Raw, roomId = ''): Handoff {
  const intent = str(raw.intent, 'ask');
  const status = str(raw.status, 'stored');
  return {
    id: str(raw.id),
    roomId: typeof raw.roomId === 'string' ? raw.roomId : roomId,
    fromAgent: str(raw.fromAgent),
    toAgent: str(raw.toAgent),
    intent: (['ask', 'tell', 'queue'].includes(intent) ? intent : 'ask') as HandoffIntent,
    taskId: typeof raw.taskId === 'string' ? raw.taskId : null,
    messageId: str(raw.messageId),
    sourceMessageId: typeof raw.sourceMessageId === 'string' ? raw.sourceMessageId : null,
    status: (['stored', 'delivered', 'acknowledged', 'completed', 'failed'].includes(status) ? status : 'stored') as Handoff['status'],
    resultMessageId: typeof raw.resultMessageId === 'string' ? raw.resultMessageId : null,
    createdAt: str(raw.createdAt),
    completedAt: typeof raw.completedAt === 'string' ? raw.completedAt : null,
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
    // B04: tanpa tenggat dari server berarti tanpa batas waktu — jangan
    // mengarang batas 15 menit di klien.
    expiresAt: typeof raw.expiresAt === 'string' ? raw.expiresAt : null,
  };
}

function mapDevice(raw: Raw): Device {
  return {
    id: str(raw.id),
    name: str(raw.name),
    platform: str(raw.platform, 'other') as Device['platform'],
    capabilities: arr(raw.capabilities).map((c) => str(c)),
    autoApprove: raw.autoApprove !== false,
    online: raw.online === true,
    lastSeenAt: typeof raw.lastSeenAt === 'string' ? raw.lastSeenAt : null,
    createdAt: str(raw.createdAt),
  };
}

function mapDeviceExec(raw: Raw): DeviceExec {
  return {
    id: str(raw.id),
    deviceId: str(raw.deviceId),
    command: str(raw.command),
    cwd: typeof raw.cwd === 'string' ? raw.cwd : null,
    status: str(raw.status, 'running') as DeviceExec['status'],
    approvalReason: typeof raw.approvalReason === 'string' ? raw.approvalReason : null,
    exitCode: typeof raw.exitCode === 'number' ? raw.exitCode : null,
    error: typeof raw.error === 'string' ? raw.error : null,
    output: str(raw.output),
    outputBytes: num(raw.outputBytes),
    truncated: raw.truncated === true,
    startedAt: str(raw.startedAt),
    finishedAt: typeof raw.finishedAt === 'string' ? raw.finishedAt : null,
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
    if (!res.ok) throw new ApiError(
      // Endpoint berkode mesin (friends/commerce) mengirim {error: kode,
      // message: teks manusia} — tampilkan teks manusianya.
      (typeof body.message === 'string' && body.message ? body.message : str(body.error)) || `Engine menolak permintaan (${res.status}).`,
      undefined,
      res.status,
      typeof body.code === 'string' ? body.code : (typeof body.message === 'string' && typeof body.error === 'string' ? body.error : undefined),
      typeof body.attemptsLeft === 'number' ? body.attemptsLeft : undefined,
      typeof body.upstreamType === 'string' || body.upstreamType === null ? body.upstreamType : undefined,
    );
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
        // Laporkan ulang ruang aktif sesudah reconnect agar presence push akurat.
        if (this.activeRoomId) this.setActiveRoom(this.activeRoomId);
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

  private activeRoomId: string | null = null;

  setActiveRoom(roomId: string | null) {
    this.activeRoomId = roomId;
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'room.active', roomId }));
    }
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
      case 'message.done':
        emit({
          type: 'message.done',
          messageId: str(raw.messageId),
          roomId: str(raw.roomId),
          agentId: str(raw.agentId),
          outcome: (['completed', 'passed', 'stopped', 'failed'].includes(str(raw.outcome)) ? str(raw.outcome) : undefined) as 'completed' | 'passed' | 'stopped' | 'failed' | undefined,
          finalMessageId: typeof raw.finalMessageId === 'string' ? raw.finalMessageId : undefined,
        });
        break;
      case 'agent.status': {
        const status = str(raw.status, 'online') as Agent['status'];
        emit({ type: 'agent.status', agentId: str(raw.agentId), status, aiState: status === 'busy' ? 'thinking' : 'idle' });
        break;
      }
      case 'agent.created':
        emit({ type: 'agent.created', agentId: str(raw.agentId) });
        break;
      case 'agent.updated':
        emit({ type: 'agent.updated', agentId: str(raw.agentId) });
        break;
      case 'agent.deleted':
        emit({ type: 'agent.deleted', agentId: str(raw.agentId), privateRoomIds: arr(raw.privateRoomIds).map((x) => str(x)) });
        break;
      case 'room.created':
        emit({ type: 'room.created', roomId: str(raw.roomId) });
        break;
      case 'room.deleted':
        emit({ type: 'room.deleted', roomId: str(raw.roomId), name: str(raw.name) });
        break;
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
      case 'handoff.updated':
        emit({ type: 'handoff.updated', roomId: str(raw.roomId), handoff: mapHandoff((raw.handoff ?? {}) as Raw, str(raw.roomId)) });
        break;
      case 'member.paused':
        emit({ type: 'member.paused', roomId: str(raw.roomId), agentId: str(raw.agentId), paused: raw.paused === true });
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
      case 'device.presence':
        emit({
          type: 'device.presence',
          deviceId: str(raw.deviceId),
          online: raw.online === true,
          lastSeenAt: typeof raw.lastSeenAt === 'string' ? raw.lastSeenAt : null,
        });
        break;
      case 'device.exec.updated':
        emit({ type: 'device.exec.updated', exec: mapDeviceExec((raw.exec ?? {}) as Raw) });
        break;
      case 'device.exec.output':
        emit({
          type: 'device.exec.output',
          deviceId: str(raw.deviceId),
          requestId: str(raw.requestId),
          stream: raw.stream === 'stderr' ? 'stderr' : 'stdout',
          data: str(raw.data),
        });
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

  async listFriends(): Promise<FriendsList> {
    const r = await this.req<{ friends: Raw[]; incoming: Raw[]; outgoing: Raw[] }>('/api/friends');
    return {
      friends: (r.friends ?? []).map(mapFriendEntry),
      incoming: (r.incoming ?? []).map(mapFriendEntry),
      outgoing: (r.outgoing ?? []).map(mapFriendEntry),
    };
  }

  async requestFriend(email: string): Promise<FriendEntry> {
    const r = await this.req<{ friend: Raw }>('/api/friends/request', { method: 'POST', body: JSON.stringify({ email }) });
    return mapFriendEntry(r.friend ?? {});
  }

  async acceptFriend(friendshipId: string): Promise<FriendEntry> {
    const r = await this.req<{ friend: Raw }>(`/api/friends/${friendshipId}/accept`, { method: 'POST', body: '{}' });
    return mapFriendEntry(r.friend ?? {});
  }

  async declineFriend(friendshipId: string): Promise<void> {
    await this.req(`/api/friends/${friendshipId}/decline`, { method: 'POST', body: '{}' });
  }

  async blockFriend(friendshipId: string): Promise<void> {
    await this.req(`/api/friends/${friendshipId}/block`, { method: 'POST', body: '{}' });
  }

  async removeFriend(friendshipId: string): Promise<void> {
    await this.req(`/api/friends/${friendshipId}`, { method: 'DELETE' });
  }

  async openDmRoom(friendshipId: string): Promise<Room> {
    const r = await this.req<{ room: Raw; members: Raw[] }>(`/api/friends/${friendshipId}/dm`, { method: 'POST', body: '{}' });
    return mapRoom({ ...r.room, members: r.members ?? [] });
  }

  async listSchedules(agentId: string): Promise<AgentSchedule[]> {
    const r = await this.req<{ schedules: AgentSchedule[] }>(`/api/agents/${agentId}/schedules`);
    return Array.isArray(r.schedules) ? r.schedules : [];
  }

  async createSchedule(agentId: string, input: ScheduleInput): Promise<AgentSchedule> {
    const r = await this.req<{ schedule: AgentSchedule }>(`/api/agents/${agentId}/schedules`, { method: 'POST', body: JSON.stringify(input) });
    return r.schedule;
  }

  async updateSchedule(id: string, patch: Partial<ScheduleInput> & { active?: boolean }): Promise<AgentSchedule> {
    const r = await this.req<{ schedule: AgentSchedule }>(`/api/schedules/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
    return r.schedule;
  }

  async deleteSchedule(id: string): Promise<void> {
    await this.req(`/api/schedules/${id}`, { method: 'DELETE' });
  }

  async runScheduleNow(id: string): Promise<{ run: ScheduleRun; schedule: AgentSchedule | null }> {
    return this.req<{ run: ScheduleRun; schedule: AgentSchedule | null }>(`/api/schedules/${id}/run-now`, { method: 'POST', body: '{}' });
  }

  async listScheduleRuns(id: string): Promise<ScheduleRun[]> {
    const r = await this.req<{ runs: ScheduleRun[] }>(`/api/schedules/${id}/runs`);
    return Array.isArray(r.runs) ? r.runs : [];
  }

  async getVapidPublicKey(): Promise<{ publicKey: string; fcmConfigured: boolean }> {
    return this.req<{ publicKey: string; fcmConfigured: boolean }>('/api/push/vapid-public-key');
  }

  async listPushSubscriptions(): Promise<{ subscriptions: PushSubscriptionInfo[]; fcmConfigured: boolean }> {
    const r = await this.req<{ subscriptions: PushSubscriptionInfo[]; fcmConfigured: boolean }>('/api/push/subscriptions');
    return { subscriptions: Array.isArray(r.subscriptions) ? r.subscriptions : [], fcmConfigured: r.fcmConfigured === true };
  }

  async registerPushSubscription(input: PushSubscriptionInput): Promise<PushSubscriptionInfo> {
    const r = await this.req<{ subscription: PushSubscriptionInfo }>('/api/push/subscriptions', { method: 'POST', body: JSON.stringify(input) });
    return r.subscription;
  }

  async deletePushSubscription(id: string): Promise<void> {
    await this.req(`/api/push/subscriptions/${id}`, { method: 'DELETE' });
  }

  async unsubscribePushEndpoint(endpoint: string): Promise<void> {
    await this.req('/api/push/subscriptions/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint }) });
  }

  async getPushPreferences(): Promise<PushPreferences> {
    const r = await this.req<{ preferences: PushPreferences }>('/api/push/preferences');
    return r.preferences;
  }

  async updatePushPreferences(prefs: Partial<PushPreferences>): Promise<PushPreferences> {
    const r = await this.req<{ preferences: PushPreferences }>('/api/push/preferences', { method: 'PUT', body: JSON.stringify(prefs) });
    return r.preferences;
  }

  async sendTestPush(): Promise<{ subscriptions: number; sent: number; failed: number; fcmConfigured: boolean }> {
    return this.req<{ subscriptions: number; sent: number; failed: number; fcmConfigured: boolean }>('/api/push/test', { method: 'POST', body: '{}' });
  }

  async listConnectorKinds(): Promise<ConnectorKindDefinition[]> {
    const r = await this.req<{ kinds: ConnectorKindDefinition[] }>('/api/connectors/kinds');
    return Array.isArray(r.kinds) ? r.kinds : [];
  }

  async listConnectors(): Promise<Connector[]> {
    const r = await this.req<{ connectors: Raw[] }>('/api/connectors');
    return Array.isArray(r.connectors) ? r.connectors.map(mapConnector) : [];
  }

  async createConnector(kind: ConnectorKind, label: string, credentials: ConnectorCredentials): Promise<Connector> {
    const r = await this.req<Raw>('/api/connectors', { method: 'POST', body: JSON.stringify({ kind, label, credentials }) });
    return mapConnector(r);
  }

  async validateConnector(kind: ConnectorKind, credentials: ConnectorCredentials): Promise<ConnectorTestResult> {
    return this.req<ConnectorTestResult>('/api/connectors/validate', { method: 'POST', body: JSON.stringify({ kind, label: 'validasi', credentials }) });
  }

  async testConnector(id: string): Promise<ConnectorTestResult> {
    return this.req<ConnectorTestResult>(`/api/connectors/${id}/test`, { method: 'POST', body: '{}' });
  }

  async deleteConnector(id: string): Promise<void> {
    await this.req(`/api/connectors/${id}`, { method: 'DELETE' });
  }

  async startWhatsAppConnector(id: string): Promise<WhatsAppConnectorState> {
    const r = await this.req<{ connector: Raw; qr?: string | null; status?: string }>(`/api/connectors/${id}/whatsapp/start`, { method: 'POST', body: '{}' });
    const connector = mapConnector(r.connector ?? (r as Raw));
    return { connector, qr: typeof r.qr === 'string' ? r.qr : null, status: connector.status };
  }

  async logoutWhatsAppConnector(id: string): Promise<WhatsAppConnectorState> {
    const r = await this.req<{ connector: Raw; status?: string }>(`/api/connectors/${id}/whatsapp/logout`, { method: 'POST', body: '{}' });
    const connector = mapConnector(r.connector ?? (r as Raw));
    return { connector, qr: null, status: 'disconnected' };
  }

  async whatsappStatusConnector(id: string): Promise<WhatsAppConnectorState> {
    const r = await this.req<{ connector: Raw; qr?: string | null; status?: string }>(`/api/connectors/${id}/whatsapp/status`);
    const connector = mapConnector(r.connector ?? (r as Raw));
    return { connector, qr: typeof r.qr === 'string' ? r.qr : null, status: connector.status };
  }

  async sendWhatsAppTest(id: string, to: string, text: string): Promise<ConnectorTestResult> {
    return this.req<ConnectorTestResult>(`/api/connectors/${id}/whatsapp/send-test`, { method: 'POST', body: JSON.stringify({ to, text }) });
  }

  async sendTelegramTest(id: string, chatId: string, text: string): Promise<ConnectorTestResult> {
    return this.req<ConnectorTestResult>(`/api/connectors/${id}/send-test`, { method: 'POST', body: JSON.stringify({ chatId, text }) });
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
    const tokens = new Map(usage.perAgent.map((p) => [p.agentId, p]));
    const agents = agentsRes.agents.map((a) => {
      const t = tokens.get(str(a.id));
      return mapAgent(a, t?.tokens ?? 0, t?.estimated ?? false);
    });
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

  async createRoom(name: string, topic: string, memberIds: string[], privateAgentId?: string): Promise<Room> {
    const r = await this.req<{ room: Raw; members: Raw[] }>('/api/rooms', {
      method: 'POST',
      body: JSON.stringify({ name, topic, mode: 'open', groupMode: 'relay', memberIds, ...(privateAgentId ? { privateAgentId } : {}) }),
    });
    return mapRoom({ ...r.room, members: r.members });
  }

  async updateRoomHopLimit(roomId: string, hopLimit: number): Promise<Room> {
    const r = await this.req<{ room: Raw; members: Raw[] }>(`/api/rooms/${roomId}`, {
      method: 'PATCH',
      body: JSON.stringify({ hopLimit }),
    });
    return mapRoom({ ...r.room, members: r.members });
  }

  async addRoomMember(roomId: string, agentId: string): Promise<void> {
    await this.req(`/api/rooms/${roomId}/members`, {
      method: 'POST',
      body: JSON.stringify({ agentId, role: 'member', autoReply: true }),
    });
  }

  async removeRoomMember(roomId: string, agentId: string): Promise<void> {
    await this.req(`/api/rooms/${roomId}/members/${agentId}`, { method: 'DELETE' });
  }

  /** Info sebelum hapus ruang: jumlah pesan/lampiran/tugas + izin. */
  async roomDeleteInfo(roomId: string): Promise<{ kind: 'room' | 'dm'; name: string; canDelete: boolean; canHide: boolean; messageCount: number; attachmentCount: number; taskCount: number }> {
    return this.req(`/api/rooms/${roomId}/delete-info`);
  }

  /** Ruang biasa: hapus permanen. DM: sembunyikan dari daftar sendiri. */
  async deleteRoom(roomId: string): Promise<{ ok: boolean; hidden?: boolean; deleted?: { messages: number; attachments: number; tasks: number } }> {
    return this.req(`/api/rooms/${roomId}`, { method: 'DELETE' });
  }

  async listMessages(roomId: string, opts: ListMessagesOpts = {}): Promise<MessagePageResult> {
    const params = new URLSearchParams();
    const mode = opts.mode ?? 'after';
    if (mode === 'latest') params.set('latest', '1');
    else if (mode === 'before') params.set('before_seq', String(opts.cursor ?? 0));
    else params.set('after_seq', String(opts.cursor ?? 0));
    params.set('limit', String(opts.limit ?? 60));
    if (opts.seen) params.set('seen', '1');
    const r = await this.req<{ messages: Raw[]; page?: MessagePageResult['page'] }>(`/api/rooms/${roomId}/messages?${params}`);
    const messages = r.messages.map(mapMessage);
    return {
      messages,
      page: r.page ?? {
        oldestSeq: messages.length ? messages[0].seq : null,
        newestSeq: messages.length ? messages[messages.length - 1].seq : null,
        hasMore: false,
      },
    };
  }

  async sendMessage(roomId: string, text: string, replyTo?: string, clientMessageId?: string): Promise<Message> {
    const r = await this.req<{ message: Raw }>(`/api/rooms/${roomId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ text, replyTo: replyTo ?? null, ...(clientMessageId ? { clientMessageId } : {}) }),
    });
    return mapMessage(r.message);
  }

  async uploadAttachment(roomId: string, file: File): Promise<GalleryAttachment> {
    const form = new FormData();
    form.append('file', file, file.name);
    const res = await fetch(`${this.cfg.baseUrl.replace(/\/$/, '')}/api/rooms/${roomId}/attachments`, {
      method: 'POST',
      headers: { ...(this.cfg.token ? { Authorization: `Bearer ${this.cfg.token}` } : {}) },
      body: form,
    });
    const body = (await res.json().catch(() => ({}))) as Raw;
    if (!res.ok) throw new ApiError(str(body.error) || `Unggah gagal (${res.status}).`, undefined, res.status);
    return body.attachment as unknown as GalleryAttachment;
  }

  async sendMessageWithAttachments(
    roomId: string,
    text: string,
    attachments: { id: string; name: string; mimeType: string; size: number }[],
    clientMessageId?: string,
  ): Promise<Message> {
    const parts: Record<string, unknown>[] = [];
    if (text.trim()) parts.push({ type: 'text', text });
    for (const a of attachments) {
      parts.push({ type: 'file', name: a.name, uri: `/api/attachments/${a.id}`, mimeType: a.mimeType, size: a.size });
    }
    const r = await this.req<{ message: Raw }>(`/api/rooms/${roomId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ parts, ...(clientMessageId ? { clientMessageId } : {}) }),
    });
    return mapMessage(r.message);
  }

  async attachmentBlob(id: string, opts?: { thumb?: boolean }): Promise<Blob> {
    const qs = opts?.thumb ? '?thumb=1' : '';
    const res = await fetch(`${this.cfg.baseUrl.replace(/\/$/, '')}/api/attachments/${id}${qs}`, {
      headers: { ...(this.cfg.token ? { Authorization: `Bearer ${this.cfg.token}` } : {}) },
    });
    if (!res.ok) throw new ApiError(`Lampiran tidak dapat dimuat (${res.status}).`, undefined, res.status);
    return res.blob();
  }

  async listAttachments(kind?: string): Promise<GalleryAttachment[]> {
    const qs = kind ? `?kind=${encodeURIComponent(kind)}` : '';
    const r = await this.req<{ attachments: GalleryAttachment[] }>(`/api/attachments${qs}`);
    return r.attachments;
  }

  async getMediaConfig(): Promise<MediaConfig> {
    const r = await this.req<{ config: MediaConfig; localVoices?: LocalVoice[] }>('/api/media/config');
    return { ...r.config, localVoices: r.localVoices ?? [] } as MediaConfig;
  }

  async updateMediaConfig(input: { provider: 'fal' | 'openai' | 'cloudflare'; baseUrl?: string; imageModel?: string; ttsModel?: string; videoModel?: string; cfAccountId?: string; ttsSource?: 'provider' | 'local'; ttsVoice?: string }): Promise<MediaConfig> {
    const r = await this.req<{ config: MediaConfig }>('/api/media/config', { method: 'PUT', body: JSON.stringify(input) });
    return r.config;
  }

  async setMediaKey(apiKey: string): Promise<void> {
    await this.req('/api/media/config/key', { method: 'POST', body: JSON.stringify({ apiKey }) });
  }

  async deleteMediaKey(): Promise<void> {
    await this.req('/api/media/config/key', { method: 'DELETE' });
  }

  async generateMedia(roomId: string, kind: 'image' | 'voice' | 'video', prompt: string): Promise<{ status: 'done' | 'processing'; jobId: string | null }> {
    return this.req(`/api/rooms/${roomId}/media/generate`, { method: 'POST', body: JSON.stringify({ kind, prompt }) });
  }

  async listTasks(): Promise<Task[]> {
    const r = await this.req<{ tasks: Raw[] }>('/api/tasks');
    return r.tasks.map((t) => mapTask(t));
  }

  async createTask(input: {
    roomId: string;
    title: string;
    ownerAgent?: string | null;
    verifierAgent?: string | null;
    acceptanceCriteria?: string[];
    expectedOutputs?: string[];
  }): Promise<Task> {
    const r = await this.req<{ task: Raw }>('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({
        roomId: input.roomId,
        title: input.title,
        ownerAgent: input.ownerAgent ?? null,
        verifierAgent: input.verifierAgent ?? null,
        contract: {
          acceptanceCriteria: input.acceptanceCriteria ?? [],
          expectedOutputs: input.expectedOutputs ?? [],
        },
      }),
    });
    return mapTask(r.task);
  }

  async getTask(id: string): Promise<Task> {
    const r = await this.req<{ task: Raw; evidence: Raw[]; verifications?: Raw[] }>(`/api/tasks/${id}`);
    return mapTask(r.task, r.evidence.map(mapEvidence), (r.verifications ?? []).map(mapVerification));
  }

  async submitEvidence(taskId: string, kind: string, payload: string): Promise<Task> {
    await this.req(`/api/tasks/${taskId}/evidence`, { method: 'POST', body: JSON.stringify({ kind, payload }) });
    return this.getTask(taskId);
  }

  async startTask(taskId: string): Promise<Task> {
    const r = await this.req<{ task: Raw }>(`/api/tasks/${taskId}/start`, { method: 'POST', body: '{}' });
    return mapTask(r.task);
  }

  async submitTaskForVerification(taskId: string): Promise<Task> {
    const r = await this.req<{ task: Raw }>(`/api/tasks/${taskId}/submit`, { method: 'POST', body: '{}' });
    return mapTask(r.task);
  }

  async cancelTask(taskId: string): Promise<Task> {
    const r = await this.req<{ task: Raw }>(`/api/tasks/${taskId}/cancel`, { method: 'POST', body: '{}' });
    return mapTask(r.task);
  }

  async verifyTask(taskId: string, decision: 'approve' | 'reject' = 'approve', note?: string): Promise<Task> {
    const r = await this.req<{ task: Raw }>(`/api/tasks/${taskId}/verify`, {
      method: 'POST',
      body: JSON.stringify({ decision, ...(note ? { note } : {}) }),
    });
    return mapTask(r.task);
  }

  async createHandoff(input: {
    roomId: string;
    toAgent: string;
    intent: HandoffIntent;
    taskId?: string | null;
    sourceMessageId?: string | null;
    text: string;
  }): Promise<{ handoff?: Handoff; approval?: Approval }> {
    const r = await this.req<{ handoff?: Raw; approval?: Raw }>('/api/handoffs', {
      method: 'POST',
      body: JSON.stringify({
        roomId: input.roomId,
        toAgent: input.toAgent,
        intent: input.intent,
        taskId: input.taskId ?? null,
        sourceMessageId: input.sourceMessageId ?? null,
        text: input.text,
      }),
    });
    return {
      handoff: r.handoff ? mapHandoff(r.handoff, input.roomId) : undefined,
      approval: r.approval ? mapApproval(r.approval) : undefined,
    };
  }

  async listHandoffs(roomId: string): Promise<Handoff[]> {
    const r = await this.req<{ handoffs: Raw[] }>(`/api/handoffs?roomId=${encodeURIComponent(roomId)}`);
    return r.handoffs.map((h) => mapHandoff(h, roomId));
  }

  async setMemberPaused(roomId: string, agentId: string, paused: boolean): Promise<{ agentId: string; paused: boolean }> {
    const r = await this.req<{ member: Raw }>(`/api/rooms/${roomId}/members/${agentId}/pause`, {
      method: 'POST',
      body: JSON.stringify({ paused }),
    });
    return { agentId: str(r.member.agentId, agentId), paused: r.member.paused === true };
  }

  async searchMemory(q: string, category?: string): Promise<{ items: ContextItem[]; hint: 'no-terms' | null }> {
    const p = new URLSearchParams({ q, limit: '50' });
    // Kategori difilter server sebelum limit (B10) — jangan saring di klien.
    if (category && category !== 'all') p.set('category', category);
    const r = await this.req<{ results: Raw[]; hint?: string | null }>(`/api/memory/search?${p}`);
    return { items: r.results.map(mapMemory), hint: r.hint === 'no-terms' ? 'no-terms' : null };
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
    const r = await this.req<{ usage: Raw[]; museAttributedFrom?: string | null; museAttributionPartial?: boolean }>('/api/usage/summary');
    const perAgent = r.usage.map((u) => ({
      agentId: str(u.agentId),
      tokens: num(u.tokensIn) + num(u.tokensOut) + num(u.estTokensIn) + num(u.estTokensOut),
      estimated: u.estimated === true || num(u.estTokensIn) + num(u.estTokensOut) > 0,
    }));
    return {
      tokensToday: perAgent.reduce((n, p) => n + p.tokens, 0),
      costToday: 0,
      perAgent,
      museAttributedFrom: typeof r.museAttributedFrom === 'string' ? r.museAttributedFrom : null,
      museAttributionPartial: r.museAttributionPartial === true,
    };
  }

  async usageHistory(days: 7 | 30, agentId?: string): Promise<UsageHistory> {
    const p = new URLSearchParams({ days: String(days) });
    if (agentId) p.set('agentId', agentId);
    const r = await this.req<{ timeZone: string; from: string; to: string; museAttributedFrom?: string | null; museAttributionPartial?: boolean; rows: Raw[] }>(`/api/usage/history?${p}`);
    return {
      timeZone: str(r.timeZone, 'Asia/Jakarta'),
      from: str(r.from),
      to: str(r.to),
      museAttributedFrom: typeof r.museAttributedFrom === 'string' ? r.museAttributedFrom : null,
      museAttributionPartial: r.museAttributionPartial === true,
      rows: (r.rows ?? []).map((u) => ({
        date: str(u.date),
        agentId: str(u.agentId),
        tokensIn: num(u.tokensIn),
        tokensOut: num(u.tokensOut),
        estTokensIn: num(u.estTokensIn),
        estTokensOut: num(u.estTokensOut),
        runs: num(u.runs),
      })),
    };
  }

  async createAgent(input: CreateAgentInput): Promise<Agent> {
    const handle = input.handle.replace(/^@/, '');
    const brainConfig: Record<string, unknown> = {};
    if (input.brainType === 'cli') brainConfig.command = input.command ?? '';
    else if (input.brainType === 'muse-session') {
      brainConfig.accountId = input.museAccountId ?? '';
      brainConfig.threadMode = input.threadMode ?? 'side';
    } else if (input.brainType === 'gemini-cli') {
      brainConfig.accountId = input.geminiAccountId ?? '';
      if (input.model) brainConfig.model = input.model;
    } else {
      brainConfig.baseUrl = input.endpoint || 'https://api.openai.com/v1';
      brainConfig.model = input.model || 'gpt-4o-mini';
    }
    const r = await this.req<{ agent: Raw }>('/api/agents', {
      method: 'POST',
      body: JSON.stringify({
        handle,
        displayName: input.displayName,
        kind: input.kind,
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

  async updateAgent(id: string, input: UpdateAgentInput): Promise<Agent> {
    const brainConfig: Record<string, unknown> = {};
    if (input.brainType === 'cli') brainConfig.command = input.command ?? '';
    else if (input.brainType === 'muse-session') {
      brainConfig.accountId = input.accountId ?? '';
      brainConfig.threadMode = input.threadMode ?? 'side';
    } else if (input.brainType === 'gemini-cli') {
      brainConfig.accountId = input.accountId ?? '';
      if (input.model) brainConfig.model = input.model;
    } else if (input.brainType === 'openai-compat') {
      brainConfig.baseUrl = input.endpoint || 'https://api.openai.com/v1';
      brainConfig.model = input.model || 'gpt-4o-mini';
    } else if (input.brainType === 'anthropic' || input.brainType === 'gemini') {
      brainConfig.model = input.model || '';
    }
    const handle = input.handle.replace(/^@/, '');
    const r = await this.req<{ agent: Raw }>(`/api/agents/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        displayName: input.displayName,
        handle,
        ...(input.avatarHue !== undefined ? { avatarHue: input.avatarHue } : {}),
        brainConfig,
        card: {
          name: input.displayName,
          handle,
          skills: (() => {
            const docs = new Map((input.skillDocs ?? []).map((d) => [d.name.trim().toLowerCase(), d]));
            const merged = input.skills.map((s) => {
              const doc = docs.get(s.trim().toLowerCase());
              return doc
                ? { id: doc.name.toLowerCase().replace(/\s+/g, '-'), name: doc.name, content: doc.content }
                : { id: s.toLowerCase().replace(/\s+/g, '-'), name: s };
            });
            for (const doc of docs.values()) {
              if (!input.skills.some((s) => s.trim().toLowerCase() === doc.name.trim().toLowerCase())) {
                merged.push({ id: doc.name.toLowerCase().replace(/\s+/g, '-'), name: doc.name, content: doc.content });
              }
            }
            return merged;
          })(),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.tags !== undefined ? { tags: input.tags } : {}),
          ...(input.soul !== undefined ? { soul: input.soul } : {}),
          ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
          ...(input.guardrails !== undefined ? { guardrails: input.guardrails } : {}),
          ...(input.capabilities !== undefined ? { capabilities: input.capabilities } : {}),
        },
        permissionLevel: input.permissionLevel,
        ...(input.apiKey ? { apiKey: input.apiKey } : {}),
      }),
    });
    return mapAgent(r.agent);
  }

  async deleteAgentPreview(id: string) {
    const r = await this.req<{ preview: { privateRooms: { id: string; name: string }[]; keptSoleRooms: { id: string; name: string }[] } }>(`/api/agents/${id}/delete-preview`);
    return r.preview;
  }

  async deleteAgent(id: string) {
    const r = await this.req<{ ok: boolean; deleted?: { privateRooms?: number; privateRoomIds?: string[]; canceledTasks?: number; canceledApprovals?: number } }>(`/api/agents/${id}`, { method: 'DELETE' });
    return {
      privateRooms: r.deleted?.privateRooms ?? 0,
      privateRoomIds: r.deleted?.privateRoomIds ?? [],
      canceledTasks: r.deleted?.canceledTasks ?? 0,
      canceledApprovals: r.deleted?.canceledApprovals ?? 0,
    };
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
    const network = (raw.network ?? {}) as Raw;
    const egress = (raw.egress ?? {}) as Raw;
    const identityRaw = (raw.identity ?? null) as Raw | null;
    const healthRaw = (raw.health ?? {}) as Raw;
    const quotaRaw = (raw.quota ?? null) as Raw | null;
    const numOrNull = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const detailRaw = (egress.detail ?? null) as Raw | null;
    const ipOrNull = (v: unknown) => (typeof v === 'string' && v ? v : null);
    return {
      id: str(raw.id),
      label: str(raw.label),
      status: str(raw.status, 'disconnected') as MuseAccount['status'],
      manualOnly: raw.manualOnly === true,
      sessionMode: raw.sessionMode === 'cookie' ? 'cookie' : 'profile',
      lastCheckedAt: typeof raw.lastCheckedAt === 'string' ? raw.lastCheckedAt : null,
      lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
      createdAt: str(raw.createdAt),
      egress: {
        ip: ipOrNull(egress.ip),
        verdict: egress.verdict === 'ok' || egress.verdict === 'leak' || egress.verdict === 'warn'
          || egress.verdict === 'error' || egress.verdict === 'direct' ? egress.verdict : null,
        checkedAt: typeof egress.checkedAt === 'string' ? egress.checkedAt : null,
        detail: detailRaw ? {
          directIp: ipOrNull(detailRaw.directIp),
          routeIp: ipOrNull(detailRaw.routeIp),
          browserIp: ipOrNull(detailRaw.browserIp),
          mode: detailRaw.mode === 'direct' ? 'direct'
            : detailRaw.mode === 'proxy' ? 'proxy'
            : detailRaw.mode === 'server-proxy' ? 'server-proxy' : 'vpn',
          ...(typeof detailRaw.error === 'string' ? { error: detailRaw.error } : {}),
          ...(typeof detailRaw.warnedAt === 'string' ? { warnedAt: detailRaw.warnedAt } : {}),
        } : null,
      },
      identity: identityRaw ? {
        id: typeof identityRaw.id === 'string' ? identityRaw.id : null,
        email: typeof identityRaw.email === 'string' ? identityRaw.email : null,
      } : null,
      health: {
        status: healthRaw.status === 'ok' || healthRaw.status === 'dead' || healthRaw.status === 'unknown' ? healthRaw.status : null,
        checkedAt: typeof healthRaw.checkedAt === 'string' ? healthRaw.checkedAt : null,
      },
      quota: quotaRaw && typeof quotaRaw.checkedAt === 'string' ? {
        remainingTokens: numOrNull(quotaRaw.remainingTokens),
        limitTokens: numOrNull(quotaRaw.limitTokens),
        usedTokens: numOrNull(quotaRaw.usedTokens),
        usedPct: numOrNull(quotaRaw.usedPct),
        checkedAt: quotaRaw.checkedAt,
        source: typeof quotaRaw.source === 'string' ? quotaRaw.source : '',
      } : null,
      network: {
        mode: network.mode === 'direct' ? 'direct'
          : network.mode === 'proxy' ? 'proxy'
          : network.mode === 'server-proxy' ? 'server-proxy' : 'vpn',
        profile: network.profile === 'slot' || network.profile === 'default' ? network.profile : null,
        proxy: (() => {
          const p = (network.proxy ?? {}) as Raw;
          return {
            profileId: typeof p.profileId === 'string' ? p.profileId : null,
            source: p.source === 'profile' || p.source === 'default' || p.source === 'env' || p.source === 'server' ? p.source : null,
            label: typeof p.label === 'string' ? p.label : null,
          };
        })(),
      },
    };
  }

  private localMuseRequest<T>(path: string, init: RequestInit): Promise<T> {
    const url = new URL(this.cfg.baseUrl || window.location.origin);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !['http:', 'https:'].includes(url.protocol)) {
      throw new ApiError('Jaringan Muse hanya tersedia di engine lokal.');
    }
    return this.req(path, { ...init, redirect: 'error' });
  }

  async museLoginConfig(): Promise<MuseLoginConfig> {
    // Engine lokal: POST menjaga syarat Origin gerbang login lokal.
    // Web publik: GET biasa (info proxy bawaan tetap terbaca).
    const url = new URL(this.cfg.baseUrl || window.location.origin);
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    const raw = local
      ? await this.localMuseRequest<Raw>('/api/muse-accounts/config', { method: 'POST', body: '{}' })
      : await this.req<Raw>('/api/muse-accounts/config');
    const dp = (raw.defaultProxy ?? null) as Raw | null;
    return {
      manualLoginAvailable: raw.manualLoginAvailable === true,
      hasDefaultVpn: raw.hasDefaultVpn === true,
      hasDefaultProxy: raw.hasDefaultProxy === true,
      defaultProxy: dp
        ? {
            protocol: dp.protocol === 'socks5' ? 'socks5' : 'http',
            hostMasked: str(dp.hostMasked),
            port: typeof dp.port === 'number' ? dp.port : 0,
          }
        : null,
      defaultProxyInvalid: raw.defaultProxyInvalid === true,
      hasDefaultProxyProfile: raw.hasDefaultProxyProfile === true,
      hasServerProxy: raw.hasServerProxy === true,
      serverProxyInvalid: raw.serverProxyInvalid === true,
    };
  }

  private mapProxyProfile(raw: Raw): ProxyProfile {
    return {
      id: str(raw.id),
      name: str(raw.name),
      protocol: raw.protocol === 'socks5' ? 'socks5' : 'http',
      host: str(raw.host),
      port: typeof raw.port === 'number' ? raw.port : 0,
      username: str(raw.username),
      country: typeof raw.country === 'string' ? raw.country : null,
      isDefault: raw.isDefault === true,
      hasProxyPassword: raw.hasProxyPassword === true,
      createdAt: str(raw.createdAt),
    };
  }

  async listProxyProfiles(): Promise<ProxyProfile[]> {
    const r = await this.req<{ profiles: Raw[] }>('/api/proxy-profiles');
    return r.profiles.map((p) => this.mapProxyProfile(p));
  }

  async createProxyProfile(input: ProxyProfileInput): Promise<ProxyProfile> {
    const r = await this.req<{ profile: Raw }>('/api/proxy-profiles', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return this.mapProxyProfile(r.profile);
  }

  async updateProxyProfile(id: string, input: Partial<ProxyProfileInput>): Promise<ProxyProfile> {
    const r = await this.req<{ profile: Raw }>(`/api/proxy-profiles/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
    return this.mapProxyProfile(r.profile);
  }

  async deleteProxyProfile(id: string): Promise<void> {
    await this.req(`/api/proxy-profiles/${id}`, { method: 'DELETE' });
  }

  async testProxyProfile(id: string): Promise<{ egressIp: string; elapsedMs: number }> {
    return this.req<{ egressIp: string; elapsedMs: number }>(`/api/proxy-profiles/${id}/test`, {
      method: 'POST',
      body: '{}',
    });
  }

  async listMuseAccounts(): Promise<MuseAccount[]> {
    const r = await this.req<{ accounts: Raw[] }>('/api/muse-accounts');
    return r.accounts.map((a) => this.mapMuseAccount(a));
  }

  async createMuseAccount(label: string, mode: 'brain' | 'manual' = 'brain'): Promise<MuseAccount> {
    const r = await this.req<{ account: Raw }>('/api/muse-accounts', {
      method: 'POST',
      body: JSON.stringify({ label, mode }),
    });
    return this.mapMuseAccount(r.account);
  }

  async startMuseOtp(email: string, accountId?: string): Promise<{ pendingId: string; expiresInSec: number; sentAt: string | null; account: MuseAccount }> {
    const r = await this.req<{ pendingId: string; expiresInSec: number; sentAt?: string; account: Raw }>('/api/muse-accounts/otp/start', {
      method: 'POST',
      body: JSON.stringify({ email, ...(accountId ? { accountId } : {}) }),
    });
    return { pendingId: r.pendingId, expiresInSec: r.expiresInSec, sentAt: typeof r.sentAt === 'string' ? r.sentAt : null, account: this.mapMuseAccount(r.account) };
  }

  async confirmMuseOtp(pendingId: string, code: string): Promise<MuseAccount> {
    const r = await this.req<{ account: Raw }>('/api/muse-accounts/otp/confirm', {
      method: 'POST',
      body: JSON.stringify({ pendingId, code }),
    });
    return this.mapMuseAccount(r.account);
  }

  async heartbeatMuseAccount(id: string): Promise<MuseAccount> {
    const r = await this.req<{ account: Raw }>(`/api/muse-accounts/${id}/heartbeat`, { method: 'POST', body: '{}' });
    return this.mapMuseAccount(r.account);
  }

  async connectMuseAccount(id: string): Promise<MuseAccount> {
    const r = await this.req<{ account: Raw }>(`/api/muse-accounts/${id}/connect`, { method: 'POST', body: '{}' });
    return this.mapMuseAccount(r.account);
  }

  async startRemoteMuseLogin(id: string): Promise<void> {
    await this.req(`/api/muse-accounts/${id}/remote-login/start`, { method: 'POST', body: '{}' });
  }

  museRemoteLoginWsUrl(id: string): string {
    const tokenQs = this.cfg.token ? `?token=${encodeURIComponent(this.cfg.token)}` : '';
    const path = `/ws/muse-login/${encodeURIComponent(id)}${tokenQs}`;
    return this.cfg.baseUrl
      ? this.cfg.baseUrl.replace(/^http/, 'ws').replace(/\/$/, '') + path
      : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${path}`;
  }

  async adoptManualMuse(id: string): Promise<MuseAccount> {
    const r = await this.req<{ account: Raw }>(`/api/muse-accounts/${id}/adopt-manual`, { method: 'POST', body: '{}' });
    return this.mapMuseAccount(r.account);
  }

  async importMuseCookies(id: string, cookies: string): Promise<MuseAccount> {
    const r = await this.req<{ account: Raw }>(`/api/muse-accounts/${id}/cookies`, {
      method: 'POST',
      body: JSON.stringify({ cookies }),
    });
    return this.mapMuseAccount(r.account);
  }

  async importMuseSession(id: string, cookies: import('./native-login').NativeCookie[]): Promise<MuseAccount> {
    const r = await this.req<{ account: Raw }>(`/api/muse-accounts/${id}/session-import`, {
      method: 'POST',
      body: JSON.stringify({ cookies }),
    });
    return this.mapMuseAccount(r.account);
  }

  engineConnection(): { baseUrl: string; token: string } {
    return {
      baseUrl: this.cfg.baseUrl.replace(/\/$/, '') || window.location.origin,
      token: this.cfg.token,
    };
  }

  async testMuseAccount(id: string): Promise<MuseAccount> {
    const r = await this.req<{ account: Raw }>(`/api/muse-accounts/${id}/test`, { method: 'POST', body: '{}' });
    return this.mapMuseAccount(r.account);
  }

  async setMuseDefaultVpn(config: string | null) {
    const r = await this.localMuseRequest<{ accounts: Raw[]; hasDefaultVpn: boolean }>('/api/muse-accounts/vpn', {
      method: 'POST', body: JSON.stringify({ config }),
    });
    return { accounts: r.accounts.map(a => this.mapMuseAccount(a)), hasDefaultVpn: r.hasDefaultVpn };
  }

  async updateMuseNetwork(id: string, update: import('./types').MuseNetworkUpdate): Promise<MuseAccount> {
    // Server menegakkan gerbang VPN lokal; proxy/langsung berlaku umum.
    const r = await this.req<{ account: Raw }>(`/api/muse-accounts/${id}/network`, {
      method: 'PATCH', body: JSON.stringify(update),
    });
    return this.mapMuseAccount(r.account);
  }

  async testMuseNetwork(id: string): Promise<import('./types').MuseNetworkTestResult> {
    return this.req<import('./types').MuseNetworkTestResult>(`/api/muse-accounts/${id}/network/test`, {
      method: 'POST',
      body: '{}',
    });
  }

  /** Audit leak-guard semua akun (berurutan di engine). */
  async auditAllMuseAccounts(): Promise<import('./types').MuseAuditAllResult> {
    return this.req<import('./types').MuseAuditAllResult>('/api/muse-accounts/audit-all', {
      method: 'POST',
      body: '{}',
    });
  }

  async telegramLinkStatus(): Promise<import('./types').TelegramLinkInfo> {
    const r = await this.req<Raw>('/api/link/telegram/status');
    const nn = (v: unknown): number | null => (typeof v === 'number' ? v : null);
    const meter = (r.meter ?? null) as Raw | null;
    const tariff = (r.tariff ?? {}) as Raw;
    return {
      status: str(r.status, 'not_linked') as import('./types').TelegramLinkStatus,
      telegramUsername: typeof r.telegram_username === 'string' ? r.telegram_username : null,
      agentId: typeof r.agent_id === 'string' ? r.agent_id : null,
      agentName: typeof r.agent_name === 'string' ? r.agent_name : null,
      meter: meter
        ? {
            balance: nn(meter.balance),
            todayTokens: nn(meter.today_tokens),
            cap: num(meter.cap, 200000),
            lastDebitAstac: nn(meter.last_debit_astac),
            lastDebitAt: typeof meter.last_debit_at === 'string' ? meter.last_debit_at : null,
            checkedAt: typeof meter.checked_at === 'string' ? meter.checked_at : null,
          }
        : null,
      tariff: {
        tokensPerAstac: num(tariff.tokens_per_astac, 4),
        minChargeAstac: num(tariff.min_charge_astac, 1500),
        capTokens: num(tariff.cap_tokens, 200000),
        bonusAstac: num(tariff.bonus_astac, 500),
      },
    };
  }

  async listSkillListings(params: import('./types').ListingSearchParams = {}): Promise<{ listings: import('./types').SkillListing[]; total: number }> {
    const qs = new URLSearchParams();
    qs.set('limit', String(params.limit ?? 60));
    if (params.offset) qs.set('offset', String(params.offset));
    if (params.q?.trim()) qs.set('q', params.q.trim());
    if (params.minPrice != null) qs.set('minPrice', String(params.minPrice));
    if (params.maxPrice != null) qs.set('maxPrice', String(params.maxPrice));
    if (params.sort && params.sort !== 'newest') qs.set('sort', params.sort);
    if (params.ownedOnly) qs.set('ownedOnly', 'true');
    const r = await this.req<Raw>(`/api/marketplace/listings?${qs.toString()}`);
    return { listings: (r.listings ?? []) as import('./types').SkillListing[], total: Number(r.total ?? (r.listings as unknown[] | undefined)?.length ?? 0) };
  }
  async listSkillReviews(id: string): Promise<import('./types').SkillReview[]> {
    const r = await this.req<Raw>(`/api/marketplace/listings/${encodeURIComponent(id)}/reviews`);
    return (r.reviews ?? []) as import('./types').SkillReview[];
  }
  async submitSkillReview(id: string, input: { rating: number; body: string }): Promise<{ review: { rating: number; body: string }; avg_rating: number | null; review_count: number }> {
    return this.req(`/api/marketplace/listings/${encodeURIComponent(id)}/reviews`, { method: 'POST', body: JSON.stringify(input) });
  }
  async getSellerProfile(id: string): Promise<import('./types').SellerProfile> {
    return this.req(`/api/marketplace/sellers/${encodeURIComponent(id)}`);
  }
  async getSkillListing(id: string): Promise<import('./types').SkillListing> {
    const r = await this.req<Raw>(`/api/marketplace/listings/${encodeURIComponent(id)}`);
    return r.listing as import('./types').SkillListing;
  }
  async createSkillListing(input: { title: string; description: string; filename: string; skill_md: string; price_astac: number }): Promise<import('./types').SkillListing> {
    const r = await this.req<Raw>('/api/marketplace/listings', { method: 'POST', body: JSON.stringify(input) });
    return r.listing as import('./types').SkillListing;
  }
  async buySkillListing(id: string): Promise<import('./types').SkillPurchase> {
    const r = await this.req<Raw>(`/api/marketplace/listings/${encodeURIComponent(id)}/buy`, { method: 'POST', body: '{}' });
    return r.purchase as import('./types').SkillPurchase;
  }
  async unlistSkillListing(id: string): Promise<import('./types').SkillListing> {
    const r = await this.req<Raw>(`/api/marketplace/listings/${encodeURIComponent(id)}/unlist`, { method: 'POST', body: '{}' });
    return r.listing as import('./types').SkillListing;
  }
  async myMarketplace(): Promise<{ listings: import('./types').SkillListing[]; purchases: import('./types').SkillPurchase[] }> {
    return this.req('/api/marketplace/my');
  }
  async installSkill(purchaseId: string, agentId: string): Promise<{ truncated: boolean; original_length: number; installed_length: number }> {
    return this.req(`/api/marketplace/purchases/${encodeURIComponent(purchaseId)}/install`, { method: 'POST', body: JSON.stringify({ agentId }) });
  }
  async getWallet(): Promise<import('./types').WalletInfo> {
    return this.req('/api/wallet');
  }
  async mergeWallet(): Promise<import('./types').WalletInfo> {
    return this.req('/api/wallet/merge', { method: 'POST', body: '{}' });
  }
  async createTopup(amountRp: number, requestId: string): Promise<import('./types').TopupInvoice> {
    const r = await this.req<Raw>('/api/topup/create', { method: 'POST', body: JSON.stringify({ amount_rp: amountRp, request_id: requestId }) });
    return r.invoice as import('./types').TopupInvoice;
  }
  async topupStatus(invoiceId: string): Promise<{ invoice: import('./types').TopupInvoice; refreshed: boolean }> {
    return this.req(`/api/topup/${encodeURIComponent(invoiceId)}/status`);
  }
  async listTopups(): Promise<import('./types').TopupInvoice[]> {
    const r = await this.req<Raw>('/api/topup?limit=50');
    return (r.invoices ?? []) as import('./types').TopupInvoice[];
  }

  async issueTelegramLink(): Promise<import('./types').TelegramLinkIssue> {
    const r = await this.req<Raw>('/api/link/telegram/issue', { method: 'POST', body: '{}' });
    return {
      linked: r.linked === true,
      status: typeof r.status === 'string' ? (r.status as import('./types').TelegramLinkStatus) : undefined,
      telegramUsername: typeof r.telegram_username === 'string' ? r.telegram_username : null,
      code: typeof r.code === 'string' ? r.code : undefined,
      deepLink: typeof r.deep_link === 'string' ? r.deep_link : undefined,
      expiresAt: typeof r.expires_at === 'string' ? r.expires_at : undefined,
    };
  }

  async unlinkTelegram(): Promise<{ ok: boolean; botNotified: boolean }> {
    const r = await this.req<Raw>('/api/link/telegram/unlink', { method: 'POST', body: '{}' });
    return { ok: r.ok === true, botNotified: r.bot_notified === true };
  }

  async getMuseUsage(id: string): Promise<{ usage: import('./types').MuseUsage; status: string; quota: import('./types').MuseQuotaInfo | null; remaining: number | null; remainingNote: string }> {
    return this.req(`/api/muse-accounts/${id}/usage`);
  }

  async deleteMuseAccount(id: string): Promise<void> {
    await this.req(`/api/muse-accounts/${id}`, { method: 'DELETE' });
  }

  private mapGeminiCliStatus(raw: Raw): GeminiCliStatus {
    return {
      installed: raw.installed === true,
      version: typeof raw.version === 'string' ? raw.version : null,
      loggedIn: raw.loggedIn === true,
      homeDir: str(raw.homeDir),
      loginCommand: str(raw.loginCommand),
    };
  }

  private mapGeminiAccount(raw: Raw): GeminiCliAccount {
    return {
      id: str(raw.id),
      label: str(raw.label),
      createdAt: str(raw.createdAt),
      status: this.mapGeminiCliStatus((raw.status ?? {}) as Raw),
    };
  }

  async listGeminiAccounts(): Promise<GeminiCliAccount[]> {
    const r = await this.req<{ accounts: Raw[] }>('/api/gemini-cli/accounts');
    return r.accounts.map((a) => this.mapGeminiAccount(a));
  }

  async createGeminiAccount(label: string): Promise<GeminiCliAccount> {
    const r = await this.req<{ account: Raw }>('/api/gemini-cli/accounts', {
      method: 'POST',
      body: JSON.stringify({ label }),
    });
    return this.mapGeminiAccount(r.account);
  }

  async geminiAccountStatus(id: string): Promise<GeminiCliStatus> {
    const r = await this.req<{ status: Raw }>(`/api/gemini-cli/accounts/${id}/status`);
    return this.mapGeminiCliStatus(r.status);
  }

  async testGeminiAccount(id: string): Promise<{ result: GeminiCliTestResult; status: GeminiCliStatus }> {
    const r = await this.req<{ result: Raw; status: Raw }>(`/api/gemini-cli/accounts/${id}/test`, { method: 'POST', body: '{}' });
    return {
      result: {
        ok: r.result.ok === true,
        detail: str(r.result.detail),
        code: typeof r.result.code === 'string' ? r.result.code : undefined,
      },
      status: this.mapGeminiCliStatus(r.status),
    };
  }

  async deleteGeminiAccount(id: string): Promise<void> {
    await this.req(`/api/gemini-cli/accounts/${id}`, { method: 'DELETE' });
  }

  async listDevices(): Promise<Device[]> {
    const r = await this.req<{ devices: Raw[] }>('/api/devices');
    return r.devices.map(mapDevice);
  }

  async createDevicePairing(): Promise<{ code: string; expiresAt: string }> {
    const r = await this.req<{ code: string; expiresAt: string }>('/api/devices/pairing', { method: 'POST', body: '{}' });
    return { code: r.code, expiresAt: r.expiresAt };
  }

  async updateDevice(id: string, patch: { name?: string; autoApprove?: boolean }): Promise<Device> {
    const r = await this.req<{ device: Raw }>(`/api/devices/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
    return mapDevice(r.device);
  }

  async deleteDevice(id: string): Promise<void> {
    await this.req(`/api/devices/${id}`, { method: 'DELETE' });
  }

  async deviceExec(deviceId: string, command: string, cwd?: string): Promise<DeviceExec> {
    const r = await this.req<{ exec: Raw }>(`/api/devices/${deviceId}/exec`, {
      method: 'POST',
      body: JSON.stringify({ command, ...(cwd ? { cwd } : {}) }),
    });
    return mapDeviceExec(r.exec);
  }

  async listDeviceExecs(deviceId: string): Promise<DeviceExec[]> {
    const r = await this.req<{ execs: Raw[] }>(`/api/devices/${deviceId}/exec`);
    return r.execs.map(mapDeviceExec);
  }

  async approveDeviceExec(deviceId: string, execId: string): Promise<DeviceExec> {
    const r = await this.req<{ exec: Raw }>(`/api/devices/${deviceId}/exec/${execId}/approve`, { method: 'POST', body: '{}' });
    return mapDeviceExec(r.exec);
  }

  async rejectDeviceExec(deviceId: string, execId: string): Promise<DeviceExec> {
    const r = await this.req<{ exec: Raw }>(`/api/devices/${deviceId}/exec/${execId}/reject`, { method: 'POST', body: '{}' });
    return mapDeviceExec(r.exec);
  }

  async cancelDeviceExec(deviceId: string, execId: string): Promise<DeviceExec> {
    const r = await this.req<{ exec: Raw }>(`/api/devices/${deviceId}/exec/${execId}/cancel`, { method: 'POST', body: '{}' });
    return mapDeviceExec(r.exec);
  }
}

export function createClient(cfg: ConnectionConfig): AstaClient {
  return new EngineClient(cfg);
}
