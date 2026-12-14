// Cloudflare Turnstile server-side verification for the auth forms.
// Active only when ASTAMESH_TURNSTILE_SECRET is set; without it verification
// is skipped (dev / desktop sidecar). When active, any failure — missing
// token, rejected token, network error, timeout — fails closed.
export interface TurnstileOptions {
  env?: NodeJS.ProcessEnv;
  /** Test seam: replace the siteverify HTTP call. */
  fetchFn?: typeof fetch;
}

export interface Turnstile {
  /** Public site key for the SPA, or null when Turnstile is off. */
  readonly siteKey: string | null;
  /** True when a secret is configured and tokens are enforced. */
  readonly enabled: boolean;
  verify(token: string | undefined, remoteIp?: string): Promise<boolean>;
}

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIMEOUT_MS = 5000;

export function createTurnstile(opts: TurnstileOptions = {}): Turnstile {
  const env = opts.env ?? process.env;
  const secret = env.ASTAMESH_TURNSTILE_SECRET?.trim() || null;
  const siteKey = env.ASTAMESH_TURNSTILE_SITE_KEY?.trim() || null;
  const fetchFn = opts.fetchFn ?? fetch;

  return {
    siteKey: secret ? siteKey : null,
    enabled: secret !== null,

    async verify(token: string | undefined, remoteIp?: string): Promise<boolean> {
      if (!secret) return true;
      if (!token) return false;
      try {
        const body = new URLSearchParams({ secret, response: token });
        if (remoteIp) body.set('remoteip', remoteIp);
        const res = await fetchFn(SITEVERIFY_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!res.ok) return false;
        const data = (await res.json().catch(() => null)) as { success?: unknown } | null;
        return data?.success === true;
      } catch {
        return false;
      }
    },
  };
}
