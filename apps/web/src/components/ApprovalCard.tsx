import { useEffect, useState } from 'react';
import { Check, TriangleAlert } from 'lucide-react';
import type { Approval } from '../lib/types';
import { useStore } from '../lib/store';
import { Button } from './ui';
import { fmtCountdown } from '../lib/format';

export function ApprovalCard({ approval }: { approval: Approval }) {
  const s = useStore();
  const [left, setLeft] = useState(() => fmtCountdown(approval.expiresAt));
  const [busy, setBusy] = useState(false);
  const requester = s.agentById(approval.requestedBy);

  useEffect(() => {
    const t = setInterval(() => setLeft(fmtCountdown(approval.expiresAt)), 1000);
    return () => clearInterval(t);
  }, [approval.expiresAt]);

  const decide = async (approve: boolean) => {
    setBusy(true);
    try {
      await s.client.decideApproval(approval.id, approve);
      s.toast(approve ? 'Aksi disetujui dan akan dieksekusi sekali.' : 'Aksi ditolak.', approve ? 'success' : 'info');
      s.retryLoad();
    } catch (err) {
      const e = err as { message?: string; errorId?: string };
      s.toast(e.message ?? 'Keputusan gagal terkirim.', 'error', e.errorId);
    } finally { setBusy(false); }
  };

  if (approval.status !== 'pending') return null;

  return (
    <section
      className="flex flex-col gap-3 rounded-md border border-warning bg-surface-container-low p-4"
      aria-label={`Permintaan persetujuan: ${approval.actionTitle}`}
    >
      <header className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2">
          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm bg-warning-container text-on-warning-container">
            <TriangleAlert size={16} aria-hidden />
          </span>
          <h3 className="truncate font-label text-label-lg text-on-surface">
            Persetujuan Diperlukan: {approval.actionTitle}
          </h3>
        </span>
        <span className="shrink-0 font-mono text-mono-sm text-warning tnum">Kedaluwarsa {left}</span>
      </header>

      <div className="flex flex-col gap-2">
        <code className="block overflow-x-auto rounded-sm border border-outline-variant bg-surface px-3 py-2 font-mono text-mono-sm break-all text-on-surface">
          {approval.detail}
        </code>
        <p className="font-body text-body-sm text-on-surface-variant">
          <strong className="text-on-surface">Pratinjau konsekuensi:</strong> {approval.consequence}
        </p>
        <p className="font-body text-body-sm text-on-surface-variant">
          Diminta oleh {requester?.displayName ?? approval.requestedBy} ({requester?.handle ?? approval.requestedBy}).
          Persetujuan terikat pada aksi persis ini dan hanya dieksekusi sekali.
        </p>
      </div>

      {s.myRole === 'owner' ? (
        <footer className="flex flex-wrap items-center gap-2 pt-1">
          <Button variant="primary" size="sm" disabled={busy} onClick={() => void decide(true)}>
            <Check size={14} aria-hidden /> Setujui Sekali
          </Button>
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => void decide(false)}>
            Tolak
          </Button>
        </footer>
      ) : (
        <p className="font-body text-body-sm text-on-surface-variant">Menunggu keputusan owner workspace.</p>
      )}
    </section>
  );
}
