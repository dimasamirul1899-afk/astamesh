import { ArrowLeftRight, Menu, PanelLeft, PanelRight, Square, Users, Wifi, WifiOff } from 'lucide-react';
import { useStore } from '../lib/store';
import { Avatar, Button, IconButton } from './ui';
import { RoomMenu } from './DeleteRoomDialog';

const MODE_LABEL: Record<string, string> = {
  open: 'Terbuka', sequential: 'Bergiliran', moderator: 'Moderator', workflow: 'Workflow',
};

export function Topbar({ onOpenSidebar, sidebarCollapsed, onToggleSidebar }: { onOpenSidebar: () => void; sidebarCollapsed: boolean; onToggleSidebar: () => void }) {
  const s = useStore();
  const room = s.rooms.find((r) => r.id === s.activeRoomId);
  const members = (room?.memberIds ?? []).map((id) => s.agentById(id)).filter(Boolean);
  const working = s.agents.filter((a) => a.aiState === 'streaming' || a.aiState === 'tool-calling' || a.aiState === 'thinking');

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-4 glass-panel px-3 sm:px-5">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="lg:hidden">
          <IconButton label="Buka navigasi" onClick={onOpenSidebar}><Menu size={18} /></IconButton>
        </span>
        <span className="hidden lg:inline-flex">
          <IconButton label={sidebarCollapsed ? 'Perluas sidebar' : 'Ciutkan sidebar'} onClick={onToggleSidebar}><PanelLeft size={17} /></IconButton>
        </span>
        {s.view === 'chat' ? (
          <>
            <div className="flex min-w-0 shrink-0 items-center gap-1.5">
              {room?.kind === 'dm' ? (
                <Users size={16} className="shrink-0 text-primary" aria-hidden />
              ) : (
                <span className="font-mono text-mono-md text-primary" aria-hidden>#</span>
              )}
              <h1 className="max-w-[38vw] truncate font-title text-title-md text-on-surface sm:max-w-[320px]">{room?.name ?? 'Room'}</h1>
              {room && <RoomMenu room={room} />}
            </div>
            {room?.kind === 'dm' ? (
              <>
                <span className="hidden text-outline-variant sm:inline" aria-hidden>|</span>
                <p className="hidden min-w-0 flex-1 truncate font-body text-body-sm text-on-surface-variant sm:block">
                  Chat pribadi antar pengguna — agent tidak ikut di ruang ini
                </p>
              </>
            ) : room?.topic ? (
              <>
                <span className="hidden text-outline-variant sm:inline" aria-hidden>|</span>
                <p className="hidden min-w-0 flex-1 truncate font-body text-body-sm text-on-surface-variant sm:block">
                  {room.topic}
                  {room.stretchCount > 0 && <> · {room.stretchCount} run otonom sejak Anda bicara</>}
                </p>
              </>
            ) : null}
          </>
        ) : (
          <h1 className="truncate font-title text-title-md text-on-surface">
            {s.view === 'tasks' ? 'Papan tugas' : s.view === 'memory' ? 'Memori bersama' : s.view === 'agents' ? 'Agents' : s.view === 'agent' ? (s.agentById(s.selectedAgentId ?? '')?.displayName ?? 'Agent') : s.view === 'devices' ? 'Perangkat & Remote' : s.view === 'gallery' ? 'Project / Galeri' : s.view === 'connectors' ? 'Connector' : s.view === 'friends' ? 'Teman' : s.view === 'marketplace' ? 'Marketplace Skill' : s.view === 'topup' ? 'Topup ASTAC' : 'Pengaturan'}
          </h1>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-3">
        {s.view === 'chat' && room?.kind !== 'dm' && members.length > 0 && (
          <div className="hidden items-center -space-x-1.5 md:flex" aria-label={`${members.length} peserta room`}>
            {members.slice(0, 5).map((a) => (
              <span key={a!.id} className="rounded-full ring-2 ring-surface">
                <Avatar agent={a} size={24} />
              </span>
            ))}
          </div>
        )}
        {s.view === 'chat' && room && room.kind !== 'dm' && (
          <span
            className="glass-soft hidden items-center gap-1.5 rounded-md px-2.5 py-1.5 text-on-surface sm:inline-flex"
            aria-label={`Mode giliran: ${MODE_LABEL[room.mode]}`}
          >
            <ArrowLeftRight size={14} className="text-primary" aria-hidden />
            <span className="font-label text-label-sm">Mode: {MODE_LABEL[room.mode]}</span>
          </span>
        )}
        {working.length > 0 && s.view === 'chat' && (
          <Button
            variant="danger"
            size="sm"
            onClick={() => void s.client.stopRun(room?.id ?? '').catch((err: { message?: string; errorId?: string }) => s.toast(err.message ?? 'Gagal menghentikan run.', 'error', err.errorId))}
          >
            <Square size={13} fill="currentColor" aria-hidden /> <span className="max-sm:hidden">Hentikan Run</span>
          </Button>
        )}
        <span
          className="hidden items-center gap-1.5 font-label text-label-sm lg:inline-flex"
          style={{ color: s.online && s.connected ? 'var(--success)' : 'var(--error)' }}
          role="status"
        >
          {s.online && s.connected ? <Wifi size={14} aria-hidden /> : <WifiOff size={14} aria-hidden />}
          {s.online && s.connected ? 'Engine terhubung' : 'Engine terputus'}
        </span>
        {s.view === 'chat' && room?.kind !== 'dm' && (
          <>
            <IconButton label="Peserta room" onClick={() => { s.setRightTab('agent'); s.setRightOpen(true); }}>
              <Users size={17} />
            </IconButton>
            <button
              type="button"
              aria-label={s.rightOpen ? 'Sembunyikan panel kanan' : 'Tampilkan panel kanan'}
              aria-expanded={s.rightOpen}
              onClick={() => s.setRightOpen(!s.rightOpen)}
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-sm border border-outline-variant text-on-surface-variant transition-colors duration-[var(--motion-state)] hover:bg-surface-container focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary max-md:h-11 max-md:w-11"
            >
              <PanelRight size={16} aria-hidden />
            </button>
          </>
        )}
      </div>
    </header>
  );
}
