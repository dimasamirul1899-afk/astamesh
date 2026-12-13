import { Hash, Plus, Settings, Bot, Search, X, ListChecks, Brain } from 'lucide-react';
import { useStore } from '../lib/store';
import { Avatar, Button, CategoryLabel, IconButton, SkeletonRows, cx } from './ui';
import { fmtNumber } from '../lib/format';

export function Sidebar({ mobileOpen, onClose }: { mobileOpen: boolean; onClose: () => void }) {
  const s = useStore();
  const humanAgents = s.agents.filter((a) => a.kind !== 'human');

  return (
    <>
      {mobileOpen && <div className="fixed inset-0 z-30 bg-black/40 lg:hidden" onClick={onClose} aria-hidden />}
      <nav
        aria-label="Navigasi workspace"
        className={cx(
          'fixed inset-y-0 left-0 z-40 flex w-[264px] shrink-0 flex-col bg-sidebar transition-transform duration-[var(--motion-medium)]',
          'lg:static lg:translate-x-0',
          mobileOpen ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className="flex h-14 items-center gap-2 px-4">
          <span className="flex h-7 w-7 items-center justify-center rounded-[8px] bg-accent font-bold text-on-accent" aria-hidden>A</span>
          <span className="text-[15px] font-semibold tracking-[-0.01em]">AstaMesh</span>
          <span className="ml-auto lg:hidden">
            <IconButton label="Tutup navigasi" onClick={onClose}><X size={18} /></IconButton>
          </span>
        </div>

        <div className="px-3 pb-1">
          <button
            type="button"
            onClick={() => document.dispatchEvent(new CustomEvent('astamesh:palette'))}
            className="flex h-9 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-input)] bg-sunken px-3 text-sm text-ink-3 shadow-[inset_0_0_0_1px_var(--border-hairline)] hover:text-ink-2"
          >
            <Search size={15} aria-hidden />
            Cari room, agent, aksi
            <kbd className="mono ml-auto rounded bg-raised px-1.5 py-0.5 text-[11px] text-ink-2 shadow-card">Ctrl K</kbd>
          </button>
        </div>

        <div className="scroll-area flex-1 overflow-y-auto pb-3">
          <div className="flex items-center justify-between pr-2">
            <CategoryLabel>Rooms</CategoryLabel>
            <IconButton label="Buat room" onClick={() => s.toast('Pembuatan room tersedia setelah engine terhubung penuh.', 'info')}>
              <Plus size={16} />
            </IconButton>
          </div>
          {s.loading ? <SkeletonRows rows={4} /> : (
            <ul className="space-y-0.5 px-2">
              {s.rooms.map((room) => {
                const active = room.id === s.activeRoomId && s.view === 'chat';
                return (
                  <li key={room.id}>
                    <button
                      type="button"
                      aria-current={active ? 'page' : undefined}
                      onClick={() => { s.setActiveRoomId(room.id); onClose(); }}
                      className={cx(
                        'flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-button)] px-2 py-1.5 text-left transition-colors duration-[var(--motion-fast)]',
                        active ? 'bg-accent-tint text-accent' : 'text-ink hover:bg-hover',
                      )}
                    >
                      <Hash size={15} className="shrink-0 text-ink-3" aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{room.name}</span>
                        <span className="block truncate text-xs text-ink-3">{room.topic}</span>
                      </span>
                      {room.unread > 0 && (
                        <span className="tnum shrink-0 text-xs font-semibold text-accent" aria-label={`${room.unread} pesan belum dibaca`}>
                          {room.unread}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <CategoryLabel>Agents</CategoryLabel>
          {s.loading ? <SkeletonRows rows={4} /> : (
            <ul className="space-y-0.5 px-2">
              {humanAgents.map((a) => (
                <li key={a.id}>
                  <button
                    type="button"
                    onClick={() => { s.setView('agents'); onClose(); }}
                    className="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-[var(--radius-button)] px-2 py-1.5 text-left transition-colors duration-[var(--motion-fast)] hover:bg-hover"
                  >
                    <Avatar agent={a} size={28} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-ink">{a.displayName}</span>
                        <span
                          className={cx('inline-block h-2 w-2 shrink-0 rounded-full', (a.aiState === 'tool-calling' || a.aiState === 'streaming') && 'pulse-dot')}
                          style={{ background: a.status === 'online' ? 'var(--success)' : a.status === 'busy' ? 'var(--info)' : a.status === 'limited' ? 'var(--warning)' : 'var(--text-tertiary)' }}
                          aria-hidden
                        />
                      </span>
                      <span className="block truncate text-xs text-ink-3">
                        {a.status === 'online' ? 'Online' : a.status === 'busy' ? 'Bekerja' : a.status === 'limited' ? 'Kuota menipis' : 'Offline'}
                        {a.quotaRemaining != null && <span className="tnum"> · kuota {a.quotaRemaining}%</span>}
                        {a.currentTask && <> · {a.currentTask}</>}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          <CategoryLabel>Workspace</CategoryLabel>
          <ul className="space-y-0.5 px-2">
            {([
              ['tasks', 'Tugas', ListChecks],
              ['memory', 'Memori bersama', Brain],
              ['agents', 'Semua agent', Bot],
            ] as const).map(([v, label, Icon]) => (
              <li key={v}>
                <button
                  type="button"
                  aria-current={s.view === v ? 'page' : undefined}
                  onClick={() => { s.setView(v); onClose(); }}
                  className={cx(
                    'flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-button)] px-2 text-sm transition-colors duration-[var(--motion-fast)]',
                    s.view === v ? 'bg-accent-tint font-medium text-accent' : 'text-ink hover:bg-hover',
                  )}
                >
                  <Icon size={15} className="text-ink-3" aria-hidden />
                  {label}
                </button>
              </li>
            ))}
          </ul>
        </div>

        <div className="border-t border-line p-3">
          <div className="flex items-center gap-2.5">
            <Avatar agent={s.agentById('human-bung')} size={30} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">Bung Asta</p>
              <p className="tnum truncate text-xs text-ink-3">
                {s.usage ? `${fmtNumber(s.usage.tokensToday)} token hari ini` : 'Memuat penggunaan…'}
              </p>
            </div>
            <IconButton label="Pengaturan" onClick={() => { s.setView('settings'); onClose(); }}>
              <Settings size={17} />
            </IconButton>
          </div>
          <Button variant="ghost" size="sm" className="mt-2 w-full justify-start" onClick={() => s.setView('agents')}>
            <Plus size={15} aria-hidden /> Tambah agent
          </Button>
        </div>
      </nav>
    </>
  );
}
