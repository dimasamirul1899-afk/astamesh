import { useState } from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
import { MailWarning, WifiOff, X } from 'lucide-react';
import { StoreProvider, useStore } from './lib/store';
import { Sidebar } from './components/Sidebar';
import { Topbar } from './components/Topbar';
import { ChatView } from './components/ChatView';
import { RightPanel } from './components/RightPanel';
import { TaskBoard } from './components/TaskBoard';
import { MemoryBrowser } from './components/MemoryBrowser';
import { AgentsView } from './components/AgentsView';
import { DevicesView } from './components/DevicesView';
import { SettingsView } from './components/SettingsView';
import { CommandPalette } from './components/CommandPalette';
import { AuthLinkScreen, ConnectScreen } from './components/ConnectScreen';
import { MobileNav } from './components/MobileNav';
import { CreateRoomDialog } from './components/CreateRoomDialog';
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

  const openRoomsDrawer = () => {
    setSidebarOpen(true);
    setTimeout(() => document.getElementById('ruang-aktif')?.scrollIntoView({ block: 'start' }), 80);
  };
  const openDrawer = () => {
    setSidebarOpen(true);
    setTimeout(() => document.getElementById('drawer-scroll')?.scrollTo({ top: 0 }), 80);
  };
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
      <div className="flex min-w-0 flex-1 flex-col pb-[calc(4.75rem+env(safe-area-inset-bottom))] md:pb-0">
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
          ) : s.view === 'tasks' ? (
            <TaskBoard openCreate={pendingTaskCreate} onCreateHandled={() => setPendingTaskCreate(false)} />
          ) : s.view === 'memory' ? (
            <MemoryBrowser />
          ) : s.view === 'agents' ? (
            <AgentsView openCreate={pendingAgentCreate} onCreateHandled={() => setPendingAgentCreate(false)} />
          ) : s.view === 'devices' ? (
            <DevicesView />
          ) : (
            <SettingsView />
          )}
          {s.view === 'chat' && <RightPanel />}
        </div>
      </div>
      <MobileNav
        drawerOpen={sidebarOpen}
        onOpenRooms={openRoomsDrawer}
        onOpenDrawer={openDrawer}
        onCreateRoom={() => setCreateRoomOpen(true)}
        onCreateAgent={() => { s.setView('agents'); setPendingAgentCreate(true); }}
        onCreateTask={() => { s.setView('tasks'); setPendingTaskCreate(true); }}
      />
      <CreateRoomDialog open={createRoomOpen} onOpenChange={setCreateRoomOpen} />
      <CommandPalette />

      <div className="pointer-events-none fixed right-4 bottom-[calc(5.25rem+env(safe-area-inset-bottom))] z-[80] flex w-[min(360px,90vw)] flex-col gap-2 md:bottom-4" aria-live="polite">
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
