// Pengelompokan gelembung chat: pengirim sama berurutan = satu grup,
// jeda >5 menit / ganti pengirim / ganti hari / pesan non-gelembung
// memutus grup; pemisah tanggal Hari ini/Kemarin/tanggal lengkap.
import { describe, expect, it } from 'vitest';
import { computeGroupFlags, dateSeparatorLabel, isBubbleMessage } from '../src/lib/chat-groups';
import type { Message } from '../src/lib/types';

let seq = 0;
function msg(partial: Partial<Message>): Message {
  seq++;
  return {
    id: `m${seq}`,
    roomId: 'r1',
    seq,
    senderId: 'u-a',
    kind: 'chat',
    text: 'halo',
    createdAt: '2026-12-19T08:00:00.000Z',
    ...partial,
  };
}

describe('computeGroupFlags', () => {
  it('pesan berurutan dari pengirim sama = satu grup', () => {
    const ms = [
      msg({ createdAt: '2026-12-19T08:00:00.000Z' }),
      msg({ createdAt: '2026-12-19T08:01:00.000Z' }),
      msg({ createdAt: '2026-12-19T08:02:00.000Z' }),
    ];
    const f = computeGroupFlags(ms);
    expect(f.get(ms[0].id)).toMatchObject({ groupStart: true, groupEnd: false });
    expect(f.get(ms[1].id)).toMatchObject({ groupStart: false, groupEnd: false });
    expect(f.get(ms[2].id)).toMatchObject({ groupStart: false, groupEnd: true });
  });

  it('ganti pengirim memutus grup', () => {
    const ms = [
      msg({ senderId: 'u-a', createdAt: '2026-12-19T08:00:00.000Z' }),
      msg({ senderId: 'u-b', createdAt: '2026-12-19T08:00:30.000Z' }),
    ];
    const f = computeGroupFlags(ms);
    expect(f.get(ms[0].id)?.groupEnd).toBe(true);
    expect(f.get(ms[1].id)?.groupStart).toBe(true);
  });

  it('jeda lebih dari 5 menit memutus grup', () => {
    const ms = [
      msg({ createdAt: '2026-12-19T08:00:00.000Z' }),
      msg({ createdAt: '2026-12-19T08:06:00.000Z' }),
    ];
    const f = computeGroupFlags(ms);
    expect(f.get(ms[1].id)?.groupStart).toBe(true);
  });

  it('pesan sistem/error memutus grup dan berdiri sendiri', () => {
    const ms = [
      msg({ createdAt: '2026-12-19T08:00:00.000Z' }),
      msg({ senderId: 'system', kind: 'system', createdAt: '2026-12-19T08:00:30.000Z' }),
      msg({ createdAt: '2026-12-19T08:01:00.000Z' }),
    ];
    const f = computeGroupFlags(ms);
    expect(f.get(ms[0].id)?.groupEnd).toBe(true);
    expect(f.get(ms[1].id)).toMatchObject({ groupStart: true, groupEnd: true });
    expect(f.get(ms[2].id)?.groupStart).toBe(true);
  });

  it('ganti hari memberi pemisah tanggal dan grup baru', () => {
    const ms = [
      msg({ createdAt: '2026-12-18T23:59:00.000Z' }),
      msg({ createdAt: '2026-12-19T00:01:00.000Z' }),
    ];
    const f = computeGroupFlags(ms, new Date('2026-12-19T10:00:00.000Z'));
    expect(f.get(ms[0].id)?.dateSeparator).toBeTruthy();
    expect(f.get(ms[1].id)?.dateSeparator).toBe('Hari ini');
    expect(f.get(ms[1].id)?.groupStart).toBe(true);
  });
});

describe('dateSeparatorLabel', () => {
  const now = new Date('2026-12-19T10:00:00+07:00');
  it('hari ini / kemarin / tanggal lengkap', () => {
    expect(dateSeparatorLabel('2026-12-19T08:00:00+07:00', now)).toBe('Hari ini');
    expect(dateSeparatorLabel('2026-12-18T08:00:00+07:00', now)).toBe('Kemarin');
    expect(dateSeparatorLabel('2026-12-10T08:00:00+07:00', now)).toContain('10 Desember 2026');
  });
});

describe('isBubbleMessage', () => {
  it('chat dan handoff adalah gelembung; sistem/error/pass bukan', () => {
    expect(isBubbleMessage(msg({ kind: 'chat' }))).toBe(true);
    expect(isBubbleMessage(msg({ kind: 'handoff' }))).toBe(true);
    expect(isBubbleMessage(msg({ kind: 'error' }))).toBe(false);
    expect(isBubbleMessage(msg({ senderId: 'system', kind: 'system' }))).toBe(false);
    expect(isBubbleMessage(msg({ pass: true }))).toBe(false);
    expect(isBubbleMessage(msg({ kind: 'tool_trace' }))).toBe(false);
  });
});
