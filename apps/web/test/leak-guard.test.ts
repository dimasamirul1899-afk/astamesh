// Leak-guard UI: pemetaan verdict → chip (Aman/Bocor/Periksa/Langsung),
// baris rincian 3 lapis, dan ringkasan audit semua akun.
import { describe, expect, it } from 'vitest';
import {
  auditSummaryText,
  egressChip,
  egressDetailLines,
  egressSummaryText,
  summarizeAudit,
} from '../src/lib/egress';
import type { MuseAuditEntry, MuseEgressInfo } from '../src/lib/types';

describe('egressChip', () => {
  it('memetakan kelima verdict + belum diaudit', () => {
    expect(egressChip('ok')).toEqual({ label: 'Aman', tone: 'success' });
    expect(egressChip('leak')).toEqual({ label: 'Bocor', tone: 'error' });
    expect(egressChip('warn')).toEqual({ label: 'Periksa', tone: 'warning' });
    expect(egressChip('error')).toEqual({ label: 'Periksa', tone: 'warning' });
    expect(egressChip('direct')).toEqual({ label: 'Langsung', tone: 'neutral' });
    expect(egressChip(null)).toEqual({ label: 'Belum diaudit', tone: 'neutral' });
  });
});

describe('egressDetailLines + egressSummaryText', () => {
  const egress: MuseEgressInfo = {
    ip: '203.0.113.99',
    verdict: 'ok',
    checkedAt: '2026-12-16T03:30:00.000Z',
    detail: {
      directIp: '198.51.100.7',
      routeIp: '203.0.113.99',
      browserIp: '203.0.113.99',
      mode: 'proxy',
    },
  };

  it('rincian 3 lapis terbaca berurutan', () => {
    expect(egressDetailLines(egress.detail)).toEqual([
      'Server langsung: 198.51.100.7',
      'Via rute: 203.0.113.99',
      'Via browser: 203.0.113.99',
    ]);
  });

  it('penyebab ikut tampil; lapis kosong menjadi tanda hubung', () => {
    const lines = egressDetailLines({
      directIp: null, routeIp: '203.0.113.99', browserIp: null, mode: 'proxy', error: 'browser: timeout',
    });
    expect(lines[0]).toBe('Server langsung: —');
    expect(lines[2]).toBe('Via browser: —');
    expect(lines[3]).toBe('browser: timeout');
    expect(egressDetailLines(null)).toEqual([]);
  });

  it('ringkasan memuat IP + waktu cek; belum diaudit → null', () => {
    const text = egressSummaryText(egress);
    expect(text).toContain('Egress 203.0.113.99');
    expect(text).toContain('dicek');
    expect(egressSummaryText({ ip: null, verdict: null, checkedAt: null, detail: null })).toBeNull();
  });
});

describe('summarizeAudit + auditSummaryText', () => {
  const entry = (verdict: MuseAuditEntry['verdict'], sessionStatus: MuseAuditEntry['sessionStatus'] = 'connected'): MuseAuditEntry => ({
    id: `id-${verdict}-${sessionStatus}`,
    label: 'Akun',
    sessionStatus,
    verdict,
    egressIp: '203.0.113.99',
    elapsedMs: 10,
    detail: { directIp: null, routeIp: null, browserIp: null, mode: 'proxy' },
  });

  it('menghitung aman/bocor/periksa/langsung/kedaluwarsa', () => {
    const summary = summarizeAudit([
      entry('ok'), entry('ok'), entry('leak'), entry('warn'), entry('error'),
      entry('direct'), entry('ok', 'expired'),
    ]);
    expect(summary).toEqual({ total: 7, ok: 3, leak: 1, check: 2, direct: 1, expired: 1 });
    expect(auditSummaryText(summary)).toBe('3 aman · 1 bocor · 2 periksa · 1 langsung · 1 sesi kedaluwarsa');
  });

  it('tanpa langsung/kedaluwarsa, bagian itu tidak ditampilkan', () => {
    const summary = summarizeAudit([entry('ok'), entry('leak')]);
    expect(auditSummaryText(summary)).toBe('1 aman · 1 bocor · 0 periksa');
  });

  it('daftar kosong → semua nol', () => {
    expect(summarizeAudit([])).toEqual({ total: 0, ok: 0, leak: 0, check: 0, direct: 0, expired: 0 });
  });
});
