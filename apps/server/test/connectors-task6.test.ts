import { describe, expect, it } from 'vitest';
import { createHttpAdapters } from '../src/connectors/adapters/http.js';
import { StubWhatsAppAdapter } from '../src/connectors/adapters/whatsapp.js';

describe('connector task 6 local E2E fixtures', () => {
  it('proves a GitHub stub returns a connected card-safe summary without network', async () => {
    const requests: string[] = [];
    const githubStub = async (url: string) => {
      requests.push(url);
      if (url === 'https://api.github.com/user') return new Response(JSON.stringify({ login: 'fixture-octo', token: 'must-not-escape' }), { status: 200 });
      if (url.startsWith('https://api.github.com/user/repos')) return new Response(JSON.stringify([1, 2, 3, 4, 5].map((n) => ({ name: `repo-${n}` }))), { status: 200 });
      throw new Error(`unexpected request: ${url}`);
    };

    const result = await createHttpAdapters(githubStub).github.test({ token: 'fixture-secret' }, {});

    expect(result).toEqual({ connected: true, summary: { login: 'fixture-octo', publicRepos: 5 } });
    expect(JSON.stringify(result)).not.toContain('fixture-secret');
    expect(JSON.stringify(result)).not.toContain('must-not-escape');
    expect(requests).toHaveLength(2);
    expect(requests.slice(1).every((url) => url.includes('per_page=5'))).toBe(true);
  });

  it('proves WhatsApp QR visibility and deterministic stub lifecycle', async () => {
    const whatsapp = new StubWhatsAppAdapter();
    const started = await whatsapp.start('fixture-whatsapp');

    expect(started.qr).toMatch(/^data:image\/png;base64,/);
    expect(whatsapp.status('fixture-whatsapp')).toBe('connecting');
    await expect(whatsapp.sendTest('fixture-whatsapp', '62812', 'uji')).rejects.toThrow('belum terhubung');
    expect(whatsapp.status('fixture-whatsapp')).toBe('pairing');
    expect(whatsapp.status('fixture-whatsapp')).toBe('connected');
    await expect(whatsapp.sendTest('fixture-whatsapp', '62812', 'uji')).resolves.toMatchObject({ connected: true });

    await whatsapp.logout('fixture-whatsapp');
    expect(whatsapp.status('fixture-whatsapp')).toBe('disconnected');
  });
});
