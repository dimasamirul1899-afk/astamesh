import type { HandoffIntent, HandoffStatus } from './types';

export const HANDOFF_STATUS_LABEL: Record<HandoffStatus, string> = {
  stored: 'Tersimpan',
  delivered: 'Terkirim',
  acknowledged: 'Diakui',
  completed: 'Selesai',
  failed: 'Gagal',
};

export const HANDOFF_INTENT_LABEL: Record<HandoffIntent, string> = {
  ask: 'Tanya — tunggu hasil',
  tell: 'Beri tahu — tanpa menunggu hasil',
  queue: 'Antre — kerjakan setelah rantai ruang selesai',
};

export function handoffStatusLabel(status: HandoffStatus): string {
  return HANDOFF_STATUS_LABEL[status];
}

export function handoffIntentLabel(intent: HandoffIntent): string {
  return HANDOFF_INTENT_LABEL[intent];
}
