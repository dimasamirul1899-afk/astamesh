import { describe, expect, it } from 'vitest';
import { mapHandoff } from '../src/lib/api';
import { handoffIntentLabel, handoffStatusLabel } from '../src/lib/handoff';

describe('mapHandoff', () => {
  it('memetakan payload server lengkap', () => {
    const h = mapHandoff({
      id: 'h1',
      fromAgent: 'a1',
      toAgent: 'a2',
      intent: 'queue',
      taskId: 't1',
      messageId: 'm9',
      sourceMessageId: 'm3',
      status: 'delivered',
      resultMessageId: null,
      createdAt: '2026-12-16T02:00:00.000Z',
      completedAt: null,
    }, 'room-1');
    expect(h).toEqual({
      id: 'h1',
      roomId: 'room-1',
      fromAgent: 'a1',
      toAgent: 'a2',
      intent: 'queue',
      taskId: 't1',
      messageId: 'm9',
      sourceMessageId: 'm3',
      status: 'delivered',
      resultMessageId: null,
      createdAt: '2026-12-16T02:00:00.000Z',
      completedAt: null,
    });
  });

  it('nilai tak dikenal jatuh ke default aman', () => {
    const h = mapHandoff({ id: 'h2', intent: 'aneh', status: '???' });
    expect(h.intent).toBe('ask');
    expect(h.status).toBe('stored');
    expect(h.taskId).toBeNull();
    expect(h.sourceMessageId).toBeNull();
    expect(h.roomId).toBe('');
  });
});

describe('label handoff', () => {
  it('status diterjemahkan ke Bahasa Indonesia', () => {
    expect(handoffStatusLabel('stored')).toBe('Tersimpan');
    expect(handoffStatusLabel('delivered')).toBe('Terkirim');
    expect(handoffStatusLabel('acknowledged')).toBe('Diakui');
    expect(handoffStatusLabel('completed')).toBe('Selesai');
    expect(handoffStatusLabel('failed')).toBe('Gagal');
  });

  it('intent punya label penjelas', () => {
    expect(handoffIntentLabel('ask')).toContain('Tanya');
    expect(handoffIntentLabel('tell')).toContain('Beri tahu');
    expect(handoffIntentLabel('queue')).toContain('Antre');
  });
});
