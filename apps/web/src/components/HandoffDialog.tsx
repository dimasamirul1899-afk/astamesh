import { useEffect, useMemo, useState } from 'react';
import { ArrowRightLeft, X } from 'lucide-react';
import { useStore } from '../lib/store';
import { Button, Field, IconButton, inputCls } from './ui';
import { HANDOFF_INTENT_LABEL } from '../lib/handoff';
import type { HandoffIntent } from '../lib/types';

const INTENTS: HandoffIntent[] = ['ask', 'tell', 'queue'];

/** F02: dialog handoff terstruktur dari pesan terpilih / panel agent. */
export function HandoffDialog() {
  const s = useStore();
  const dialog = s.handoffDialog;
  const [targetId, setTargetId] = useState('');
  const [intent, setIntent] = useState<HandoffIntent>('ask');
  const [taskId, setTaskId] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const room = dialog ? s.rooms.find((r) => r.id === dialog.roomId) : undefined;
  const source = dialog?.sourceMessageId
    ? s.messages.find((m) => m.id === dialog.sourceMessageId)
    : undefined;

  const targets = useMemo(() => {
    if (!room) return [];
    return s.agents.filter(
      (a) => a.kind !== 'human' && room.memberIds.includes(a.id) && a.id !== source?.senderId,
    );
  }, [s.agents, room, source?.senderId]);

  const roomTasks = useMemo(
    () => (dialog ? s.tasks.filter((t) => t.roomId === dialog.roomId) : []),
    [s.tasks, dialog],
  );

  useEffect(() => {
    if (!dialog) return;
    setIntent('ask');
    setTaskId('');
    setTargetId(dialog.targetAgentId ?? '');
    const src = dialog.sourceMessageId
      ? s.messages.find((m) => m.id === dialog.sourceMessageId)
      : undefined;
    setNote(src ? src.text.slice(0, 280) : '');
    // Hanya saat dialog dibuka; daftar pesan tidak perlu memicu reset.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dialog]);

  useEffect(() => {
    if (dialog && !targetId && targets.length > 0) setTargetId(targets[0].id);
  }, [dialog, targetId, targets]);

  if (!dialog || !room) return null;

  const submit = async () => {
    if (!targetId || !note.trim()) return;
    setBusy(true);
    try {
      const res = await s.createHandoff({
        roomId: dialog.roomId,
        toAgent: targetId,
        intent,
        taskId: taskId || null,
        sourceMessageId: dialog.sourceMessageId ?? null,
        text: note.trim(),
      });
      const target = s.agentById(targetId);
      if (res.approval) {
        s.toast('Handoff menunggu persetujuan.', 'info');
      } else {
        s.toast(`Handoff terkirim ke ${target?.handle ?? 'agent tujuan'}.`, 'success');
      }
      s.closeHandoffDialog();
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal mengirim handoff.', 'error', e.errorId);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" role="dialog" aria-modal="true" aria-label="Handoff ke agent lain">
      <div className="overlay-enter max-h-[92dvh] w-full max-w-lg overflow-y-auto glass-panel rounded-t-xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:rounded-xl">
        <div className="flex items-start gap-3">
          <h2 className="flex flex-1 items-center gap-2 font-title text-title-md text-on-surface">
            <ArrowRightLeft size={17} aria-hidden /> Handoff ke agent lain
          </h2>
          <IconButton label="Tutup dialog handoff" onClick={s.closeHandoffDialog}><X size={18} /></IconButton>
        </div>
        {source && (
          <p className="mt-2 glass-soft rounded-md px-3 py-2 font-body text-body-sm text-on-surface-variant">
            dari pesan: <span className="text-on-surface">{source.text.slice(0, 160)}{source.text.length > 160 ? '…' : ''}</span>
          </p>
        )}
        <form className="mt-4 space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <Field label="Agent tujuan">
            <select value={targetId} onChange={(e) => setTargetId(e.target.value)} required className={inputCls}>
              {targets.length === 0 && <option value="">Tidak ada agent lain di ruang ini</option>}
              {targets.map((a) => (
                <option key={a.id} value={a.id}>{a.displayName} ({a.handle})</option>
              ))}
            </select>
          </Field>
          <fieldset>
            <legend className="mb-1 font-label text-label-lg text-on-surface">Maksud handoff</legend>
            <div className="space-y-1.5">
              {INTENTS.map((value) => (
                <label key={value} className="flex cursor-pointer items-center gap-2 glass-soft rounded-md px-3 py-2 font-body text-body-sm text-on-surface">
                  <input
                    type="radio"
                    name="handoff-intent"
                    value={value}
                    checked={intent === value}
                    onChange={() => setIntent(value)}
                    className="h-4 w-4 shrink-0"
                  />
                  {HANDOFF_INTENT_LABEL[value]}
                </label>
              ))}
            </div>
          </fieldset>
          <Field label="Tugas terkait (opsional)">
            <select value={taskId} onChange={(e) => setTaskId(e.target.value)} className={inputCls}>
              <option value="">Tanpa tugas</option>
              {roomTasks.map((t) => (
                <option key={t.id} value={t.id}>{t.title}</option>
              ))}
            </select>
          </Field>
          <Field label="Catatan handoff">
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              required
              rows={4}
              className={`${inputCls} h-auto py-2`}
              placeholder="Jelaskan yang perlu dikerjakan agent tujuan…"
            />
          </Field>
          <div className="flex gap-2">
            <Button type="submit" variant="primary" disabled={busy || !targetId || !note.trim()}>
              {busy ? 'Mengirim…' : 'Kirim handoff'}
            </Button>
            <Button type="button" variant="ghost" onClick={s.closeHandoffDialog}>Batalkan</Button>
          </div>
        </form>
      </div>
    </div>
  );
}
