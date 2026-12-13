import { useState } from 'react';
import { BookOpen, Check, Search, X } from 'lucide-react';
import { useStore } from '../lib/store';
import { Button, EmptyState, cx } from './ui';
import { fmtRelative } from '../lib/format';

const SCOPES = [
  ['all', 'Semua scope'],
  ['global', 'Global'],
  ['room', 'Room'],
  ['agent', 'Agent'],
  ['user', 'Pengguna'],
] as const;

const RANK_LABEL = { outcome: 'hasil terverifikasi', human: 'dari manusia', agent: 'dari agent' } as const;

export function MemoryBrowser() {
  const s = useStore();
  const [q, setQ] = useState('');
  const [scope, setScope] = useState('all');
  const [proposeTitle, setProposeTitle] = useState('');
  const [proposeBody, setProposeBody] = useState('');

  const runSearch = (nextQ: string, nextScope: string) => {
    setQ(nextQ); setScope(nextScope);
    void s.refreshMemory(nextQ, nextScope);
  };

  return (
    <div className="scroll-area min-w-0 flex-1 overflow-y-auto bg-canvas">
      <div className="mx-auto max-w-[960px] px-4 py-5 sm:px-6">
        <div className="relative max-w-xl">
          <label className="sr-only" htmlFor="memory-q">Cari memori bersama</label>
          <Search size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" aria-hidden />
          <input
            id="memory-q"
            value={q}
            onChange={(e) => runSearch(e.target.value, scope)}
            placeholder="Cari keputusan, pelajaran, fakta…"
            className="h-11 w-full rounded-[var(--radius-input)] bg-raised pr-3 pl-9 text-base shadow-card outline-none placeholder:text-ink-3"
          />
        </div>

        <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Filter scope memori">
          {SCOPES.map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={scope === id}
              onClick={() => runSearch(q, id)}
              className={cx(
                'min-h-9 cursor-pointer rounded-full px-3 text-[13px] transition-colors duration-[var(--motion-fast)]',
                scope === id ? 'bg-accent-tint font-semibold text-accent' : 'bg-raised text-ink-2 shadow-card hover:bg-hover',
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="mt-5 grid gap-6 lg:grid-cols-[1fr_320px]">
          <section aria-label="Hasil memori">
            {s.memory.length === 0 ? (
              <EmptyState
                title="Tidak ada memori yang cocok"
                body={q ? `Tidak ada hasil untuk "${q}" pada scope ini. Coba kata yang lebih umum.` : 'Memori bersama masih kosong. Agent menulis memori dari hasil kerja dan keputusan room.'}
                action={q ? <Button variant="secondary" onClick={() => runSearch('', 'all')}>Hapus pencarian</Button> : undefined}
              />
            ) : (
              <ul className="space-y-2">
                {s.memory.map((m) => (
                  <li key={m.id} className="rounded-[var(--radius-card)] bg-raised p-4 shadow-card">
                    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3">
                      <span className="mono">{m.scopeLabel}</span>
                      <span>{m.kind}</span>
                      <span className="ml-auto">Bukti: {RANK_LABEL[m.evidenceRank]}</span>
                    </p>
                    <p className="mt-1.5 max-w-[72ch] text-sm leading-relaxed">{m.text}</p>
                    <p className="tnum mt-2 flex flex-wrap items-center gap-x-3 text-xs text-ink-3">
                      <span>Tingkat penting {m.importance}/10</span>
                      <span>{fmtRelative(m.createdAt)}</span>
                      {m.sourceAgentId && <span>oleh {s.agentById(m.sourceAgentId)?.displayName}</span>}
                      {m.feedback === 'used' && <span className="text-success">pernah dipakai</span>}
                      {m.feedback === 'incorrect' && <span className="text-danger">ditandai keliru</span>}
                    </p>
                    {m.keywords.length > 0 && (
                      <p className="mt-2 flex flex-wrap gap-1.5">
                        {m.keywords.map((k) => (
                          <span key={k} className="rounded-[var(--radius-input)] bg-sunken px-1.5 py-0.5 text-[11px] text-ink-2">{k}</span>
                        ))}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-label="Knowledge bersama" className="space-y-3">
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <BookOpen size={16} aria-hidden /> Knowledge bersama
            </h2>
            <p className="text-[13px] text-ink-2">Knowledge masuk ke memori bersama hanya setelah ditinjau owner.</p>
            {s.knowledge.map((k) => (
              <article key={k.id} className="rounded-[var(--radius-card)] bg-raised p-3.5 shadow-card">
                <p className="text-sm font-semibold">{k.title}</p>
                <p className="mt-1 text-[13px] leading-relaxed text-ink-2">{k.body}</p>
                <p className="mt-2 text-xs text-ink-3">
                  Diajukan {s.agentById(k.proposedBy)?.displayName} · {fmtRelative(k.createdAt)} ·{' '}
                  <span className={k.status === 'approved' ? 'text-success' : k.status === 'rejected' ? 'text-danger' : 'text-warning'}>
                    {k.status === 'approved' ? 'disetujui' : k.status === 'rejected' ? 'ditolak' : 'menunggu tinjauan'}
                  </span>
                </p>
                {k.status === 'proposed' && (
                  <div className="mt-2.5 flex gap-2">
                    <Button size="sm" variant="primary" onClick={() => void s.client.reviewKnowledge(k.id, true).then(() => s.retryLoad())}>
                      <Check size={13} aria-hidden /> Setujui
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => void s.client.reviewKnowledge(k.id, false).then(() => s.retryLoad())}>
                      <X size={13} aria-hidden /> Tolak
                    </Button>
                  </div>
                )}
              </article>
            ))}

            <form
              className="space-y-2 rounded-[var(--radius-card)] bg-sunken p-3.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (!proposeTitle.trim() || !proposeBody.trim()) return;
                void s.client.proposeKnowledge(proposeTitle.trim(), proposeBody.trim())
                  .then(() => { s.toast('Usulan knowledge terkirim untuk ditinjau.', 'success'); setProposeTitle(''); setProposeBody(''); s.retryLoad(); })
                  .catch((err: { message?: string; errorId?: string }) => s.toast(err.message ?? 'Usulan gagal terkirim.', 'error', err.errorId));
              }}
            >
              <h3 className="text-sm font-semibold">Usulkan knowledge</h3>
              <label className="block">
                <span className="mb-1 block text-[13px] font-medium">Judul</span>
                <input value={proposeTitle} onChange={(e) => setProposeTitle(e.target.value)} className="h-10 w-full rounded-[var(--radius-input)] bg-raised px-3 text-sm shadow-card outline-none" placeholder="Contoh: Runbook deploy bot" />
              </label>
              <label className="block">
                <span className="mb-1 block text-[13px] font-medium">Isi</span>
                <textarea value={proposeBody} onChange={(e) => setProposeBody(e.target.value)} rows={3} className="w-full rounded-[var(--radius-input)] bg-raised px-3 py-2 text-sm shadow-card outline-none" placeholder="Tulis ringkas dan bisa diverifikasi." />
              </label>
              <Button type="submit" variant="secondary" size="sm" disabled={!proposeTitle.trim() || !proposeBody.trim()}>Kirim usulan</Button>
            </form>
          </section>
        </div>
      </div>
    </div>
  );
}
