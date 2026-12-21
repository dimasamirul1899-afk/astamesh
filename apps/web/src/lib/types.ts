// Tipe klien AstaMesh — mengikuti DESIGN.md §4 (model data) & §7 (API/StreamEvent).

export type WorkspaceRole = 'owner' | 'member';

export interface WorkspaceInfo {
  id: string;
  name: string;
  role: WorkspaceRole;
}

export interface MeInfo {
  user: { id: string; email: string; displayName: string; emailVerified: boolean };
  workspaces: WorkspaceInfo[];
  activeWorkspaceId: string;
  agentId: string;
  role: WorkspaceRole;
}

export interface WorkspaceMember {
  userId: string;
  email: string;
  displayName: string;
  role: WorkspaceRole;
  agentId: string;
  handle: string;
}

export type AgentKind = 'api' | 'cli' | 'muse-session' | 'external' | 'human';
export type AgentStatus = 'online' | 'busy' | 'offline' | 'limited';
export type AiState = 'idle' | 'composing' | 'thinking' | 'streaming' | 'tool-calling' | 'complete' | 'error';

export interface AgentCard {
  skills: string[];
  /** Skill dari upload .md: nama + isi markdown (masuk system prompt). */
  skillDocs: Array<{ name: string; content: string }>;
  tags: string[];
  capabilities: string[];
  description?: string;
  /** Persona agent (karakter, gaya bicara, nilai) — masuk system prompt. */
  soul?: string;
  /** Instruksi kerja sistem — masuk system prompt. */
  instructions?: string;
  /** Batasan keras agent — masuk system prompt. */
  guardrails?: string;
}

export interface Agent {
  id: string;
  handle: string; // "@ravel"
  displayName: string;
  hue: number; // hue identitas OKLCH
  kind: AgentKind;
  status: AgentStatus;
  aiState: AiState;
  model?: string;
  /** Brain mentah dari server (mis. 'muse-session', 'gemini-cli'). */
  brainType?: string;
  /** Akun Muse (brainConfig.accountId) untuk agent Sesi Muse. */
  museAccountId?: string;
  /** Konfigurasi otak non-rahasia untuk prefill form edit (tanpa API key). */
  brainConfig?: {
    baseUrl?: string;
    model?: string;
    command?: string;
    accountId?: string;
    threadMode?: string;
  };
  permissionLevel?: number;
  card: AgentCard;
  quotaRemaining?: number; // persen 0-100 bila diketahui
  quotaResetAt?: string;
  tokensToday: number;
  /** True bila angka token hari ini mengandung estimasi chars/4. */
  tokensEstimated?: boolean;
  /** True bila atribusi Muse hari ini baru mulai di tengah hari (B11). */
  tokensAttributionPartial?: boolean;
  currentTask?: string;
  secretStored?: boolean;
  /** Penanda asal agent sistem (mis. 'astac-free' untuk ASTA Free). */
  source?: string | null;
  /** Meter ASTAC untuk agent ASTA Free (saldo terakhir diketahui). */
  astac?: AstacMeter;
}

export interface AstacMeter {
  balance: number | null;
  todayTokens: number | null;
  cap: number;
  lastDebitAstac: number | null;
  lastDebitAt: string | null;
  checkedAt: string | null;
}

export type TelegramLinkStatus = 'not_linked' | 'pending' | 'active' | 'disabled' | 'disconnected';

export interface TelegramLinkInfo {
  status: TelegramLinkStatus;
  telegramUsername: string | null;
  agentId: string | null;
  agentName: string | null;
  meter: AstacMeter | null;
  tariff: { tokensPerAstac: number; minChargeAstac: number; capTokens: number; bonusAstac: number };
}

export interface TelegramLinkIssue {
  linked: boolean;
  status?: TelegramLinkStatus;
  telegramUsername?: string | null;
  code?: string;
  deepLink?: string;
  expiresAt?: string;
}

export interface SkillListing {
  id: string;
  seller_user_id: string;
  seller_name?: string;
  title: string;
  description: string;
  skill_md?: string;
  preview: string;
  original_length: number;
  truncated: boolean;
  price_astac: number;
  status: 'active' | 'unlisted' | 'removed';
  sales_count: number;
  created_at: string;
  avg_rating?: number | null;
  review_count?: number;
  owned?: boolean;
  my_review?: { rating: number; body: string } | null;
}

export interface SkillReview {
  id: string;
  buyer_name: string;
  rating: number;
  body: string;
  created_at: string;
  updated_at: string;
}

export interface SellerProfile {
  seller: { id: string; name: string; listing_count: number; total_sales: number; avg_rating: number | null; review_count: number };
  listings: SkillListing[];
}

