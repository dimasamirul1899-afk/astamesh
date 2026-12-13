import { useState } from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
import { WifiOff, X } from 'lucide-react';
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
import { ConnectScreen } from './components/ConnectScreen';
import { MobileNav } from './components/MobileNav';
import { ErrorState } from './components/ui';

function Shell() {
  const s = useStore();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  if (!s.loading && s.loadError && !s.connected) {
    return <ConnectScreen />;
  }

  return (
    <div className="flex h-dvh overflow-hidden bg-canvas text-ink">
      <Sidebar mobileOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />
      <div className="flex min-w-0 flex-1 flex-col pb-14 md:pb-0">
        <Topbar onOpenSidebar={() => setSidebarOpen(true)} />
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
