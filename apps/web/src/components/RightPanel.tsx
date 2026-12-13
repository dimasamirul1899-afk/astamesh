import { useState } from 'react';
import { Pause, ArrowRightLeft, Search, X } from 'lucide-react';
import { useStore } from '../lib/store';
import { Avatar, Button, EmptyState, IconButton, StatusDot, cx } from './ui';
import { fmtNumber, fmtRelative } from '../lib/format';
import type { TaskStatus } from '../lib/types';

const TASK_STATUS: Record<TaskStatus, string> = {
  submitted: 'Diajukan', working: 'Berjalan', input_required: 'Butuh masukan',
  completed: 'Selesai', failed: 'Gagal', canceled: 'Dibatalkan', rejected: 'Ditolak',
};
export const TASK_STATUS_LABEL = TASK_STATUS;
const STATUS_DOT: Record<TaskStatus, string> = {
  submitted: 'var(--text-tertiary)', working: 'var(--info)', input_required: 'var(--warning)',
  completed: 'var(--success)', failed: 'var(--danger)', canceled: 'var(--text-tertiary)', rejected: 'var(--danger)',
};

function AgentTab() {
  const s = useStore();
  const room = s.rooms.find((r) => r.id === s.activeRoomId);
  const members = s.agents.filter((a) => room?.memberIds.includes(a.id));
  return (
    <div className="space-y-3 p-3">
      {members.map((a) => (
        <section key={a.id} className="rounded-[var(--radius-card)] bg-raised p-3 shadow-card" aria-label={`Agent ${a.displayName}`}>
          <div className="flex items-center gap-2.5">
            <Avatar agent={a} size={34} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{a.displayName}</p>
              <p className="truncate text-xs text-ink-3">{a.handle} · {a.model ?? a.kind}</p>
            </div>
            <StatusDot status={a.status} pulse={a.aiState === 'streaming' || a.aiState === 'tool-calling'} />
          </div>
          <dl className="mt-3 space-y-1.5 text-[13px]">
            <div className="flex justify-between gap-2">
              <dt className="text-ink-3">Tugas aktif</dt>
              <dd className="truncate text-right font-medium">{a.currentTask ?? '—'}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-ink-3">Token hari ini</dt>
              <dd className="tnum font-medium">{fmtNumber(a.tokensToday)}</dd>
            </div>
            {a.quotaRemaining != null && (
              <div>
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-3">Kuota tersisa</dt>
                  <dd className="tnum font-medium">{a.quotaRemaining}%</dd>
                </div>
                <div className="mt-1 h-[3px] rounded-full bg-sunken" role="progressbar" aria-valuenow={a.quotaRemaining} aria-valuemin={0} aria-valuemax={100} aria-label={`Kuota ${a.displayName} tersisa ${a.quotaRemaining} persen`}>
                  <div className="h-full rounded-full" style={{ width: `${a.quotaRemaining}%`, background: a.quotaRemaining < 15 ? 'var(--warning)' : 'var(--accent)' }} />
                </div>
              </div>
            )}
          </dl>
          {a.kind !== 'human' && (
            <div className="mt-3 flex gap-2">
              <Button variant="ghost" size="sm" onClick={() => s.toast(`${a.displayName} dijeda untuk room ini.`, 'info')}>
                <Pause size={13} aria-hidden /> Jeda
              </Button>
              <Button variant="ghost" size="sm" onClick={() => void s.sendMessage(`@${a.handle.slice(1)} ambil alih tugas yang sedang berjalan`)}>
                <ArrowRightLeft size={13} aria-hidden /> Handoff ke sini
              </Button>
            </div>
          )}
        </section>
      ))}
      {members.length === 0 && <EmptyState title="Belum ada peserta" body="Undang agent ke room ini dari menu peserta." />}
    </div>
  );
}

