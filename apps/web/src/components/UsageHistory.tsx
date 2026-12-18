import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useStore } from '../lib/store';
import { agentDailyRows, agentTotals, dailyTotals, hasUnavailableDays, rowEstimated, rowMeasured } from '../lib/usageHistory';
import type { UsageHistory } from '../lib/types';
import { Button, Chip, EmptyState, cx } from './ui';
import { fmtNumber } from '../lib/format';

/**
 * F03: laporan pemakaian agen 7/30 hari. Dua seri berlabel (Terukur vs
 * Estimasi), hari kosong dilengkapi nol, penanda periode parsial dan
 * atribusi Muse yang belum tersedia. Cakupan: agen terdaftar di
 * workspace aktif; bukan data penagihan.
 */
export function UsageHistorySection() {
  const s = useStore();
  const [days, setDays] = useState<7 | 30>(7);
  const [agentId, setAgentId] = useState<string>('');
  const [history, setHistory] = useState<UsageHistory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setHistory(await s.client.usageHistory(days, agentId || undefined));
      setError(null);
    } catch (err) {
      const e = err as { message?: string };
      setError(e.message ?? 'Laporan pemakaian gagal dimuat.');
    } finally {
      setLoading(false);
    }
  }, [s.client, days, agentId]);

  useEffect(() => { void load(); }, [load]);

  const daily = history ? dailyTotals(history) : [];
  const perAgent = history ? agentTotals(history) : [];
  const maxDay = Math.max(1, ...daily.map((d) => d.measured + d.estimated));
  const selectedRows = history && agentId ? agentDailyRows(history, agentId) : null;

  return (
    <section aria-label="Laporan pemakaian agen" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-title text-title-md text-on-surface">Pemakaian agen</h2>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <div className="flex gap-1" role="group" aria-label="Periode">
            {([7, 30] as const).map((d) => (
              <button
                key={d}
                type="button"
                aria-pressed={days === d}
                onClick={() => setDays(d)}
                className={cx(
                  'min-h-9 cursor-pointer rounded-full px-3 transition-colors max-md:min-h-11',
                  days === d
                    ? 'bg-primary-container font-label text-label-lg text-on-primary-container'
                    : 'border border-outline-variant bg-surface font-body text-body-sm text-on-surface-variant hover:bg-surface-container',
                )}
              >
                {d} hari
              </button>
            ))}
          </div>
          <label className="sr-only" htmlFor="usage-agent">Agen</label>
          <select
            id="usage-agent"
            value={agentId}
            onChange={(e) => setAgentId(e.target.value)}
            className="h-9 glass-soft rounded-md px-2 font-body text-body-sm text-on-surface outline-none"
          >
            <option value="">Semua agen</option>
            {s.agents.map((a) => (
              <option key={a.id} value={a.id}>{a.displayName} (@{a.handle})</option>
            ))}
          </select>
          <Button variant="secondary" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={13} aria-hidden /> Muat ulang
          </Button>
        </div>
      </div>

      <p className="font-body text-body-sm text-on-surface-variant">
        Cakupan: agen yang masih terdaftar di workspace aktif, hari kalender Asia/Jakarta.
        Angka ini untuk pemantauan pemakaian, bukan data penagihan.
      </p>

      {error ? (
        <EmptyState title="Laporan gagal dimuat" body={error} action={<Button variant="secondary" onClick={() => void load()}>Coba lagi</Button>} />
      ) : !history ? (
        <p className="font-body text-body-sm text-on-surface-variant">Memuat laporan…</p>
      ) : (
        <>
          {(hasUnavailableDays(history) || history.museAttributionPartial) && (
            <p className="flex flex-wrap items-center gap-2 font-body text-body-sm text-on-surface-variant">
              <Chip tone="warning">periode parsial</Chip>
              Atribusi Muse belum tersedia untuk hari sebelum {history.museAttributedFrom ?? 'pencatatan per agen dimulai'}
              {history.museAttributionPartial ? `; ${history.museAttributedFrom} tercatat sebagian hari` : ''}.
              Data non-Muse pada hari-hari itu tetap ditampilkan apa adanya.
            </p>
          )}

          <div aria-hidden className="flex items-end gap-1" style={{ height: 120 }}>
            {daily.map((d) => (
              <div key={d.date} className="flex min-w-0 flex-1 flex-col items-center gap-1" title={`${d.date}: terukur ${fmtNumber(d.measured)}, estimasi ${fmtNumber(d.estimated)}`}>
                <div className="flex w-full flex-col justify-end" style={{ height: 96 }}>
                  <div className="w-full rounded-t-sm bg-primary/40" style={{ height: `${(d.estimated / maxDay) * 96}px` }} />
                  <div className="w-full bg-primary" style={{ height: `${(d.measured / maxDay) * 96}px` }} />
                </div>
                <span className="font-mono text-[10px] text-on-surface-variant">{d.date.slice(8)}</span>
              </div>
            ))}
          </div>
          <p className="flex flex-wrap gap-3 font-body text-body-sm text-on-surface-variant">
            <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-sm bg-primary" /> Terukur</span>
            <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-sm bg-primary/40" /> Estimasi</span>
          </p>

          <div className="overflow-x-auto">
            <table className="w-full text-left font-body text-body-sm">
              <caption className="sr-only">Pemakaian token per hari, terukur dan estimasi terpisah</caption>
              <thead>
                <tr className="text-on-surface-variant">
                  <th scope="col" className="py-1 pr-3 font-label">Tanggal</th>
                  <th scope="col" className="py-1 pr-3 font-label">Terukur</th>
                  <th scope="col" className="py-1 pr-3 font-label">Estimasi</th>
                  <th scope="col" className="py-1 pr-3 font-label">Run</th>
                  <th scope="col" className="py-1 font-label">Catatan</th>
                </tr>
              </thead>
              <tbody>
                {(selectedRows ?? daily.map((d) => ({
                  date: d.date, agentId: '', tokensIn: d.measured, tokensOut: 0,
                  estTokensIn: d.estimated, estTokensOut: 0, runs: d.runs,
                }))).map((r) => {
                  const day = daily.find((d) => d.date === r.date);
                  return (
                    <tr key={r.date} className="border-t border-outline-variant/50">
                      <td className="py-1 pr-3 font-mono tnum">{r.date}</td>
                      <td className="py-1 pr-3 tnum">{fmtNumber(rowMeasured(r))}</td>
                      <td className="py-1 pr-3 tnum">{fmtNumber(rowEstimated(r))}</td>
                      <td className="py-1 pr-3 tnum">{fmtNumber(r.runs)}</td>
                      <td className="py-1 text-on-surface-variant">
                        {day?.partial ? 'parsial' : day?.museUnavailable ? 'atribusi Muse belum tersedia' : ''}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {!agentId && perAgent.length > 0 && (
            <ul className="space-y-1" aria-label="Total per agen">
              {perAgent.map((t) => (
                <li key={t.agentId} className="flex flex-wrap items-center gap-x-3 font-body text-body-sm">
                  <span className="font-label">{s.agentById(t.agentId)?.displayName ?? 'Agen terhapus'}</span>
                  <span className="tnum">terukur {fmtNumber(t.measured)}</span>
                  <span className="tnum">estimasi {fmtNumber(t.estimated)}</span>
                  <span className="tnum">{fmtNumber(t.runs)} run</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
