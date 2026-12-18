// Runtime validation (zod). Every inbound payload crosses one of these.
import { z } from 'zod';
import {
  AGENT_KINDS,
  BRAIN_TYPES,
  CONTEXT_KINDS,
  DEVICE_PLATFORMS,
  EVIDENCE_KINDS,
  EVIDENCE_RANKS,
  GROUP_MODES,
  HANDOFF_INTENTS,
  MEMBER_ROLES,
  MESSAGE_KINDS,
  ROOM_MODES,
} from './types.js';

export const partSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('data'), data: z.unknown(), mimeType: z.string().optional() }),
  z.object({
    type: z.literal('file'),
    name: z.string().min(1),
    uri: z.string().optional(),
    mimeType: z.string().optional(),
    size: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal('artifact'),
    artifactId: z.string().min(1),
    name: z.string().optional(),
    mimeType: z.string().optional(),
  }),
]);

export const messageKindSchema = z.enum(MESSAGE_KINDS);

export const postMessageSchema = z.object({
  kind: messageKindSchema.default('chat'),
  parts: z.array(partSchema).min(1).optional(),
  text: z.string().optional(),
  replyTo: z.string().nullable().optional(),
  taskId: z.string().nullable().optional(),
  audience: z.array(z.string()).nullable().optional(),
  meta: z.record(z.unknown()).optional(),
  // B08: ID idempotensi pengiriman; retry dengan ID sama tidak menggandakan.
  clientMessageId: z.string().min(1).max(128).optional(),
}).refine((v) => (v.parts && v.parts.length > 0) || (v.text && v.text.length > 0), {
  message: 'parts or text is required',
});

export const agentSkillSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  tags: z.array(z.string()).optional(),
  /** Isi dokumen skill (markdown dari upload .md); disuntikkan ke system prompt. */
  content: z.string().max(20_000).optional(),
});

export const agentCardSchema = z.object({
  name: z.string().min(1),
  handle: z.string().min(1),
  description: z.string().max(1000).optional(),
  soul: z.string().max(4000).optional(),
  instructions: z.string().max(4000).optional(),
  guardrails: z.string().max(4000).optional(),
  version: z.string().default('1.0.0'),
  brainType: z.enum(BRAIN_TYPES),
  skills: z.array(agentSkillSchema).default([]),
  tags: z.array(z.string()).default([]),
  capabilities: z
    .object({
      streaming: z.boolean().default(true),
      tools: z.boolean().default(true),
      handoff: z.boolean().default(true),
      memory: z.boolean().default(true),
      media: z.boolean().optional(),
      web: z.boolean().optional(),
      files: z.boolean().optional(),
      code: z.boolean().optional(),
      pushNotifications: z.boolean().optional(),
    })
    .default({ streaming: true, tools: true, handoff: true, memory: true }),
  security: z.object({ schemes: z.array(z.string()).default(['bearer']) }).default({ schemes: ['bearer'] }),
  watch: z
    .object({
      kinds: z.array(messageKindSchema).optional(),
      skills: z.array(z.string()).optional(),
    })
    .optional(),
});

export const createAgentSchema = z.object({
  handle: z.string().regex(/^[A-Za-z0-9_.-]+$/, 'handle must be alphanumeric, dot, dash or underscore'),
  displayName: z.string().min(1),
  avatarHue: z.number().int().min(0).max(360).optional(),
  kind: z.enum(AGENT_KINDS).default('api'),
  brainType: z.enum(BRAIN_TYPES).default('mock'),
  brainConfig: z.record(z.unknown()).default({}),
  card: agentCardSchema.partial().optional(),
  permissionLevel: z.number().int().min(1).max(5).default(3),
});

export const updateAgentSchema = createAgentSchema.partial().extend({
  status: z.enum(['online', 'busy', 'offline', 'limited']).optional(),
  /** Write-only API key: stored in the vault, never echoed in responses.
   *  Absent or empty keeps the stored key. */
  apiKey: z.string().max(500).optional(),
});

export const createRoomSchema = z.object({
  name: z.string().min(1),
  topic: z.string().default(''),
  mode: z.enum(ROOM_MODES).default('open'),
  groupMode: z.enum(GROUP_MODES).default('relay'),
  hopLimit: z.number().int().min(1).max(20).default(3),
  memberIds: z.array(z.string()).default([]),
  // B01: penanda ruang pribadi eksplisit; server memvalidasi agen + anggota.
  privateAgentId: z.string().nullable().optional(),
});

export const updateRoomSchema = z.object({
  hopLimit: z.number().int().min(1).max(20),
});

export const addMemberSchema = z.object({
  agentId: z.string().min(1),
  role: z.enum(MEMBER_ROLES).default('member'),
  autoReply: z.boolean().default(true),
});

