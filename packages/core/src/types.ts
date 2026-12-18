// AstaMesh core domain types. Shared by engine, web, desktop, mobile, CLI.
// Body of a message is data; state moves only through typed fields.

export const AGENT_KINDS = ['api', 'cli', 'muse-session', 'external', 'human'] as const;
export type AgentKind = (typeof AGENT_KINDS)[number];

export const BRAIN_TYPES = [
  'mock',
  'openai-compat',
  'anthropic',
  'gemini',
  'cli',
  'muse-session',
  'gemini-cli',
  'external-a2a',
] as const;
export type BrainType = (typeof BRAIN_TYPES)[number];

export const AGENT_STATUSES = ['online', 'busy', 'offline', 'limited'] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];

export interface AgentSkill {
  id: string;
  name: string;
  description?: string;
  tags?: string[];
  /** Isi dokumen skill (markdown dari upload .md); masuk system prompt. */
  content?: string;
}

export interface AgentCardCapabilities {
  streaming: boolean;
  tools: boolean;
  handoff: boolean;
  memory: boolean;
  /** Boleh memakai tool generate media (media.image/voice/video). Default mati. */
  media?: boolean;
  /** Boleh memakai web.search/web.fetch. Default mati. */
  web?: boolean;
  /** Boleh memakai file.list/file.read atas lampiran workspace. Default mati. */
  files?: boolean;
  /** Boleh memakai code.run di sandbox Docker. Default mati. */
  code?: boolean;
  pushNotifications?: boolean;
}

/** Portable agent identity (A2A-style card). Survives account limits/death. */
export interface AgentCard {
  name: string;
  handle: string;
  description?: string;
  /** Persona agent: karakter, gaya bicara, nilai. Disuntikkan ke system prompt. */
  soul?: string;
  /** Instruksi kerja sistem untuk agent. Disuntikkan ke system prompt. */
  instructions?: string;
  /** Batasan keras yang selalu dipatuhi agent. Disuntikkan ke system prompt. */
  guardrails?: string;
  version: string;
  brainType: BrainType;
  skills: AgentSkill[];
  tags: string[];
  capabilities: AgentCardCapabilities;
  security: { schemes: string[] };
  /** Message kinds / skill ids this agent subscribes to (MetaGPT cause_by). */
  watch?: { kinds?: MessageKind[]; skills?: string[] };
}

export interface Agent {
  id: string;
  /** Tenant the agent belongs to. Handles are unique per workspace. */
  workspaceId: string;
  /** Owning user for human agents; null for AI agents. */
  userId: string | null;
  handle: string; // without leading @
  displayName: string;
  avatarHue: number;
  kind: AgentKind;
  brainType: BrainType;
  /** Non-secret brain configuration. Secrets live in the encrypted vault. */
  brainConfig: Record<string, unknown>;
  /** Origin marker for system-provisioned agents (e.g. 'astac-free'); null for user-created agents. */
  source?: string | null;
  card: AgentCard;
  status: AgentStatus;
  /** 1 talk-only … 5 full (enforced at runtime by the Tool Gateway). */
  permissionLevel: number;
  createdAt: string;
}

export const ROOM_MODES = ['open', 'sequential', 'moderator', 'workflow'] as const;
export type RoomMode = (typeof ROOM_MODES)[number];

/** Group behaviour inside an open room (muse-switcher modes). */
export const GROUP_MODES = ['relay', 'parallel', 'review'] as const;
export type GroupMode = (typeof GROUP_MODES)[number];

export interface Room {
  id: string;
  workspaceId: string;
  name: string;
  topic: string;
  mode: RoomMode;
  groupMode: GroupMode;
  /** Max consecutive agent turns in one chat stretch (1–20, default 3). */
  hopLimit: number;
  /** v0.22.0: 'room' = ruang workspace; 'dm' = chat pribadi antar pengguna (tanpa agent). */
  kind?: 'room' | 'dm';
  /** Kunci pasangan DM ternormalisasi "userA:userB" (terurut); null untuk ruang biasa. */
  dmPairKey?: string | null;
  /** Agent pemilik ruang pribadi; null untuk ruang bersama. Internal engine, tidak diserialisasi ke API. */
  privateAgentId?: string | null;
  createdBy: string;
  createdAt: string;
}

