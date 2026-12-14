import { useEffect, useRef } from 'react';

interface TurnstileApi {
  render: (
    el: HTMLElement,
    opts: {
      sitekey: string;
      theme?: 'auto' | 'light' | 'dark';
      callback: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
    },
  ) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let scriptPromise: Promise<void> | null = null;

function loadTurnstileScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = SCRIPT_SRC;
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('gagal memuat Turnstile'));
      document.head.appendChild(script);
    });
  }
  return scriptPromise;
}

export interface TurnstileHandle {
  reset: () => void;
}

/**
 * Cloudflare Turnstile widget (explicit render). Emits the response token via
 * onToken; emits null when the token expires or the widget errors. Callers
 * reset it after a failed submit through the ref-like `handleRef` prop.
 */
export function TurnstileWidget({
  siteKey,
  onToken,
  handleRef,
}: {
  siteKey: string;
  onToken: (token: string | null) => void;
  handleRef?: { current: TurnstileHandle | null };
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;

  useEffect(() => {
    let widgetId: string | null = null;
    let cancelled = false;
    loadTurnstileScript()
      .then(() => {
        if (cancelled || !containerRef.current || !window.turnstile) return;
        const dark = document.documentElement.dataset.theme === 'dark';
        widgetId = window.turnstile.render(containerRef.current, {
          sitekey: siteKey,
          theme: dark ? 'dark' : 'light',
          callback: (token) => onTokenRef.current(token),
          'expired-callback': () => onTokenRef.current(null),
          'error-callback': () => onTokenRef.current(null),
        });
        if (handleRef) {
          handleRef.current = {
            reset: () => {
              onTokenRef.current(null);
              if (widgetId) window.turnstile?.reset(widgetId);
            },
          };
        }
      })
      .catch(() => onTokenRef.current(null));
    return () => {
      cancelled = true;
      if (handleRef) handleRef.current = null;
      if (widgetId) window.turnstile?.remove(widgetId);
    };
  }, [siteKey, handleRef]);

  return <div ref={containerRef} className="min-h-[65px]" aria-label="Verifikasi keamanan" />;
}
