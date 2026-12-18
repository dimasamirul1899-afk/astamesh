import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, FileText, Play, Plus, ShieldCheck, X } from 'lucide-react';
import { useStore } from '../lib/store';
import { Avatar, Button, Chip, Field, IconButton, inputCls } from './ui';
import { TASK_STATUS_LABEL } from './RightPanel';
import { fmtRelative } from '../lib/format';
import type { Task, TaskStatus } from '../lib/types';

const COLUMNS: { key: string; label: string; statuses: TaskStatus[] }[] = [
  { key: 'submitted', label: 'Belum mulai', statuses: ['submitted'] },
  { key: 'working', label: 'Berjalan', statuses: ['working'] },
  { key: 'input_required', label: 'Menunggu verifikasi', statuses: ['input_required'] },
  { key: 'completed', label: 'Selesai', statuses: ['completed'] },
  { key: 'canceled', label: 'Dibatalkan', statuses: ['canceled', 'failed', 'rejected'] },
];

const DOT: Record<TaskStatus, string> = {
  submitted: 'var(--outline)', working: 'var(--primary)', input_required: 'var(--warning)',
  completed: 'var(--success)', failed: 'var(--error)', canceled: 'var(--outline)', rejected: 'var(--error)',
};

function statusChip(status: TaskStatus) {
  if (status === 'completed') return <Chip tone="success"><CheckCircle2 size={12} aria-hidden /> Selesai</Chip>;
  if (status === 'failed' || status === 'rejected') return <Chip tone="error">Gagal</Chip>;
  if (status === 'canceled') return <Chip tone="neutral">Dibatalkan</Chip>;
  if (status === 'input_required') return <Chip tone="warning">Menunggu verifikasi</Chip>;
  if (status === 'working') return <Chip tone="primary">Dikerjakan</Chip>;
  return <Chip tone="neutral">Belum mulai</Chip>;
}

function TaskCard({ task }: { task: Task }) {
  const s = useStore();
  const owner = s.agentById(task.ownerId);
  const verifier = task.verifierId ? s.agentById(task.verifierId) : undefined;
  const ownerLabel = owner?.displayName ?? (task.ownerId ? 'Agent terhapus' : 'Belum ditugaskan');
  const verifierLabel = task.verifierId ? (verifier?.displayName ?? 'Agent terhapus') : null;
  return (
    <button
      type="button"
      onClick={() => s.setSelectedTaskId(task.id)}
      className="w-full cursor-pointer glass-card rounded-lg p-3 text-left transition-colors duration-[var(--motion-state)] hover:border-outline"
      aria-label={`Tugas: ${task.title}, status ${TASK_STATUS_LABEL[task.status]}`}
    >
      <span className="font-mono text-mono-sm text-on-surface-variant">{task.id.slice(0, 8).toUpperCase()}</span>
      <span className="mt-0.5 block font-label text-label-lg text-on-surface">{task.title}</span>
      <span className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-body text-body-sm text-on-surface-variant">
        <Avatar agent={owner} size={16} /> <span className="whitespace-nowrap">{ownerLabel}</span>
        {verifierLabel && <span className="whitespace-nowrap">· verifier {verifierLabel}</span>}
      </span>
      {task.progress && (
        <>
          <span className="mt-2 block font-mono text-mono-sm text-on-surface-variant tnum">Langkah {task.progress.done} dari {task.progress.total}</span>
          <span className="mt-1 block h-2 overflow-hidden rounded-full bg-surface-container-high">
            <span className="block h-full rounded-full bg-primary" style={{ width: `${(task.progress.done / task.progress.total) * 100}%` }} />
          </span>
        </>
      )}
      {task.evidence.length > 0 && (
        <span className="mt-1.5 flex items-center gap-1 font-body text-body-sm text-on-surface-variant">
          <FileText size={12} aria-hidden /> {task.evidence.length} bukti
        </span>
      )}
      <span className="mt-2 block font-mono text-mono-sm text-on-surface-variant tnum">Diperbarui {fmtRelative(task.updatedAt)}</span>
    </button>
  );
}