export type ListingSort = 'newest' | 'price_asc' | 'price_desc' | 'best_selling' | 'rating';
export interface ListingSearchParams { q?: string; minPrice?: number; maxPrice?: number; sort?: ListingSort; ownedOnly?: boolean; limit?: number; offset?: number }

export interface SkillPurchase {
  id: string;
  listing_id: string;
  title?: string;
  description?: string;
  listing_status?: string;
  price_astac: number;
  status: 'pending' | 'completed' | 'refunded' | 'failed';
  stage?: string;
  last_error_code?: string | null;
  created_at: string;
  my_rating?: number | null;
  my_review_body?: string | null;
}

export interface WalletInfo {
  wallet: {
    balance_astac: number;
    frozen: boolean;
    merge_status: string;
    merge_error_code: string | null;
    merged_at: string | null;
    needs_reconciliation: boolean;
  };
  link: { linked: boolean; status: string | null };
  bot_balance: number | null;
}

export interface TopupInvoice {
  invoice_id: string;
  amount_rp: number;
  astac_amount: number;
  status: 'pending' | 'settled' | 'expired' | 'failed';
  credited_to: string | null;
  settled_at: string | null;
  qr_string: string | null;
  qr_image_url: string | null;
  expires_at: string | null;
  created_at: string;
  request_id?: string;
}

export type RoomMode = 'open' | 'sequential' | 'moderator' | 'workflow';

export interface Room {
  id: string;
  name: string;
  topic: string;
  mode: RoomMode;
  /** v0.22.0: 'dm' = chat pribadi antar pengguna (tanpa agent). */
  kind?: 'room' | 'dm';
  /** Lawan bicara DM dari sudut pandang pengguna saat ini. */
  dmPeer?: { userId: string; name: string } | null;
  /** DM: boleh kirim hanya saat friendship accepted. */
  dmCanSend?: boolean;
  /** v0.22.10: pengguna ini boleh menghapus ruang (owner/pembuat). */
  canDelete?: boolean;
  /** Batas giliran agent beruntun per stretch chat (1–20). */
  hopLimit: number;
  memberIds: string[];
  /** B12: agent yang dijeda di ruang ini (router tidak memilihnya). */
  pausedMemberIds: string[];
  unread: number;
  lastActivity: string;
  stretchCount: number; // run otonom sejak manusia terakhir bicara
  budgetTokens?: number;
  budgetUsed: number;
}

export type MessageKind =
  | 'chat' | 'system' | 'handoff' | 'task_update' | 'approval_request'
  | 'approval_result' | 'memory_note' | 'tool_trace' | 'error';

export interface ToolTrace {
  id: string;
  title: string; // "Membaca file"
  target: string; // "apps/server/src/hub.ts"
  status: 'running' | 'ok' | 'error';
  durationMs?: number;
  detail?: string;
}

export interface MessageAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
}

export interface Message {
  id: string;
  roomId: string;
  seq: number;
  senderId: string;
  kind: MessageKind;
  text: string;
  attachments?: MessageAttachment[];
  createdAt: string;
  replyTo?: string;
  taskId?: string;
  toolTraces?: ToolTrace[];
  streaming?: boolean;
  provisional?: boolean;
  sendState?: 'queued' | 'sent' | 'failed';
  errorId?: string;
  handoffTo?: string;
  /** Agent melewati giliran ([PASS]) — dirender ringkas, bukan gelembung. */
  pass?: boolean;
  /** Pesan pemicu dari agent terjadwal (meta.schedule) — nama jadwalnya. */
  scheduleName?: string;
}

export type TaskStatus = 'submitted' | 'working' | 'input_required' | 'completed' | 'failed' | 'canceled' | 'rejected';

export interface TaskContract {
  inputs: string[];
  expectedOutputs: string[];
  acceptanceCriteria: string[];
  requiredCommands?: string[];
}

export interface Evidence {
  id: string;
  taskId: string;
  agentId: string;
  kind: 'file_listing' | 'excerpt' | 'run_output' | 'checks' | 'note';
  payload: string;
  createdAt: string;
}

export interface Task {
  id: string;
  roomId: string;
  title: string;
  status: TaskStatus;
  ownerId: string;
  verifierId?: string;
  contract: TaskContract;
  evidence: Evidence[];
  verifications: TaskVerification[];
  createdAt: string;
  updatedAt: string;
  progress?: { done: number; total: number };
  verifiedBy?: string;
}

export interface TaskVerification {
  id: string;
  taskId: string;
  agentId: string;
  decision: 'approve' | 'reject';
  note: string | null;
  createdAt: string;
}

export type HandoffIntent = 'ask' | 'tell' | 'queue';
export type HandoffStatus = 'stored' | 'delivered' | 'acknowledged' | 'completed' | 'failed';

