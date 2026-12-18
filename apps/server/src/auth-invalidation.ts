// Invalidasi cache auth WS dari lapisan mutasi sesi/token.
//
// Cache auth di WsHub (TTL 5 detik) memotong query sesi per event
// fanout. Agar pencabutan tetap berlaku seketika, setiap mutasi yang
// mengakhiri atau mengubah sesi/token memancarkan predikat invalidasi
// di sini; WsHub yang berlangganan membuang entri cache yang cocok.
// Registry ini lokal per proses: instance lain terkonvergensi lewat
// TTL cache-nya (maks 5 detik).
import type { AuthContext } from './auth.js';

export type AuthInvalidationPredicate = (auth: AuthContext) => boolean;

const listeners = new Set<(pred: AuthInvalidationPredicate) => void>();

/** Daftarkan pendengar invalidasi; kembalikan fungsi berhenti. */
export function onAuthInvalidation(cb: (pred: AuthInvalidationPredicate) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Pancarkan invalidasi untuk semua konteks auth yang cocok. */
export function emitAuthInvalidation(pred: AuthInvalidationPredicate): void {
  for (const cb of listeners) {
    try {
      cb(pred);
    } catch {
      // Pendengar yang gagal tidak boleh menggagalkan mutasi sesi.
    }
  }
}
