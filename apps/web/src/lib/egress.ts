// Leak-guard egress: pemetaan verdict audit 3 lapis ke chip UI dan
// ringkasan audit semua akun. Fungsi murni agar mudah dites.
import type { MuseAuditEntry, MuseEgressDetail, MuseEgressInfo, MuseEgressVerdict } from './types';

export type EgressChipTone = 'success' | 'warning' | 'error' | 'neutral';

export interface EgressChip {
  label: string;
  tone: EgressChipTone;
}

/** Chip verdict per kartu akun: Aman/Bocor/Periksa/Langsung. */
export function egressChip(verdict: MuseEgressVerdict | null): EgressChip {
  switch (verdict) {
    case 'ok':
      return { label: 'Aman', tone: 'success' };
    case 'leak':
      return { label: 'Bocor', tone: 'error' };
    case 'warn':
    case 'error':
      return { label: 'Periksa', tone: 'warning' };
    case 'direct':
      return { label: 'Langsung', tone: 'neutral' };
    default:
      return { label: 'Belum diaudit', tone: 'neutral' };
  }
}

/** Baris rincian 3 lapis untuk tooltip/detail kartu akun. */
export function egressDetailLines(detail: MuseEgressDetail | null): string[] {
  if (!detail) return [];
  const ip = (v: string | null) => v ?? '—';
  const lines = [
    `Server langsung: ${ip(detail.directIp)}`,
    `Via rute: ${ip(detail.routeIp)}`,
    `Via browser: ${ip(detail.browserIp)}`,
  ];
  if (detail.error) lines.push(detail.error);
  return lines;
}

/** Teks ringkas di bawah chip: IP egress + waktu cek terakhir. */
export function egressSummaryText(egress: MuseEgressInfo): string | null {
  if (!egress.checkedAt) return null;
  const when = new Date(egress.checkedAt).toLocaleString('id-ID');
  return egress.ip ? `Egress ${egress.ip} · dicek ${when}` : `Dicek ${when}`;
}

export interface AuditSummary {
  total: number;
  ok: number;
  leak: number;
  /** warn + error: perlu diperiksa. */
  check: number;
  direct: number;
  expired: number;
}

/** Ringkasan hasil audit semua akun untuk baris status UI. */
export function summarizeAudit(entries: MuseAuditEntry[]): AuditSummary {
  const summary: AuditSummary = { total: entries.length, ok: 0, leak: 0, check: 0, direct: 0, expired: 0 };
  for (const e of entries) {
    if (e.verdict === 'ok') summary.ok++;
    else if (e.verdict === 'leak') summary.leak++;
    else if (e.verdict === 'direct') summary.direct++;
    else summary.check++;
    if (e.sessionStatus === 'expired') summary.expired++;
  }
  return summary;
}

/** Kalimat ringkasan audit: "3 aman · 1 bocor · 1 periksa · 1 sesi kedaluwarsa". */
export function auditSummaryText(summary: AuditSummary): string {
  const parts = [
    `${summary.ok} aman`,
    `${summary.leak} bocor`,
    `${summary.check} periksa`,
  ];
  if (summary.direct > 0) parts.push(`${summary.direct} langsung`);
  if (summary.expired > 0) parts.push(`${summary.expired} sesi kedaluwarsa`);
  return parts.join(' · ');
}