function TaskDetail({ task }: { task: Task }) {
  const s = useStore();
  const [kind, setKind] = useState('note');
  const [payload, setPayload] = useState('');
  const [verifyNote, setVerifyNote] = useState('');
  const [busy, setBusy] = useState(false);
  const owner = s.agentById(task.ownerId);
  const verifier = task.verifierId ? s.agentById(task.verifierId) : undefined;
  const ownerLabel = owner?.displayName ?? (task.ownerId ? 'Agent terhapus' : 'Belum ditugaskan');
  const verifierLabel = task.verifierId ? (verifier?.displayName ?? 'Agent terhapus') : null;
  useEffect(() => { void s.refreshTask(task.id); }, [task.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const iAmOwner = task.ownerId === s.meId;
  const terminal = task.status === 'completed' || task.status === 'canceled';
  const canStart = task.status === 'submitted' && (!task.ownerId || iAmOwner);
  const canEvidence = !terminal && iAmOwner;
  const canSubmit = task.status === 'working' && iAmOwner && task.evidence.length > 0;
  const canVerify =
    task.status === 'input_required' && !iAmOwner && (!task.verifierId || task.verifierId === s.meId);
  const canCancel = !terminal && (iAmOwner || s.myRole === 'owner');

  const act = async (fn: () => Promise<Task>, okText: string) => {
    setBusy(true);
    try {
      const updated = await fn();
      s.upsertTask(updated);
      void s.refreshTask(task.id);
      s.toast(okText, 'success');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Aksi tugas gagal.', 'error', e.errorId);
    } finally { setBusy(false); }
  };

  const submit = async () => {
    if (!payload.trim()) return;
    setBusy(true);
    try {
      const updated = await s.client.submitEvidence(task.id, kind, payload.trim());
      s.upsertTask(updated);
      setPayload('');
      s.toast('Bukti tersimpan pada tugas.', 'success');
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal menyimpan bukti.', 'error', e.errorId);
    } finally { setBusy(false); }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" role="dialog" aria-modal="true" aria-label={`Detail tugas ${task.title}`}>
      <div className="overlay-enter max-h-[92dvh] w-full max-w-2xl overflow-y-auto glass-panel rounded-t-xl pb-[env(safe-area-inset-bottom)] sm:rounded-xl">
        <div className="sticky top-0 flex items-start gap-3 glass-panel px-5 py-4">
          <div className="min-w-0 flex-1">
            <p className="font-mono text-mono-sm text-on-surface-variant">{task.id.slice(0, 8).toUpperCase()}</p>
            <h2 className="font-headline text-headline-md text-on-surface">{task.title}</h2>
            <p className="mt-1 flex flex-wrap items-center gap-2 font-body text-body-sm text-on-surface-variant">
              {statusChip(task.status)}
              <span>Owner {ownerLabel}{verifierLabel && <> · Verifier {verifierLabel}</>}</span>
            </p>
          </div>
          <IconButton label="Tutup detail tugas" onClick={() => s.setSelectedTaskId(null)}><X size={18} /></IconButton>
        </div>

        <div className="space-y-5 px-5 py-4">
          <section aria-label="Kontrak tugas">
            <h3 className="font-label text-label-lg text-on-surface">Kontrak</h3>
            <dl className="mt-2 space-y-3 font-body text-body-md text-on-surface">
              <div>
                <dt className="font-label text-label-sm text-on-surface-variant">Masukan</dt>
                <dd className="mt-0.5">{task.contract.inputs.join(', ') || '—'}</dd>
              </div>
              <div>
                <dt className="font-label text-label-sm text-on-surface-variant">Keluaran yang diharapkan</dt>
                <dd className="mt-0.5">{task.contract.expectedOutputs.join(', ') || '—'}</dd>
              </div>
              <div>
                <dt className="font-label text-label-sm text-on-surface-variant">Kriteria penerimaan</dt>
                <dd>
                  <ul className="mt-0.5 list-disc space-y-1 pl-5">
                    {task.contract.acceptanceCriteria.map((c) => <li key={c}>{c}</li>)}
                  </ul>
                </dd>
              </div>
              {task.contract.requiredCommands && task.contract.requiredCommands.length > 0 && (
                <div>
                  <dt className="font-label text-label-sm text-on-surface-variant">Perintah wajib</dt>
                  <dd className="mt-0.5 font-mono text-mono-md">{task.contract.requiredCommands.join(' · ')}</dd>
                </div>
              )}
            </dl>
          </section>

          <section aria-label="Aksi tugas" className="flex flex-wrap gap-2">
            {canStart && (
              <Button variant="primary" disabled={busy} onClick={() => void act(() => s.client.startTask(task.id), 'Tugas dimulai.')}>
                <Play size={14} aria-hidden /> {task.ownerId ? 'Mulai tugas' : 'Ambil & mulai'}
              </Button>
            )}
            {task.status === 'working' && iAmOwner && (
              <Button variant="primary" disabled={busy || !canSubmit} onClick={() => void act(() => s.client.submitTaskForVerification(task.id), 'Tugas diajukan untuk verifikasi.')}>
                <ShieldCheck size={15} aria-hidden /> Ajukan verifikasi
              </Button>
            )}
            {canCancel && (
              <Button variant="ghost" disabled={busy} onClick={() => void act(() => s.client.cancelTask(task.id), 'Tugas dibatalkan.')}>
                Batalkan tugas
              </Button>
            )}
          </section>

          <section aria-label="Bukti pengerjaan">
            <h3 className="font-label text-label-lg text-on-surface">Bukti ({task.evidence.length})</h3>
            {task.evidence.length === 0 ? (
              <p className="mt-2 font-body text-body-sm text-on-surface-variant">Belum ada bukti. Tugas tidak bisa diajukan sebelum owner mengirim bukti.</p>
            ) : (
              <ul className="mt-2 space-y-2">
                {task.evidence.map((ev) => (
                  <li key={ev.id} className="glass-soft rounded-lg p-3">
                    <p className="flex items-center gap-2 font-label text-label-sm text-on-surface-variant">
                      <FileText size={13} aria-hidden /> {ev.kind} · {s.agentById(ev.agentId)?.displayName ?? 'Agent terhapus'} · {fmtRelative(ev.createdAt)}
                    </p>
                    <p className="mt-1.5 font-mono text-mono-md break-words whitespace-pre-wrap text-on-surface">{ev.payload}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {canEvidence && (
            <section aria-label="Kirim bukti baru" className="space-y-3">
              <h3 className="font-label text-label-lg text-on-surface">Kirim bukti</h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[180px_minmax(0,1fr)]">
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
          )}

          <section aria-label="Verifikasi" className="glass-soft rounded-lg p-3.5">
            {task.status === 'completed' ? (
              <p className="flex items-center gap-2 font-label text-label-lg text-success">
                <CheckCircle2 size={16} aria-hidden /> Terverifikasi oleh {s.agentById(task.verifiedBy ?? '')?.displayName ?? 'Agent terhapus'}
              </p>
            ) : canVerify ? (
              <>
                <Field label="Catatan verifikasi (opsional)">
                  <input value={verifyNote} onChange={(e) => setVerifyNote(e.target.value)} className={inputCls} placeholder="Alasan keputusan" />
                </Field>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button variant="primary" disabled={busy} onClick={() => void act(() => s.client.verifyTask(task.id, 'approve', verifyNote.trim() || undefined), 'Tugas terverifikasi selesai.')}>
                    <ShieldCheck size={15} aria-hidden /> Setujui — selesai
                  </Button>
                  <Button variant="secondary" disabled={busy} onClick={() => void act(() => s.client.verifyTask(task.id, 'reject', verifyNote.trim() || undefined), 'Verifikasi ditolak; tugas kembali ke owner.')}>
                    Tolak — kerjakan lagi
                  </Button>
                </div>
                <p className="mt-2 font-body text-body-sm text-on-surface-variant">Periksa bukti terhadap kriteria penerimaan sebelum memutuskan.</p>
              </>
            ) : (
              <p className="font-body text-body-sm text-on-surface-variant">
                {iAmOwner
                  ? 'Anda adalah owner tugas ini. Verifikasi harus dilakukan pihak lain.'
                  : task.status === 'input_required'
                    ? `Menunggu keputusan verifier${verifierLabel ? ` (${verifierLabel})` : ''}.`
                    : 'Verifikasi tersedia setelah owner mengajukan tugas dengan bukti.'}
              </p>
            )}
            {task.verifications.length > 0 && (
              <ul className="mt-3 space-y-1.5">
                {task.verifications.map((v) => (
                  <li key={v.id} className="font-body text-body-sm text-on-surface-variant">
                    {v.decision === 'approve' ? 'Disetujui' : 'Ditolak'} oleh {s.agentById(v.agentId)?.displayName ?? 'Agent terhapus'} · {fmtRelative(v.createdAt)}
                    {v.note ? ` — ${v.note}` : ''}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function CreateTaskDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const s = useStore();
  const [title, setTitle] = useState('');
  const [roomId, setRoomId] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [verifierId, setVerifierId] = useState('');
  const [criteria, setCriteria] = useState('');
  const [busy, setBusy] = useState(false);
  const nonHuman = s.agents.filter((a) => a.kind !== 'human');

  useEffect(() => {
    if (!open) return;
    setRoomId((cur) => cur || s.activeRoomId || s.rooms[0]?.id || '');
  }, [open, s.activeRoomId, s.rooms]);

  if (!open) return null;

  const lines = (v: string) => v.split('\n').map((x) => x.trim()).filter(Boolean);

  const submit = async () => {
    if (!title.trim() || !roomId) return;
    setBusy(true);
    try {
      const task = await s.client.createTask({
        roomId,
        title: title.trim(),
        ownerAgent: ownerId || null,
        verifierAgent: verifierId && verifierId !== ownerId ? verifierId : null,
        acceptanceCriteria: lines(criteria),
      });
      s.toast(`Tugas "${task.title}" dibuat.`, 'success');
      setTitle(''); setCriteria(''); setOwnerId(''); setVerifierId('');
      onClose();
      s.upsertTask(task);
      s.setSelectedTaskId(task.id);
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Gagal membuat tugas.', 'error', e.errorId);
    } finally { setBusy(false); }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" role="dialog" aria-modal="true" aria-label="Buat tugas baru">
      <div className="overlay-enter max-h-[92dvh] w-full max-w-lg overflow-y-auto glass-panel rounded-t-xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:rounded-xl">
        <div className="flex items-start gap-3">
          <h2 className="flex-1 font-title text-title-md text-on-surface">Tugas baru</h2>
          <IconButton label="Tutup dialog tugas baru" onClick={onClose}><X size={18} /></IconButton>
        </div>
        <form className="mt-4 space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <Field label="Judul tugas">
            <input value={title} onChange={(e) => setTitle(e.target.value)} required className={inputCls} placeholder="Contoh: Audit keamanan endpoint login" />
          </Field>
          <Field label="Ruang">
            <select value={roomId} onChange={(e) => setRoomId(e.target.value)} required className={inputCls}>
              {s.rooms.length === 0 && <option value="">Belum ada ruang</option>}
              {s.rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Owner (pengerja)">
              <select value={ownerId} onChange={(e) => setOwnerId(e.target.value)} className={inputCls}>
                <option value="">Belum ditugaskan</option>
                {nonHuman.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
              </select>
            </Field>
            <Field label="Verifier" hint="Harus berbeda dari owner.">
              <select value={verifierId} onChange={(e) => setVerifierId(e.target.value)} className={inputCls}>
                <option value="">Belum ditentukan</option>
                {nonHuman.filter((a) => a.id !== ownerId).map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
              </select>
            </Field>
          </div>
          <Field label="Kriteria penerimaan" hint="Satu kriteria per baris (opsional).">
            <textarea value={criteria} onChange={(e) => setCriteria(e.target.value)} rows={3} className={`${inputCls} h-auto py-2`} placeholder={'Tes hijau\nTidak ada regresi'} />
          </Field>
          <div className="flex gap-2">
            <Button type="submit" variant="primary" disabled={busy || !title.trim() || !roomId}>{busy ? 'Membuat…' : 'Buat tugas'}</Button>
            <Button type="button" variant="ghost" onClick={onClose}>Batalkan</Button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function TaskBoard({ openCreate, onCreateHandled }: { openCreate?: boolean; onCreateHandled?: () => void } = {}) {
  const s = useStore();
  const [createOpen, setCreateOpen] = useState(false);
  const [filterOwner, setFilterOwner] = useState('');
  const [filterVerifier, setFilterVerifier] = useState('');
  const [filterRoom, setFilterRoom] = useState('');
  const [hiddenCols, setHiddenCols] = useState<Set<string>>(new Set());
  const selected = useMemo(() => s.tasks.find((t) => t.id === s.selectedTaskId), [s.tasks, s.selectedTaskId]);
  const doneToday = s.tasks.filter((t) => t.status === 'completed').length;
  const filtered = s.tasks.filter(
    (t) =>
      (!filterOwner || t.ownerId === filterOwner) &&
      (!filterVerifier || t.verifierId === filterVerifier) &&
      (!filterRoom || t.roomId === filterRoom),
  );
  const nonHuman = s.agents.filter((a) => a.kind !== 'human');

  useEffect(() => {
    if (!openCreate) return;
    setCreateOpen(true);
    onCreateHandled?.();
  }, [openCreate, onCreateHandled]);

  return (
    <div className="scroll-area min-w-0 flex-1 overflow-y-auto">
      <div className="page-fluid py-5">
        <div className="flex flex-wrap items-end gap-x-8 gap-y-2">
          <Button variant="primary" className="ml-auto max-md:order-first max-md:ml-0" onClick={() => setCreateOpen(true)}>
            <Plus size={15} aria-hidden /> Tugas baru
          </Button>
          <div>
            <p className="font-display text-display-sm text-on-surface tnum">{doneToday}</p>
            <p className="mt-1 font-label text-label-sm text-on-surface-variant">tugas selesai</p>
          </div>
          <p className="font-body text-body-sm text-on-surface-variant tnum">{s.tasks.filter((t) => t.status === 'working').length} berjalan</p>
          <p className="font-body text-body-sm text-on-surface-variant tnum">{s.tasks.filter((t) => t.status === 'input_required').length} menunggu verifikasi</p>
          <p className="font-body text-body-sm text-on-surface-variant tnum">{s.tasks.filter((t) => t.status === 'submitted').length} belum mulai</p>
        </div>

        <div className="mt-4 flex flex-wrap items-end gap-3" aria-label="Filter tugas">
          <Field label="Owner">
            <select value={filterOwner} onChange={(e) => setFilterOwner(e.target.value)} className={inputCls}>
              <option value="">Semua owner</option>
              {nonHuman.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
            </select>
          </Field>
          <Field label="Verifier">
            <select value={filterVerifier} onChange={(e) => setFilterVerifier(e.target.value)} className={inputCls}>
              <option value="">Semua verifier</option>
              {nonHuman.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
            </select>
          </Field>
          <Field label="Ruang">
            <select value={filterRoom} onChange={(e) => setFilterRoom(e.target.value)} className={inputCls}>
              <option value="">Semua ruang</option>
              {s.rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </Field>
          <div className="flex flex-wrap gap-1.5 pb-1" aria-label="Kolom status">
            {COLUMNS.map((col) => (
              <button
                key={col.key}
                type="button"
                aria-pressed={!hiddenCols.has(col.key)}
                onClick={() => setHiddenCols((prev) => {
                  const next = new Set(prev);
                  if (next.has(col.key)) next.delete(col.key); else next.add(col.key);
                  return next;
                })}
                className={`inline-flex cursor-pointer items-center rounded-full border px-2.5 py-1 font-label text-label-sm max-md:min-h-10 ${hiddenCols.has(col.key) ? 'border-outline-variant text-on-surface-variant opacity-50' : 'border-primary text-primary'}`}
              >
                {col.label}
              </button>
            ))}
          </div>
        </div>

        <p className="mt-4 font-label text-label-sm text-on-surface-variant md:hidden">Geser untuk melihat kolom status lain →</p>
        <div className="task-grid mt-3 md:mt-5">
          {COLUMNS.filter((col) => !hiddenCols.has(col.key)).map((col) => {
            const items = filtered.filter((t) => col.statuses.includes(t.status));
            return (
              <section key={col.key} aria-label={`Kolom ${col.label}`} className="glass-soft rounded-lg p-2.5">
                <h2 className="flex items-center gap-2 px-1 pb-2 font-label text-label-lg text-on-surface">
                  <span className="inline-block h-2 w-2 rounded-full" style={{ background: DOT[col.statuses[0]] }} aria-hidden />
                  {col.label}
                  <span className="ml-auto font-mono text-mono-sm font-normal text-on-surface-variant tnum">{items.length}</span>
                </h2>
                <div className="space-y-2">
                  {items.map((t) => <TaskCard key={t.id} task={t} />)}
                  {items.length === 0 && <p className="px-1 py-3 font-body text-body-sm text-on-surface-variant">Tidak ada tugas.</p>}
                </div>
              </section>
            );
          })}
        </div>
      </div>
      {selected && <TaskDetail task={selected} />}
      <CreateTaskDialog open={createOpen} onClose={() => setCreateOpen(false)} />
    </div>
  );
}
