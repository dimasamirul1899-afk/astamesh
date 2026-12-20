// Section Jadwal pada detail agent (v0.23.0): daftar jadwal agent,
// buat/ubah/nonaktifkan/hapus, jalankan sekarang, riwayat run.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarClock, History, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import type { AgentSchedule, ScheduleInput, SchedulePattern, ScheduleRun } from '../lib/api';
import { schedulesText } from '../lib/schedules-i18n';
import { useStore } from '../lib/store';
import type { Agent } from '../lib/types';
import { Button, Chip, EmptyState, Field, inputCls } from './ui';

const t = schedulesText.id;

const textareaCls = 'w-full glass-input rounded-md px-3 py-2 font-body text-body-md text-on-surface placeholder:text-on-surface-variant outline-none transition-colors duration-[var(--motion-state)] focus:border-primary focus:ring-2 focus:ring-primary/25';

function fmtLocal(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('id-ID', {
    weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  }).format(d);
}

function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface FormState {
  name: string;
  prompt: string;
  roomId: string;
  pattern: SchedulePattern;
  timeOfDay: string;
  weekdays: number[];
  intervalMinutes: number;
  runAtLocal: string;
  timezone: string;
  endsAtLocal: string;
}

function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Jakarta';
  } catch {
    return 'Asia/Jakarta';
  }
}

function emptyForm(roomId: string): FormState {
  const d = new Date(Date.now() + 3600_000);
  return {
    name: '',
    prompt: '',
    roomId,
    pattern: 'daily',
    timeOfDay: '07:00',
    weekdays: [1],
    intervalMinutes: 60,
    runAtLocal: toLocalInput(d.toISOString()),
    timezone: browserTimezone(),
    endsAtLocal: '',
  };
}

function formFromSchedule(s: AgentSchedule): FormState {
  return {
    name: s.name,
    prompt: s.prompt,
    roomId: s.roomId,
    pattern: s.pattern,
    timeOfDay: s.timeOfDay ?? '07:00',
    weekdays: s.weekdays ?? [1],
    intervalMinutes: s.intervalMinutes ?? 60,
    runAtLocal: toLocalInput(s.runAt) || toLocalInput(new Date(Date.now() + 3600_000).toISOString()),
    timezone: s.timezone,
    endsAtLocal: toLocalInput(s.endsAt),
  };
}

export function formToInput(f: FormState): ScheduleInput {
  const base: ScheduleInput = {
    name: f.name.trim(),
    prompt: f.prompt.trim(),
    roomId: f.roomId,
    pattern: f.pattern,
    timezone: f.timezone,
    endsAt: f.endsAtLocal ? new Date(f.endsAtLocal).toISOString() : null,
  };
  if (f.pattern === 'once') base.runAt = f.runAtLocal ? new Date(f.runAtLocal).toISOString() : null;
  if (f.pattern === 'daily') base.timeOfDay = f.timeOfDay;
  if (f.pattern === 'weekly') {
    base.timeOfDay = f.timeOfDay;
    base.weekdays = f.weekdays;
  }
  if (f.pattern === 'interval') base.intervalMinutes = f.intervalMinutes;
  return base;
}

