// B10/F03 web: pemetaan laporan pemakaian, penanda parsial, dan
// pencocokan event memori dengan pencarian aktif.
import { describe, expect, it } from 'vitest';
import { agentDailyRows, agentTotals, dailyTotals, dateRange, hasUnavailableDays } from '../src/lib/usageHistory';
import { memoryItemMatchesSearch } from '../src/lib/store';
import type { ContextItem, UsageHistory } from '../src/lib/types';

function history(partial: Partial<UsageHistory>): UsageHistory {
  return {
    timeZone: 'Asia/Jakarta',
    from: '2026-12-09',
    to: '2026-12-15',
    museAttributedFrom: '2026-12-12',
    museAttributionPartial: true,
    rows: [
      { date: '2026-12-15', agentId: 'a-1', tokensIn: 800, tokensOut: 200, estTokensIn: 40, estTokensOut: 60, runs: 2 },
      { date: '2026-12-12', agentId: 'a-1', tokensIn: 10, tokensOut: 0, estTokensIn: 5, estTokensOut: 5, runs: 1 },
      { date: '2026-12-10', agentId: 'a-2', tokensIn: 7, tokensOut: 3, estTokensIn: 0, estTokensOut: 0, runs: 1 },
    ],
    ...partial,
  };
}

describe('F03 pemetaan laporan', () => {
  it('hari kosong dilengkapi nol pada periode penuh', () => {
    const daily = dailyTotals(history({}));
    expect(daily).toHaveLength(7);
    expect(daily.map((d) => d.date)).toEqual(dateRange('2026-12-09', '2026-12-15'));
    const empty = daily.find((d) => d.date === '2026-12-13')!;
    expect(empty.measured).toBe(0);
    expect(empty.estimated).toBe(0);
    expect(empty.runs).toBe(0);
  });

  it('dua seri terpisah: terukur vs estimasi', () => {
    const daily = dailyTotals(history({}));
    const last = daily[daily.length - 1];
    expect(last.measured).toBe(1000);
    expect(last.estimated).toBe(100);
    expect(last.runs).toBe(2);
  });

  it('penanda parsial dan atribusi belum tersedia', () => {
    const daily = dailyTotals(history({}));
    expect(daily.find((d) => d.date === '2026-12-11')!.museUnavailable).toBe(true);
    expect(daily.find((d) => d.date === '2026-12-12')!.partial).toBe(true);
    expect(daily.find((d) => d.date === '2026-12-12')!.museUnavailable).toBe(false);
    expect(daily.find((d) => d.date === '2026-12-15')!.museUnavailable).toBe(false);
    expect(hasUnavailableDays(history({}))).toBe(true);
    expect(hasUnavailableDays(history({ museAttributedFrom: '2026-12-09' }))).toBe(false);
    expect(hasUnavailableDays(history({ museAttributedFrom: null }))).toBe(true);
  });

  it('total per agen dan baris harian per agen', () => {
    const h = history({});
    const totals = agentTotals(h);
    expect(totals[0].agentId).toBe('a-1');
    expect(totals[0].measured).toBe(1010);
    expect(totals[0].estimated).toBe(110);
    const rows = agentDailyRows(h, 'a-2');
    expect(rows).toHaveLength(7);
    expect(rows.find((r) => r.date === '2026-12-10')!.tokensIn).toBe(7);
    expect(rows.find((r) => r.date === '2026-12-11')!.runs).toBe(0);
  });

  it('rentang tanggal melewati pergantian tahun', () => {
    expect(dateRange('2026-12-30', '2027-01-02')).toEqual([
      '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02',
    ]);
  });
});

function item(partial: Partial<ContextItem>): ContextItem {
  return {
    id: 'm-1', scope: 'room', scopeLabel: '/room/r-1', kind: 'fact',
    text: 'Keputusan deploy hari Jumat', evidenceRank: 'agent', importance: 5,
    keywords: ['deploy'], createdAt: '2026-12-16T00:00:00.000Z', feedback: null,
    ...partial,
  };
}

describe('B10 event memori vs pencarian aktif', () => {
  it('tanpa pencarian aktif semua catatan masuk', () => {
    expect(memoryItemMatchesSearch(item({}), '', 'all')).toBe(true);
  });

  it('kategori tidak cocok tidak mencemari hasil', () => {
    expect(memoryItemMatchesSearch(item({ scope: 'global' }), '', 'room')).toBe(false);
    expect(memoryItemMatchesSearch(item({ scope: 'room' }), '', 'room')).toBe(true);
  });

  it('istilah kueri memakai semantik OR seperti FTS', () => {
    expect(memoryItemMatchesSearch(item({}), 'deploy', 'all')).toBe(true);
    expect(memoryItemMatchesSearch(item({}), 'zzzznomatch', 'all')).toBe(false);
    expect(memoryItemMatchesSearch(item({}), 'zzzznomatch deploy', 'all')).toBe(true);
    expect(memoryItemMatchesSearch(item({ keywords: ['rilis'] }), 'rilis', 'all')).toBe(true);
  });

  it('kueri tanpa istilah yang bisa dicari tidak menerima event', () => {
    expect(memoryItemMatchesSearch(item({}), 'a !', 'all')).toBe(false);
  });
});
