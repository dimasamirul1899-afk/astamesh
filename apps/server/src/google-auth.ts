// Login "Masuk dengan Google" (OAuth 2.0 Authorization Code + PKCE).
// Env-gated: aktif hanya bila ASTAMESH_GOOGLE_CLIENT_ID,
// ASTAMESH_GOOGLE_CLIENT_SECRET, dan ASTAMESH_PUBLIC_URL terisi.
// Client secret tidak pernah dikirim ke client atau ditulis ke log.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export interface GoogleProfile {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
}

export interface GoogleAuthOptions {
  clientId?: string;
  clientSecret?: string;
  publicUrl?: string;
  /** Test seam: ganti fetch ke Google. */
  fetchFn?: typeof fetch;
  authUrl?: string;
  tokenUrl?: string;
  userinfoUrl?: string;
}

const STATE_TTL_MS = 10 * 60 * 1000;
/** Kode tukar sekali pakai untuk aplikasi native: umur pendek. */
const MOBILE_CODE_TTL_MS = 2 * 60 * 1000;

/** Deep link aplikasi Android (skema kustom appId) untuk hasil login Google. */
export const MOBILE_AUTH_DEEP_LINK = 'id.astastore.astamesh://auth/callback';

export type GoogleFlow = 'web' | 'mobile';

interface PendingState {
  codeVerifier: string;
  expiresAt: number;
  flow: GoogleFlow;
  /** Hash nonce yang dibuat aplikasi native; kode tukar hanya sah dengan nonce ini. */
  nonceHash?: string;
}

