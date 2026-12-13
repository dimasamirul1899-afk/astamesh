import { Menu, PanelRight, Users, Wifi, WifiOff, Square } from 'lucide-react';
import { useStore } from '../lib/store';
import { Avatar, Button, IconButton } from './ui';

const MODE_LABEL: Record<string, string> = {
  open: 'Terbuka', sequential: 'Bergiliran', moderator: 'Moderator', workflow: 'Workflow',
};

export function Topbar({ onOpenSidebar }: { onOpenSidebar: () => void }) {
  const s = useStore();
  const room = s.rooms.find((r) => r.id === s.activeRoomId);
  const members = (room?.memberIds ?? []).map((id) => s.agentById(id)).filter(Boolean);
  const working = s.agents.filter((a) => a.aiState === 'streaming' || a.aiState === 'tool-calling' || a.aiState === 'thinking');

  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line bg-raised px-3 sm:px-4">
      <span className="lg:hidden">
        <IconButton label="Buka navigasi" onClick={onOpenSidebar}><Menu size={18} /></IconButton>
      </span>
      <div className="min-w-0">
        <h1 className="truncate text-[15px] font-semibold tracking-[-0.01em]">
          {s.view === 'chat' ? (room?.name ?? 'Room') :
            s.view === 'tasks' ? 'Papan tugas' :
            s.view === 'memory' ? 'Memori bersama' :
            s.view === 'agents' ? 'Agents' : 'Pengaturan'}
        </h1>
        {s.view === 'chat' && room && (
          <p className="truncate text-xs text-ink-3">
            Mode giliran: {MODE_LABEL[room.mode]} · {members.length} peserta
            {room.stretchCount > 0 && <> · {room.stretchCount} run otonom sejak Anda bicara</>}
          </p>
        )}
      </div>

      <div className="ml-auto flex items-center gap-1.5">
        {s.view === 'chat' && (
          <div className="mr-1 hidden items-center sm:flex" aria-label={`${members.length} peserta room`}>
            {members.slice(0, 5).map((a, i) => (
              <span key={a!.id} style={{ marginLeft: i === 0 ? 0 : -8, zIndex: 5 - i }} className="relative">
                <Avatar agent={a} size={26} />
              </span>
            ))}
          </div>
        )}
        {working.length > 0 && s.view === 'chat' && (
          <Button variant="secondary" size="sm" onClick={() => void s.client.stopRun(room?.id ?? '').catch((err: { message?: string; errorId?: string }) => s.toast(err.message ?? 'Gagal menghentikan run.', 'error', err.errorId))}>
            <Square size={13} aria-hidden /> Hentikan
          </Button>
        )}
        <span
          className="inline-flex items-center gap-1.5 rounded-[var(--radius-input)] px-2 py-1 text-xs font-medium"
          style={{ color: s.online && s.connected ? 'var(--success)' : 'var(--danger)' }}
          role="status"
        >
          {s.online && s.connected ? <Wifi size={14} aria-hidden /> : <WifiOff size={14} aria-hidden />}
          <span className="hidden sm:inline">{s.online && s.connected ? 'Engine terhubung' : 'Engine terputus'}</span>
        </span>
        <IconButton label="Peserta room" onClick={() => { s.setRightTab('agent'); s.setRightOpen(true); }}>
          <Users size={17} />
        </IconButton>
        <IconButton
          label={s.rightOpen ? 'Sembunyikan panel kanan' : 'Tampilkan panel kanan'}
          onClick={() => s.setRightOpen(!s.rightOpen)}
        >
          <PanelRight size={17} />
        </IconButton>
      </div>
    </header>
  );
}