function ScheduleForm({
  initial, rooms, busy, onSave, onCancel,
}: {
  initial: FormState;
  rooms: { id: string; name: string }[];
  busy: boolean;
  onSave: (input: ScheduleInput) => void;
  onCancel: () => void;
}) {
  const [f, setF] = useState<FormState>(initial);
  const set = (patch: Partial<FormState>) => setF((prev) => ({ ...prev, ...patch }));
  const timezones = useMemo(() => {
    try {
      return Intl.supportedValuesOf('timeZone');
    } catch {
      return ['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura', 'UTC'];
    }
  }, []);
  const patterns: { value: SchedulePattern; label: string }[] = [
    { value: 'once', label: t.patternOnce },
    { value: 'daily', label: t.patternDaily },
    { value: 'weekly', label: t.patternWeekly },
    { value: 'interval', label: t.patternInterval },
  ];
  return (
    <form
      className="space-y-4 rounded-md border border-outline-variant p-3 sm:p-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(formToInput(f));
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t.nameLabel}>
          <input className={inputCls} value={f.name} maxLength={80} placeholder={t.namePlaceholder} onChange={(e) => set({ name: e.target.value })} required />
        </Field>
        <Field label={t.roomLabel}>
          <select className={inputCls} value={f.roomId} onChange={(e) => set({ roomId: e.target.value })} required aria-label={t.roomLabel}>
            {rooms.map((r) => (
              <option key={r.id} value={r.id}>{r.name}</option>
            ))}
          </select>
        </Field>
      </div>
      <Field label={t.promptLabel}>
        <textarea className={textareaCls} rows={3} maxLength={4000} value={f.prompt} placeholder={t.promptPlaceholder} onChange={(e) => set({ prompt: e.target.value })} required />
      </Field>
      <Field label={t.patternLabel}>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t.patternLabel}>
          {patterns.map((p) => (
            <button
              key={p.value}
              type="button"
              role="radio"
              aria-checked={f.pattern === p.value}
              onClick={() => set({ pattern: p.value })}
              className={
                f.pattern === p.value
                  ? 'min-h-10 cursor-pointer rounded-full bg-primary px-3.5 font-label text-label-md text-on-primary'
                  : 'min-h-10 cursor-pointer rounded-full border border-outline-variant px-3.5 font-label text-label-md text-on-surface hover:bg-surface-container'
              }
            >
              {p.label}
            </button>
          ))}
        </div>
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        {f.pattern === 'once' && (
          <Field label={t.dateTimeLabel}>
            <input type="datetime-local" className={inputCls} value={f.runAtLocal} onChange={(e) => set({ runAtLocal: e.target.value })} required aria-label={t.dateTimeLabel} />
          </Field>
        )}
        {(f.pattern === 'daily' || f.pattern === 'weekly') && (
          <Field label={t.timeLabel}>
            <input type="time" className={inputCls} value={f.timeOfDay} onChange={(e) => set({ timeOfDay: e.target.value })} required aria-label={t.timeLabel} />
          </Field>
        )}
        {f.pattern === 'interval' && (
          <Field label={t.intervalLabel} hint={t.intervalHint}>
            <input type="number" min={15} max={43200} className={inputCls} value={f.intervalMinutes} onChange={(e) => set({ intervalMinutes: Number(e.target.value) })} required aria-label={t.intervalLabel} />
          </Field>
        )}
        <Field label={t.timezoneLabel}>
          <select className={inputCls} value={f.timezone} onChange={(e) => set({ timezone: e.target.value })} aria-label={t.timezoneLabel}>
            {timezones.map((tz) => (
              <option key={tz} value={tz}>{tz}</option>
            ))}
          </select>
        </Field>
        <Field label={t.endsLabel}>
          <input type="datetime-local" className={inputCls} value={f.endsAtLocal} onChange={(e) => set({ endsAtLocal: e.target.value })} aria-label={t.endsLabel} />
        </Field>
      </div>
      {f.pattern === 'weekly' && (
        <Field label={t.daysLabel}>
          <div className="flex flex-wrap gap-1.5">
            {t.weekdays.map((label, day) => {
              const on = f.weekdays.includes(day);
              return (
                <button
                  key={label}
                  type="button"
                  aria-pressed={on}
                  onClick={() => set({ weekdays: on ? f.weekdays.filter((d) => d !== day) : [...f.weekdays, day].sort() })}
                  className={
                    on
                      ? 'min-h-10 min-w-11 cursor-pointer rounded-full bg-primary px-2.5 font-label text-label-md text-on-primary'
                      : 'min-h-10 min-w-11 cursor-pointer rounded-full border border-outline-variant px-2.5 font-label text-label-md text-on-surface hover:bg-surface-container'
                  }
                >
                  {label}
                </button>
              );
            })}
          </div>
        </Field>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>{t.save}</Button>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>{t.cancel}</Button>
      </div>
    </form>
  );
}

