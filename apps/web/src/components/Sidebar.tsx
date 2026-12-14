import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Hash, Plus, Settings, Bot, Search, X, ListChecks, Brain, ChevronDown, Check, LogOut, Moon, Sun } from 'lucide-react';
import { useStore } from '../lib/store';
import { Avatar, Button, CategoryLabel, Field, IconButton, SkeletonRows, cx, inputCls } from './ui';
import { fmtNumber } from '../lib/format';

function CreateRoomDialog() {
  const s = useStore();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const candidates = s.agents.filter((a) => a.kind !== 'human');

  const toggle = (id: string) => setPicked((p) => {
    const next = new Set(p);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const submit = async () => {
    setBusy(true);
    try {
      const room = await s.client.createRoom(name.trim(), topic.trim(), [...picked]);
      s.toast(`Room "${room.name}" dibuat.`, 'success');
      setOpen(false); setName(''); setTopic(''); setPicked(new Set());
      s.retryLoad();
      setTimeout(() => s.setActiveRoomId(room.id), 400);
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal membuat room.', 'error', e.errorId);
    } finally { setBusy(false); }
  };

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <span>
          <IconButton label="Buat room"><Plus size={16} /></IconButton>
        </span>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[65] bg-black/40" />
        <Dialog.Content className="overlay-enter fixed top-1/2 left-1/2 z-[66] max-h-[90dvh] w-[min(440px,92vw)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[var(--radius-modal)] bg-overlay p-5 shadow-overlay" aria-describedby={undefined}>
          <Dialog.Title className="text-base font-semibold">Buat room</Dialog.Title>
          <form className="mt-4 space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
            <Field label="Nama room">
              <input value={name} onChange={(e) => setName(e.target.value)} required className={inputCls} placeholder="Contoh: Rilis v1" />
            </Field>
            <Field label="Topik">
              <input value={topic} onChange={(e) => setTopic(e.target.value)} className={inputCls} placeholder="Ruang kerja untuk apa?" />
            </Field>
            <fieldset>
              <legend className="mb-1.5 text-[13px] font-medium">Undang agent</legend>
              <ul className="space-y-1">
                {candidates.map((a) => (
                  <li key={a.id}>
                    <label className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-[var(--radius-button)] px-2 hover:bg-hover">
                      <input type="checkbox" checked={picked.has(a.id)} onChange={() => toggle(a.id)} className="h-4 w-4 accent-[var(--accent)]" />
                      <Avatar agent={a} size={24} />
                      <span className="text-sm">{a.displayName}</span>
                      <span className="text-xs text-ink-3">{a.handle}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
            <div className="flex gap-2">
              <Button type="submit" variant="primary" disabled={busy || !name.trim()}>Buat room</Button>
              <Dialog.Close asChild><Button variant="ghost">Batalkan</Button></Dialog.Close>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function CreateWorkspaceDialog({ onDone }: { onDone: () => void }) {
  const s = useStore();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      const info = await s.client.createWorkspace(name.trim());
      s.setMe(info);
      s.toast(`Workspace "${name.trim()}" dibuat.`, 'success');
      setOpen(false);
      setName('');
      onDone();
      // Klien baru agar WS terikat workspace yang baru aktif.
      s.setConnection({ ...s.connection });
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal membuat workspace.', 'error', e.errorId);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button type="button" className="flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-button)] px-2 text-sm text-ink hover:bg-hover">
          <Plus size={15} className="text-ink-3" aria-hidden /> Buat workspace baru
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[65] bg-black/40" />
        <Dialog.Content className="overlay-enter fixed top-1/2 left-1/2 z-[66] w-[min(400px,92vw)] -translate-x-1/2 -translate-y-1/2 rounded-[var(--radius-modal)] bg-overlay p-5 shadow-overlay" aria-describedby={undefined}>
          <Dialog.Title className="text-base font-semibold">Buat workspace baru</Dialog.Title>
          <p className="mt-1 text-sm text-ink-2">Workspace baru dilengkapi trio agent mock dan Ruang Uji.</p>
          <form className="mt-4 space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
            <Field label="Nama workspace">
              <input value={name} onChange={(e) => setName(e.target.value)} required className={inputCls} placeholder="Contoh: Proyek Klien" />
            </Field>
            <div className="flex gap-2">
              <Button type="submit" variant="primary" disabled={busy || !name.trim()}>Buat workspace</Button>
              <Dialog.Close asChild><Button variant="ghost">Batalkan</Button></Dialog.Close>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function WorkspaceSwitcher() {
  const s = useStore();
  const [open, setOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!s.me) return null;

  const pick = async (workspaceId: string) => {
    if (workspaceId === s.me?.activeWorkspaceId) { setOpen(false); return; }
    setBusyId(workspaceId);
    try {
      await s.switchWorkspace(workspaceId);
      setOpen(false);
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal berpindah workspace.', 'error', e.errorId);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="relative px-3 pb-2" ref={ref}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-button)] px-2 text-left transition-colors duration-[var(--motion-fast)] hover:bg-hover"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">{s.activeWorkspaceName}</span>
          <span className="block text-xs text-ink-3">{s.myRole === 'owner' ? 'Owner' : 'Member'}</span>
        </span>
        <ChevronDown size={15} className="shrink-0 text-ink-3" aria-hidden />
      </button>
      {open && (
        <div role="menu" className="overlay-enter absolute right-3 left-3 z-50 mt-1 rounded-[var(--radius-card)] bg-overlay p-1.5 shadow-overlay">
          <CategoryLabel>Workspace Anda</CategoryLabel>
          <ul className="space-y-0.5">
            {s.me.workspaces.map((w) => {
              const active = w.id === s.me?.activeWorkspaceId;
              return (
                <li key={w.id}>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={busyId === w.id}
                    onClick={() => void pick(w.id)}
                    className={cx(
                      'flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-button)] px-2 text-left text-sm hover:bg-hover',
                      active && 'bg-accent-tint font-medium text-accent',
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">{w.name}</span>
                    <span className="shrink-0 text-xs text-ink-3">{w.role === 'owner' ? 'Owner' : 'Member'}</span>
                    {active && <Check size={15} className="shrink-0" aria-hidden />}
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="mt-1 border-t border-line pt-1">
            <CreateWorkspaceDialog onDone={() => setOpen(false)} />
          </div>
        </div>
      )}
    </div>
  );
}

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

        <WorkspaceSwitcher />

        <div className="px-3 pb-1">
          <button
            type="button"
            onClick={() => document.dispatchEvent(new CustomEvent('astamesh:palette'))}
            className="flex h-9 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-input)] bg-sunken px-3 text-sm text-ink-3 shadow-[inset_0_0_0_1px_var(--border-hairline)] hover:text-ink-2"
          >
            <Search size={15} aria-hidden />
            <span className="truncate whitespace-nowrap">Cari room, agent, aksi</span>
            <kbd className="mono ml-auto shrink-0 rounded bg-raised px-1.5 py-0.5 text-[11px] whitespace-nowrap text-ink-2 shadow-card">Ctrl K</kbd>
          </button>
        </div>

        <div className="scroll-area flex-1 overflow-y-auto pb-3">
          <div className="flex items-center justify-between pr-2">
            <CategoryLabel>Rooms</CategoryLabel>
            <CreateRoomDialog />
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
            <Avatar agent={s.agentById(s.meId)} size={30} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{s.me?.user.displayName ?? s.agentById(s.meId)?.displayName ?? 'Pengguna'}</p>
              <p className="truncate text-xs text-ink-3">{s.me?.user.email ?? ''}</p>
            </div>
            <IconButton
              label={s.theme === 'dark' ? 'Tema terang' : 'Tema gelap'}
              onClick={() => s.setTheme(s.theme === 'dark' ? 'light' : 'dark')}
            >
              {s.theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
            </IconButton>
            <IconButton label="Pengaturan" onClick={() => { s.setView('settings'); onClose(); }}>
              <Settings size={17} />
            </IconButton>
            <IconButton label="Keluar" onClick={() => void s.logout()}>
              <LogOut size={17} />
            </IconButton>
          </div>
          <p className="tnum mt-2 truncate text-xs text-ink-3">
            {s.usage ? `${fmtNumber(s.usage.tokensToday)} token hari ini di workspace ini` : 'Memuat penggunaan…'}
          </p>
          <Button variant="ghost" size="sm" className="mt-1 w-full justify-start" onClick={() => s.setView('agents')}>
            <Plus size={15} aria-hidden /> Tambah agent
          </Button>
        </div>
      </nav>
    </>
  );
}