export interface Handoff {
  id: string;
  roomId: string;
  fromAgent: string;
  toAgent: string;
  intent: HandoffIntent;
  taskId: string | null;
  messageId: string;
  sourceMessageId: string | null;
  status: HandoffStatus;
  resultMessageId: string | null;
  createdAt: string;
  completedAt: string | null;
}

export type MemoryScope = 'room' | 'agent' | 'user' | 'global';
export type EvidenceRank = 'outcome' | 'human' | 'agent';

export interface ContextItem {
  id: string;
  scope: MemoryScope;
  scopeLabel: string;
  kind: 'observation' | 'insight' | 'decision' | 'fact' | 'lesson';
  text: string;
  evidenceRank: EvidenceRank;
  importance: number; // 1-10
  keywords: string[];
  sourceAgentId?: string;
  createdAt: string;
  feedback?: 'used' | 'incorrect' | null;
}

export interface KnowledgeItem {
  id: string;
  title: string;
  body: string;
  status: 'proposed' | 'approved' | 'rejected';
  proposedBy: string;
  createdAt: string;
}

export interface Approval {
  id: string;
  roomId: string;
  requestedBy: string;
  actionTitle: string;
  consequence: string;
  detail: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  createdAt: string;
  expiresAt: string | null;
}

export type StreamEvent =
  | { type: 'message.created'; message: Message }
  | { type: 'message.delta'; messageId: string; roomId: string; agentId?: string; delta: string }
  | { type: 'message.done'; messageId: string; roomId: string; agentId?: string; outcome?: 'completed' | 'passed' | 'stopped' | 'failed'; finalMessageId?: string }
  | { type: 'agent.status'; agentId: string; status: AgentStatus; aiState: AiState; currentTask?: string }
  | { type: 'agent.created'; agentId: string }
  | { type: 'agent.updated'; agentId: string }
  | { type: 'agent.deleted'; agentId: string; privateRoomIds: string[] }
  | { type: 'room.created'; roomId: string }
  | { type: 'room.deleted'; roomId: string; name: string }
  | { type: 'task.updated'; task: Task }
  | { type: 'handoff.updated'; roomId: string; handoff: Handoff }
  | { type: 'member.paused'; roomId: string; agentId: string; paused: boolean }
  | { type: 'approval.requested'; approval: Approval }
  | { type: 'approval.decided'; approval: Approval }
  | { type: 'memory.written'; item: ContextItem }
  | { type: 'presence'; online: boolean }
  | { type: 'room.typing'; roomId: string; agentId: string; typing: boolean }
  | { type: 'error'; message: string; errorId?: string }
  | { type: 'device.presence'; deviceId: string; online: boolean; lastSeenAt: string | null }
  | { type: 'device.exec.updated'; exec: DeviceExec }
  | { type: 'device.exec.output'; deviceId: string; requestId: string; stream: 'stdout' | 'stderr'; data: string }
  | { type: 'tool.trace'; messageId: string; roomId: string; trace: ToolTrace };

export type DevicePlatform = 'windows' | 'linux' | 'macos' | 'android' | 'other';

export interface Device {
  id: string;
  name: string;
  platform: DevicePlatform;
  capabilities: string[];
  autoApprove: boolean;
  online: boolean;
  lastSeenAt: string | null;
  createdAt: string;
}

export type DeviceExecStatus =
  | 'pending_approval'
  | 'running'
  | 'done'
  | 'rejected'
  | 'cancelled'
  | 'timeout'
  | 'error';

export interface DeviceExec {
  id: string;
  deviceId: string;
  command: string;
  cwd: string | null;
  status: DeviceExecStatus;
  approvalReason: string | null;
  exitCode: number | null;
  error: string | null;
  output: string;
  outputBytes: number;
  truncated: boolean;
  startedAt: string;
  finishedAt: string | null;
}

export type MuseAccountStatus = 'disconnected' | 'connecting' | 'verifying' | 'connected' | 'expired' | 'quota_exhausted' | 'error';

/** Identitas akun Muse terverifikasi dari probe sesi. */
export interface MuseIdentityInfo {
  id: string | null;
  email: string | null;
}

/** Kesehatan sesi dari heartbeat berkala. */
export interface MuseHealthInfo {
  status: 'ok' | 'dead' | 'unknown' | null;
  checkedAt: string | null;
}

/** Kuota nyata dari Muse; null per field = Muse tidak memberikannya. */
export interface MuseQuotaInfo {
  remainingTokens: number | null;
  limitTokens: number | null;
  usedTokens: number | null;
  usedPct: number | null;
  checkedAt: string;
  source: string;
}

