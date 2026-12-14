import { useEffect, useRef, useState } from 'react';
import { Bot, ClipboardList, Ellipsis, Hash, MessageSquare, Plus } from 'lucide-react';
import { useStore } from '../lib/store';
import { NumericBadge, cx } from './ui';

interface MobileNavProps {
  drawerOpen: boolean;
  onOpenRooms: () => void;
  onOpenDrawer: () => void;
  onCreateRoom: () => void;
  onCreateAgent: () => void;
  onCreateTask: () => void;
}

/**
 * Bottom navigation mobile (<768px): bilah melayang (floating pill)
 * ikon saja. Slot tengah (+) membuka menu buat-cepat. Memori tidak
 * lagi di sini — dijangkau lewat drawer (slot Lainnya).
 */
export function MobileNav({ drawerOpen, onOpenRooms, onOpenDrawer, onCreateRoom, onCreateAgent, onCreateTask }: MobileNavProps) {
  const s = useStore();
  const [menuOpen, setMenuOpen] = useState(false);
  const [drawerFocus, setDrawerFocus] = useState<'rooms' | 'more' | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const totalUnread = s.rooms.reduce((n, r) => n + r.unread, 0);
  const pendingApprovals = s.approvals.filter((a) => a.status === 'pending').length;

  useEffect(() => {
    if (!menuOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const moreViews = s.view === 'agents' || s.view === 'devices' || s.view === 'settings' || s.view === 'memory';
  const roomsActive = drawerOpen && drawerFocus === 'rooms';
  const moreActive = (drawerOpen && drawerFocus !== 'rooms') || (!drawerOpen && moreViews);
  const chatActive = !drawerOpen && s.view === 'chat';
  const tasksActive = !drawerOpen && s.view === 'tasks';

  const slot = (
    label: string,
    Icon: typeof Hash,
    active: boolean,
    onClick: () => void,
    badge?: React.ReactNode,
  ) => (
    <button
      type="button"
      aria-label={label}
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
      className={cx(
        'relative flex min-h-12 w-full cursor-pointer items-center justify-center rounded-full transition-colors duration-[var(--motion-state)] ease-[var(--ease-state)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
        active ? 'text-primary' : 'text-on-surface-variant hover:text-on-surface',
      )}
    >
      <span
        aria-hidden
        className={cx(
          'absolute inset-y-1 inset-x-2 rounded-full bg-[color-mix(in_srgb,var(--primary-container)_14%,transparent)] transition-all duration-[var(--motion-state)] ease-[var(--ease-state)]',
          active ? 'scale-100 opacity-100' : 'scale-75 opacity-0',
        )}
      />
      <Icon size={22} strokeWidth={active ? 2.2 : 1.8} className="relative" aria-hidden />
      {badge}
    </button>
  );

  const createItem = (label: string, hint: string, Icon: typeof Hash, onClick: () => void) => (
    <button
      type="button"
      role="menuitem"
      onClick={() => { setMenuOpen(false); onClick(); }}
      className="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-xl px-3 text-left transition-colors duration-[var(--motion-state)] hover:bg-surface-container focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--primary-container)_14%,transparent)] text-primary">
        <Icon size={17} aria-hidden />
      </span>
      <span className="min-w-0">
        <span className="block font-label text-label-lg text-on-surface">{label}</span>
        <span className="block font-body text-body-sm text-on-surface-variant">{hint}</span>
      </span>
    </button>
  );

  return (
    <div ref={rootRef} className="fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+10px)] z-40 md:hidden">
      {menuOpen && (
        <div
          role="menu"
          aria-label="Menu buat cepat"
          className="pop-enter absolute bottom-full left-1/2 mb-3 w-[min(280px,88vw)] -translate-x-1/2 glass-card rounded-3xl p-1.5 shadow-overlay"
        >
          {createItem('Ruang baru', 'Ruang diskusi dengan agent', Hash, onCreateRoom)}
          {createItem('Agent baru', 'Tambah agent ke workspace', Bot, onCreateAgent)}
          {createItem('Tugas baru', 'Tugas dengan owner & verifier', ClipboardList, onCreateTask)}
        </div>
      )}
      <nav aria-label="Navigasi utama" className="glass-panel rounded-[28px] px-1.5 py-1.5">
        <ul className="grid grid-cols-5 items-center">
          <li>
            {slot('Ruang', Hash, roomsActive, () => { setDrawerFocus('rooms'); onOpenRooms(); },
              totalUnread > 0 ? (
                <span className="absolute top-0.5 right-[18%]">
                  <NumericBadge value={totalUnread} label={`${totalUnread} pesan belum dibaca`} />
                </span>
              ) : undefined)}
          </li>
          <li>{slot('Chat', MessageSquare, chatActive, () => s.setView('chat'))}</li>
          <li className="flex justify-center">
            <button
              type="button"
              aria-label="Buat baru"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
              className={cx(
                'flex h-12 w-12 cursor-pointer items-center justify-center rounded-full text-primary ring-1 ring-[color-mix(in_srgb,var(--primary-container)_28%,transparent)] transition-all duration-[var(--motion-state)] ease-[var(--ease-state)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                menuOpen
                  ? 'bg-[color-mix(in_srgb,var(--primary-container)_24%,transparent)]'
                  : 'bg-[color-mix(in_srgb,var(--primary-container)_15%,transparent)] hover:bg-[color-mix(in_srgb,var(--primary-container)_22%,transparent)]',
              )}
            >
              <Plus size={24} strokeWidth={2.2} aria-hidden className={cx('transition-transform duration-[var(--motion-state)] ease-[var(--ease-state)]', menuOpen && 'rotate-45')} />
            </button>
          </li>
          <li>{slot('Tugas', ClipboardList, tasksActive, () => s.setView('tasks'))}</li>
          <li>
            {slot('Lainnya', Ellipsis, moreActive, () => { setDrawerFocus('more'); onOpenDrawer(); },
              pendingApprovals > 0 ? (
                <span className="absolute top-0.5 right-[18%]">
                  <NumericBadge value={pendingApprovals} label={`${pendingApprovals} persetujuan menunggu`} />
                </span>
              ) : undefined)}
          </li>
        </ul>
      </nav>
    </div>
  );
}