function TasksTab() {
  const s = useStore();
  const roomTasks = s.tasks.filter((t) => t.roomId === s.activeRoomId);
  if (roomTasks.length === 0) {
    return <EmptyState title="Belum ada tugas di room ini" body="Tugas dibuat agent dari percakapan, atau Anda buat dari papan tugas." action={<Button variant="primary" onClick={() => s.setView('tasks')}>Buka papan tugas</Button>} />;
  }
  return (
    <ul className="space-y-2 p-3">
      {roomTasks.map((t) => {
        const owner = s.agentById(t.ownerId);
        return (
          <li key={t.id}>
            <button
              type="button"
              onClick={() => { s.setSelectedTaskId(t.id); s.setView('tasks'); }}
              className="w-full cursor-pointer rounded-[var(--radius-card)] bg-raised p-3 text-left shadow-card transition-colors duration-[var(--motion-fast)] hover:bg-hover"
            >
              <span className="flex items-center gap-2 text-[13px]">
                <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: STATUS_DOT[t.status] }} aria-hidden />
                <span className="font-medium text-ink-2">{TASK_STATUS[t.status]}</span>
                <span className="tnum ml-auto text-xs text-ink-3">{fmtRelative(t.updatedAt)}</span>
              </span>
              <span className="mt-1 block text-sm font-medium">{t.title}</span>
              <span className="mt-1 flex items-center gap-1.5 text-xs text-ink-3">
                <Avatar agent={owner} size={16} /> {owner?.displayName}
                {t.progress && <span className="tnum">· langkah {t.progress.done}/{t.progress.total}</span>}
              </span>
              {t.progress && (
                <span className="mt-2 block h-[3px] rounded-full bg-sunken">
                  <span className="block h-full rounded-full bg-accent" style={{ width: `${(t.progress.done / t.progress.total) * 100}%` }} />
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function MemoryTab() {
  const s = useStore();
  const [q, setQ] = useState('');
  const roomItems = s.memory.filter((m) => m.scopeLabel.includes(s.rooms.find((r) => r.id === s.activeRoomId)?.name ?? '###'));
  const items = q ? s.memory : roomItems.length ? roomItems : s.memory.slice(0, 5);
  return (
    <div className="p-3">
      <label className="sr-only" htmlFor="mem-search">Cari memori</label>
      <div className="relative">
        <Search size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" aria-hidden />
        <input
          id="mem-search"
          value={q}
          onChange={(e) => { setQ(e.target.value); void s.refreshMemory(e.target.value, 'all'); }}
          placeholder="Cari memori bersama…"
          className="h-10 w-full rounded-[var(--radius-input)] bg-sunken pr-3 pl-9 text-sm shadow-[inset_0_0_0_1px_var(--border-hairline)] outline-none placeholder:text-ink-3"
        />
      </div>
      <ul className="mt-3 space-y-2">
        {items.map((m) => (
          <li key={m.id} className="rounded-[var(--radius-card)] bg-raised p-3 shadow-card">
            <p className="flex items-center gap-2 text-xs text-ink-3">
              <span className="mono">{m.scopeLabel}</span>
              <span className="ml-auto">bukti: {m.evidenceRank === 'outcome' ? 'hasil' : m.evidenceRank === 'human' ? 'manusia' : 'agent'}</span>
            </p>
            <p className="mt-1 text-sm leading-relaxed">{m.text}</p>
            <p className="tnum mt-1.5 text-xs text-ink-3">Penting {m.importance}/10 · {fmtRelative(m.createdAt)}</p>
          </li>
        ))}
        {items.length === 0 && <EmptyState title="Tidak ada memori cocok" body="Coba kata kunci lain atau hapus pencarian." />}
      </ul>
      <Button variant="ghost" size="sm" className="mt-2" onClick={() => s.setView('memory')}>Buka penjelajah memori</Button>
    </div>
  );
}

export function RightPanel() {
  const s = useStore();
  const tabs = [
    ['agent', 'Agent'],
    ['tugas', 'Tugas'],
    ['memori', 'Memori'],
  ] as const;

  return (
    <aside
      aria-label="Panel konteks"
      className={cx(
        'fixed inset-y-0 right-0 z-40 flex w-[min(360px,92vw)] shrink-0 flex-col border-l border-line bg-canvas shadow-overlay transition-transform duration-[var(--motion-medium)]',
        'xl:static xl:w-[340px] xl:shadow-none',
        s.rightOpen ? 'translate-x-0' : 'translate-x-full xl:hidden',
      )}
    >
      <div className="flex h-14 items-center gap-1 border-b border-line px-3" role="tablist" aria-label="Tab panel kanan">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={s.rightTab === id}
            onClick={() => s.setRightTab(id)}
            className={cx(
              'min-h-10 cursor-pointer rounded-[var(--radius-button)] px-3 text-sm transition-colors duration-[var(--motion-fast)]',
              s.rightTab === id ? 'bg-accent-tint font-semibold text-accent' : 'text-ink-2 hover:bg-hover hover:text-ink',
            )}
          >
            {label}
          </button>
        ))}
        <span className="ml-auto xl:hidden">
          <IconButton label="Tutup panel" onClick={() => s.setRightOpen(false)}><X size={17} /></IconButton>
        </span>
      </div>
      <div className="scroll-area flex-1 overflow-y-auto">
        {s.rightTab === 'agent' && <AgentTab />}
        {s.rightTab === 'tugas' && <TasksTab />}
        {s.rightTab === 'memori' && <MemoryTab />}
      </div>
    </aside>
  );
}
