// Keputusan gulir daftar pesan, dipisah sebagai fungsi murni agar bisa
// dites tanpa DOM. Aturan: ruang yang baru dibuka selalu mendarat di
// pesan terbaru; sesudah itu tampilan mengikuti bawah hanya selama
// pengguna memang menempel di bawah (tidak menarik pengguna yang
// sedang membaca pesan lama).
export const STICK_THRESHOLD_PX = 120;

export interface ScrollMetrics {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
}

export function isNearBottom(m: ScrollMetrics, threshold: number = STICK_THRESHOLD_PX): boolean {
  return m.scrollHeight - m.scrollTop - m.clientHeight < threshold;
}

export function shouldFollowToBottom(args: { stick: boolean; roomChanged: boolean }): boolean {
  return args.stick || args.roomChanged;
}
