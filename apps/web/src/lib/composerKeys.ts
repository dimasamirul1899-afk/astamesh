// Keputusan tombol keyboard composer, dipisah sebagai fungsi murni agar
// bisa dites tanpa DOM. Aturan: Enter mengirim, Shift+Enter baris baru,
// popup mention mengambil alih Enter/Tab/panah, dan komposisi IME tidak
// pernah memicu kirim/pilih (Enter saat IME = konfirmasi kandidat).
export type ComposerKeyAction =
  | 'send'
  | 'pick-mention'
  | 'mention-next'
  | 'mention-prev'
  | 'mention-close'
  | 'newline'
  | 'none';

export interface ComposerKeyEvent {
  key: string;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

export function composerKeyAction(e: ComposerKeyEvent, mentionOpen: boolean): ComposerKeyAction {
  // IME sedang menyusun teks (mis. kandidat CJK): semua tombol milik IME.
  if (e.isComposing || e.keyCode === 229) return 'none';
  if (mentionOpen) {
    if (e.key === 'ArrowDown') return 'mention-next';
    if (e.key === 'ArrowUp') return 'mention-prev';
    if (e.key === 'Enter' || e.key === 'Tab') return 'pick-mention';
    if (e.key === 'Escape') return 'mention-close';
  }
  if (e.key === 'Enter') return e.shiftKey ? 'newline' : 'send';
  return 'none';
}
