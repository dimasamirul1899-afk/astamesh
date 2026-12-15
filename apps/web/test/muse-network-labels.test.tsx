// Label jaringan akun Muse: UI membedakan "Login di perangkat" dari
// "Jaringan agent di server" agar tidak mengesankan keduanya memakai
// IP yang sama; mode terkelola tampil sebagai Proxy server Muse.
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { MuseNetworkSummary } from '../src/components/BrainAccounts';
import type { MuseNetworkInfo } from '../src/lib/types';

const network = (mode: MuseNetworkInfo['mode'], source: MuseNetworkInfo['proxy']['source'] = null, label: string | null = null): MuseNetworkInfo => ({
  mode,
  profile: null,
  proxy: { profileId: null, source, label },
});

describe('label jaringan Muse', () => {
  it('mode server-proxy: Proxy server Muse + login tetap di perangkat', () => {
    const out = renderToString(
      <MuseNetworkSummary network={network('server-proxy', 'server', 'Proxy server Muse')} hasServerProxy serverProxyInvalid={false} />,
    );
    expect(out).toContain('Proxy server Muse');
    expect(out).toContain('Login di perangkat');
    expect(out).toContain('Jaringan agent di server');
  });

  it('mode direct: Langsung, tanpa klaim proxy server', () => {
    const out = renderToString(
      <MuseNetworkSummary network={network('direct')} hasServerProxy serverProxyInvalid={false} />,
    );
    expect(out).toContain('Langsung');
    expect(out).toContain('Login di perangkat');
    expect(out).toContain('Jaringan agent di server');
  });

  it('mode proxy profil: label profil pengguna tampil', () => {
    const out = renderToString(
      <MuseNetworkSummary network={network('proxy', 'profile', 'Rotator US')} hasServerProxy={false} serverProxyInvalid={false} />,
    );
    expect(out).toContain('Rotator US');
    expect(out).toContain('Jaringan agent di server');
  });

  it('konfigurasi server invalid: peringatan terbaca, bukan diam-diam direct', () => {
    const out = renderToString(
      <MuseNetworkSummary network={network('server-proxy', 'server', 'Proxy server Muse')} hasServerProxy serverProxyInvalid />,
    );
    expect(out).toContain('Proxy server Muse');
    expect(out.toLowerCase()).toContain('belum valid');
  });
});
