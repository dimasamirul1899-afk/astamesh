// B10: pencarian memori interaktif ketat + filter kategori sebelum limit.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';
import { createSession, createUser, createWorkspace } from '../src/users.js';
import { openDb } from '../src/db.js';
import {
  MemorySearchError,
  searchMemory,
  searchMemoryStrict,
  writeContextItem,
} from '../src/memory.js';

let built: BuiltApp;
let token: string;
let workspaceId: string;
let roomNoteId: string;

beforeEach(() => {
  built = buildApp({ dbPath: ':memory:', passphrase: 'paket-fgh-mem' });
  const user = createUser(built.db, { email: 'mem@example.com', password: 'test-password', displayName: 'Mem' });
  workspaceId = createWorkspace(built.db, { name: 'Mem', ownerUserId: user.id }).id;
  token = createSession(built.db, user.id, workspaceId).token;

  // 55 catatan global berprioritas tinggi + 1 catatan ruang berprioritas
  // rendah dengan istilah unik (fixture B10: catatan ruang tidak masuk
  // 50 besar global, tetapi kategori room harus menemukannya).
  for (let i = 0; i < 55; i++) {
    writeContextItem(built.db, {
      workspaceId, scope: '/global', text: `Catatan global nomor ${i} tentang deploy dan rilis`,
      importance: 9,
    });
  }
  roomNoteId = writeContextItem(built.db, {
    workspaceId, scope: '/room/ruang-uji', text: 'Keputusan ruang: pakai zebraunik untuk nama rilis',
    importance: 1,
  }).id;
});

afterEach(async () => {
  await built.close();
});

function api(url: string) {
  return built.app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
}

describe('B10 pencarian ketat', () => {
  it('kata asing zzzznomatch menghasilkan 0 hasil (bukan catatan terkini)', () => {
    const { items, hint } = searchMemoryStrict(built.db, { workspaceId, q: 'zzzznomatch', limit: 50 });
    expect(items).toHaveLength(0);
    expect(hint).toBeNull();
  });

  it('kategori room menemukan catatan ruang berprioritas rendah (1 hasil)', () => {
    const { items } = searchMemoryStrict(built.db, {
      workspaceId, q: 'zebraunik', category: 'room', limit: 50,
    });
    expect(items).toHaveLength(1);
    expect(items[0].item.id).toBe(roomNoteId);

    // Tanpa kategori pun istilah unik tetap ditemukan; kategori global
    // menyaringnya keluar sebelum limit.
    const globalOnly = searchMemoryStrict(built.db, { workspaceId, q: 'zebraunik', category: 'global', limit: 50 });
    expect(globalOnly.items).toHaveLength(0);
  });

  it('kategori diterapkan sebelum limit pada rekomendasi kosong', () => {
    const { items } = searchMemoryStrict(built.db, { workspaceId, q: '', category: 'room', limit: 50 });
    expect(items).toHaveLength(1);
    expect(items[0].item.id).toBe(roomNoteId);
  });

  it('kueri kosong tetap menampilkan rekomendasi', () => {
    const { items, hint } = searchMemoryStrict(built.db, { workspaceId, q: '', limit: 50 });
    expect(items.length).toBeGreaterThan(0);
    expect(hint).toBeNull();
  });

  it('masukan tanpa istilah yang bisa dicari memberi petunjuk', () => {
    const { items, hint } = searchMemoryStrict(built.db, { workspaceId, q: 'a ! ?', limit: 50 });
    expect(items).toHaveLength(0);
    expect(hint).toBe('no-terms');
  });

  it('catatan yang sudah diganti tetap tersaring', () => {
    const old = writeContextItem(built.db, { workspaceId, scope: '/global', text: 'Fakta lama tentang kudaunik' });
    writeContextItem(built.db, {
      workspaceId, scope: '/global', text: 'Fakta baru tentang kudaunik', supersedesId: old.id,
    });
    const { items } = searchMemoryStrict(built.db, { workspaceId, q: 'kudaunik', limit: 50 });
    expect(items).toHaveLength(1);
    expect(items[0].item.text).toContain('baru');
  });

  it('kegagalan FTS menjadi galat terkendali, bukan hasil kosong', () => {
    const db = openDb(':memory:');
    writeContextItem(db, { scope: '/global', text: 'catatan apa saja' });
    db.exec('DROP TABLE context_fts');
    expect(() => searchMemoryStrict(db, { q: 'catatan', limit: 5 })).toThrow(MemorySearchError);
  });

  it('mode konteks agen tetap jatuh ke catatan terkini (tidak berubah)', () => {
    const items = searchMemory(built.db, { workspaceId, q: 'zzzznomatch', limit: 5 });
    expect(items.length).toBeGreaterThan(0);
  });

  it('route: kategori tidak valid 400; hasil kosong dan petunjuk terbawa', async () => {
    expect((await api('/api/memory/search?q=deploy&category=aneh')).statusCode).toBe(400);

    const none = await api('/api/memory/search?q=zzzznomatch&limit=50');
    expect(none.statusCode).toBe(200);
    expect((none.json() as { results: unknown[] }).results).toHaveLength(0);

    const hint = await api('/api/memory/search?q=a');
    expect((hint.json() as { hint: string }).hint).toBe('no-terms');

    const room = await api('/api/memory/search?q=zebraunik&category=room');
    const results = (room.json() as { results: { id: string }[] }).results;
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe(roomNoteId);
  });

  it('isolasi workspace: kategori tidak membocorkan workspace lain', () => {
    const other = createWorkspace(built.db, {
      name: 'Lain',
      ownerUserId: createUser(built.db, { email: 'lain@example.com', password: 'test-password', displayName: 'Lain' }).id,
    }).id;
    writeContextItem(built.db, { workspaceId: other, scope: '/room/ruang-uji', text: 'zebraunik milik workspace lain' });
    const { items } = searchMemoryStrict(built.db, { workspaceId, q: 'zebraunik', category: 'room', limit: 50 });
    expect(items).toHaveLength(1);
    expect(items[0].item.id).toBe(roomNoteId);
  });
});
