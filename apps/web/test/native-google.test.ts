import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleNativeAuthUrl } from '../src/lib/native-google';

const BASE = 'https://mesh.example.test';

function mockExchangeOk() {
  return vi.fn(async () => new Response(JSON.stringify({
    token: 'ams_uji',
    user: { id: 'u1', email: 'mobile@gmail.com', displayName: 'Mobile', emailVerified: true },
    workspaces: [{ id: 'w1', name: 'Workspace Mobile', role: 'owner' }],
    activeWorkspaceId: 'w1',
    agentId: 'a1',
    role: 'owner',
  }), { status: 200, headers: { 'content-type': 'application/json' } }));
}

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => { store.clear(); },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('deep link login Google native', () => {
  it('URL bukan deep link auth diabaikan', async () => {
    expect(await handleNativeAuthUrl(BASE, 'https://mesh.example.test/')).toBeNull();
    expect(await handleNativeAuthUrl(BASE, 'id.astastore.astamesh://lain?code=x')).toBeNull();
  });

  it('deep link error menghasilkan pesan jujur', async () => {
    const result = await handleNativeAuthUrl(BASE, 'id.astastore.astamesh://auth/callback?error=google');
    expect(result?.kind).toBe('error');
  });

  it('deep link kode menukar kode + nonce menjadi sesi', async () => {
    sessionStorage.setItem('astamesh.googleNonce', 'nonce-uji');
    const fetchMock = mockExchangeOk();
    vi.stubGlobal('fetch', fetchMock);
    const result = await handleNativeAuthUrl(BASE, 'id.astastore.astamesh://auth/callback?code=kode-uji');
    expect(result?.kind).toBe('success');
    if (result?.kind === 'success') {
      expect(result.auth.token).toBe('ams_uji');
      expect(result.auth.user.email).toBe('mobile@gmail.com');
    }
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ code: 'kode-uji', nonce: 'nonce-uji' });
    // Nonce sekali pakai: sudah dibersihkan.
    expect(sessionStorage.getItem('astamesh.googleNonce')).toBeNull();
  });

  it('deep link kode tanpa nonce (bukan dari aplikasi ini) ditolak', async () => {
    const fetchMock = mockExchangeOk();
    vi.stubGlobal('fetch', fetchMock);
    const result = await handleNativeAuthUrl(BASE, 'id.astastore.astamesh://auth/callback?code=kode-uji');
    expect(result?.kind).toBe('error');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
