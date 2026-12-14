import { useEffect, useState } from 'react';
import { ShieldAlert, Check, X } from 'lucide-react';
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
      className="rounded-[var(--radius-card)] bg-raised p-4 shadow-card"
      style={{ boxShadow: 'inset 0 0 0 1px color-mix(in oklch, var(--warning) 45%, transparent), var(--shadow-card)' }}
      aria-label={`Permintaan persetujuan: ${approval.actionTitle}`}
    >
      <p className="flex items-center gap-2 text-sm font-semibold">
        <ShieldAlert size={16} className="text-warning" aria-hidden />
        Persetujuan aksi berisiko
        <span className="tnum ml-auto text-xs font-normal text-ink-3">berakhir dalam {left}</span>
      </p>
      <p className="mt-2 text-base font-medium">{approval.actionTitle}</p>
      <p className="mt-1 text-sm text-ink-2">
        Diminta oleh {requester?.displayName ?? approval.requestedBy}. Konsekuensi: {approval.consequence}
      </p>
      <p className="mono mt-2 rounded-[var(--radius-input)] bg-sunken px-2.5 py-2 text-xs break-all text-ink-2">{approval.detail}</p>
      {s.myRole === 'owner' ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="primary" disabled={busy} onClick={() => void decide(true)}>
            <Check size={15} aria-hidden /> Setujui aksi ini
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => void decide(false)}>
            <X size={15} aria-hidden /> Tolak
          </Button>
        </div>
      ) : (
        <p className="mt-3 text-sm text-ink-2">Menunggu keputusan owner workspace.</p>
      )}
      <p className="mt-2 text-xs text-ink-3">Persetujuan terikat pada aksi persis ini dan hanya dieksekusi sekali.</p>
    </section>
  );
}
