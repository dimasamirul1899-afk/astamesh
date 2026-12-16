// Halaman Agent bersih (tanpa panel Kelola akun — koneksi otak ada di
// alur Tambah Agent / Edit agent) dan halaman login hanya card
// Masuk/Daftar (tanpa teks penjelasan dan tombol unduh).
import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';

vi.mock('../src/lib/store', () => ({
  useStore: () => ({
    agents: [],
    rooms: [],
    agentById: () => undefined,
    connection: { baseUrl: 'http://127.0.0.1:8787', token: '' },
    loadError: null,
    setConnection: () => {},
    setMe: () => {},
    setActiveRoomId: () => {},
    openAgent: () => {},
    retryLoad: () => {},
    toast: () => {},
    upsertAgent: () => {},
    removeAgent: () => {},
    client: {
      createRoom: async () => ({ id: 'r1' }),
      testAgent: async () => ({ detail: 'ok' }),
      listMuseAccounts: async () => [],
      listGeminiAccounts: async () => [],
    },
  }),
}));

import { AgentsView } from '../src/components/AgentsView';
import { ConnectScreen } from '../src/components/ConnectScreen';

describe('halaman Agent bersih', () => {
  const out = renderToString(<AgentsView />);

  it('hanya daftar agent + Tambah agent, tanpa panel Kelola akun', () => {
    expect(out).toContain('Tambah agent');
    expect(out).toContain('Belum ada agent');
    expect(out).not.toContain('Kelola akun');
    expect(out).not.toContain('Akun Muse');
    expect(out).not.toContain('Akun Gemini (CLI)');
    expect(out).not.toContain('Audit semua akun');
  });
});

describe('halaman login hanya card', () => {
  const out = renderToString(<ConnectScreen />);

  it('card Masuk/Daftar tanpa teks penjelasan dan tombol unduh', () => {
    expect(out).toContain('Masuk');
    expect(out).toContain('Daftar');
    expect(out).toContain('AstaMesh');
    expect(out).not.toContain('Otak agent pilihanmu');
    expect(out).not.toContain('Handoff terstruktur');
    expect(out).not.toContain('Workspace tempat agent-agent Anda bekerja');
    expect(out).not.toContain('Unduh Aplikasi');
    expect(out).not.toContain('Kredensial agent tidak pernah meninggalkan engine');
  });
});