interface PendingMobileCode {
  userId: string;
  workspaceId: string;
  nonceHash: string;
  expiresAt: number;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export class GoogleAuthService {
  readonly enabled: boolean;
  readonly publicUrl: string;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly fetchFn: typeof fetch;
  private readonly authUrl: string;
  private readonly tokenUrl: string;
  private readonly userinfoUrl: string;
  private readonly states = new Map<string, PendingState>();
  /** Kode tukar mobile disimpan ter-hash (sha256), sekali pakai. */
  private readonly mobileCodes = new Map<string, PendingMobileCode>();

  constructor(opts: GoogleAuthOptions = {}) {
    this.clientId = (opts.clientId ?? process.env.ASTAMESH_GOOGLE_CLIENT_ID ?? '').trim();
    this.clientSecret = (opts.clientSecret ?? process.env.ASTAMESH_GOOGLE_CLIENT_SECRET ?? '').trim();
    this.publicUrl = (opts.publicUrl ?? process.env.ASTAMESH_PUBLIC_URL ?? '').trim().replace(/\/$/, '');
    this.enabled = this.clientId.length > 0 && this.clientSecret.length > 0 && this.publicUrl.length > 0;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.authUrl = opts.authUrl ?? 'https://accounts.google.com/o/oauth2/v2/auth';
    this.tokenUrl = opts.tokenUrl ?? 'https://oauth2.googleapis.com/token';
    this.userinfoUrl = opts.userinfoUrl ?? 'https://openidconnect.googleapis.com/v1/userinfo';
  }

  get redirectUri(): string {
    return `${this.publicUrl}/api/auth/google/callback`;
  }

  /** Buat state anti-CSRF + pasangan PKCE, kembalikan URL otorisasi Google.
   *  Alur mobile wajib membawa nonce dari aplikasi: kode tukar hasil callback
   *  hanya bisa ditukar aplikasi yang memegang nonce yang sama. */
  async startAuthorization(opts: { flow?: GoogleFlow; nonce?: string } = {}): Promise<string> {
    (await this.pruneStates());
    const flow: GoogleFlow = opts.flow === 'mobile' ? 'mobile' : 'web';
    const nonce = typeof opts.nonce === 'string' ? opts.nonce.trim() : '';
    const state = randomBytes(24).toString('base64url');
    const codeVerifier = randomBytes(32).toString('base64url');
    this.states.set(state, {
      codeVerifier,
      expiresAt: Date.now() + STATE_TTL_MS,
      flow,
      ...(flow === 'mobile' && nonce ? { nonceHash: sha256Hex(nonce) } : {}),
    });
    const codeChallenge = (await createHash('sha256').update(codeVerifier)).digest('base64url');
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    return `${this.authUrl}?${params.toString()}`;
  }

  /** Validasi + konsumsi state (sekali pakai). Null bila tidak sah/kedaluwarsa. */
  async consumeState(state: string | undefined): Promise<PendingState | null> {
    if (!state) return null;
    const pending = this.states.get(state);
    this.states.delete(state);
    if (!pending || pending.expiresAt <= Date.now()) return null;
    return pending;
  }

  /** Terbitkan kode tukar sekali pakai untuk aplikasi native. Kode mentah
   *  hanya muncul di deep link; server menyimpan hash-nya. Null bila state
   *  mobile tidak membawa nonce (tidak bisa diikat ke aplikasi pemulai). */
  issueMobileCode(pending: PendingState, userId: string, workspaceId: string): string | null {
    if (pending.flow !== 'mobile' || !pending.nonceHash) return null;
    this.pruneMobileCodes();
    const code = randomBytes(32).toString('base64url');
    this.mobileCodes.set(sha256Hex(code), {
      userId,
      workspaceId,
      nonceHash: pending.nonceHash,
      expiresAt: Date.now() + MOBILE_CODE_TTL_MS,
    });
    return code;
  }

  /** Tukar kode mobile → identitas sesi. Sekali pakai: kode dihapus pada
   *  percobaan pertama, sah atau tidak. Null bila kode/nonce tidak cocok
   *  atau kedaluwarsa. */
  consumeMobileCode(code: string | undefined, nonce: string | undefined): { userId: string; workspaceId: string } | null {
    if (!code || !nonce) return null;
    const key = sha256Hex(code);
    const pending = this.mobileCodes.get(key);
    this.mobileCodes.delete(key);
    if (!pending || pending.expiresAt <= Date.now()) return null;
    if (!safeEqualHex(pending.nonceHash, sha256Hex(nonce))) return null;
    return { userId: pending.userId, workspaceId: pending.workspaceId };
  }

  private pruneMobileCodes(): void {
    const now = Date.now();
    for (const [key, value] of this.mobileCodes) {
      if (value.expiresAt <= now) this.mobileCodes.delete(key);
    }
  }

  /** Tukar authorization code → profil Google (userinfo). Null bila gagal. */
  async exchangeCode(code: string, codeVerifier: string): Promise<GoogleProfile | null> {
    try {
      const tokenRes = await this.fetchFn(this.tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: this.clientId,
          client_secret: this.clientSecret,
          redirect_uri: this.redirectUri,
          grant_type: 'authorization_code',
          code_verifier: codeVerifier,
        }).toString(),
      });
      if (!tokenRes.ok) return null;
      const tokenBody = (await tokenRes.json().catch(() => ({}))) as Record<string, unknown>;
      const accessToken = typeof tokenBody.access_token === 'string' ? tokenBody.access_token : '';
      if (!accessToken) return null;

      const infoRes = await this.fetchFn(this.userinfoUrl, {
        headers: { authorization: `Bearer ${accessToken}` },
      });
      if (!infoRes.ok) return null;
      const info = (await infoRes.json().catch(() => ({}))) as Record<string, unknown>;
      const sub = typeof info.sub === 'string' ? info.sub : '';
      const email = typeof info.email === 'string' ? info.email.trim().toLowerCase() : '';
      const emailVerified = info.email_verified === true || info.email_verified === 'true';
      const name = typeof info.name === 'string' && info.name.trim() ? info.name.trim() : email.split('@')[0] ?? 'Pengguna';
      if (!sub || !email || !emailVerified) return null;
      return { sub, email, emailVerified, name };
    } catch {
      return null;
    }
  }

  private async pruneStates(): Promise<void> {
    const now = Date.now();
    for (const [key, value] of this.states) {
      if (value.expiresAt <= now) this.states.delete(key);
    }
  }
}

export function createGoogleAuth(opts: GoogleAuthOptions = {}): GoogleAuthService {
  return new GoogleAuthService(opts);
}
