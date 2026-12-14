import { Brain, Ellipsis, Hash, ListChecks, MessagesSquare } from 'lucide-react';
import { useStore, type View } from '../lib/store';
import { NumericBadge, cx } from './ui';

const TABS: { id: View | 'rooms'; label: string; icon: typeof Hash }[] = [
  { id: 'rooms', label: 'Ruang', icon: Hash },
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
      className="fixed inset-x-0 bottom-0 z-40 border-t border-outline-variant bg-surface-container-low pb-[env(safe-area-inset-bottom)] md:hidden"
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
                  'relative flex min-h-12 w-full cursor-pointer flex-col items-center justify-center gap-0.5 py-1.5',
                  active ? 'font-label text-label-sm font-semibold text-primary' : 'font-label text-label-sm text-on-surface-variant',
                )}
              >
                <t.icon size={20} aria-hidden />
                {t.label}
                {t.id === 'rooms' && totalUnread > 0 && (
                  <span className="absolute top-1 right-[22%]">
                    <NumericBadge value={totalUnread} label={`${totalUnread} pesan belum dibaca`} />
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
