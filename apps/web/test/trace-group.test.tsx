// Langkah aktivitas banyak dilipat jadi satu tombol agar pesan asli
// tidak tertimbun log; sedikit langkah tampil langsung.
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { TraceGroup } from '../src/components/MessageItem';
import type { ToolTrace } from '../src/lib/types';

function traces(n: number): ToolTrace[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `t${i}`,
    title: `Menjalankan memory.write`,
    target: `catatan ${i}`,
    status: 'ok' as const,
  }));
}

describe('TraceGroup', () => {
  it('melipat >2 langkah jadi satu tombol', () => {
    const html = renderToString(<TraceGroup traces={traces(9)} color="red" />).replace(/<!-- -->/g, '');
    expect(html).toContain('9 langkah aktivitas');
    expect(html).not.toContain('catatan 0');
  });

  it('menampilkan <=2 langkah langsung', () => {
    const html = renderToString(<TraceGroup traces={traces(2)} color="red" />);
    expect(html).toContain('catatan 0');
    expect(html).not.toContain('langkah aktivitas');
  });
});
