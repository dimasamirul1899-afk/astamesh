// Shell workspace (setelah login) — dimuat malas dari App agar halaman
// login tidak mengunduh seluruh aplikasi chat. View berat di dalamnya
// juga lazy per rute; dialog & palette baru dimuat saat pertama dibuka.
import { Suspense, lazy, useEffect, useState } from 'react';
import { Loader2, MailWarning, WifiOff, X } from 'lucide-react';
import { useStore } from '../lib/store';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';
import { ChatView } from './ChatView';
import { Button, ErrorState } from './ui';

const RightPanel = lazy(() => import('./RightPanel').then((m) => ({ default: m.RightPanel })));
const TaskBoard = lazy(() => import('./TaskBoard').then((m) => ({ default: m.TaskBoard })));
const MemoryBrowser = lazy(() => import('./MemoryBrowser').then((m) => ({ default: m.MemoryBrowser })));
const AgentsView = lazy(() => import('./AgentsView').then((m) => ({ default: m.AgentsView })));
const AgentDetail = lazy(() => import('./AgentDetail').then((m) => ({ default: m.AgentDetail })));
const DevicesView = lazy(() => import('./DevicesView').then((m) => ({ default: m.DevicesView })));
const SettingsView = lazy(() => import('./SettingsView').then((m) => ({ default: m.SettingsView })));
const GalleryView = lazy(() => import('./GalleryView').then((m) => ({ default: m.GalleryView })));
const ConnectorView = lazy(() => import('./ConnectorView').then((m) => ({ default: m.ConnectorView })));
const FriendsView = lazy(() => import('./FriendsView').then((m) => ({ default: m.FriendsView })));
const MarketplaceView = lazy(() => import('./MarketplaceView').then((m) => ({ default: m.MarketplaceView })));
const TopupView = lazy(() => import('./TopupView').then((m) => ({ default: m.TopupView })));
const CommandPalette = lazy(() => import('./CommandPalette').then((m) => ({ default: m.CommandPalette })));
const CreateRoomDialog = lazy(() => import('./CreateRoomDialog').then((m) => ({ default: m.CreateRoomDialog })));
const HandoffDialog = lazy(() => import('./HandoffDialog').then((m) => ({ default: m.HandoffDialog })));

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

export function WorkspaceShell() {
  const s = useStore();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [createRoomOpen, setCreateRoomOpen] = useState(false);
  // Dialog & palette dimuat malas: chunk baru diunduh saat pertama dibutuhkan.
  const [createRoomMounted, setCreateRoomMounted] = useState(false);
  const [handoffMounted, setHandoffMounted] = useState(false);
  const [paletteMounted, setPaletteMounted] = useState(false);
  const [pendingAgentCreate, setPendingAgentCreate] = useState(false);
  const [pendingTaskCreate, setPendingTaskCreate] = useState(false);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem('astamesh.sidebarCollapsed') === '1');
  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed((v) => {
      localStorage.setItem('astamesh.sidebarCollapsed', v ? '0' : '1');
      return !v;
    });
  };

  useEffect(() => {
    if (createRoomOpen) setCreateRoomMounted(true);
  }, [createRoomOpen]);

  useEffect(() => {
    if (s.handoffDialog) setHandoffMounted(true);
  }, [s.handoffDialog]);

  // Palette: pasang pendengar sekali; pemicu pertama memasang komponen
  // lalu membuka palette lewat event yang sama seperti pemicu UI.
  useEffect(() => {
    if (paletteMounted) return;
    const wake = () => setPaletteMounted(true);
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') wake();
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('astamesh:palette', wake);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('astamesh:palette', wake);
    };
  }, [paletteMounted]);

  useEffect(() => {
    if (!paletteMounted) return;
    const t = setTimeout(() => document.dispatchEvent(new Event('astamesh:palette')), 0);
    return () => clearTimeout(t);
  }, [paletteMounted]);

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
          {s.view === 'chat' && s.rooms.find((r) => r.id === s.activeRoomId)?.kind !== 'dm' && (
            <Suspense
              fallback={<aside className="hidden shrink-0 min-[1440px]:block min-[1440px]:w-[340px] min-[1920px]:w-[380px]" aria-hidden />}
            >
              <RightPanel />
            </Suspense>
          )}
        </div>
      </div>
      {createRoomMounted && (
        <Suspense fallback={null}>
          <CreateRoomDialog open={createRoomOpen} onOpenChange={setCreateRoomOpen} />
        </Suspense>
      )}
      {handoffMounted && (
        <Suspense fallback={null}>
          <HandoffDialog />
        </Suspense>
      )}
      {paletteMounted && (
        <Suspense fallback={null}>
          <CommandPalette />
        </Suspense>
      )}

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
