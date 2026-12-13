import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, FileText, Play, ShieldCheck, X } from 'lucide-react';
import { useStore } from '../lib/store';
import { Avatar, Button, Field, IconButton, inputCls } from './ui';
import { TASK_STATUS_LABEL } from './RightPanel';
import { fmtRelative } from '../lib/format';
import type { Task, TaskStatus } from '../lib/types';

const COLUMNS: { status: TaskStatus; label: string }[] = [
  { status: 'submitted', label: 'Diajukan' },
  { status: 'working', label: 'Berjalan' },
  { status: 'input_required', label: 'Butuh masukan' },
  { status: 'completed', label: 'Selesai' },
  { status: 'failed', label: 'Gagal' },
];

const DOT: Record<TaskStatus, string> = {
  submitted: 'var(--text-tertiary)', working: 'var(--info)', input_required: 'var(--warning)',
  completed: 'var(--success)', failed: 'var(--danger)', canceled: 'var(--text-tertiary)', rejected: 'var(--danger)',
};

function TaskCard({ task }: { task: Task }) {
  const s = useStore();
  const owner = s.agentById(task.ownerId);
  const verifier = task.verifierId ? s.agentById(task.verifierId) : undefined;
  return (
    <button
      type="button"
      onClick={() => s.setSelectedTaskId(task.id)}
      className="w-full cursor-pointer rounded-[var(--radius-card)] bg-raised p-3 text-left shadow-card transition-colors duration-[var(--motion-fast)] hover:bg-hover"
      aria-label={`Tugas: ${task.title}, status ${TASK_STATUS_LABEL[task.status]}`}
    >
      <span className="text-sm font-medium">{task.title}</span>
      <span className="mt-2 flex items-center gap-1.5 text-xs text-ink-3">
        <Avatar agent={owner} size={16} /> {owner?.displayName}
        {verifier && <span>· verifier {verifier.displayName}</span>}
      </span>
      {task.progress && (
        <>
          <span className="tnum mt-2 block text-xs text-ink-3">Langkah {task.progress.done} dari {task.progress.total}</span>
          <span className="mt-1 block h-[3px] rounded-full bg-sunken">
            <span className="block h-full rounded-full bg-accent" style={{ width: `${(task.progress.done / task.progress.total) * 100}%` }} />
          </span>
        </>
      )}
      <span className="tnum mt-2 block text-xs text-ink-3">Diperbarui {fmtRelative(task.updatedAt)}</span>
    </button>
  );
}

