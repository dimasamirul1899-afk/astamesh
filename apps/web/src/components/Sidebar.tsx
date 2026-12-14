import { useEffect, useRef, useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Bot, Brain, Check, ChevronsLeft, ChevronsUpDown, ClipboardList, LogOut, MessageSquare, MonitorSmartphone, Moon, Plus, Search,
  Settings, ShieldCheck, Sparkles, Sun, X,
} from 'lucide-react';
import { useStore, type View } from '../lib/store';
import { Avatar, Button, Chip, Field, IconButton, Logo, NumericBadge, SkeletonRows, StatusDot, cx, inputCls } from './ui';
import { SidebarDownloads } from './DownloadButtons';
import { fmtNumber } from '../lib/format';

function CreateRoomDialog() {
  const s = useStore();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [presetBusy, setPresetBusy] = useState(false);
  const [museAgentIds, setMuseAgentIds] = useState<string[] | null>(null);
  const candidates = s.agents.filter((a) => a.kind !== 'human');

  const toggle = (id: string) => setPicked((p) => {
    const next = new Set(p);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  // Preset "Diskusi Muse": room gabungan berisi semua agent Sesi Muse
  // milik user yang akunnya terhubung. Daftar akun Muse bersifat
  // per-user, jadi agent yang accountId-nya ada di daftar terhubung
  // pasti milik user ini.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    s.client.listMuseAccounts()
      .then((accounts) => {
        if (!alive) return;
        const connected = new Set(accounts.filter((a) => a.status === 'connected').map((a) => a.id));
        setMuseAgentIds(
          s.agents
            .filter((a) => a.brainType === 'muse-session' && a.museAccountId && connected.has(a.museAccountId))
            .map((a) => a.id),
        );
      })
      .catch(() => { if (alive) setMuseAgentIds([]); });
    return () => { alive = false; };
  }, [open, s.client, s.agents]);

  const openDiscussion = async () => {
    const existing = s.rooms.find((r) => r.name === 'Diskusi Muse');
    if (existing) {
      setOpen(false);
      s.setActiveRoomId(existing.id);
      return;
    }
    if (!museAgentIds || museAgentIds.length === 0) return;
    setPresetBusy(true);
    try {
      const room = await s.client.createRoom('Diskusi Muse', 'Diskusi antar agent Sesi Muse', museAgentIds);
      s.toast('Ruang Diskusi Muse dibuat.', 'success');
      setOpen(false);
      s.retryLoad();
      setTimeout(() => s.setActiveRoomId(room.id), 400);
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal membuat Diskusi Muse.', 'error', e.errorId);
    } finally { setPresetBusy(false); }
  };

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
          <IconButton label="Buat ruang baru"><Plus size={16} /></IconButton>
        </span>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[65] bg-black/40" />
        <Dialog.Content className="overlay-enter fixed top-1/2 left-1/2 z-[66] max-h-[90dvh] w-[min(440px,92vw)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto glass-panel rounded-xl p-5" aria-describedby={undefined}>
          <Dialog.Title className="font-title text-title-md text-on-surface">Buat ruang</Dialog.Title>
          <div className="mt-4 glass-soft rounded-lg p-3.5">
            <p className="flex items-center gap-2 font-label text-label-lg text-on-surface">
              <Sparkles size={15} aria-hidden /> Preset: Diskusi Muse
            </p>
            {museAgentIds === null ? (
              <p className="mt-1 font-body text-body-sm text-on-surface-variant">Memeriksa agent Sesi Muse milikmu…</p>
            ) : museAgentIds.length > 0 ? (
              <>
                <p className="mt-1 font-body text-body-sm text-on-surface-variant">
                  Ruang gabungan berisi {museAgentIds.length} agent Sesi Muse milikmu yang terhubung, agar mereka bisa berdiskusi satu sama lain.
                </p>
                <Button size="sm" variant="primary" className="mt-2.5" disabled={presetBusy} onClick={() => void openDiscussion()}>
                  {presetBusy ? 'Membuat…' : 'Buat Diskusi Muse'}
                </Button>
              </>
            ) : (
              <>
                <p className="mt-1 font-body text-body-sm text-on-surface-variant">
                  Belum ada agent Sesi Muse milikmu yang terhubung. Hubungkan akun Muse dan buat agent Sesi Muse dulu di halaman Agent.
                </p>
                <Button size="sm" variant="secondary" className="mt-2.5" onClick={() => { setOpen(false); s.setView('agents'); }}>
                  Buka halaman Agent
                </Button>
              </>
            )}
          </div>
          <form className="mt-4 space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
            <Field label="Nama ruang">
              <input value={name} onChange={(e) => setName(e.target.value)} required className={inputCls} placeholder="Contoh: Rilis v1" />
            </Field>
            <Field label="Topik">
              <input value={topic} onChange={(e) => setTopic(e.target.value)} className={inputCls} placeholder="Ruang kerja untuk apa?" />
            </Field>
            <fieldset>
              <legend className="mb-1.5 font-label text-label-lg text-on-surface">Undang agent</legend>
              <ul className="space-y-1">
                {candidates.map((a) => (
                  <li key={a.id}>
                    <label className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-sm px-2 hover:bg-surface-container">
                      <input type="checkbox" checked={picked.has(a.id)} onChange={() => toggle(a.id)} className="h-4 w-4 accent-[var(--primary)]" />
                      <Avatar agent={a} size={24} />
                      <span className="font-body text-body-sm text-on-surface">{a.displayName}</span>
                      <span className="font-mono text-mono-sm text-on-surface-variant">{a.handle}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
            <div className="flex gap-2">
              <Button type="submit" variant="primary" disabled={busy || !name.trim()}>Buat ruang</Button>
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

export function Sidebar({ mobileOpen, onClose, collapsed, onToggleCollapsed }: { mobileOpen: boolean; onClose: () => void; collapsed: boolean; onToggleCollapsed: () => void }) {
  const rail = collapsed; // rail ikon hanya berlaku ≥lg; drawer <lg selalu penuh
  const hideRail = rail ? 'lg:hidden' : '';
  const s = useStore();
  const nonHuman = s.agents.filter((a) => a.kind !== 'human');
  const pendingApprovals = s.approvals.filter((a) => a.status === 'pending').length;
  const openTasks = s.tasks.filter((t) => t.status === 'submitted' || t.status === 'working' || t.status === 'input_required').length;

  const workingInRoom = (memberIds: string[]) =>
    s.agents.filter((a) => memberIds.includes(a.id) && (a.aiState === 'streaming' || a.aiState === 'tool-calling' || a.aiState === 'thinking')).length;

  const navItem = (key: string, view: View, label: string, Icon: typeof MessageSquare, badge?: ReactNode, markActive = true, mobileHidden = false) => {
    const active = markActive && s.view === view;
    return (
      <li key={key} className={mobileHidden ? 'max-md:hidden' : undefined}>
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
          'fixed inset-y-0 left-0 z-40 flex w-[264px] shrink-0 flex-col glass-panel transition-[transform,width] duration-[var(--motion-enter)] ease-[var(--ease-enter)] max-md:pb-[calc(4rem+env(safe-area-inset-bottom))]',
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

          <ul className="flex flex-col gap-1" aria-label="Navigasi utama">
            {/* Ruang/Tugas/Memori sudah ada di bottom nav mobile — drawer
                mobile fokus ke Agent/Perangkat/Persetujuan/Pengaturan. */}
            {navItem('ruang', 'chat', 'Ruang', MessageSquare, undefined, true, true)}
            {navItem('tugas', 'tasks', 'Tugas', ClipboardList, openTasks > 0 ? <span className="font-mono text-mono-sm text-on-surface-variant tnum">{openTasks}</span> : undefined, true, true)}
            {navItem('memori', 'memory', 'Memori', Brain, undefined, true, true)}
            {navItem('agent', 'agents', 'Agent', Bot)}
            {navItem('perangkat', 'devices', 'Perangkat', MonitorSmartphone, s.devices.some((d) => d.online) ? <span className="font-mono text-mono-sm text-on-surface-variant tnum">{s.devices.filter((d) => d.online).length} online</span> : undefined)}
            {navItem('persetujuan', 'chat', 'Persetujuan', ShieldCheck, pendingApprovals > 0 ? <NumericBadge value={pendingApprovals} label={`${pendingApprovals} persetujuan menunggu`} /> : undefined, false)}
            {navItem('pengaturan', 'settings', 'Pengaturan', Settings)}
          </ul>
        </div>

        <div className="scroll-area flex-1 overflow-y-auto px-3 pb-3 max-md:pb-4">
          <div className="flex flex-col gap-1 border-t border-outline-variant pt-2">
            <div className={cx('flex items-center justify-between px-2 py-1', rail && 'lg:justify-center lg:px-0')}>
              <span className={cx('font-label text-label-sm text-on-surface-variant', hideRail)}>Ruang Aktif</span>
              <CreateRoomDialog />
            </div>
            {s.loading ? <SkeletonRows rows={4} /> : (
              <ul className="space-y-0.5">
                {s.rooms.map((room) => {
                  const active = room.id === s.activeRoomId && s.view === 'chat';
                  const working = workingInRoom(room.memberIds);
                  return (
                    <li key={room.id}>
                      <button
                        type="button"
                        aria-current={active ? 'page' : undefined}
                        title={rail ? room.name : undefined}
                        onClick={() => { s.setActiveRoomId(room.id); onClose(); }}
                        className={cx(
                          'flex w-full cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left transition-colors duration-[var(--motion-state)] max-md:min-h-11',
                          rail && 'lg:justify-center lg:px-0',
                          active
                            ? 'glass-soft text-on-surface shadow-sm'
                            : 'text-on-surface-variant hover:bg-surface-container/60',
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <span className={cx('font-mono text-mono-sm', active && 'text-primary', hideRail)}>#</span>
                          {rail && (
                            <span className={cx('hidden h-7 w-7 shrink-0 items-center justify-center rounded-md font-label text-label-lg lg:inline-flex', active ? 'bg-primary-container text-on-primary-container' : 'glass-soft text-on-surface-variant')} aria-hidden>
                              {room.name.trim().charAt(0).toUpperCase() || '#'}
                            </span>
                          )}
                          <span className={cx('truncate', active ? 'font-label text-label-lg' : 'font-body text-body-sm', hideRail)}>{room.name}</span>
                        </span>
                        <span className={hideRail}>
                          {working > 0 ? (
                            <Chip tone="primary" className="shrink-0"><span className="font-mono text-mono-sm tnum">{working} aktif</span></Chip>
                          ) : room.unread > 0 ? (
                            <span className="h-2 w-2 shrink-0 rounded-full bg-primary" role="status" aria-label={`${room.unread} pesan belum dibaca`} />
                          ) : null}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="flex flex-col gap-1 border-t border-outline-variant pt-2">
            <div className={cx('px-2 py-1', hideRail)}>
              <span className="font-label text-label-sm text-on-surface-variant">Kehadiran Agen ({nonHuman.length})</span>
            </div>
            {s.loading ? <SkeletonRows rows={4} /> : (
              <ul className="space-y-0.5">
                {nonHuman.map((a) => (
                  <li key={a.id}>
                    <button
                      type="button"
                      title={rail ? `${a.displayName} (${a.handle})` : undefined}
                      onClick={() => { s.setView('agents'); onClose(); }}
                      className={cx('flex w-full cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-1 text-left transition-colors duration-[var(--motion-state)] hover:bg-surface-container max-md:min-h-11', rail && 'lg:justify-center lg:px-0')}
                      aria-label={`Agent ${a.displayName}, ${a.status === 'busy' ? 'bekerja' : a.status}`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Avatar agent={a} size={24} />
                        <span className={cx('truncate font-mono text-mono-sm text-on-surface', hideRail)}>{a.handle}</span>
                      </span>
                      <span className={hideRail}>
                        <StatusDot status={a.status} pulse={a.aiState === 'streaming' || a.aiState === 'tool-calling'} />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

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
