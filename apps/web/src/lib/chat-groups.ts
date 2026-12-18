// Pengelompokan pesan chat untuk tampilan gelembung: pesan berurutan
// dari pengirim yang sama dalam jeda singkat menjadi satu grup
// (avatar/nama cukup di awal, cap waktu di akhir grup). Hari baru
// selalu membuka grup baru dan mendapat pemisah tanggal.
import type { Message } from './types';
import { isSystemMessage } from './message-labels';

/** Jeda maksimum antar pesan segrup (5 menit). */
export const GROUP_GAP_MS = 5 * 60_000;

export interface GroupFlags {
  /** Awal grup: tampilkan avatar + nama pengirim. */
  groupStart: boolean;
  /** Akhir grup: tampilkan cap waktu grup. */
  groupEnd: boolean;
  /** Label pemisah tanggal sebelum pesan ini, atau null. */
  dateSeparator: string | null;
}

/** Pesan yang dirender sebagai gelembung chat (bukan catatan sistem dsb). */
export function isBubbleMessage(m: Message): boolean {
  if (isSystemMessage(m)) return false;
  if (m.kind === 'error' || m.kind === 'task_update' || m.kind === 'tool_trace') return false;
  if (m.kind === 'approval_request' || m.kind === 'approval_result' || m.kind === 'memory_note') return false;
  if (m.pass === true || m.text.trim() === '[PASS]') return false;
  return true;
}

function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** "Hari ini" / "Kemarin" / tanggal lengkap (id-ID) untuk pemisah hari. */
export function dateSeparatorLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOf(now) - startOf(d)) / 86_400_000);
  if (diffDays === 0) return 'Hari ini';
  if (diffDays === 1) return 'Kemarin';
  return d.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

/**
 * Hitung bendera grup per pesan dari daftar terurut seq. Grup putus
 * bila pengirim berganti, hari berganti, jeda >5 menit, atau pesan
 * bukan gelembung (sistem/error/dll selalu berdiri sendiri).
 */
export function computeGroupFlags(messages: Message[], now = new Date()): Map<string, GroupFlags> {
  const flags = new Map<string, GroupFlags>();
  const sameGroup = (a: Message, b: Message): boolean =>
    isBubbleMessage(a) &&
    isBubbleMessage(b) &&
    a.senderId === b.senderId &&
    dayKey(a.createdAt) === dayKey(b.createdAt) &&
    Math.abs(new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()) <= GROUP_GAP_MS;

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const prev = messages[i - 1];
    const next = messages[i + 1];
    const newDay = !prev || dayKey(prev.createdAt) !== dayKey(m.createdAt);
    flags.set(m.id, {
      groupStart: !prev || !sameGroup(prev, m),
      groupEnd: !next || !sameGroup(m, next),
      dateSeparator: newDay ? dateSeparatorLabel(m.createdAt, now) : null,
    });
  }
  return flags;
}
