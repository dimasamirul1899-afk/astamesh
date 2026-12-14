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
import { SettingsView } from './components/SettingsView';
import { CommandPalette } from './components/CommandPalette';
import { AuthLinkScreen, ConnectScreen } from './components/ConnectScreen';
import { MobileNav } from './components/MobileNav';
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
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-sunken px-4 py-2 text-[13px] text-ink-2" role="alert">
      <span className="inline-flex items-center gap-2">
        <MailWarning size={14} className="shrink-0 text-danger" aria-hidden />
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
  const [authLink, setAuthLink] = useState<AuthLink | null>(() => takeAuthLink());
  const [authNotice, setAuthNotice] = useState<string | undefined>(undefined);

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
    <div className="flex h-dvh overflow-hidden bg-canvas text-ink">
      <Sidebar mobileOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />
      <div className="flex min-w-0 flex-1 flex-col pb-14 md:pb-0">
        <Topbar onOpenSidebar={() => setSidebarOpen(true)} />
        <VerifyBanner />
        {!s.online && (
          <div className="flex items-center gap-2 bg-sunken px-4 py-2 text-[13px] text-ink-2" role="alert">
            <WifiOff size={14} className="shrink-0 text-danger" aria-hidden />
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
            <TaskBoard />
          ) : s.view === 'memory' ? (
            <MemoryBrowser />
          ) : s.view === 'agents' ? (
            <AgentsView />
          ) : (
            <SettingsView />
          )}
          {s.view === 'chat' && <RightPanel />}
        </div>
      </div>
      <MobileNav onOpenRooms={() => setSidebarOpen(true)} />
      <CommandPalette />

      <div className="pointer-events-none fixed right-4 bottom-20 z-[80] flex w-[min(360px,90vw)] flex-col gap-2 md:bottom-4" aria-live="polite">
        {s.toasts.map((t) => (
          <div
            key={t.id}
            className="pop-enter pointer-events-auto flex items-start gap-2 rounded-[var(--radius-popover)] bg-overlay px-3.5 py-2.5 text-sm shadow-overlay"
            role={t.tone === 'error' ? 'alert' : 'status'}
          >
            <span className="flex-1">
              {t.text}
              {t.errorId && <span className="mono block text-xs text-ink-3">Error ID: {t.errorId}</span>}
            </span>
            <button type="button" aria-label="Tutup pemberitahuan" className="cursor-pointer text-ink-3 hover:text-ink" onClick={() => s.dismissToast(t.id)}>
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
