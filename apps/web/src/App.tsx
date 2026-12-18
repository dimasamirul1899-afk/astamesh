import { Suspense, lazy, useState } from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
import { Loader2, MailWarning, WifiOff, X } from 'lucide-react';
import { StoreProvider, useStore } from './lib/store';
import { Sidebar } from './components/Sidebar';
import { Topbar } from './components/Topbar';
import { ChatView } from './components/ChatView';
import { RightPanel } from './components/RightPanel';
// View berat dimuat malas (code-splitting): bundel awal hanya shell + chat.
const TaskBoard = lazy(() => import('./components/TaskBoard').then((m) => ({ default: m.TaskBoard })));
const MemoryBrowser = lazy(() => import('./components/MemoryBrowser').then((m) => ({ default: m.MemoryBrowser })));
const AgentsView = lazy(() => import('./components/AgentsView').then((m) => ({ default: m.AgentsView })));
const AgentDetail = lazy(() => import('./components/AgentDetail').then((m) => ({ default: m.AgentDetail })));
const DevicesView = lazy(() => import('./components/DevicesView').then((m) => ({ default: m.DevicesView })));
const SettingsView = lazy(() => import('./components/SettingsView').then((m) => ({ default: m.SettingsView })));
const GalleryView = lazy(() => import('./components/GalleryView').then((m) => ({ default: m.GalleryView })));
const ConnectorView = lazy(() => import('./components/ConnectorView').then((m) => ({ default: m.ConnectorView })));
const FriendsView = lazy(() => import('./components/FriendsView').then((m) => ({ default: m.FriendsView })));
const MarketplaceView = lazy(() => import('./components/MarketplaceView').then((m) => ({ default: m.MarketplaceView })));
const TopupView = lazy(() => import('./components/TopupView').then((m) => ({ default: m.TopupView })));
const CommandPalette = lazy(() => import('./components/CommandPalette').then((m) => ({ default: m.CommandPalette })));
import { AuthLinkScreen, ConnectScreen } from './components/ConnectScreen';
import { CreateRoomDialog } from './components/CreateRoomDialog';
import { HandoffDialog } from './components/HandoffDialog';
import { Button, ErrorState } from './components/ui';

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

function VerifyBanner() {
  const s = useStore();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  if (!s.me || s.me.user.emailVerified) return null;

  const resend = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const result = await s.resendVerification();
      setStatus(result.alreadyVerified ? 'Email sudah terverifikasi.' : 'Email verifikasi terkirim. Periksa kotak masukmu.');
    } catch (err) {
      const e = err as { message?: string };
      setStatus(e.message ?? 'Gagal mengirim ulang email verifikasi.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-warning bg-warning-container px-4 py-2 font-body text-body-sm text-on-warning-container" role="alert">
      <span className="inline-flex items-center gap-2">
        <MailWarning size={14} className="shrink-0" aria-hidden />
        Email belum terverifikasi — periksa kotak masukmu.
      </span>
      <span className="inline-flex items-center gap-2">
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void resend()}>
          {busy ? 'Mengirim…' : 'Kirim ulang'}
        </Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => void s.refreshMe()}>
          Periksa lagi
        </Button>
      </span>
      {status && <span role="status">{status}</span>}
    </div>
  );
}