export const MEMBER_ROLES = ['lead', 'member', 'observer'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export interface RoomMember {
  roomId: string;
  agentId: string;
  role: MemberRole;
  autoReply: boolean;
  joinedAt: string;
  seenSeq: number;
  /** B12: agen dijeda di ruang ini — router tidak memilihnya. */
  paused: boolean;
}

export const MESSAGE_KINDS = [
  'chat',
  'system',
  'handoff',
  'task_update',
  'approval_request',
  'approval_result',
  'memory_note',
  'tool_trace',
  'error',
] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

/** A2A-style message part: exactly one of text/data/file/artifact. */
export type Part =
  | { type: 'text'; text: string }
  | { type: 'data'; data: unknown; mimeType?: string }
  | { type: 'file'; name: string; uri?: string; mimeType?: string; size?: number }
  | { type: 'artifact'; artifactId: string; name?: string; mimeType?: string };

export interface Message {
  id: string;
  roomId: string;
  seq: number;
  senderId: string;
  kind: MessageKind;
  parts: Part[];
  replyTo: string | null;
  taskId: string | null;
  hop: number;
  stretchId: string | null;
  /** null = broadcast, [ids] = directed, [] = state-only (AG2 envelope). */
  audience: string[] | null;
  causationId: string | null;
  meta: Record<string, unknown>;
  createdAt: string;
}

/** Plain text of a message (concatenated text parts). */
export function messageText(m: Pick<Message, 'parts'>): string {
  return m.parts
    .filter((p): p is Extract<Part, { type: 'text' }> => p.type === 'text')
    .map((p) => p.text)
    .join('\n');
}

export const TASK_STATUSES = [
  'submitted',
  'working',
  'input_required',
  'completed',
  'failed',
  'canceled',
  'rejected',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export interface TaskContract {
  dependsOn: string[];
  inputs: unknown;
  expectedOutputs: string[];
  acceptanceCriteria: string[];
  requiredCommands: string[];
}

export interface Task {
  id: string;
  workspaceId: string;
  roomId: string;
  title: string;
  contract: TaskContract;
  status: TaskStatus;
  ownerAgent: string | null;
  verifierAgent: string | null;
  executionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export const EVIDENCE_KINDS = ['file_listing', 'excerpt', 'run_output', 'checks', 'note'] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export interface TaskEvidence {
  id: string;
  taskId: string;
  agentId: string;
  kind: EvidenceKind;
  payload: string;
  createdAt: string;
}

/** F01: catatan keputusan verifikasi independen. */
export interface TaskVerification {
  id: string;
  taskId: string;
  agentId: string;
  decision: 'approve' | 'reject';
  note: string | null;
  createdAt: string;
}

export const HANDOFF_INTENTS = ['ask', 'tell', 'queue'] as const;
export type HandoffIntent = (typeof HANDOFF_INTENTS)[number];

export const HANDOFF_STATUSES = [
  'stored',
  'delivered',
  'acknowledged',
  'completed',
  'failed',
] as const;
export type HandoffStatus = (typeof HANDOFF_STATUSES)[number];

export interface Handoff {
  id: string;
  workspaceId: string;
  fromAgent: string;
  toAgent: string;
  intent: HandoffIntent;
  taskId: string | null;
  messageId: string;
  /** F02: pesan asal yang diteruskan, bila handoff dibuat dari pesan. */
  sourceMessageId: string | null;
  status: HandoffStatus;
  resultMessageId: string | null;
  createdAt: string;
  completedAt: string | null;
}

export const CONTEXT_KINDS = ['observation', 'insight', 'decision', 'fact', 'lesson'] as const;
export type ContextKind = (typeof CONTEXT_KINDS)[number];

export const EVIDENCE_RANKS = ['outcome', 'human', 'agent'] as const;
export type EvidenceRank = (typeof EVIDENCE_RANKS)[number];

export interface ContextItem {
  id: string;
  workspaceId: string;
  /** `/room/{id}` | `/agent/{id}` | `/user/{id}` | `/global` (global = workspace-wide) */
  scope: string;
  kind: ContextKind;
  subject: string | null;
  predicate: string | null;
  object: string | null;
  text: string;
  evidenceRank: EvidenceRank;
  importance: number; // 1..10
  keywords: string[];
  sourceMessageId: string | null;
  supersedesId: string | null;
  supersededById: string | null;
  feedback: 'used' | 'incorrect' | null;
  createdAt: string;
  lastAccessedAt: string | null;
}

export interface KnowledgeEntry {
  id: string;
  workspaceId: string;
  title: string;
  body: string;
  status: 'proposed' | 'approved' | 'rejected';
  proposedBy: string;
  reviewedBy: string | null;
  revisionOf: string | null;
  createdAt: string;
}

export interface ApprovalAction {
  type: string;
  summary: string;
  params: Record<string, unknown>;
}

export interface Approval {
  id: string;
  workspaceId: string;
  roomId: string | null;
  requestedBy: string;
  actionHash: string;
  action: ApprovalAction;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  decidedBy: string | null;
  createdAt: string;
  expiresAt: string | null;
}

export interface UsageEntry {
  id: string;
  workspaceId: string;
  agentId: string;
  roomId: string | null;
  taskId: string | null;
  kind: 'reserve' | 'settle' | 'release';
  tokensIn: number;
  tokensOut: number;
  costEst: number;
  createdAt: string;
}

export interface QuotaSnapshot {
  workspaceId: string;
  agentId: string;
  remaining: number | null;
  resetAt: string | null;
  source: string;
  takenAt: string;
}

export interface RoutingCandidate {
  agentId: string;
  reason: string;
}

export interface Admission {
  messageId: string;
  agentId: string;
  decision: 'admit' | 'skip' | 'pass';
  reason: string;
}

export interface RoutingDecision {
  messageId: string;
  candidates: RoutingCandidate[];
  judgeOutput: unknown;
  chosen: string[];
  policyVersion: string;
  createdAt: string;
}

// ---------- SaaS: users & workspaces ----------

export interface User {
  id: string;
  email: string;
  displayName: string;
  /** True once the address proved ownership via the emailed link. */
  emailVerified: boolean;
  createdAt: string;
}

export const WORKSPACE_ROLES = ['owner', 'member'] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

export interface Workspace {
  id: string;
  name: string;
  ownerUserId: string;
  createdAt: string;
}

export interface WorkspaceMembership {
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
  joinedAt: string;
}

/** Workspace summary as returned to clients (with the caller's role). */
export interface WorkspaceInfo {
  id: string;
  name: string;
  role: WorkspaceRole;
  ownerUserId: string;
  createdAt: string;
}

export interface WorkspaceMemberInfo {
  userId: string;
  email: string;
  displayName: string;
  role: WorkspaceRole;
  /** Human agent id of this user inside the workspace. */
  agentId: string;
  handle: string;
  joinedAt: string;
}

// ---------- Muse session accounts (engine-owner property) ----------

export const MUSE_ACCOUNT_STATUSES = [
  'disconnected',
  'connecting',
  'verifying',
  'connected',
  'expired',
  'quota_exhausted',
  'error',
] as const;
export type MuseAccountStatus = (typeof MUSE_ACCOUNT_STATUSES)[number];

/**
 * Cara sesi Muse disimpan di engine:
 * - `cookie`: hanya cookie sesi (terenkripsi di vault); brain membuka
 *   browser efemeral per kirim, tanpa profil Chromium persisten.
 * - `profile`: profil Chromium persisten di engine (login jarak jauh,
 *   adopsi lokal, atau sinkron profil dari aplikasi).
 */
export type MuseSessionMode = 'cookie' | 'profile';

/**
 * Identitas akun Muse yang terverifikasi dari probe sesi (login OTP
 * native / verifikasi). Dipakai menolak penimpaan sesi akun lain
 * secara senyap: sesi baru dengan identitas berbeda tidak pernah
 * menggantikan sesi tersimpan tanpa keputusan pengguna.
 */
export interface MuseIdentityInfo {
  /** Id akun Muse dari probe sesi; null bila probe tidak memberikannya. */
  id: string | null;
  /** Email akun Muse dari probe sesi (hanya untuk pemilik akun). */
  email: string | null;
}

/** Kesehatan sesi dari heartbeat berkala (probe /api/session). */
export type MuseHealthStatus = 'ok' | 'dead' | 'unknown';

export interface MuseHealthInfo {
  status: MuseHealthStatus | null;
  checkedAt: string | null;
}

/**
 * Kuota nyata dari endpoint kuota/subscription Muse untuk sesi
 * sendiri. Semua field opsional: hanya angka yang benar-benar
 * dikembalikan Muse yang diisi — sisa tidak pernah dikarang.
 */
export interface MuseQuotaInfo {
  remainingTokens: number | null;
  limitTokens: number | null;
  usedTokens: number | null;
  /** Persen terpakai 0–100 bila Muse memberikannya. */
  usedPct: number | null;
  checkedAt: string;
  /** Path endpoint Muse yang menjawab (transparansi sumber angka). */
  source: string;
}

/** Public view of a Muse account. Never carries cookies or secrets. */
export interface MuseAccountInfo {
  id: string;
  label: string;
  status: MuseAccountStatus;
  /** true = slot browser manual saja; false = akun otak agent. */
  manualOnly: boolean;
  sessionMode: MuseSessionMode;
  lastCheckedAt: string | null;
  lastError: string | null;
  createdAt: string;
  network: MuseNetworkInfo;
  /** Keadaan leak-guard egress terakhir (audit 3 lapis). */
  egress: MuseEgressInfo;
  /** Identitas Muse terverifikasi; null = belum pernah terverifikasi. */
  identity: MuseIdentityInfo | null;
  /** Hasil heartbeat sesi terakhir. */
  health: MuseHealthInfo;
  /** Kuota nyata terakhir dari Muse; null = belum terbaca. */
  quota: MuseQuotaInfo | null;
}

/**
 * Verdict leak-guard egress akun Muse (bukti 3 lapis):
 * - `ok`: IP browser == IP via rute dan ≠ IP langsung server.
 * - `leak`: IP browser == IP langsung server (Chromium keluar tanpa proxy).
 * - `warn`: IP browser tidak cocok dengan rute maupun IP langsung
 *   (rute berubah / IP proxy bergeser) — perlu diperiksa.
 * - `error`: probe gagal (timeout/error jaringan).
 * - `direct`: mode langsung — bukan bocor, pilihan pengguna.
 */
export type MuseEgressVerdict = 'ok' | 'leak' | 'warn' | 'error' | 'direct';

/** Rincian 3 lapis bukti egress dari audit terakhir. */
export interface MuseEgressDetail {
  /** Lapis 1: IP publik server tanpa rute (baseline). */
  directIp: string | null;
  /** Lapis 2: IP egress via rute akun (diukur Node). */
  routeIp: string | null;
  /** Lapis 3: IP yang dilihat Chromium akun (probe dalam browser). */
  browserIp: string | null;
  mode: MuseNetworkInfo['mode'];
  /** Penyebab bila verdict error/warn. */
  error?: string;
  /** Terakhir gerbang peringatan mencatat kiriman akun bocor (mode warn). */
  warnedAt?: string;
}

/** Keadaan egress terakhir satu akun (null = belum pernah diaudit). */
export interface MuseEgressInfo {
  /** IP egress efektif (lapis browser bila ada). */
  ip: string | null;
  verdict: MuseEgressVerdict | null;
  checkedAt: string | null;
  detail: MuseEgressDetail | null;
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
  /** Pesan bila cek sesi gagal (verdict tetap dilaporkan). */
  sessionError?: string;
}

export interface MuseNetworkInfo {
  /**
   * direct = koneksi langsung; vpn = WireGuard lokal; proxy = profil
   * proxy pengguna; server-proxy = proxy terkelola operator untuk
   * eksekusi Muse di server (login tetap lokal di perangkat).
   */
  mode: 'direct' | 'vpn' | 'proxy' | 'server-proxy';
  /** Profil WireGuard yang berlaku (mode vpn). */
  profile: 'default' | 'slot' | null;
  /** Proxy yang berlaku (mode proxy/server-proxy); sumbernya dinyatakan jujur. */
  proxy: {
    profileId: string | null;
    source: 'profile' | 'default' | 'env' | 'server' | null;
    label: string | null;
  };
}

/**
 * Profil proxy HTTP/SOCKS5 milik pengguna untuk jalur browser Muse.
 * Password tidak pernah ikut: hanya `hasProxyPassword`.
 */
export interface ProxyProfileInfo {
  id: string;
  name: string;
  protocol: 'http' | 'socks5';
  host: string;
  port: number;
  username: string;
  /** Kode negara 2 huruf untuk targeting `-country-xx`, atau null. */
  country: string | null;
  isDefault: boolean;
  hasProxyPassword: boolean;
  createdAt: string;
}

// ---------- Gemini CLI login accounts (per-user property) ----------

/**
 * Public view of one Gemini CLI login session. `loggedIn` only reports
 * that the CLI credential file exists in the session HOME; the
 * credential itself is never read or exposed.
 */
export interface GeminiCliStatusInfo {
  installed: boolean;
  version: string | null;
  loggedIn: boolean;
  /** Session HOME for this account (login target). */
  homeDir: string;
  /** Exact command the account owner runs once in a terminal to log in. */
  loginCommand: string;
}

/**
 * One Gemini CLI account owned by a user. A user may hold several
 * accounts (several Google logins); each has its own session HOME at
 * <dbDir>/gemini-cli-home/<accountId>/. Agents pick an account through
 * brainConfig.accountId, which must belong to the agent's creator.
 */
export interface GeminiCliAccountInfo {
  id: string;
  label: string;
  createdAt: string;
  status: GeminiCliStatusInfo;
}

// ---------- Perangkat & Remote (device relay) ----------

export const DEVICE_PLATFORMS = ['windows', 'linux', 'macos', 'android', 'other'] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

/**
 * A paired device owned by a user. The device agent dials OUT to the
 * engine (relay), so no inbound port is needed on the device — the
 * owner can run commands on it from any signed-in client while the
 * device is online. Tokens are hash-only at rest.
 */
export interface DeviceInfo {
  id: string;
  name: string;
  platform: DevicePlatform;
  capabilities: string[];
  /** When true, ordinary commands run immediately; destructive ones still need approval. */
  autoApprove: boolean;
  online: boolean;
  lastSeenAt: string | null;
  createdAt: string;
}

export const DEVICE_EXEC_STATUSES = [
  'pending_approval',
  'running',
  'done',
  'rejected',
  'cancelled',
  'timeout',
  'error',
] as const;
export type DeviceExecStatus = (typeof DEVICE_EXEC_STATUSES)[number];

/** One remote command execution (audit row + live output). */
export interface DeviceExecInfo {
  id: string;
  deviceId: string;
  command: string;
  cwd: string | null;
  status: DeviceExecStatus;
  /** Why approval is required (destructive pattern / autoApprove off); null when not required. */
  approvalReason: string | null;
  exitCode: number | null;
  error: string | null;
  output: string;
  outputBytes: number;
  truncated: boolean;
  startedAt: string;
  finishedAt: string | null;
}

/** Auth payload returned by register/login/me. */
export interface AuthSessionInfo {
  user: User;
  workspaces: WorkspaceInfo[];
  activeWorkspaceId: string;
  /** Human agent id of the user in the active workspace. */
  agentId: string;
  role: WorkspaceRole;
}
