// Hapus ruang (v0.22.10): menu ⋯ hanya untuk yang berhak, dialog
// konfirmasi dua langkah, DM = sembunyikan, event room.deleted
// memindahkan klien yang sedang membuka ruang itu.
import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('../src/lib/store', () => ({
  useStore: () => ({
    client: {
      roomDeleteInfo: async () => ({ kind: 'room', name: 'Ruang Uji', canDelete: true, canHide: false, messageCount: 3, attachmentCount: 1, taskCount: 0 }),
    },
    deleteRoom: async () => ({ ok: true }),
    toast: () => {},
  }),
}));

import { RoomMenu } from '../src/components/DeleteRoomDialog';
import type { Room } from '../src/lib/types';

const baseRoom: Room = {
  id: 'r1', name: 'Ruang Uji', topic: '', mode: 'open', kind: 'room',
  hopLimit: 3, memberIds: [], pausedMemberIds: [], unread: 0,
  lastActivity: '2026-12-19T00:00:00Z', stretchCount: 0, budgetUsed: 0,
};

const dialogSrc = readFileSync(join(__dirname, '..', 'src', 'components', 'DeleteRoomDialog.tsx'), 'utf8');
const storeSrc = readFileSync(join(__dirname, '..', 'src', 'lib', 'store.tsx'), 'utf8');
const sidebarSrc = readFileSync(join(__dirname, '..', 'src', 'components', 'Sidebar.tsx'), 'utf8');
const topbarSrc = readFileSync(join(__dirname, '..', 'src', 'components', 'Topbar.tsx'), 'utf8');

describe('RoomMenu', () => {
  it('tampil untuk ruang yang boleh dihapus pengguna ini', () => {
    const html = renderToString(<RoomMenu room={{ ...baseRoom, canDelete: true }} />);
    expect(html).toContain('Menu ruang Ruang Uji');
    expect(html).toContain('aria-haspopup="menu"');
  });

  it('tidak tampil untuk anggota biasa tanpa hak hapus', () => {
    const html = renderToString(<RoomMenu room={{ ...baseRoom, canDelete: false }} />);
    expect(html).toBe('');
  });

  it('tampil untuk DM (hapus percakapan = sembunyikan)', () => {
    const html = renderToString(<RoomMenu room={{ ...baseRoom, kind: 'dm', name: 'Budi', dmPeer: { userId: 'u2', name: 'Budi' } }} />);
    expect(html).toContain('Menu ruang Budi');
  });
});

describe('dialog hapus ruang', () => {
  it('dua langkah: info jumlah lalu konfirmasi permanen', () => {
    expect(dialogSrc).toContain("useState<'info' | 'confirm'>('info')");
    expect(dialogSrc).toContain('Ikut terhapus:');
    expect(dialogSrc).toContain('Ya, hapus permanen');
    expect(dialogSrc).toContain('tidak bisa dibatalkan');
    expect(dialogSrc).toContain('roomDeleteInfo');
  });

  it('varian DM menjelaskan sembunyi sepihak + muncul lagi saat pesan baru', () => {
    expect(dialogSrc).toContain('Hapus percakapan');
    expect(dialogSrc).toContain('disembunyikan dari');
    expect(dialogSrc).toContain('muncul lagi');
  });

  it('menu terpasang di sidebar dan header ruang', () => {
    expect(sidebarSrc).toContain('<RoomMenu room={room}');
    expect(topbarSrc).toContain('<RoomMenu room={room} />');
  });
});

describe('event room.deleted', () => {
  it('store mengeluarkan ruang, memberi toast jujur, dan reload', () => {
    expect(storeSrc).toContain("case 'room.deleted':");
    expect(storeSrc).toContain('telah dihapus');
    expect(storeSrc).toContain('rs.filter((r) => r.id !== e.roomId)');
    expect(storeSrc).toContain('setActiveRoomIdState(null)');
  });

  it('sesudah hapus lokal, pindah ke ruang tersisa atau kosong', () => {
    expect(storeSrc).toContain('dropRoomLocal');
    expect(storeSrc).toContain("rest.find((r) => r.kind !== 'dm') ?? rest[0] ?? null");
  });
});
