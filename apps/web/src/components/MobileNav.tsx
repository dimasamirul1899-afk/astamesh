import { Hash, MessagesSquare, ListChecks, Brain, Ellipsis } from 'lucide-react';
import { useStore, type View } from '../lib/store';
import { cx } from './ui';

const TABS: { id: View | 'rooms'; label: string; icon: typeof Hash }[] = [
  { id: 'rooms', label: 'Rooms', icon: Hash },
  { id: 'chat', label: 'Chat', icon: MessagesSquare },
  { id: 'tasks', label: 'Tugas', icon: ListChecks },
  { id: 'memory', label: 'Memori', icon: Brain },
  { id: 'settings', label: 'Lainnya', icon: Ellipsis },
];

export function MobileNav({ onOpenRooms }: { onOpenRooms: () => void }) {
  const s = useStore();
  const totalUnread = s.rooms.reduce((n, r) => n + r.unread, 0);

  return (
    <nav
      aria-label="Navigasi utama"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-raised pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <ul className="grid grid-cols-5">
        {TABS.map((t) => {
          const active = t.id !== 'rooms' && s.view === t.id;
          return (
            <li key={t.id}>
              <button
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => (t.id === 'rooms' ? onOpenRooms() : s.setView(t.id as View))}
                className={cx(
                  'relative flex min-h-12 w-full cursor-pointer flex-col items-center justify-center gap-0.5 py-1.5 text-[11px]',
                  active ? 'font-semibold text-accent' : 'text-ink-2',
                )}
              >
                <t.icon size={20} aria-hidden />
                {t.label}
                {t.id === 'rooms' && totalUnread > 0 && (
                  <span className="tnum absolute top-1 right-[22%] text-[11px] font-bold text-accent" aria-label={`${totalUnread} pesan belum dibaca`}>
                    {totalUnread}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