function TaskDetail({ task }: { task: Task }) {
  const s = useStore();
  const [kind, setKind] = useState('note');
  const [payload, setPayload] = useState('');
  const [busy, setBusy] = useState(false);
  const owner = s.agentById(task.ownerId);
  const verifier = task.verifierId ? s.agentById(task.verifierId) : undefined;
  useEffect(() => { void s.refreshTask(task.id); }, [task.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const iAmOwner = task.ownerId === s.meId;
  const canVerify = task.status !== 'completed' && task.status !== 'failed' && !iAmOwner && task.evidence.length > 0;

  const submit = async () => {
    if (!payload.trim()) return;
    setBusy(true);
    try {
      await s.client.submitEvidence(task.id, kind, payload.trim());
      setPayload('');
      s.toast('Bukti tersimpan pada tugas.', 'success');
      s.retryLoad();
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal menyimpan bukti.', 'error', e.errorId);
    } finally { setBusy(false); }
  };

  const verify = async () => {
    setBusy(true);
    try {
      await s.client.verifyTask(task.id);
      s.toast('Tugas terverifikasi selesai.', 'success');
      s.retryLoad();
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Verifikasi gagal.', 'error', e.errorId);
    } finally { setBusy(false); }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" role="dialog" aria-modal="true" aria-label={`Detail tugas ${task.title}`}>
      <div className="overlay-enter max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-t-[var(--radius-modal)] bg-overlay shadow-overlay sm:rounded-[var(--radius-modal)]">
        <div className="sticky top-0 flex items-start gap-3 border-b border-line bg-overlay px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold tracking-[-0.01em]">{task.title}</h2>
            <p className="mt-0.5 flex items-center gap-2 text-[13px] text-ink-2">
              <span className="inline-block h-2 w-2 rounded-full" style={{ background: DOT[task.status] }} aria-hidden />
              {TASK_STATUS_LABEL[task.status]} · Owner {owner?.displayName}
              {verifier && <> · Verifier {verifier.displayName}</>}
            </p>
          </div>
          <IconButton label="Tutup detail tugas" onClick={() => s.setSelectedTaskId(null)}><X size={18} /></IconButton>
        </div>

        <div className="space-y-5 px-5 py-4">
          <section aria-label="Kontrak tugas">
            <h3 className="text-sm font-semibold">Kontrak</h3>
            <dl className="mt-2 space-y-3 text-sm">
              <div>
                <dt className="text-ink-3">Masukan</dt>
                <dd className="mt-0.5">{task.contract.inputs.join(', ') || '—'}</dd>
              </div>
              <div>
                <dt className="text-ink-3">Keluaran yang diharapkan</dt>
                <dd className="mt-0.5">{task.contract.expectedOutputs.join(', ') || '—'}</dd>
              </div>
              <div>
                <dt className="text-ink-3">Kriteria penerimaan</dt>
                <dd>
                  <ul className="mt-0.5 list-disc space-y-1 pl-5">
                    {task.contract.acceptanceCriteria.map((c) => <li key={c}>{c}</li>)}
                  </ul>
                </dd>
              </div>
              {task.contract.requiredCommands && task.contract.requiredCommands.length > 0 && (
                <div>
                  <dt className="text-ink-3">Perintah wajib</dt>
                  <dd className="mono mt-0.5 text-[13px]">{task.contract.requiredCommands.join(' · ')}</dd>
                </div>
              )}
            </dl>
          </section>

          <section aria-label="Bukti pengerjaan">
            <h3 className="text-sm font-semibold">Bukti ({task.evidence.length})</h3>
            {task.evidence.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">Belum ada bukti. Tugas tidak bisa diverifikasi sebelum owner mengirim bukti.</p>
            ) : (
              <ul className="mt-2 space-y-2">
                {task.evidence.map((ev) => (
                  <li key={ev.id} className="rounded-[var(--radius-card)] bg-sunken p-3">
                    <p className="flex items-center gap-2 text-xs text-ink-3">
                      <FileText size={13} aria-hidden /> {ev.kind} · {s.agentById(ev.agentId)?.displayName} · {fmtRelative(ev.createdAt)}
                    </p>
                    <p className="mono mt-1.5 text-[13px] break-words whitespace-pre-wrap">{ev.payload}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-label="Kirim bukti baru" className="space-y-3">
            <h3 className="text-sm font-semibold">Kirim bukti</h3>
            <div className="grid gap-3 sm:grid-cols-[180px_1fr]">
              <Field label="Jenis bukti">
                <select value={kind} onChange={(e) => setKind(e.target.value)} className={inputCls}>
                  <option value="note">Catatan</option>
                  <option value="run_output">Output perintah</option>
                  <option value="checks">Hasil cek</option>
                  <option value="file_listing">Daftar file</option>
                  <option value="excerpt">Kutipan</option>
                </select>
              </Field>
              <Field label="Isi bukti">
                <input value={payload} onChange={(e) => setPayload(e.target.value)} className={inputCls} placeholder="Contoh: 84 passed, 0 failed" />
              </Field>
            </div>
            <Button variant="secondary" disabled={busy || !payload.trim()} onClick={() => void submit()}>
              <Play size={14} aria-hidden /> Simpan bukti
            </Button>
          </section>

          <section aria-label="Verifikasi" className="rounded-[var(--radius-card)] bg-sunken p-3.5">
            {task.status === 'completed' ? (
              <p className="flex items-center gap-2 text-sm font-medium text-success">
                <CheckCircle2 size={16} aria-hidden /> Terverifikasi oleh {s.agentById(task.verifiedBy ?? '')?.displayName ?? 'verifier'}
              </p>
            ) : (
              <>
                <Button variant="primary" disabled={busy || !canVerify} onClick={() => void verify()}>
                  <ShieldCheck size={15} aria-hidden /> Verifikasi selesai
                </Button>
                <p className="mt-2 text-xs text-ink-2">
                  {iAmOwner
                    ? 'Anda adalah owner tugas ini. Verifikasi harus dilakukan agent atau manusia lain.'
                    : task.evidence.length === 0
                      ? 'Tombol aktif setelah owner mengirim minimal satu bukti.'
                      : 'Verifikasi menandai tugas selesai berdasarkan bukti di atas.'}
                </p>
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

export function TaskBoard() {
  const s = useStore();
  const selected = useMemo(() => s.tasks.find((t) => t.id === s.selectedTaskId), [s.tasks, s.selectedTaskId]);
  const doneToday = s.tasks.filter((t) => t.status === 'completed').length;

  return (
    <div className="scroll-area min-w-0 flex-1 overflow-y-auto bg-canvas">
      <div className="mx-auto max-w-[1280px] px-4 py-5 sm:px-6">
        <div className="flex flex-wrap items-end gap-x-8 gap-y-2">
          <div>
            <p className="tnum text-[28px] leading-none font-semibold tracking-[-0.02em]">{doneToday}</p>
            <p className="mt-1 text-[13px] text-ink-2">tugas selesai</p>
          </div>
          <p className="tnum text-sm text-ink-2">{s.tasks.filter((t) => t.status === 'working').length} berjalan</p>
          <p className="tnum text-sm text-ink-2">{s.tasks.filter((t) => t.status === 'input_required').length} butuh masukan</p>
          <p className="tnum text-sm text-ink-2">{s.tasks.filter((t) => t.status === 'submitted').length} diajukan</p>
        </div>

        <div className="mt-5 grid gap-4 md:grid-cols-2 xl:grid-cols-5">
          {COLUMNS.map((col) => {
            const items = s.tasks.filter((t) => t.status === col.status);
            return (
              <section key={col.status} aria-label={`Kolom ${col.label}`} className="rounded-[var(--radius-card)] bg-sunken p-2.5">
                <h2 className="flex items-center gap-2 px-1 pb-2 text-sm font-semibold">
                  <span className="inline-block h-2 w-2 rounded-full" style={{ background: DOT[col.status] }} aria-hidden />
                  {col.label}
                  <span className="tnum ml-auto text-xs font-normal text-ink-3">{items.length}</span>
                </h2>
                <div className="space-y-2">
                  {items.map((t) => <TaskCard key={t.id} task={t} />)}
                  {items.length === 0 && <p className="px-1 py-3 text-[13px] text-ink-3">Tidak ada tugas.</p>}
                </div>
              </section>
            );
          })}
        </div>
      </div>
      {selected && <TaskDetail task={selected} />}
    </div>
  );
}
