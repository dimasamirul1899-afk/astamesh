// Login "Masuk dengan Google" (OAuth 2.0 Authorization Code + PKCE).
// Env-gated: aktif hanya bila ASTAMESH_GOOGLE_CLIENT_ID,
// ASTAMESH_GOOGLE_CLIENT_SECRET, dan ASTAMESH_PUBLIC_URL terisi.
// Client secret tidak pernah dikirim ke client atau ditulis ke log.
import { createHash, randomBytes } from 'node:crypto';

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

interface PendingState {
  codeVerifier: string;
  expiresAt: number;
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

  /** Buat state anti-CSRF + pasangan PKCE, kembalikan URL otorisasi Google. */
  async startAuthorization(): Promise<string> {
    (await this.pruneStates());
    const state = randomBytes(24).toString('base64url');
    const codeVerifier = randomBytes(32).toString('base64url');
    this.states.set(state, { codeVerifier, expiresAt: Date.now() + STATE_TTL_MS });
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