function RunHistory({ scheduleId }: { scheduleId: string }) {
  const s = useStore();
  const [runs, setRuns] = useState<ScheduleRun[] | null>(null);
  useEffect(() => {
    let alive = true;
    s.client.listScheduleRuns(scheduleId)
      .then((r) => { if (alive) setRuns(r); })
      .catch(() => { if (alive) setRuns([]); });
    return () => { alive = false; };
  }, [s.client, scheduleId]);
  if (runs === null) return <p className="font-body text-body-sm text-on-surface-variant">…</p>;
  if (runs.length === 0) return <p className="font-body text-body-sm text-on-surface-variant">{t.historyEmpty}</p>;
  return (
    <ul className="space-y-1.5">
      {runs.map((r) => (
        <li key={r.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 font-body text-body-sm">
          <span className="font-mono text-mono-sm text-on-surface-variant tnum">{fmtLocal(r.firedAt)}</span>
          <Chip tone={r.status === 'fired' || r.status === 'completed_once' ? 'success' : r.status === 'failed' ? 'error' : 'neutral'}>
            {t.status[r.status] ?? r.status}
          </Chip>
          {r.detail && <span className="min-w-0 flex-1 text-on-surface-variant">{r.detail}</span>}
        </li>
      ))}
    </ul>
  );
}

export function ScheduleSection({ agent }: { agent: Agent }) {
  const s = useStore();
  const [schedules, setSchedules] = useState<AgentSchedule[] | null>(null);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);

  const rooms = useMemo(
    () => s.rooms.filter((r) => r.kind !== 'dm' && r.memberIds.includes(agent.id)).map((r) => ({ id: r.id, name: r.name })),
    [s.rooms, agent.id],
  );

  const reload = useCallback(async () => {
    try {
      setSchedules(await s.client.listSchedules(agent.id));
    } catch {
      s.toast(t.loadFailed, 'error');
      setSchedules([]);
    }
  }, [s, agent.id]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const save = async (input: ScheduleInput) => {
    setBusy(true);
    try {
      if (editing === 'new') {
        await s.client.createSchedule(agent.id, input);
        s.toast(t.created, 'success');
      } else if (editing) {
        await s.client.updateSchedule(editing, input);
        s.toast(t.updated, 'success');
      }
      setEditing(null);
      await reload();
    } catch (e) {
      const err = e as { message?: string };
      s.toast(err.message ?? t.saveFailed, 'error');
    } finally {
      setBusy(false);
    }
  };

  const toggleActive = async (schedule: AgentSchedule) => {
    setBusy(true);
    try {
      await s.client.updateSchedule(schedule.id, { active: !schedule.active });
      await reload();
    } catch (e) {
      s.toast((e as { message?: string }).message ?? t.saveFailed, 'error');
    } finally {
      setBusy(false);
    }
  };

  const runNow = async (schedule: AgentSchedule) => {
    setRunningId(schedule.id);
    try {
      const { run } = await s.client.runScheduleNow(schedule.id);
      s.toast(run.status === 'fired' ? t.ranNow : `${t.status[run.status] ?? run.status}${run.detail ? `: ${run.detail}` : ''}`, run.status === 'fired' ? 'success' : 'error');
      await reload();
    } catch (e) {
      s.toast((e as { message?: string }).message ?? t.saveFailed, 'error');
    } finally {
      setRunningId(null);
    }
  };

  const remove = async (schedule: AgentSchedule) => {
    setBusy(true);
    try {
      await s.client.deleteSchedule(schedule.id);
      s.toast(t.deleted, 'success');
      setConfirmDelete(null);
      await reload();
    } catch (e) {
      s.toast((e as { message?: string }).message ?? t.saveFailed, 'error');
    } finally {
      setBusy(false);
    }
  };

  const roomName = (roomId: string) => s.rooms.find((r) => r.id === roomId)?.name ?? roomId;

  return (
    <div className="space-y-3">
      {schedules === null && <p className="font-body text-body-sm text-on-surface-variant">…</p>}
      {schedules !== null && schedules.length === 0 && editing !== 'new' && (
        <EmptyState title={t.title} body={t.empty} />
      )}
      {(schedules ?? []).map((schedule) => (
        <article key={schedule.id} className="rounded-md border border-outline-variant p-3 sm:p-4" aria-label={`${t.title}: ${schedule.name}`}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2 font-label text-label-lg text-on-surface">
                <CalendarClock size={15} aria-hidden className="shrink-0 text-primary" />
                <span className="truncate">{schedule.name}</span>
                <Chip tone={schedule.active ? 'success' : 'neutral'}>{schedule.active ? t.active : t.inactive}</Chip>
              </p>
              <p className="mt-0.5 font-body text-body-sm text-on-surface-variant">
                {schedule.summary} · #{roomName(schedule.roomId)}
              </p>
              <p className="mt-0.5 font-body text-body-sm text-on-surface-variant">
                {t.nextRun}: {schedule.active ? fmtLocal(schedule.nextRunAt) : '—'}
                {' · '}
                {t.lastRun}: {schedule.lastRunAt ? `${fmtLocal(schedule.lastRunAt)} (${t.status[schedule.lastStatus ?? ''] ?? schedule.lastStatus ?? ''})` : t.neverRun}
              </p>
              <p className="mt-1 line-clamp-2 font-body text-body-sm text-on-surface">{schedule.prompt}</p>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button type="button" variant="ghost" onClick={() => void runNow(schedule)} disabled={runningId === schedule.id || busy}>
              <Play size={14} aria-hidden /> {runningId === schedule.id ? t.running : t.runNow}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setEditing(editing === schedule.id ? null : schedule.id)} disabled={busy}>
              <Pencil size={14} aria-hidden /> {t.edit}
            </Button>
            <Button type="button" variant="ghost" onClick={() => void toggleActive(schedule)} disabled={busy}>
              {schedule.active ? t.deactivate : t.activate}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setHistoryOpen(historyOpen === schedule.id ? null : schedule.id)} aria-expanded={historyOpen === schedule.id}>
              <History size={14} aria-hidden /> {t.history}
            </Button>
            {confirmDelete === schedule.id ? (
              <>
                <span className="flex items-center font-body text-body-sm text-on-surface">{t.confirmRemove}</span>
                <Button type="button" variant="danger" onClick={() => void remove(schedule)} disabled={busy}>{t.confirmYes}</Button>
                <Button type="button" variant="ghost" onClick={() => setConfirmDelete(null)} disabled={busy}>{t.cancel}</Button>
              </>
            ) : (
              <Button type="button" variant="ghost" onClick={() => setConfirmDelete(schedule.id)} disabled={busy}>
                <Trash2 size={14} aria-hidden /> {t.remove}
              </Button>
            )}
          </div>
          {editing === schedule.id && (
            <div className="mt-3">
              <ScheduleForm initial={formFromSchedule(schedule)} rooms={rooms} busy={busy} onSave={(input) => void save(input)} onCancel={() => setEditing(null)} />
            </div>
          )}
          {historyOpen === schedule.id && (
            <div className="mt-3 border-t border-outline-variant pt-3">
              <RunHistory scheduleId={schedule.id} />
            </div>
          )}
        </article>
      ))}
      {editing === 'new' ? (
        <ScheduleForm initial={emptyForm(rooms[0]?.id ?? '')} rooms={rooms} busy={busy} onSave={(input) => void save(input)} onCancel={() => setEditing(null)} />
      ) : (
        <div>
          <Button type="button" onClick={() => setEditing('new')} disabled={rooms.length === 0}>
            <Plus size={14} aria-hidden /> {t.add}
          </Button>
          {rooms.length === 0 && <p className="mt-2 font-body text-body-sm text-on-surface-variant">{t.noRooms}</p>}
        </div>
      )}
    </div>
  );
}
