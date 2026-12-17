// Gulir daftar pesan: ruang yang dibuka mendarat di pesan terbaru,
// tampilan mengikuti bawah hanya selama menempel, dan tombol
// "Ke pesan terbaru" tersembunyi saat sudah di bawah.
import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { computeWindow, isNearBottom, shouldFollowToBottom } from '../src/lib/scroll';

const agent = {
  id: 'a1', handle: '@sinta', displayName: 'Sinta', hue: 200, kind: 'api',
  status: 'online', aiState: 'idle', model: 'm', brainType: 'openai-compat',
  permissionLevel: 4, tokensToday: 0,
  card: { skills: [], tags: [], capabilities: [], description: '', soul: '', instructions: '', guardrails: '' },
};

vi.mock('../src/lib/store', () => ({
  useStore: () => ({
    loading: false,
    rooms: [{ id: 'r1', name: 'Umum', memberIds: ['a1'] }],
    activeRoomId: 'r1',
    agents: [agent],
    agentById: (id: string) => (id === 'a1' ? agent : undefined),
    messages: [
      { id: 'm1', roomId: 'r1', seq: 1, senderId: 'me', kind: 'user', text: 'halo', createdAt: '2026-12-16T00:00:00Z' },
      { id: 'm2', roomId: 'r1', seq: 2, senderId: 'a1', kind: 'agent', text: 'hai juga', createdAt: '2026-12-16T00:01:00Z' },
    ],
    tasks: [],
    approvals: [],
    draftTick: 0,
    queuedCount: 0,
    meId: 'me',
    getDraft: () => ({ text: '', version: 0 }),
    setDraft: () => 1,
    sendMessage: async () => {},
    toast: () => {},
    hasOlderMessages: () => false,
    loadOlderMessages: async () => {},
    openHandoffDialog: () => {},
    setSelectedTaskId: () => {},
    setView: () => {},
    client: { stopRun: async () => {} },
  }),
}));

import { ChatView } from '../src/components/ChatView';

describe('isNearBottom', () => {
  it('tepat di bawah dan dekat bawah dianggap menempel', () => {
    expect(isNearBottom({ scrollHeight: 2000, scrollTop: 1500, clientHeight: 500 })).toBe(true);
    expect(isNearBottom({ scrollHeight: 2000, scrollTop: 1400, clientHeight: 500 })).toBe(true);
  });

  it('jauh dari bawah tidak menempel', () => {
    expect(isNearBottom({ scrollHeight: 2000, scrollTop: 0, clientHeight: 500 })).toBe(false);
    expect(isNearBottom({ scrollHeight: 2000, scrollTop: 1300, clientHeight: 500 })).toBe(false);
  });

  it('konten lebih pendek dari viewport dianggap di bawah', () => {
    expect(isNearBottom({ scrollHeight: 300, scrollTop: 0, clientHeight: 500 })).toBe(true);
  });
});

describe('shouldFollowToBottom', () => {
  it('ruang baru dibuka selalu ke bawah, walau sebelumnya tidak menempel', () => {
    expect(shouldFollowToBottom({ stick: false, roomChanged: true })).toBe(true);
    expect(shouldFollowToBottom({ stick: true, roomChanged: true })).toBe(true);
  });

  it('sesudahnya mengikuti hanya bila menempel di bawah', () => {
    expect(shouldFollowToBottom({ stick: true, roomChanged: false })).toBe(true);
    expect(shouldFollowToBottom({ stick: false, roomChanged: false })).toBe(false);
  });
});

describe('computeWindow (virtualisasi)', () => {
  const heights = Array.from({ length: 100 }, () => 100); // total 10.000

  it('stick: jendela dijangkar ke bawah, pesan terbaru selalu terender', () => {
    const w = computeWindow({ heights, scrollTop: 0, viewportHeight: 500, stick: true, overscanPx: 200 });
    expect(w.end).toBe(100);
    expect(w.bottomSpacer).toBe(0);
    expect(w.start).toBeGreaterThan(80);
    expect(w.topSpacer).toBe(w.start * 100);
  });

  it('tidak stick: jendela mengikuti scrollTop dengan overscan', () => {
    const w = computeWindow({ heights, scrollTop: 2000, viewportHeight: 500, stick: false, overscanPx: 200 });
    expect(w.start).toBe(18);
    expect(w.end).toBe(27);
    expect(w.topSpacer).toBe(1800);
    expect(w.bottomSpacer).toBe(10000 - 1800 - 900);
  });

  it('daftar pendek terender seluruhnya', () => {
    const w = computeWindow({ heights: [100, 100], scrollTop: 0, viewportHeight: 500, stick: true });
    expect(w).toMatchObject({ start: 0, end: 2, topSpacer: 0, bottomSpacer: 0 });
  });

  it('kosong aman', () => {
    expect(computeWindow({ heights: [], scrollTop: 0, viewportHeight: 500, stick: true })).toMatchObject({
      start: 0, end: 0, totalHeight: 0,
    });
  });
});

describe('ChatView saat ruang dibuka', () => {
  it('merender pesan terbaru dan menyembunyikan tombol Ke pesan terbaru', () => {
    const out = renderToString(<ChatView />);
    expect(out).toContain('hai juga');
    expect(out).not.toContain('Ke pesan terbaru');
  });
});
