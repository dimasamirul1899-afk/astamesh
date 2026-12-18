// Friends + DM web (v0.22.0): render halaman Teman (daftar + tab
// permintaan), pemetaan API tanpa email lawan, i18n id/en, label DM.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { createClient, mapFriendEntry, type FriendEntry } from '../src/lib/api';
import { friendsText } from '../src/lib/friends-i18n';
import { dmSenderLabel } from '../src/lib/message-labels';
import { FriendRow, RequestsPanel, presenceLabel } from '../src/components/FriendsView';

afterEach(() => vi.unstubAllGlobals());

const budi: FriendEntry = {
  friendshipId: 'f1', userId: 'u-budi', name: 'Budi', presence: 'online', lastActiveAt: '2026-12-18T10:00:00.000Z',
};
const citra: FriendEntry = {
  friendshipId: 'f2', userId: 'u-citra', name: 'Citra', presence: 'offline', lastActiveAt: null,
};

describe('halaman Teman render', () => {
  it('baris teman menampilkan nama, presence, dan tombol Chat/Hapus/Blokir', () => {
    const html = renderToString(
      <FriendRow
        entry={budi}
        busy={false}
        confirm={null}
        onChat={() => {}}
        onRemove={() => {}}
        onBlock={() => {}}
        onConfirm={() => {}}
        onCancelConfirm={() => {}}
      />,
    );
    expect(html).toContain('Budi');
    expect(html).toContain('Online');
    expect(html).toContain('Chat');
    expect(html).toContain('Hapus');
    expect(html).toContain('Blokir');
  });

  it('konfirmasi blokir tampil sebelum aksi dijalankan', () => {
    const html = renderToString(
      <FriendRow
        entry={budi}
        busy={false}
        confirm="block"
        onChat={() => {}}
        onRemove={() => {}}
        onBlock={() => {}}
        onConfirm={() => {}}
        onCancelConfirm={() => {}}
      />,
    );
    expect(html).toContain('Blokir pengguna ini?');
    expect(html).toContain('Ya, lanjutkan');
  });

  it('tab permintaan: masuk Terima/Tolak, keluar Menunggu + Batalkan', () => {
    const html = renderToString(
      <RequestsPanel
        incoming={[budi]}
        outgoing={[citra]}
        busyId={null}
        onAccept={() => {}}
        onDecline={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(html).toContain('Permintaan masuk');
    expect(html).toContain('Terima');
    expect(html).toContain('Tolak');
    expect(html).toContain('Permintaan keluar');
    expect(html).toContain('Menunggu diterima');
    expect(html).toContain('Batalkan');
    expect(html).toContain('Belum ada sesi tercatat');
  });

  it('presenceLabel: online apa adanya, offline memakai sesi terakhir', () => {
    expect(presenceLabel(budi)).toBe('Online');
    expect(presenceLabel(citra)).toBe('Belum ada sesi tercatat');
    expect(presenceLabel({ ...citra, lastActiveAt: new Date().toISOString() })).toContain('Terakhir aktif');
  });
});

describe('API friends web', () => {
  it('mapFriendEntry tidak membawa email lawan', () => {
    const entry = mapFriendEntry({
      friendshipId: 'f1', userId: 'u1', name: 'Budi', presence: 'online',
      lastActiveAt: null, email: 'budi@rahasia.test',
    });
    expect(entry).toEqual({ friendshipId: 'f1', userId: 'u1', name: 'Budi', presence: 'online', lastActiveAt: null });
    expect(JSON.stringify(entry)).not.toContain('rahasia');
  });

  it('client memanggil endpoint friends + dm dengan benar', async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const responses: unknown[] = [
      { friends: [], incoming: [{ friendshipId: 'f1', userId: 'u1', name: 'Budi', presence: 'offline', lastActiveAt: null }], outgoing: [] },
      { friend: { friendshipId: 'f1', userId: 'u1', name: 'Budi', presence: 'offline', lastActiveAt: null } },
      { room: { id: 'dm1', name: 'Chat pribadi', kind: 'dm', dmPeer: { userId: 'u1', name: 'Budi' }, dmCanSend: true, mode: 'open', createdAt: '2026-12-18T00:00:00.000Z' }, members: [] },
    ];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? 'GET' });
      return new Response(JSON.stringify(responses.shift()), { status: 200 });
    }));
    const client = createClient({ baseUrl: 'http://engine.test', token: 't' });
    const list = await client.listFriends();
    expect(list.incoming[0].name).toBe('Budi');
    await client.acceptFriend('f1');
    const room = await client.openDmRoom('f1');
    expect(room.kind).toBe('dm');
    expect(room.name).toBe('Budi'); // label DM = nama lawan bicara
    expect(room.dmCanSend).toBe(true);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET http://engine.test/api/friends',
      'POST http://engine.test/api/friends/f1/accept',
      'POST http://engine.test/api/friends/f1/dm',
    ]);
  });

  it('error berkode mesin menampilkan pesan manusia server', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ error: 'user_not_found', message: 'Pengguna dengan email itu tidak ditemukan.' }),
      { status: 404 },
    )));
    const client = createClient({ baseUrl: 'http://engine.test', token: 't' });
    await expect(client.requestFriend('x@y.test')).rejects.toMatchObject({
      message: 'Pengguna dengan email itu tidak ditemukan.',
      status: 404,
      code: 'user_not_found',
    });
  });
});

describe('i18n + label DM', () => {
  it('kamus id dan en punya kunci yang sama dan lengkap', () => {
    expect(Object.keys(friendsText.en).sort()).toEqual(Object.keys(friendsText.id).sort());
    for (const v of Object.values(friendsText.id)) expect(v.length).toBeGreaterThan(0);
    for (const v of Object.values(friendsText.en)) expect(v.length).toBeGreaterThan(0);
    expect(friendsText.id.dmNotice).toContain('agent tidak ikut');
  });

  it('dmSenderLabel memakai nama dmPeer untuk pesan lawan', () => {
    const room = { kind: 'dm', dmPeer: { name: 'Budi' } };
    expect(dmSenderLabel({ senderId: 'agent-budi' }, 'agent-ani', room)).toBe('Budi');
    expect(dmSenderLabel({ senderId: 'agent-ani' }, 'agent-ani', room, { displayName: 'Ani', handle: '@ani' })).toBe('Ani');
    expect(dmSenderLabel({ senderId: 'x' }, 'agent-ani', { kind: 'room' })).toBeNull();
  });
});