export interface MuseAccount {
  id: string;
  label: string;
  status: MuseAccountStatus;
  /** true = slot browser manual saja; false = akun otak agent. */
  manualOnly: boolean;
  /** cookie = sesi hanya cookie vault; profile = profil Chromium di engine. */
  sessionMode: 'cookie' | 'profile';
  lastCheckedAt: string | null;
  lastError: string | null;
  createdAt: string;
  network: MuseNetworkInfo;
  /** Keadaan leak-guard egress terakhir (audit 3 lapis). */
  egress: MuseEgressInfo;
  identity: MuseIdentityInfo | null;
  health: MuseHealthInfo;
  quota: MuseQuotaInfo | null;
}

/** Verdict leak-guard egress: ok/leak/warn/error/direct. */
export type MuseEgressVerdict = 'ok' | 'leak' | 'warn' | 'error' | 'direct';

/** Rincian 3 lapis bukti egress dari audit terakhir. */
export interface MuseEgressDetail {
  directIp: string | null;
  routeIp: string | null;
  browserIp: string | null;
  mode: MuseNetworkInfo['mode'];
  error?: string;
  warnedAt?: string;
}

export interface MuseEgressInfo {
  ip: string | null;
  verdict: MuseEgressVerdict | null;
  checkedAt: string | null;
  detail: MuseEgressDetail | null;
}

/** Hasil tes koneksi akun: field lama + verdict 3 lapis. */
export interface MuseNetworkTestResult {
  mode: MuseNetworkInfo['mode'];
  egressIp: string;
  elapsedMs: number;
  verdict: MuseEgressVerdict;
  directIp: string | null;
  routeIp: string | null;
  browserIp: string | null;
  checkedAt: string;
  detail: MuseEgressDetail;
}

/** Satu baris hasil audit semua akun. */
export interface MuseAuditEntry {
  id: string;
  label: string;
  sessionStatus: MuseAccountStatus;
  verdict: MuseEgressVerdict;
  egressIp: string | null;
  elapsedMs: number;
  detail: MuseEgressDetail;
  sessionError?: string;
}

export interface MuseAuditAllResult {
  accounts: MuseAuditEntry[];
  summary: { total: number; ok: number; leak: number; warn: number; error: number; direct: number; expired: number };
}

export interface MuseNetworkInfo {
  /** server-proxy = proxy terkelola operator untuk eksekusi di server. */
  mode: 'direct' | 'vpn' | 'proxy' | 'server-proxy';
  profile: 'default' | 'slot' | null;
  proxy: {
    profileId: string | null;
    source: 'profile' | 'default' | 'env' | 'server' | null;
    label: string | null;
  };
}

/** Profil proxy Muse milik pengguna; password tidak pernah ikut. */
export interface ProxyProfile {
  id: string;
  name: string;
  protocol: 'http' | 'socks5';
  host: string;
  port: number;
  username: string;
  country: string | null;
  isDefault: boolean;
  hasProxyPassword: boolean;
  createdAt: string;
}

export interface ProxyProfileInput {
  name: string;
  protocol: 'http' | 'socks5';
  host: string;
  port: number;
  username?: string;
  password?: string | null;
  country?: string | null;
  isDefault?: boolean;
}

export interface MuseUsageWindow {
  tokensIn: number;
  tokensOut: number;
  messages: number;
}

export interface MuseUsage {
  today: MuseUsageWindow;
  last7Days: MuseUsageWindow;
  total: MuseUsageWindow;
  lastActiveAt: string | null;
}

export type MuseNetworkUpdate =
  | { mode: 'direct' }
  | { mode: 'vpn'; config: string }
  | { mode: 'vpn'; useDefault?: true }
  | { mode: 'proxy'; proxyProfileId?: string | null }
  | { mode: 'server-proxy' };

export interface GeminiCliStatus {
  installed: boolean;
  version: string | null;
  loggedIn: boolean;
  homeDir: string;
  loginCommand: string;
}

export interface GeminiCliTestResult {
  ok: boolean;
  detail: string;
  code?: string;
}

/** One Gemini CLI account owned by the signed-in user (several allowed). */
export interface GeminiCliAccount {
  id: string;
  label: string;
  createdAt: string;
  status: GeminiCliStatus;
}

export interface UsageSummary {
  tokensToday: number;
  costToday: number;
  perAgent: { agentId: string; tokens: number; estimated: boolean }[];
  /** Hari pertama atribusi per-agen Muse tercatat (B11); null di engine lama. */
  museAttributedFrom: string | null;
  /** Atribusi Muse hari ini baru mulai di tengah hari. */
  museAttributionPartial: boolean;
}

export interface UsageHistoryRow {
  date: string;
  agentId: string;
  tokensIn: number;
  tokensOut: number;
  estTokensIn: number;
  estTokensOut: number;
  runs: number;
}

export interface UsageHistory {
  timeZone: string;
  from: string;
  to: string;
  museAttributedFrom: string | null;
  museAttributionPartial: boolean;
  rows: UsageHistoryRow[];
}
