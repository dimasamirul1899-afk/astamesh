// Gerbang auth ramping: bundel awal hanya memuat layar masuk + store.
// Shell workspace (chat, sidebar, semua view) dimuat malas setelah
// gerbang ini memutuskan pengguna terhubung.
import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
import { Loader2 } from 'lucide-react';
import { StoreProvider, useStore } from './lib/store';
import { registerNativeGoogleAuth } from './lib/native-google';
import { AuthLinkScreen, ConnectScreen } from './components/ConnectScreen';

const WorkspaceShell = lazy(() =>
  import('./components/WorkspaceShell').then((m) => ({ default: m.WorkspaceShell })),
);

interface AuthLink {
  kind: 'verify' | 'reset';
  token: string;
}

/** Baca token tautan email dari URL sekali, lalu bersihkan query-nya. */
function takeAuthLink(): AuthLink | null {
  const params = new URLSearchParams(window.location.search);
  const verify = params.get('verify');
  const reset = params.get('reset');
  if (!verify && !reset) return null;
  params.delete('verify');
  params.delete('reset');
  const qs = params.toString();
  window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`);
  return verify ? { kind: 'verify', token: verify } : { kind: 'reset', token: reset! };
}

function Shell() {
  const s = useStore();
  const [authLink, setAuthLink] = useState<AuthLink | null>(() => takeAuthLink());
  const [authNotice, setAuthNotice] = useState<string | undefined>(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('auth_error') !== 'google') return undefined;
    params.delete('auth_error');
    const qs = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`);
    return 'Login dengan Google gagal. Silakan coba lagi atau masuk dengan email.';
  });

  // Hasil login Google aplikasi native tiba lewat deep link: tukar kode
  // sekali pakai menjadi sesi, atau tampilkan kegagalan/batal dengan jujur.
  const baseUrlRef = useRef(s.connection.baseUrl);
  baseUrlRef.current = s.connection.baseUrl;
  const setConnectionRef = useRef(s.setConnection);
  setConnectionRef.current = s.setConnection;
  useEffect(() => {
    let dispose: (() => void) | undefined;
    let alive = true;
    void registerNativeGoogleAuth(
      () => baseUrlRef.current,
      (result) => {
        if (result.kind === 'success') {
          setConnectionRef.current({ baseUrl: baseUrlRef.current, token: result.auth.token });
          setAuthNotice(undefined);
        } else if (result.kind === 'cancelled') {
          setAuthNotice('Login dengan Google dibatalkan. Silakan coba lagi bila berkenan.');
        } else {
          setAuthNotice(result.message);
        }
      },
    ).then((fn) => {
      if (alive) dispose = fn;
      else fn();
    }).catch(() => undefined);
    return () => {
      alive = false;
      dispose?.();
    };
  }, []);

  if (authLink) {
    return (
      <AuthLinkScreen
        kind={authLink.kind}
        token={authLink.token}
        onDone={(notice) => {
          setAuthLink(null);
          setAuthNotice(notice);
        }}
      />
    );
  }

  if (!s.loading && s.loadError && !s.connected) {
    return <ConnectScreen notice={authNotice} />;
  }

  return (
    <Suspense
      fallback={
        <div className="flex h-dvh items-center justify-center" role="status" aria-label="Memuat AstaMesh">
          <Loader2 size={26} className="animate-spin text-on-surface-variant" aria-hidden />
        </div>
      }
    >
      <WorkspaceShell />
    </Suspense>
  );
}

export default function App() {
  return (
    <Tooltip.Provider delayDuration={350}>
      <StoreProvider>
        <Shell />
      </StoreProvider>
    </Tooltip.Provider>
  );
}
