import { describe, expect, it, vi } from 'vitest';
import { MoveCoalescer, normalizePointer, type RemoteInputEvent } from '../src/lib/remoteInput';

describe('normalizePointer', () => {
  const rect = { left: 100, top: 50, width: 800, height: 600 };
  it('memetakan tengah video 16:9 dalam kotak 4:3 (letterbox atas-bawah)', () => {
    // Konten 800x450, offsetY = 50 + 75 = 125; tengah = (500, 350)
    expect(normalizePointer(rect, 1920, 1080, 500, 350)).toEqual({ x: 0.5, y: 0.5 });
    expect(normalizePointer(rect, 1920, 1080, 100, 125)).toEqual({ x: 0, y: 0 });
  });

  it('mengembalikan null di area letterbox', () => {
    expect(normalizePointer(rect, 1920, 1080, 500, 60)).toBeNull();
    expect(normalizePointer(rect, 1920, 1080, 50, 350)).toBeNull();
  });

  it('null bila dimensi video belum diketahui', () => {
    expect(normalizePointer(rect, 0, 0, 500, 350)).toBeNull();
  });
});

describe('MoveCoalescer', () => {
  it('mengirim move pertama seketika lalu menggabungkan sisanya (latest-wins)', () => {
    vi.useFakeTimers();
    let clock = 0;
    const sent: RemoteInputEvent[] = [];
    const c = new MoveCoalescer((e) => sent.push(e), 16, () => clock);
    c.push({ t: 'move', x: 0.1, y: 0.1 });
    clock = 4;
    c.push({ t: 'move', x: 0.2, y: 0.2 });
    clock = 8;
    c.push({ t: 'move', x: 0.3, y: 0.3 });
    expect(sent).toEqual([{ t: 'move', x: 0.1, y: 0.1 }]);
    vi.advanceTimersByTime(16);
    expect(sent).toEqual([
      { t: 'move', x: 0.1, y: 0.1 },
      { t: 'move', x: 0.3, y: 0.3 },
    ]);
    vi.useRealTimers();
  });

  it('event klik membuang move tertunda lebih dulu (urutan terjaga)', () => {
    vi.useFakeTimers();
    let clock = 0;
    const sent: RemoteInputEvent[] = [];
    const c = new MoveCoalescer((e) => sent.push(e), 16, () => clock);
    c.push({ t: 'move', x: 0.1, y: 0.1 });
    clock = 4;
    c.push({ t: 'move', x: 0.5, y: 0.5 });
    c.push({ t: 'down', b: 0 });
    expect(sent).toEqual([
      { t: 'move', x: 0.1, y: 0.1 },
      { t: 'move', x: 0.5, y: 0.5 },
      { t: 'down', b: 0 },
    ]);
    vi.useRealTimers();
  });
});