export const taskContractSchema = z.object({
  dependsOn: z.array(z.string()).default([]),
  inputs: z.unknown().optional(),
  expectedOutputs: z.array(z.string()).default([]),
  acceptanceCriteria: z.array(z.string()).default([]),
  requiredCommands: z.array(z.string()).default([]),
});

export const createTaskSchema = z.object({
  roomId: z.string().min(1),
  title: z.string().min(1),
  contract: taskContractSchema.default({}),
  ownerAgent: z.string().nullable().optional(),
  verifierAgent: z.string().nullable().optional(),
});

export const evidenceSchema = z.object({
  kind: z.enum(EVIDENCE_KINDS),
  payload: z.string().min(1),
});

export const verifySchema = z.object({
  decision: z.enum(['approve', 'reject']),
  note: z.string().optional(),
});

export const createHandoffSchema = z.object({
  fromAgent: z.string().min(1).optional(),
  toAgent: z.string().min(1),
  intent: z.enum(HANDOFF_INTENTS),
  taskId: z.string().nullable().optional(),
  sourceMessageId: z.string().nullable().optional(),
  text: z.string().min(1),
});

export const memoryWriteSchema = z.object({
  scope: z.string().min(1),
  kind: z.enum(CONTEXT_KINDS).default('observation'),
  text: z.string().min(1),
  subject: z.string().nullable().optional(),
  predicate: z.string().nullable().optional(),
  object: z.string().nullable().optional(),
  evidenceRank: z.enum(EVIDENCE_RANKS).default('agent'),
  importance: z.number().int().min(1).max(10).default(5),
  keywords: z.array(z.string()).default([]),
  sourceMessageId: z.string().nullable().optional(),
  supersedesId: z.string().nullable().optional(),
});

export const knowledgeProposeSchema = z.object({
  title: z.string().min(1),
  body: z.string().min(1),
  revisionOf: z.string().nullable().optional(),
});

export const approvalDecideSchema = z.object({
  decision: z.enum(['approve', 'reject']),
});

export const loginSchema = z.object({
  passphrase: z.string().min(1),
});

// ---------- SaaS auth & workspaces ----------

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('format email tidak valid')
  .max(254);

export const passwordSchema = z
  .string()
  .min(8, 'kata sandi minimal 8 karakter')
  .max(200, 'kata sandi terlalu panjang');

/** Cloudflare Turnstile response token (required server-side when configured). */
export const turnstileTokenSchema = z.string().min(1).max(4096).optional();

export const registerSchema = z.object({
  name: z.string().trim().min(1, 'nama wajib diisi').max(80),
  email: emailSchema,
  password: passwordSchema,
  turnstileToken: turnstileTokenSchema,
});

export const emailLoginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'kata sandi wajib diisi'),
  turnstileToken: turnstileTokenSchema,
});

export const verifyEmailSchema = z.object({
  token: z.string().min(1, 'token wajib diisi').max(512),
});

export const forgotPasswordSchema = z.object({
  email: emailSchema,
  turnstileToken: turnstileTokenSchema,
});

export const resetPasswordSchema = z.object({
  token: z.string().min(1, 'token wajib diisi').max(512),
  newPassword: passwordSchema,
});

export const switchWorkspaceSchema = z.object({
  workspaceId: z.string().min(1),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'kata sandi saat ini wajib diisi'),
  newPassword: passwordSchema,
});

export const updateProfileSchema = z.object({
  displayName: z.string().trim().min(1, 'nama tampilan wajib diisi').max(80),
});

export const createWorkspaceSchema = z.object({
  name: z.string().trim().min(1, 'nama workspace wajib diisi').max(80),
});

export const renameWorkspaceSchema = z.object({
  name: z.string().trim().min(1, 'nama workspace wajib diisi').max(80),
});

export const inviteMemberSchema = z.object({
  email: emailSchema,
});

export const quotaSchema = z.object({
  remaining: z.number().nullable(),
  resetAt: z.string().nullable().optional(),
  source: z.string().default('manual'),
});

export const secretSchema = z.object({
  agentId: z.string().nullable().optional(),
  name: z.string().min(1),
  value: z.string().min(1),
});

// ---------- Muse session accounts ----------

export const createMuseAccountSchema = z.object({
  label: z.string().trim().min(1, 'label wajib diisi').max(80),
  // 'brain' = akun otak agent (login → sesi dipakai agent otomatis).
  // 'manual' = slot browser manual saja, tidak pernah menjadi otak agent.
  mode: z.enum(['brain', 'manual']).default('brain'),
});

