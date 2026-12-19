import { useEffect, useRef, useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Bot, Brain, Check, ChevronDown, ChevronsLeft, ChevronsUpDown, ClipboardList, FolderOpen, Link2, LogOut, MessageSquare, MonitorSmartphone, Moon, Plus, Search, Store, Users, Wallet,
  Settings, Sun, X,
} from 'lucide-react';
import { useStore, type View } from '../lib/store';
import { Avatar, Button, Chip, Field, IconButton, Logo, SkeletonRows, StatusDot, cx, inputCls } from './ui';
import { SidebarDownloads } from './DownloadButtons';
import { RoomMenu } from './DeleteRoomDialog';
import { UpdateButton } from './UpdateButton';
import { fmtNumber } from '../lib/format';

/**
 * Tombol navigasi dropdown: tombol nav itu sendiri yang membuka
 * daftar di bawahnya (Ruang → daftar ruang, Agent → daftar agent).
 * Keadaan lipat tersimpan di localStorage (bawaan terbuka). Klik
 * membuka daftar sekaligus berpindah ke tampilan terkait; klik lagi
 * melipat. Di mode rail ikon, klik hanya berpindah tampilan (daftar
 * tampil saat sidebar diperluas).
 */
export function NavDropdownItem({
  storageKey,
  label,
  Icon,
  active,
  rail,
  badge,
  onNavigate,
  children,
}: {
  storageKey: string;
  label: string;
  Icon: typeof MessageSquare;
  active: boolean;
  rail: boolean;
  badge?: ReactNode;
  onNavigate: () => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(`astamesh.sidebar.${storageKey}`) !== '0';
    } catch {
      return true;
    }
  });
  const expanded = !rail && open;
  const onClick = () => {
    if (rail) {
      setOpen(true);
      try { localStorage.setItem(`astamesh.sidebar.${storageKey}`, '1'); } catch { /* abaikan */ }
      onNavigate();
      return;
    }
    if (!open) onNavigate();
    setOpen((v) => {
      try {
        localStorage.setItem(`astamesh.sidebar.${storageKey}`, v ? '0' : '1');
      } catch { /* penyimpanan tidak tersedia: keadaan sesi saja */ }
      return !v;
    });
  };
  return (
    <li>
      <button
        type="button"
        aria-current={active ? 'page' : undefined}
        aria-expanded={expanded}
        title={rail ? label : undefined}
        onClick={onClick}
        className={cx(
          'flex w-full cursor-pointer items-center justify-between rounded-sm px-2 py-2 transition-colors duration-[var(--motion-state)] max-md:min-h-11',
          rail && 'lg:justify-center lg:px-0',
          active
            ? 'bg-primary-container font-label text-label-lg text-on-primary-container'
            : 'font-body text-body-sm text-on-surface-variant hover:bg-surface-container hover:text-on-surface',
        )}
      >
        <span className="flex items-center gap-2">
          <Icon size={16} className="shrink-0" aria-hidden />
          <span className={rail ? 'lg:hidden' : ''}>{label}</span>
        </span>
        <span className={cx('flex items-center gap-1', rail && 'lg:hidden')}>
          {badge}
          <ChevronDown size={14} aria-hidden className={cx('shrink-0 transition-transform duration-200', !expanded && '-rotate-90')} />
        </span>
      </button>
      <div className={cx('grid transition-[grid-template-rows] duration-200 ease-out', expanded ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]', rail && 'lg:hidden')}>
        <div className="min-h-0 overflow-hidden">
          <div className="ml-4 border-l border-outline-variant py-1 pl-2">{children}</div>
        </div>
      </div>
    </li>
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
        <button type="button" className="flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-sm px-2 font-body text-body-sm text-on-surface hover:bg-surface-container">
          <Plus size={15} className="text-on-surface-variant" aria-hidden /> Buat workspace baru
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[65] bg-black/40" />
        <Dialog.Content className="overlay-enter fixed top-1/2 left-1/2 z-[66] w-[min(400px,92vw)] -translate-x-1/2 -translate-y-1/2 glass-panel rounded-xl p-5" aria-describedby={undefined}>
          <Dialog.Title className="font-title text-title-md text-on-surface">Buat workspace baru</Dialog.Title>
          <p className="mt-1 font-body text-body-sm text-on-surface-variant">Workspace baru dimulai bersih dengan satu Ruang Kerja kosong.</p>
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
  const agentCount = s.agents.filter((a) => a.kind !== 'human').length;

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
    <div className="relative" ref={ref}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded px-2 py-2 text-left transition-colors duration-[var(--motion-state)] hover:bg-surface-container focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary max-md:min-h-11"
      >
        <span className="flex min-w-0 items-center gap-2">
          <Logo size={28} />
          <span className="min-w-0">
            <span className="block truncate font-label text-label-lg text-on-surface">{s.activeWorkspaceName}</span>
            <span className="block font-label text-label-sm text-on-surface-variant">
              {s.myRole === 'owner' ? 'Owner' : 'Member'} · {agentCount} Agen
            </span>
          </span>
        </span>
        <ChevronsUpDown size={16} className="shrink-0 text-on-surface-variant" aria-hidden />
      </button>
      {open && (
        <div role="menu" className="overlay-enter absolute right-0 left-0 z-50 mt-1 glass-card rounded-lg p-1.5 shadow-overlay">
          <div className="px-2 pt-1 pb-1 font-label text-label-sm text-on-surface-variant">Workspace Anda</div>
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
                      'flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-sm px-2 text-left font-body text-body-sm hover:bg-surface-container',
                      active ? 'bg-primary-container font-label text-label-lg text-on-primary-container' : 'text-on-surface',
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">{w.name}</span>
                    <span className="shrink-0 font-label text-label-sm text-on-surface-variant">{w.role === 'owner' ? 'Owner' : 'Member'}</span>
                    {active && <Check size={15} className="shrink-0" aria-hidden />}
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="mt-1 border-t border-outline-variant pt-1">
            <CreateWorkspaceDialog onDone={() => setOpen(false)} />
          </div>
        </div>
      )}
    </div>
  );
}

