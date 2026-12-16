// Helper murni untuk UI tautan Telegram + meter ASTAC (Model A).
import type { AstacMeter, TelegramLinkStatus } from './types';

export const ASTAC_FREE_SOURCE = 'astac-free';

export function linkStatusLabel(status: TelegramLinkStatus): string {
  switch (status) {
    case 'active':
      return 'Aktif';
    case 'pending':
      return 'Menunggu persetujuan admin';
    case 'disabled':
      return 'Dinonaktifkan';
    case 'disconnected':
      return 'Terputus';
    default:
      return 'Belum terhubung';
  }
}

export function linkStatusTone(status: TelegramLinkStatus): 'success' | 'warning' | 'neutral' {
  if (status === 'active') return 'success';
  if (status === 'pending' || status === 'disabled') return 'warning';
  return 'neutral';
}

/** Sisa waktu kode tautan sebagai mm:ss; null bila sudah kedaluwarsa. */
export function codeCountdown(expiresAt: string, nowMs: number): string | null {
  const left = new Date(expiresAt).getTime() - nowMs;
  if (left <= 0) return null;
  const totalSeconds = Math.ceil(left / 1000);
  const mm = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
  const ss = String(totalSeconds % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

/** Persen pemakaian batas harian (0–100); null bila meter belum diketahui. */
export function meterPercent(meter: AstacMeter | null | undefined): number | null {
  if (!meter || meter.todayTokens === null || meter.cap <= 0) return null;
  return Math.min(100, Math.round((meter.todayTokens / meter.cap) * 100));
}

export function tariffText(tariff: { tokensPerAstac: number; minChargeAstac: number; capTokens: number; bonusAstac: number }): string {
  const fmt = (n: number) => n.toLocaleString('id-ID');
  return (
    `Tarif: ${tariff.tokensPerAstac} token per ASTAC (input + output), minimum ${fmt(tariff.minChargeAstac)} ASTAC per permintaan, ` +
    `batas ${fmt(tariff.capTokens)} token per hari (reset tengah malam WIB). ` +
    `Bonus ${fmt(tariff.bonusAstac)} ASTAC diberikan saat tautan disetujui admin. ` +
    'Butuh ASTAC? Beli dengan perintah /beliastac di bot @astastore_orderbot.'
  );
}