const wireGuardConfig = z.string().trim().min(1).max(32_768);
export const museDefaultVpnSchema = z.object({ config: wireGuardConfig.nullable() }).strict();
export const museNetworkSchema = z.union([
  z.object({ mode: z.literal('direct') }).strict(),
  z.object({ mode: z.literal('vpn'), config: wireGuardConfig }).strict(),
  z.object({ mode: z.literal('vpn'), useDefault: z.literal(true).optional() }).strict(),
  // proxyProfileId null/kosong = resolusi default pengguna (profil
  // default, lalu proxy bawaan engine untuk pemilik engine).
  z.object({
    mode: z.literal('proxy'),
    proxyProfileId: z.string().trim().min(1).max(64).nullable().optional(),
  }).strict(),
  // Proxy terkelola operator (ASTAMESH_MUSE_SERVER_PROXY): tanpa field
  // tambahan; kredensial tidak pernah melewati API.
  z.object({ mode: z.literal('server-proxy') }).strict(),
]);
export type MuseNetworkUpdate = z.infer<typeof museNetworkSchema>;

// ---------- Profil proxy Muse (per pengguna) ----------

const proxyHost = z.string().trim().min(1).max(253)
  .regex(/^[a-zA-Z0-9.-]+$/, 'host proxy tidak valid');
const proxyCountry = z.string().trim().regex(/^[a-zA-Z]{2}$/, 'kode negara harus 2 huruf');

export const createProxyProfileSchema = z.object({
  name: z.string().trim().min(1, 'nama wajib diisi').max(80),
  protocol: z.enum(['http', 'socks5']),
  host: proxyHost,
  port: z.number().int().min(1).max(65535),
  username: z.string().trim().max(128).optional().default(''),
  // Password write-only: diterima saat buat/edit, tidak pernah dikembalikan.
  password: z.string().max(256).optional(),
  country: proxyCountry.nullable().optional(),
  isDefault: z.boolean().optional(),
}).strict();
export type CreateProxyProfile = z.infer<typeof createProxyProfileSchema>;

// Edit: password kosong/kosong-string = pertahankan; null = hapus password.
export const updateProxyProfileSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  protocol: z.enum(['http', 'socks5']).optional(),
  host: proxyHost.optional(),
  port: z.number().int().min(1).max(65535).optional(),
  username: z.string().trim().max(128).optional(),
  password: z.string().max(256).nullable().optional(),
  country: proxyCountry.nullable().optional(),
  isDefault: z.boolean().optional(),
}).strict();
export type UpdateProxyProfile = z.infer<typeof updateProxyProfileSchema>;

export const createGeminiCliAccountSchema = z.object({
  label: z.string().trim().min(1, 'label wajib diisi').max(80),
});

export const importMuseCookiesSchema = z.object({
  cookies: z.string().trim().min(1, 'cookie wajib diisi').max(200_000),
});

/** Satu cookie dari aplikasi pemilik akun (login lokal di perangkatnya). */
export const museSessionCookieSchema = z.object({
  name: z.string().trim().min(1).max(200),
  value: z.string().max(8192),
  domain: z.string().trim().max(255).optional(),
  path: z.string().trim().max(512).optional(),
  /** Epoch detik; -1/0 = cookie sesi. */
  expires: z.number().finite().optional(),
  httpOnly: z.boolean().optional(),
  secure: z.boolean().optional(),
  sameSite: z.string().trim().max(16).optional(),
});

/** Impor sesi dari aplikasi: daftar cookie muse.ai milik pemilik akun. */
export const importMuseSessionSchema = z.object({
  cookies: z.array(museSessionCookieSchema).min(1).max(200),
});

/**
 * Login Muse OTP native: mulai dengan email akun Muse pemilik.
 * accountId kosong = buat akun otak baru; terisi = login ulang akun
 * itu (identitas sesi baru wajib cocok dengan identitas tersimpan).
 */
export const museOtpStartSchema = z.object({
  email: z.string().trim().email('email tidak valid').max(254),
  accountId: z.string().trim().min(1).max(128).optional(),
  label: z.string().trim().min(1).max(80).optional(),
}).strict();
export type MuseOtpStart = z.infer<typeof museOtpStartSchema>;

/** Konfirmasi kode OTP dari email pemilik akun (tidak pernah disimpan). */
export const museOtpConfirmSchema = z.object({
  pendingId: z.string().trim().min(1).max(128),
  code: z.string().trim().regex(/^\d{4,8}$/, 'kode harus 4–8 digit angka'),
}).strict();
export type MuseOtpConfirm = z.infer<typeof museOtpConfirmSchema>;

// ---------- Perangkat & Remote ----------

/** Pairing claim from the device agent (no session; the code is the proof). */
export const pairDeviceSchema = z.object({
  code: z.string().trim().min(4).max(32),
  name: z.string().trim().min(1, 'nama perangkat wajib diisi').max(80),
  platform: z.enum(DEVICE_PLATFORMS).default('other'),
});

export const updateDeviceSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  autoApprove: z.boolean().optional(),
});

export const deviceExecSchema = z.object({
  command: z.string().trim().min(1, 'perintah wajib diisi').max(4000),
  cwd: z.string().trim().max(500).optional(),
  timeoutMs: z.number().int().min(1000).max(600_000).optional(),
});