export function Sidebar({ mobileOpen, onClose, collapsed, onToggleCollapsed, onCreateRoom }: { mobileOpen: boolean; onClose: () => void; collapsed: boolean; onToggleCollapsed: () => void; onCreateRoom: () => void }) {
  const rail = collapsed; // rail ikon hanya berlaku ≥lg; drawer <lg selalu penuh
  const hideRail = rail ? 'lg:hidden' : '';
  const s = useStore();
  const nonHuman = s.agents.filter((a) => a.kind !== 'human');
  const openTasks = s.tasks.filter((t) => t.status === 'submitted' || t.status === 'working' || t.status === 'input_required').length;
  // Lencana permintaan teman masuk: polling ringan 30 detik.
  const [friendRequests, setFriendRequests] = useState(0);
  useEffect(() => {
    if (!s.connected) return;
    let alive = true;
    const poll = () => {
      void s.client.listFriends()
        .then((f) => { if (alive) setFriendRequests(f.incoming.length); })
        .catch(() => undefined);
    };
    poll();
    const timer = window.setInterval(poll, 30_000);
    window.addEventListener('astamesh:friends-changed', poll);
    return () => { alive = false; window.clearInterval(timer); window.removeEventListener('astamesh:friends-changed', poll); };
  }, [s.client, s.connected, s.view]);

  const workingInRoom = (memberIds: string[]) =>
    s.agents.filter((a) => memberIds.includes(a.id) && (a.aiState === 'streaming' || a.aiState === 'tool-calling' || a.aiState === 'thinking')).length;

  const navItem = (key: string, view: View, label: string, Icon: typeof MessageSquare, badge?: ReactNode, markActive = true) => {
    const active = markActive && s.view === view;
    return (
      <li key={key}>
        <button
          type="button"
          aria-current={active ? 'page' : undefined}
          title={rail ? label : undefined}
          onClick={() => { s.setView(view); onClose(); }}
          className={cx(
            'flex w-full cursor-pointer items-center justify-between rounded-sm px-2 py-2 transition-colors duration-[var(--motion-state)] max-md:min-h-11',
            rail && 'lg:justify-center lg:px-0',
            active
              ? 'bg-primary-container font-label text-label-lg text-on-primary-container'
              : 'font-body text-body-sm text-on-surface-variant hover:bg-surface-container hover:text-on-surface',
          )}
        >
          <span className="flex items-center gap-2">
            <Icon size={16} className="shrink-0" aria-hidden />
            <span className={hideRail}>{label}</span>
          </span>
          <span className={hideRail}>{badge}</span>
        </button>
      </li>
    );
  };

  return (
    <>
      {mobileOpen && <div className="fixed inset-0 z-30 bg-black/40 lg:hidden" onClick={onClose} aria-hidden />}
      <nav
        aria-label="Navigasi workspace"
        className={cx(
          // pb mobile: ruang untuk bottom nav + safe-area agar footer
          // pengguna tidak tertutup navigasi bawah.
          'fixed inset-y-0 left-0 z-40 flex w-[264px] shrink-0 flex-col glass-panel transition-[transform,width] duration-[var(--motion-enter)] ease-[var(--ease-enter)] max-md:pb-[calc(4.75rem+env(safe-area-inset-bottom))]',
          'lg:static lg:translate-x-0',
          rail && 'lg:w-16',
          mobileOpen ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className="flex flex-col gap-4 p-3 pb-2">
          <div className="flex items-start gap-1">
            <div className={cx('min-w-0 flex-1', rail && 'lg:flex lg:justify-center')}>
              {rail ? (
                <>
                  <span className="lg:hidden"><WorkspaceSwitcher /></span>
                  <button type="button" title="Perluas sidebar" aria-label="Perluas sidebar" onClick={onToggleCollapsed} className="hidden cursor-pointer lg:inline-flex">
                    <Logo size={32} />
                  </button>
                </>
              ) : (
                <WorkspaceSwitcher />
              )}
            </div>
            <span className={rail ? 'hidden' : 'mt-1 hidden lg:inline-flex'}>
              <IconButton label="Ciutkan sidebar" onClick={onToggleCollapsed}>
                <ChevronsLeft size={16} />
              </IconButton>
            </span>
            <span className="mt-1 lg:hidden">
              <IconButton label="Tutup navigasi" onClick={onClose}><X size={18} /></IconButton>
            </span>
          </div>

          <button
            type="button"
            title={rail ? 'Cari cepat (Ctrl+K)' : undefined}
            onClick={() => document.dispatchEvent(new CustomEvent('astamesh:palette'))}
            className={cx(
              'flex w-full cursor-pointer items-center justify-between gap-2 glass-input rounded-md px-3 py-2 text-on-surface-variant transition-colors duration-[var(--motion-state)] hover:border-outline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary max-md:min-h-11',
              rail && 'lg:justify-center lg:px-0',
            )}
          >
            <span className="flex items-center gap-2">
              <Search size={16} className="shrink-0" aria-hidden />
              <span className={cx('font-body text-body-sm', hideRail)}>Cari cepat...</span>
            </span>
            <kbd className={cx('rounded-xs border border-outline-variant bg-surface-container px-1 font-mono text-mono-sm text-on-surface-variant max-md:hidden [@media(pointer:coarse)]:hidden', hideRail)}>Ctrl+K</kbd>
          </button>

        </div>

        <div id="drawer-scroll" className="scroll-area flex-1 overflow-y-auto px-3 pb-3 max-md:pb-4">
          <ul className="flex flex-col gap-1" aria-label="Navigasi utama">
            {/* Navigasi utama lewat drawer (navbar bawah mobile sudah
                dihapus) — semua item tampil di semua ukuran layar.
                Tombol Ruang & Agent adalah dropdown: daftar ruang /
                agent membuka langsung di bawah tombolnya. */}
            <NavDropdownItem
              storageKey="ruang"
              label="Ruang"
              Icon={MessageSquare}
              active={s.view === 'chat'}
              rail={rail}
              badge={s.rooms.some((r) => r.unread > 0) ? <span className="h-2 w-2 shrink-0 rounded-full bg-primary" role="status" aria-label="Ada pesan belum dibaca" /> : undefined}
              onNavigate={() => s.setView('chat')}
            >
              {s.loading ? <SkeletonRows rows={4} /> : (
                <ul className="space-y-0.5">
                  {s.rooms.map((room) => {
                    const active = room.id === s.activeRoomId && s.view === 'chat';
                    const working = workingInRoom(room.memberIds);
                    return (
                      <li key={room.id} className="group/room flex items-center">
                        <button
                          type="button"
                          aria-current={active ? 'page' : undefined}
                          onClick={() => { s.setActiveRoomId(room.id); s.setView('chat'); onClose(); }}
                          className={cx(
                            'flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left transition-colors duration-[var(--motion-state)] max-md:min-h-11',
                            active
                              ? 'glass-soft text-on-surface shadow-sm'
                              : 'text-on-surface-variant hover:bg-surface-container/60',
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            {room.kind === 'dm' ? (
                              <Users size={14} className={cx('shrink-0', active ? 'text-primary' : 'text-on-surface-variant')} aria-label="Chat pribadi" />
                            ) : (
                              <span className={cx('font-mono text-mono-sm', active && 'text-primary')}>#</span>
                            )}
                            <span className={cx('truncate', active ? 'font-label text-label-lg' : 'font-body text-body-sm')}>{room.name}</span>
                          </span>
                          {working > 0 ? (
                            <Chip tone="primary" className="shrink-0"><span className="font-mono text-mono-sm tnum">{working} aktif</span></Chip>
                          ) : room.unread > 0 ? (
                            <span className="h-2 w-2 shrink-0 rounded-full bg-primary" role="status" aria-label={`${room.unread} pesan belum dibaca`} />
                          ) : null}
                        </button>
                        <RoomMenu room={room} className="opacity-0 transition-opacity duration-[var(--motion-state)] group-hover/room:opacity-100 focus-within:opacity-100 max-md:opacity-100" />
                      </li>
                    );
                  })}
                  <li>
                    <button
                      type="button"
                      onClick={onCreateRoom}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left font-body text-body-sm text-on-surface-variant transition-colors duration-[var(--motion-state)] hover:bg-surface-container/60 hover:text-on-surface max-md:min-h-11"
                    >
                      <Plus size={14} aria-hidden /> Ruang baru
                    </button>
                  </li>
                </ul>
              )}
            </NavDropdownItem>
            {navItem('tugas', 'tasks', 'Tugas', ClipboardList, openTasks > 0 ? <span className="font-mono text-mono-sm text-on-surface-variant tnum">{openTasks}</span> : undefined)}
            {navItem('memori', 'memory', 'Memori', Brain)}
            <NavDropdownItem
              storageKey="agen"
              label="Agent"
              Icon={Bot}
              active={s.view === 'agents'}
              rail={rail}
              onNavigate={() => s.setView('agents')}
            >
              {s.loading ? <SkeletonRows rows={4} /> : (
                <ul className="space-y-0.5">
                  {nonHuman.map((a) => (
                    <li key={a.id}>
                      <button
                        type="button"
                        onClick={() => { s.setView('agents'); onClose(); }}
                        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-1 text-left transition-colors duration-[var(--motion-state)] hover:bg-surface-container max-md:min-h-11"
                        aria-label={`Agent ${a.displayName}, ${a.status === 'busy' ? 'bekerja' : a.status}`}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <Avatar agent={a} size={24} />
                          <span className="truncate font-mono text-mono-sm text-on-surface">{a.handle}</span>
                        </span>
                        <StatusDot status={a.status} pulse={a.aiState === 'streaming' || a.aiState === 'tool-calling'} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </NavDropdownItem>
            {navItem('perangkat', 'devices', 'Perangkat', MonitorSmartphone, s.devices.some((d) => d.online) ? <span className="font-mono text-mono-sm text-on-surface-variant tnum">{s.devices.filter((d) => d.online).length} online</span> : undefined)}
            {navItem('galeri', 'gallery', 'Project/Galeri', FolderOpen)}
            {navItem('connectors', 'connectors', 'Connector', Link2)}
            {navItem('teman', 'friends', 'Teman', Users, friendRequests > 0 ? <span className="rounded-full bg-primary px-1.5 font-mono text-mono-sm text-on-primary tnum" aria-label={`${friendRequests} permintaan teman masuk`}>{friendRequests}</span> : undefined)}
            {navItem('marketplace', 'marketplace', 'Marketplace Skill', Store)}
            {navItem('topup', 'topup', 'Topup ASTAC', Wallet)}
            {navItem('pengaturan', 'settings', 'Pengaturan', Settings)}
          </ul>
        </div>
        <UpdateButton baseUrl={s.connection.baseUrl} rail={rail} />
        <SidebarDownloads baseUrl={s.connection.baseUrl} rail={rail} />

        <div className="border-t border-outline-variant p-3">
          <div className={cx('flex items-center justify-between gap-2', rail && 'lg:flex-col lg:justify-center')}>
            <div className="flex min-w-0 items-center gap-2">
              <Avatar agent={s.agentById(s.meId)} size={32} />
              <div className={cx('min-w-0', hideRail)}>
                <p className="truncate font-label text-label-lg text-on-surface">{s.me?.user.displayName ?? s.agentById(s.meId)?.displayName ?? 'Pengguna'}</p>
                <p className="truncate font-label text-label-sm text-on-surface-variant">{s.me?.user.email ?? ''}</p>
              </div>
            </div>
            <div className={cx('flex shrink-0 items-center gap-1', rail && 'lg:flex-col')}>
              <IconButton
                label={s.theme === 'dark' ? 'Tema terang' : 'Tema gelap'}
                onClick={() => s.setTheme(s.theme === 'dark' ? 'light' : 'dark')}
              >
                {s.theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
              </IconButton>
              <IconButton label="Keluar dari akun" onClick={() => void s.logout()}>
                <LogOut size={16} />
              </IconButton>
            </div>
          </div>
          <p className={cx('tnum mt-2 truncate font-label text-label-sm text-on-surface-variant', hideRail)}>
            {s.usage ? `${fmtNumber(s.usage.tokensToday)} token hari ini di workspace ini` : 'Memuat penggunaan…'}
          </p>
        </div>
      </nav>
    </>
  );
}
