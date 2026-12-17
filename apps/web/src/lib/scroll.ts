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

// ---------- virtualisasi daftar pesan (v0.17 Skala tahap 5) ----------

export interface WindowSlice {
  start: number;
  end: number; // eksklusif
  topSpacer: number;
  bottomSpacer: number;
  totalHeight: number;
}

/**
 * Hitung jendela render dari tinggi tiap item (terukur atau estimasi).
 * stick=true: jendela dijangkar ke bawah (pesan terbaru selalu terender,
 * termasuk render pertama/SSR sebelum pengukuran gulir tersedia).
 */
export function computeWindow(args: {
  heights: readonly number[];
  scrollTop: number;
  viewportHeight: number;
  overscanPx?: number;
  stick: boolean;
}): WindowSlice {
  const { heights, viewportHeight } = args;
  const overscan = args.overscanPx ?? 600;
  const totalHeight = heights.reduce((a, h) => a + h, 0);
  if (heights.length === 0) return { start: 0, end: 0, topSpacer: 0, bottomSpacer: 0, totalHeight: 0 };
  const viewport = Math.max(viewportHeight, 1);
  const rangeEnd = args.stick ? totalHeight : args.scrollTop + viewport + overscan;
  const rangeStart = args.stick ? totalHeight - viewport - overscan : args.scrollTop - overscan;
  let start = heights.length;
  let end = heights.length;
  let acc = 0;
  for (let i = 0; i < heights.length; i++) {
    const itemStart = acc;
    const itemEnd = acc + heights[i];
    if (itemEnd > rangeStart && start === heights.length) start = i;
    if (itemStart < rangeEnd) end = i + 1;
    acc = itemEnd;
  }
  if (start === heights.length) start = heights.length - 1;
  if (end <= start) end = Math.min(heights.length, start + 1);
  let topSpacer = 0;
  for (let i = 0; i < start; i++) topSpacer += heights[i];
  let rendered = 0;
  for (let i = start; i < end; i++) rendered += heights[i];
  return { start, end, topSpacer, bottomSpacer: Math.max(0, totalHeight - topSpacer - rendered), totalHeight };
}
