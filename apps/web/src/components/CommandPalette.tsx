import { useEffect, useMemo, useRef, useState } from 'react';
import { Hash, Bot, ListChecks, Brain, Settings, Search, Moon, Sun } from 'lucide-react';
import { useStore } from '../lib/store';
import { Avatar, cx } from './ui';

interface Item {
  id: string;
  label: string;
  hint: string;
  icon: React.ReactNode;
  run: () => void;
}

export function CommandPalette() {
  const s = useStore();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((v) => !v);
        setQ('');
        setIdx(0);
      }
      if (e.key === 'Escape') setOpen(false);
    };
    const onCustom = () => { setOpen(true); setQ(''); setIdx(0); };
    window.addEventListener('keydown', onKey);
    document.addEventListener('astamesh:palette', onCustom);
    return () => { window.removeEventListener('keydown', onKey); document.removeEventListener('astamesh:palette', onCustom); };
  }, []);

  useEffect(() => { if (open) requestAnimationFrame(() => inputRef.current?.focus()); }, [open]);

  const items = useMemo<Item[]>(() => {
    const list: Item[] = [];
    for (const r of s.rooms) {
      list.push({ id: `room-${r.id}`, label: r.name, hint: `Room · ${r.topic}`, icon: <Hash size={15} aria-hidden />, run: () => s.setActiveRoomId(r.id) });
    }
    for (const a of s.agents.filter((x) => x.kind !== 'human')) {
      list.push({ id: `agent-${a.id}`, label: a.displayName, hint: `Agent · ${a.handle}`, icon: <Avatar agent={a} size={18} />, run: () => s.setView('agents') });
    }
    for (const t of s.tasks.slice(0, 8)) {
      list.push({ id: `task-${t.id}`, label: t.title, hint: 'Tugas', icon: <ListChecks size={15} aria-hidden />, run: () => { s.setSelectedTaskId(t.id); s.setView('tasks'); } });
    }
    list.push(
      { id: 'go-tasks', label: 'Buka papan tugas', hint: 'Aksi', icon: <ListChecks size={15} aria-hidden />, run: () => s.setView('tasks') },
      { id: 'go-memory', label: 'Buka memori bersama', hint: 'Aksi', icon: <Brain size={15} aria-hidden />, run: () => s.setView('memory') },
      { id: 'go-agents', label: 'Buka daftar agent', hint: 'Aksi', icon: <Bot size={15} aria-hidden />, run: () => s.setView('agents') },
      { id: 'go-settings', label: 'Buka pengaturan', hint: 'Aksi', icon: <Settings size={15} aria-hidden />, run: () => s.setView('settings') },
      { id: 'theme-dark', label: 'Tema gelap', hint: 'Aksi', icon: <Moon size={15} aria-hidden />, run: () => s.setTheme('dark') },
      { id: 'theme-light', label: 'Tema terang', hint: 'Aksi', icon: <Sun size={15} aria-hidden />, run: () => s.setTheme('light') },
    );
    const needle = q.trim().toLowerCase();
    return needle ? list.filter((i) => i.label.toLowerCase().includes(needle) || i.hint.toLowerCase().includes(needle)) : list;
  }, [s, q]);

  if (!open) return null;

  const choose = (item: Item) => { item.run(); setOpen(false); };

  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center bg-black/40 px-4 pt-[12dvh]" role="dialog" aria-modal="true" aria-label="Palet perintah" onClick={() => setOpen(false)}>
      <div className="overlay-enter w-full max-w-xl rounded-[var(--radius-modal)] bg-overlay shadow-overlay" onClick={(e) => e.stopPropagation()}>
        <div className="relative border-b border-line">
          <Search size={16} className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-ink-3" aria-hidden />
          <label className="sr-only" htmlFor="palette-q">Cari room, agent, tugas, atau aksi</label>
          <input
            id="palette-q"
            ref={inputRef}
            value={q}
            onChange={(e) => { setQ(e.target.value); setIdx(0); }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((idx + 1) % Math.max(items.length, 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((idx - 1 + items.length) % Math.max(items.length, 1)); }
              if (e.key === 'Enter' && items[idx]) choose(items[idx]);
            }}
            placeholder="Cari room, agent, tugas, aksi…"
            className="h-12 w-full bg-transparent pr-4 pl-11 text-base outline-none placeholder:text-ink-3"
          />
        </div>
        <ul className="scroll-area max-h-[46dvh] overflow-y-auto p-1.5" role="listbox" aria-label="Hasil pencarian perintah">
          {items.map((item, i) => (
            <li key={item.id}>
              <button
                type="button"
                role="option"
                aria-selected={i === idx}
                onMouseEnter={() => setIdx(i)}
                onClick={() => choose(item)}
                className={cx('flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-[var(--radius-button)] px-3 text-left', i === idx ? 'bg-accent-tint' : '')}
              >
                <span className="text-ink-3">{item.icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{item.label}</span>
                  <span className="block truncate text-xs text-ink-3">{item.hint}</span>
                </span>
              </button>
            </li>
          ))}
          {items.length === 0 && (
            <li className="px-3 py-6 text-center text-sm text-ink-2">
              Tidak ada hasil untuk "{q}". Coba nama room atau agent.
            </li>
          )}
        </ul>
        <p className="border-t border-line px-4 py-2 text-xs text-ink-3">↑↓ untuk memilih · Enter untuk membuka · Esc untuk menutup</p>
      </div>
    </div>
  );
}