function Shell() {
  const s = useStore();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [createRoomOpen, setCreateRoomOpen] = useState(false);
  const [pendingAgentCreate, setPendingAgentCreate] = useState(false);
  const [pendingTaskCreate, setPendingTaskCreate] = useState(false);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem('astamesh.sidebarCollapsed') === '1');
  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed((v) => {
      localStorage.setItem('astamesh.sidebarCollapsed', v ? '0' : '1');
      return !v;
    });
  };
  const [authLink, setAuthLink] = useState<AuthLink | null>(() => takeAuthLink());
  const [authNotice, setAuthNotice] = useState<string | undefined>(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('auth_error') !== 'google') return undefined;
    params.delete('auth_error');
    const qs = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`);
    return 'Login dengan Google gagal. Silakan coba lagi atau masuk dengan email.';
  });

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
    <div className="flex h-dvh overflow-hidden text-on-background">
      <Sidebar mobileOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} collapsed={sidebarCollapsed} onToggleCollapsed={toggleSidebarCollapsed} onCreateRoom={() => setCreateRoomOpen(true)} />
      <div className="flex min-w-0 flex-1 flex-col pb-[env(safe-area-inset-bottom)] md:pb-0">
        <Topbar onOpenSidebar={() => setSidebarOpen(true)} sidebarCollapsed={sidebarCollapsed} onToggleSidebar={toggleSidebarCollapsed} />
        <VerifyBanner />
        {!s.online && (
          <div className="flex items-center gap-2 border-b border-outline-variant bg-surface-container px-4 py-2 font-body text-body-sm text-on-surface-variant" role="alert">
            <WifiOff size={14} className="shrink-0 text-error" aria-hidden />
            Anda offline — pesan yang dikirim masuk antrean dan terkirim otomatis saat tersambung.
            {s.queuedCount > 0 && <span className="tnum">({s.queuedCount} antre)</span>}
          </div>
        )}
        <div className="flex min-h-0 flex-1">
          {s.loadError && s.connected ? (
            <div className="flex-1"><ErrorState message={s.loadError.message} errorId={s.loadError.errorId} onRetry={s.retryLoad} /></div>
          ) : s.view === 'chat' ? (
            <ChatView />
          ) : (
            <Suspense
              fallback={
                <div className="flex flex-1 items-center justify-center" role="status" aria-label="Memuat tampilan">
                  <Loader2 size={22} className="animate-spin text-on-surface-variant" aria-hidden />
                </div>
              }
            >
              {s.view === 'tasks' ? (
                <TaskBoard openCreate={pendingTaskCreate} onCreateHandled={() => setPendingTaskCreate(false)} />
              ) : s.view === 'memory' ? (
                <MemoryBrowser />
              ) : s.view === 'agent' ? (
                <AgentDetail />
              ) : s.view === 'agents' ? (
                <AgentsView openCreate={pendingAgentCreate} onCreateHandled={() => setPendingAgentCreate(false)} />
              ) : s.view === 'devices' ? (
                <DevicesView />
              ) : s.view === 'gallery' ? (
                <GalleryView />
              ) : s.view === 'connectors' ? (
                <ConnectorView />
              ) : s.view === 'friends' ? (
                <FriendsView />
              ) : s.view === 'marketplace' ? (
                <MarketplaceView />
              ) : s.view === 'topup' ? (
                <TopupView />
              ) : (
                <SettingsView />
              )}
            </Suspense>
          )}
          {s.view === 'chat' && s.rooms.find((r) => r.id === s.activeRoomId)?.kind !== 'dm' && <RightPanel />}
        </div>
      </div>
      <CreateRoomDialog open={createRoomOpen} onOpenChange={setCreateRoomOpen} />
      <HandoffDialog />
      <Suspense fallback={null}>
        <CommandPalette />
      </Suspense>

      <div className="pointer-events-none fixed right-4 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-[80] flex w-[min(360px,90vw)] flex-col gap-2 md:bottom-4" aria-live="polite">
        {s.toasts.map((t) => (
          <div
            key={t.id}
            className={
              t.tone === 'error'
                ? 'pop-enter pointer-events-auto flex items-start gap-2 rounded-md border border-error bg-error-container px-3.5 py-2.5 font-body text-body-sm text-on-error-container shadow-overlay'
                : 'pop-enter pointer-events-auto flex items-start gap-2 rounded-md bg-inverse-surface px-3.5 py-2.5 font-body text-body-sm text-inverse-on-surface shadow-overlay'
            }
            role={t.tone === 'error' ? 'alert' : 'status'}
          >
            <span className="flex-1">
              {t.text}
              {t.errorId && <span className="block font-mono text-mono-sm opacity-80">Error ID: {t.errorId}</span>}
            </span>
            <button type="button" aria-label="Tutup pemberitahuan" className="cursor-pointer opacity-70 hover:opacity-100" onClick={() => s.dismissToast(t.id)}>
              <X size={15} aria-hidden />
            </button>
          </div>
        ))}
      </div>
    </div>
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
