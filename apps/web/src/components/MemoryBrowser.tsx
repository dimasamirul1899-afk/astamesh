import { useState } from 'react';
import { BookOpen, Check, Search, X } from 'lucide-react';
import { useStore } from '../lib/store';
import { Button, Chip, EmptyState, cx } from './ui';
import { MarkdownText } from './MarkdownText';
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
    <div className="scroll-area min-w-0 flex-1 overflow-y-auto">
      <div className="page-fluid py-5">
        <div className="relative w-full max-w-2xl">
          <label className="sr-only" htmlFor="memory-q">Cari memori bersama</label>
          <Search size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-on-surface-variant" aria-hidden />
          <input
            id="memory-q"
            value={q}
            onChange={(e) => runSearch(e.target.value, scope)}
            placeholder="Cari keputusan, pelajaran, fakta…"
            className="h-11 w-full glass-input rounded-md pr-3 pl-9 font-body text-body-md text-on-surface outline-none placeholder:text-on-surface-variant focus:border-primary focus:ring-2 focus:ring-primary/25"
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
                'min-h-9 cursor-pointer rounded-full px-3 transition-colors duration-[var(--motion-state)] max-md:min-h-11',
                scope === id
                  ? 'bg-primary-container font-label text-label-lg text-on-primary-container'
                  : 'border border-outline-variant bg-surface font-body text-body-sm text-on-surface-variant hover:bg-surface-container',
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_320px] min-[1440px]:grid-cols-[minmax(0,1fr)_380px]">
          <section aria-label="Hasil memori">
            {s.memoryError ? (
              <EmptyState
                title="Pencarian memori gagal"
                body={`${s.memoryError} Hasil kosong bukan berarti tidak ada memori — coba lagi.`}
                action={<Button variant="secondary" onClick={() => runSearch(q, scope)}>Coba lagi</Button>}
              />
            ) : s.memoryHint === 'no-terms' ? (
              <EmptyState
                title="Kata pencarian terlalu pendek"
                body="Tulis kata yang lebih spesifik (lebih dari satu huruf) agar bisa dicari, misalnya nama keputusan atau topiknya."
                action={<Button variant="secondary" onClick={() => runSearch('', 'all')}>Hapus pencarian</Button>}
              />
            ) : s.memory.length === 0 ? (
              <EmptyState
                title="Tidak ada memori yang cocok"
                body={q ? `Tidak ada hasil untuk "${q}" pada scope ini. Coba kata yang lebih umum.` : 'Memori bersama masih kosong. Agent menulis memori dari hasil kerja dan keputusan room.'}
                action={q ? <Button variant="secondary" onClick={() => runSearch('', 'all')}>Hapus pencarian</Button> : undefined}
              />
            ) : (
              <ul className="card-grid">
                {s.memory.map((m) => (
                  <li key={m.id} className="glass-card rounded-lg p-4">
                    <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="font-mono text-mono-sm text-on-surface-variant">{m.scopeLabel}</span>
                      <span className="font-label text-label-sm text-on-surface-variant">{m.kind}</span>
                      <span className="ml-auto">
                        <Chip tone={m.evidenceRank === 'outcome' ? 'success' : m.evidenceRank === 'human' ? 'primary' : 'neutral'}>
                          Bukti: {RANK_LABEL[m.evidenceRank]}
                        </Chip>
                      </span>
                    </p>
                    <div className="mt-1.5 max-w-[72ch]">
                      <MarkdownText text={m.text} />
                    </div>
                    <p className="mt-2 flex flex-wrap items-center gap-x-3 font-mono text-mono-sm text-on-surface-variant tnum">
                      <span>Tingkat penting {m.importance}/10</span>
                      <span>{fmtRelative(m.createdAt)}</span>
                      {m.sourceAgentId && <span>oleh {s.agentById(m.sourceAgentId)?.displayName ?? 'Agent terhapus'}</span>}
                      {m.feedback === 'used' && <span className="text-success">pernah dipakai</span>}
                      {m.feedback === 'incorrect' && <span className="text-error">ditandai keliru</span>}
                    </p>
                    {m.keywords.length > 0 && (
                      <p className="mt-2 flex flex-wrap gap-1.5">
                        {m.keywords.map((k) => (
                          <span key={k} className="glass-soft rounded-md px-2 py-1 font-label text-label-sm text-on-surface">{k}</span>
                        ))}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-label="Knowledge bersama" className="space-y-3">
            <h2 className="flex items-center gap-2 font-title text-title-md text-on-surface">
              <BookOpen size={16} aria-hidden /> Knowledge bersama
            </h2>
            <p className="font-body text-body-sm text-on-surface-variant">Knowledge masuk ke memori bersama hanya setelah ditinjau owner.</p>
            {s.knowledge.map((k) => (
              <article key={k.id} className="glass-card rounded-lg p-3.5">
                <p className="font-label text-label-lg text-on-surface">{k.title}</p>
                <p className="mt-1 font-body text-body-sm text-on-surface-variant">{k.body}</p>
                <p className="mt-2 flex flex-wrap items-center gap-2 font-label text-label-sm text-on-surface-variant">
                  <span>Diajukan {s.agentById(k.proposedBy)?.displayName ?? 'Agent terhapus'} · {fmtRelative(k.createdAt)}</span>
                  {k.status === 'approved' ? <Chip tone="success">disetujui</Chip> : k.status === 'rejected' ? <Chip tone="error">ditolak</Chip> : <Chip tone="warning">menunggu tinjauan</Chip>}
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
              className="space-y-2 glass-soft rounded-lg p-3.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (!proposeTitle.trim() || !proposeBody.trim()) return;
                void s.client.proposeKnowledge(proposeTitle.trim(), proposeBody.trim())
                  .then(() => { s.toast('Usulan knowledge terkirim untuk ditinjau.', 'success'); setProposeTitle(''); setProposeBody(''); s.retryLoad(); })
                  .catch((err: { message?: string; errorId?: string }) => s.toast(err.message ?? 'Usulan gagal terkirim.', 'error', err.errorId));
              }}
            >
              <h3 className="font-label text-label-lg text-on-surface">Usulkan knowledge</h3>
              <label className="block">
                <span className="mb-1 block font-label text-label-lg text-on-surface">Judul</span>
                <input value={proposeTitle} onChange={(e) => setProposeTitle(e.target.value)} className="h-10 w-full glass-soft rounded-md px-3 font-body text-body-md text-on-surface outline-none placeholder:text-on-surface-variant focus:border-primary focus:ring-2 focus:ring-primary/25" placeholder="Contoh: Runbook deploy bot" />
              </label>
              <label className="block">
                <span className="mb-1 block font-label text-label-lg text-on-surface">Isi</span>
                <textarea value={proposeBody} onChange={(e) => setProposeBody(e.target.value)} rows={3} className="w-full glass-input rounded-md px-3 py-2 font-body text-body-md text-on-surface outline-none placeholder:text-on-surface-variant focus:border-primary focus:ring-2 focus:ring-primary/25" placeholder="Tulis ringkas dan bisa diverifikasi." />
              </label>
              <Button type="submit" variant="secondary" size="sm" disabled={!proposeTitle.trim() || !proposeBody.trim()}>Kirim usulan</Button>
            </form>
          </section>
        </div>
      </div>
    </div>
  );
}
