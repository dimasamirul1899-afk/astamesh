import { useState } from 'react';
import { ArrowRightLeft, Pause, Play, Search, UserMinus, UserPlus, X } from 'lucide-react';
import { useStore } from '../lib/store';
import { Avatar, Button, Chip, EmptyState, IconButton, StatusDot, agentColor, cx } from './ui';
import { MarkdownText } from './MarkdownText';
import { fmtNumber, fmtRelative } from '../lib/format';
import { HANDOFF_INTENT_LABEL, HANDOFF_STATUS_LABEL } from '../lib/handoff';
import type { HandoffStatus, TaskStatus } from '../lib/types';

const TASK_STATUS: Record<TaskStatus, string> = {
  submitted: 'Diajukan', working: 'Berjalan', input_required: 'Butuh masukan',
  completed: 'Selesai', failed: 'Gagal', canceled: 'Dibatalkan', rejected: 'Ditolak',
};
export const TASK_STATUS_LABEL = TASK_STATUS;
const STATUS_DOT: Record<TaskStatus, string> = {
  submitted: 'var(--outline)', working: 'var(--primary)', input_required: 'var(--warning)',
  completed: 'var(--success)', failed: 'var(--error)', canceled: 'var(--outline)', rejected: 'var(--error)',
};

function RoomSettings() {
  const s = useStore();
  const room = s.rooms.find((r) => r.id === s.activeRoomId);
  const [hopDraft, setHopDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  if (!room) return null;
  const value = hopDraft ?? String(room.hopLimit);
  const parsed = Number(value);
  const valid = Number.isInteger(parsed) && parsed >= 1 && parsed <= 20;
  const dirty = hopDraft !== null && parsed !== room.hopLimit;

  const save = async () => {
    if (!valid) return;
    setSaving(true);
    try {
      await s.updateRoomHopLimit(room.id, parsed);
      setHopDraft(null);
      s.toast(`Batas giliran agent ruang ini sekarang ${parsed}.`, 'success');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal menyimpan pengaturan ruang.', 'error', e.errorId);
    } finally { setSaving(false); }
  };

  return (
    <section className="glass-card rounded-lg p-3" aria-label="Pengaturan ruang">
      <h3 className="font-label text-label-lg text-on-surface">Pengaturan ruang</h3>
      <label className="mt-2 block font-label text-label-sm text-on-surface-variant" htmlFor="hop-limit">
        Batas giliran agent (1–20)
      </label>
      <div className="mt-1 flex items-center gap-2">
        <input
          id="hop-limit"
          type="number"
          min={1}
          max={20}
          value={value}
          onChange={(e) => setHopDraft(e.target.value)}
          className="h-10 w-24 glass-input rounded-md px-2 text-center font-mono text-mono-sm text-on-surface outline-none focus:border-primary focus:ring-2 focus:ring-primary/25"
        />
        <Button variant="secondary" disabled={!dirty || !valid || saving} onClick={() => void save()}>
          {saving ? 'Menyimpan…' : 'Simpan'}
        </Button>
      </div>
      <p className="mt-1.5 font-body text-body-sm text-on-surface-variant">
        Maksimum giliran agent beruntun dalam satu rangkaian chat sebelum rantai berhenti. Dua agent melewati giliran berturut-turut juga menghentikan rantai. Handoff tugas tidak terpengaruh batas ini.
      </p>
    </section>
  );
}

function handoffChip(status: HandoffStatus) {
  if (status === 'completed') return <Chip tone="success">{HANDOFF_STATUS_LABEL[status]}</Chip>;
  if (status === 'failed') return <Chip tone="error">{HANDOFF_STATUS_LABEL[status]}</Chip>;
  if (status === 'delivered' || status === 'acknowledged') return <Chip tone="primary">{HANDOFF_STATUS_LABEL[status]}</Chip>;
  return <Chip tone="neutral">{HANDOFF_STATUS_LABEL[status]}</Chip>;
}

function HandoffsSection() {
  const s = useStore();
  const list = s.activeRoomId ? (s.handoffs[s.activeRoomId] ?? []) : [];
  return (
    <section className="glass-card rounded-lg p-3" aria-label="Handoff ruang ini">
      <h3 className="flex items-center gap-2 font-label text-label-lg text-on-surface">
        <ArrowRightLeft size={15} aria-hidden /> Handoff
      </h3>
      {list.length === 0 ? (
        <p className="mt-1.5 font-body text-body-sm text-on-surface-variant">Belum ada handoff di ruang ini. Gunakan tombol Handoff pada pesan atau "Handoff ke sini" pada agent.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {list.map((h) => {
            const target = s.agentById(h.toAgent);
            return (
              <li key={h.id} className="glass-soft rounded-md px-3 py-2">
                <span className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-label text-label-md text-on-surface">
                    ke {target?.handle ?? 'Agent terhapus'}
                  </span>
                  {handoffChip(h.status)}
                </span>
                <span className="mt-0.5 block font-body text-body-sm text-on-surface-variant">
                  {HANDOFF_INTENT_LABEL[h.intent]} · {fmtRelative(h.createdAt)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function AgentTab() {
  const s = useStore();
  const room = s.rooms.find((r) => r.id === s.activeRoomId);
  const members = s.agents.filter((a) => room?.memberIds.includes(a.id));
  const candidates = s.agents.filter((a) => a.kind !== 'human' && !room?.memberIds.includes(a.id));
  const [busyId, setBusyId] = useState<string | null>(null);

  const invite = async (agentId: string, displayName: string) => {
    if (!room) return;
    setBusyId(agentId);
    try {
      await s.inviteAgentToRoom(room.id, agentId);
      s.toast(`${displayName} diundang ke ruang ini. Sebut @handle-nya untuk mulai.`, 'success');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal mengundang agent.', 'error', e.errorId);
    } finally { setBusyId(null); }
  };

  const togglePause = async (agentId: string, displayName: string, paused: boolean) => {
    if (!room) return;
    setBusyId(agentId);
    try {
      await s.setMemberPaused(room.id, agentId, !paused);
      s.toast(!paused ? `${displayName} dijeda untuk room ini.` : `${displayName} dilanjutkan di room ini.`, 'success');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal mengubah jeda agent.', 'error', e.errorId);
    } finally { setBusyId(null); }
  };

  const remove = async (agentId: string, displayName: string) => {
    if (!room) return;
    if (!window.confirm(`Keluarkan ${displayName} dari ruang ini? Riwayat pesannya tetap ada, tetapi ia tidak lagi menerima mention di sini.`)) return;
    setBusyId(agentId);
    try {
      await s.removeAgentFromRoom(room.id, agentId);
      s.toast(`${displayName} dikeluarkan dari ruang ini.`, 'success');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal mengeluarkan agent.', 'error', e.errorId);
    } finally { setBusyId(null); }
  };

  return (
    <div className="space-y-3 p-4">
      <RoomSettings />
      <HandoffsSection />
      {room && (
        <section className="glass-card rounded-lg p-3" aria-label="Undang agent">
          <h3 className="flex items-center gap-2 font-label text-label-lg text-on-surface">
            <UserPlus size={15} aria-hidden /> Undang agent
          </h3>
          {candidates.length === 0 ? (
            <p className="mt-1.5 font-body text-body-sm text-on-surface-variant">Semua agent workspace sudah menjadi peserta ruang ini.</p>
          ) : (
            <ul className="mt-2 space-y-1.5">
              {candidates.map((a) => (
                <li key={a.id} className="flex items-center gap-2">
                  <Avatar agent={a} size={28} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-label text-label-md text-on-surface">{a.displayName}</span>
                    <span className="block truncate font-mono text-mono-sm text-on-surface-variant">{a.handle}</span>
                  </span>
                  <Button size="sm" variant="secondary" disabled={busyId === a.id} onClick={() => void invite(a.id, a.displayName)}>
                    {busyId === a.id ? 'Mengundang…' : 'Undang'}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {members.map((a) => {
        const working = a.aiState === 'streaming' || a.aiState === 'tool-calling' || a.aiState === 'thinking';
        const paused = room?.pausedMemberIds.includes(a.id) ?? false;
        return (
          <section key={a.id} className="glass-card rounded-lg p-3" aria-label={`Agent ${a.displayName}`}>
            <div className="flex items-start gap-3">
              <Avatar agent={a} size={44} />
              <div className="min-w-0 flex-1">
                <h3 className="truncate font-title text-title-md text-on-surface">{a.displayName}</h3>
                <p className="truncate font-mono text-mono-sm" style={{ color: a.kind === 'human' ? 'var(--on-surface-variant)' : agentColor(a) }}>{a.handle}</p>
                <span className="mt-1 inline-flex flex-wrap items-center gap-1.5">
                  {working
                    ? <Chip tone="primary">Sedang bekerja</Chip>
                    : <StatusDot status={a.status} />}
                  {paused && <Chip tone="warning">Dijeda</Chip>}
                </span>
              </div>
            </div>

            <dl className="mt-3 space-y-2 glass-card rounded-lg p-3">
              <div className="flex min-w-0 items-start justify-between gap-2">
                <dt className="shrink-0 font-label text-label-sm text-on-surface-variant">Otak / Model</dt>
                <dd className="min-w-0 truncate text-right font-mono text-mono-sm text-on-surface">{a.model ?? '—'}</dd>
              </div>
              <div className="flex min-w-0 items-start justify-between gap-2">
                <dt className="shrink-0 font-label text-label-sm text-on-surface-variant">Jenis</dt>
                <dd className="font-mono text-mono-sm text-on-surface">{a.kind === 'api' ? 'API' : a.kind === 'cli' ? 'CLI lokal' : a.kind}</dd>
              </div>
              <div className="flex min-w-0 items-start justify-between gap-2">
                <dt className="shrink-0 font-label text-label-sm text-on-surface-variant">Tugas aktif</dt>
                <dd className="truncate text-right font-label text-label-sm text-on-surface">{a.currentTask ?? '—'}</dd>
              </div>
              <div className="flex min-w-0 items-start justify-between gap-2">
                <dt className="shrink-0 font-label text-label-sm text-on-surface-variant">Token hari ini</dt>
                <dd className="min-w-0 text-right font-mono text-mono-sm text-on-surface tnum">
                  {fmtNumber(a.tokensToday)}
                  {a.tokensEstimated && <span className="text-on-surface-variant"> (estimasi)</span>}
                  {a.tokensAttributionPartial && <span className="text-on-surface-variant"> (atribusi parsial)</span>}
                </dd>
              </div>
              {a.source === 'astac-free' && a.astac && (
                <>
                  <div className="flex min-w-0 items-start justify-between gap-2">
                    <dt className="shrink-0 font-label text-label-sm text-on-surface-variant">Saldo ASTAC</dt>
                    <dd className="min-w-0 text-right font-mono text-mono-sm text-on-surface tnum">
                      {a.astac.balance === null ? '—' : fmtNumber(a.astac.balance)}
                    </dd>
                  </div>
                  <div className="flex min-w-0 items-start justify-between gap-2">
                    <dt className="shrink-0 font-label text-label-sm text-on-surface-variant">Batas ASTAC hari ini</dt>
                    <dd className="min-w-0 text-right font-mono text-mono-sm text-on-surface tnum">
                      {a.astac.todayTokens === null ? '—' : `${fmtNumber(a.astac.todayTokens)} / ${fmtNumber(a.astac.cap)} token`}
                    </dd>
                  </div>
                  {a.astac.lastDebitAstac !== null && (
                    <div className="flex min-w-0 items-start justify-between gap-2">
                      <dt className="shrink-0 font-label text-label-sm text-on-surface-variant">Debit terakhir</dt>
                      <dd className="min-w-0 text-right font-mono text-mono-sm text-on-surface tnum">{fmtNumber(a.astac.lastDebitAstac)} ASTAC</dd>
                    </div>
                  )}
                </>
              )}
            </dl>

            {a.quotaRemaining != null && (
              <div className="mt-3 glass-card rounded-lg p-3">
                <div className="flex items-center justify-between">
                  <span className="font-label text-label-lg text-on-surface">Kuota Token Harian</span>
                  <span className="font-mono text-mono-sm text-on-surface-variant tnum">{100 - a.quotaRemaining}% terpakai</span>
                </div>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface-container-high" role="progressbar" aria-valuenow={100 - a.quotaRemaining} aria-valuemin={0} aria-valuemax={100} aria-label={`Kuota ${a.displayName} terpakai ${100 - a.quotaRemaining} persen`}>
                  <div className="h-full rounded-full" style={{ width: `${100 - a.quotaRemaining}%`, background: a.quotaRemaining < 15 ? 'var(--warning)' : 'var(--primary)' }} />
                </div>
                <span className="mt-1 block font-mono text-mono-sm text-on-surface-variant tnum">tersisa {a.quotaRemaining}%</span>
              </div>
            )}

            {a.card.skills.length > 0 && (
              <div className="mt-3">
                <span className="font-label text-label-sm text-on-surface-variant">Keahlian Aktif</span>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {a.card.skills.map((sk) => (
                    <span key={sk} className="glass-soft rounded-md px-2 py-1 font-label text-label-sm text-on-surface">{sk}</span>
                  ))}
                </div>
              </div>
            )}

            {a.kind !== 'human' && (
              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-outline-variant pt-3">
                <Button variant="secondary" size="sm" className="min-w-0 flex-1 basis-24" disabled={busyId === a.id} onClick={() => void togglePause(a.id, a.displayName, paused)}>
                  {paused ? <><Play size={13} aria-hidden /> Lanjutkan</> : <><Pause size={13} aria-hidden /> Jeda</>}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  className="min-w-0 flex-1 basis-24"
                  onClick={() => {
                    if (!room) return;
                    const latest = [...s.messages].filter((m) => m.roomId === room.id).sort((x, y) => y.seq - x.seq)[0];
                    s.openHandoffDialog({ roomId: room.id, targetAgentId: a.id, sourceMessageId: latest?.id });
                  }}
                >
                  <ArrowRightLeft size={13} aria-hidden /> Handoff ke sini
                </Button>
                <Button variant="ghost" size="sm" className="min-w-0 flex-1 basis-24" disabled={busyId === a.id} onClick={() => void remove(a.id, a.displayName)} aria-label={`Keluarkan ${a.displayName} dari ruang ini`}>
                  <UserMinus size={13} aria-hidden /> Keluarkan
                </Button>
              </div>
            )}
          </section>
        );
      })}
      {members.length === 0 && <EmptyState title="Belum ada peserta" body="Undang agent dari daftar Undang agent di atas agar bisa disebut di ruang ini." />}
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
              className="w-full cursor-pointer glass-card rounded-lg p-3 text-left transition-colors duration-[var(--motion-state)] hover:border-outline"
            >
              <span className="flex items-center gap-2">
                <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: STATUS_DOT[t.status] }} aria-hidden />
                <span className="font-label text-label-lg text-on-surface">{TASK_STATUS[t.status]}</span>
                <span className="ml-auto font-mono text-mono-sm text-on-surface-variant tnum">{fmtRelative(t.updatedAt)}</span>
              </span>
              <span className="mt-1 block font-label text-label-lg text-on-surface">{t.title}</span>
              <span className="mt-1 flex items-center gap-1.5 font-body text-body-sm text-on-surface-variant">
                <Avatar agent={owner} size={16} /> {owner?.displayName ?? (t.ownerId ? 'Agent terhapus' : 'Belum ditugaskan')}
                {t.progress && <span className="tnum">· langkah {t.progress.done}/{t.progress.total}</span>}
              </span>
              {t.progress && (
                <span className="mt-2 block h-2 overflow-hidden rounded-full bg-surface-container-high">
                  <span className="block h-full rounded-full bg-primary" style={{ width: `${(t.progress.done / t.progress.total) * 100}%` }} />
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
        <Search size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-on-surface-variant" aria-hidden />
        <input
          id="mem-search"
          value={q}
          onChange={(e) => { setQ(e.target.value); void s.refreshMemory(e.target.value, 'all'); }}
          placeholder="Cari memori bersama…"
          className="h-10 w-full glass-input rounded-md pr-3 pl-9 font-body text-body-md text-on-surface outline-none placeholder:text-on-surface-variant focus:border-primary focus:ring-2 focus:ring-primary/25"
        />
      </div>
      <ul className="mt-3 space-y-2">
        {items.map((m) => (
          <li key={m.id} className="glass-card rounded-lg p-3">
            <p className="flex items-center gap-2">
              <span className="font-mono text-mono-sm text-on-surface-variant">{m.scopeLabel}</span>
              <span className="ml-auto font-label text-label-sm text-on-surface-variant">bukti: {m.evidenceRank === 'outcome' ? 'hasil' : m.evidenceRank === 'human' ? 'manusia' : 'agent'}</span>
            </p>
            <div className="mt-1">
              <MarkdownText text={m.text} />
            </div>
            <p className="mt-1.5 font-mono text-mono-sm text-on-surface-variant tnum">Penting {m.importance}/10 · {fmtRelative(m.createdAt)}</p>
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
  const roomTaskCount = s.tasks.filter((t) => t.roomId === s.activeRoomId).length;
  const tabs = [
    ['agent', 'Agent'],
    ['tugas', `Tugas (${roomTaskCount})`],
    ['memori', `Memori (${s.memory.length})`],
  ] as const;

  return (
    <>
      {s.rightOpen && (
        <div className="fixed inset-0 z-30 bg-black/30 min-[1440px]:hidden" onClick={() => s.setRightOpen(false)} aria-hidden />
      )}
      <aside
        aria-label="Panel konteks"
        className={cx(
          'fixed inset-y-0 right-0 z-40 flex w-[min(360px,92vw)] shrink-0 flex-col glass-panel transition-transform duration-[var(--motion-enter)] ease-[var(--ease-enter)]',
          'min-[1440px]:static min-[1440px]:w-[340px] min-[1440px]:shadow-none min-[1920px]:w-[380px]',
          s.rightOpen ? 'translate-x-0' : 'translate-x-full min-[1440px]:hidden',
        )}
      >
      <div className="flex h-14 items-center gap-1 border-b border-outline-variant px-3" role="tablist" aria-label="Tab panel kanan">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={s.rightTab === id}
            onClick={() => s.setRightTab(id)}
            className={cx(
              'flex-1 cursor-pointer rounded-sm px-2 py-1.5 transition-colors duration-[var(--motion-state)] max-md:min-h-11',
              s.rightTab === id
                ? 'bg-surface-container-lowest font-label text-label-lg text-on-surface shadow-sm'
                : 'font-body text-body-sm text-on-surface-variant hover:bg-surface-container',
            )}
          >
            {label}
          </button>
        ))}
        <span className="ml-auto min-[1440px]:hidden">
          <IconButton label="Tutup panel" onClick={() => s.setRightOpen(false)}><X size={17} /></IconButton>
        </span>
      </div>
      <div className="scroll-area flex-1 overflow-y-auto">
        {s.rightTab === 'agent' && <AgentTab />}
        {s.rightTab === 'tugas' && <TasksTab />}
        {s.rightTab === 'memori' && <MemoryTab />}
      </div>
      </aside>
    </>
  );
}
