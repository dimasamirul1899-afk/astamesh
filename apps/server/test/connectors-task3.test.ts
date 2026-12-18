import { describe, expect, it, vi } from 'vitest';
import { openDb } from '../src/db.js';
import { Vault } from '../src/vault.js';
import { CONNECTOR_KINDS } from '../src/connectors/registry.js';
import { ConnectorService } from '../src/connectors/service.js';
import { ConnectorStore } from '../src/connectors/store.js';
import { createHttpAdapters } from '../src/connectors/adapters/http.js';
import { StubWhatsAppAdapter } from '../src/connectors/adapters/whatsapp.js';

describe('connector task 3 contracts', () => {
  it('exposes exactly five safe registry definitions', () => {
    expect(Object.keys(CONNECTOR_KINDS).sort()).toEqual(['facebook_page', 'github', 'telegram_bot', 'whatsapp', 'youtube']);
    for (const definition of Object.values(CONNECTOR_KINDS)) {
      expect(definition).not.toHaveProperty('token');
      expect(definition.label.length).toBeGreaterThan(0);
      expect(definition.credentials.length).toBeGreaterThan(0);
    }
  });

  it('trims labels, stores only a secret reference, and enforces creator ownership', async () => {
    const db = await openDb(':memory:');
    await db.run("INSERT INTO users (id,email,password_hash,display_name,created_at) VALUES ('u1','u1@x.test','x','U1',CURRENT_TIMESTAMP),('u2','u2@x.test','x','U2',CURRENT_TIMESTAMP)");
    await db.run("INSERT INTO workspaces (id,name,owner_user_id,created_at) VALUES ('w1','W1','u1',CURRENT_TIMESTAMP)");
    const vault = await Vault.open(db, 'pass');
    const service = new ConnectorService(new ConnectorStore(db), vault, { adapters: {} });
    const created = await service.create({ workspaceId: 'w1', userId: 'u1', kind: 'github', label: '  GitHub  ', credentials: { token: 'secret-token' } });
    expect(created.label).toBe('GitHub');
    expect(created).not.toHaveProperty('credentials');
    expect(JSON.stringify(created)).not.toContain('secret-token');
    expect((await db.get<{ config: string }>('SELECT config FROM connectors WHERE id = ?', [created.id]))?.config).toContain('secretRef');
    expect(await service.get(created.id, 'w1', 'u2')).toBeNull();
    await db.close();
  });

  it('rejects labels outside 1..80 and sanitizes adapter errors', async () => {
    const db = await openDb(':memory:');
    await db.run("INSERT INTO users (id,email,password_hash,display_name,created_at) VALUES ('u1','u1@x.test','x','U1',CURRENT_TIMESTAMP)");
    await db.run("INSERT INTO workspaces (id,name,owner_user_id,created_at) VALUES ('w1','W1','u1',CURRENT_TIMESTAMP)");
    const vault = await Vault.open(db, 'pass');
    const service = new ConnectorService(new ConnectorStore(db), vault, { adapters: { github: { test: vi.fn().mockRejectedValue(new Error('token=secret-token upstream detail')) } } });
    await expect(service.create({ workspaceId: 'w1', userId: 'u1', kind: 'github', label: ' ', credentials: { token: 'x' } })).rejects.toThrow('Label wajib diisi');
    const created = await service.create({ workspaceId: 'w1', userId: 'u1', kind: 'github', label: 'Git', credentials: { token: 'x' }, validate: false });
    const result = await service.test(created.id, 'w1', 'u1');
    expect(result.error).not.toContain('secret-token');
    expect(result.error).toContain('Gagal menghubungkan');
    await db.close();
  });

  it('uses injected HTTP and returns safe summaries for all HTTP kinds', async () => {
    const http = vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('github') ? { login: 'octo', token: 'do-not-return' } : url.includes('facebook') ? { name: 'Page' } : url.includes('youtube') ? { items: [{}] } : { ok: true, result: { username: 'bot' } }), { status: 200 }));
    const adapters = createHttpAdapters(http);
    expect((await adapters.telegram_bot.test({ token: 'secret' }, {})).summary).toEqual({ username: 'bot' });
    expect((await adapters.youtube.test({ apiKey: 'secret' }, {})).summary).toEqual({ items: 1 });
    expect((await adapters.github.test({ token: 'secret' }, {})).summary).toEqual({ login: 'octo' });
    expect((await adapters.facebook_page.test({ token: 'secret', pageId: 'p' }, {})).summary).toEqual({ name: 'Page' });
    expect(http).toHaveBeenCalledTimes(4);
  });

  it('keeps WhatsApp lifecycle behind a stub boundary', async () => {
    const adapter = new StubWhatsAppAdapter();
    expect((await adapter.start('c1')).qr).toMatch(/^data:image\/png;base64,/);
    expect(adapter.status('c1')).toBe('connecting');
    await expect(adapter.sendTest('c1', '62812', 'hai')).rejects.toThrow('belum terhubung');
    await adapter.logout('c1');
    expect(adapter.status('c1')).toBe('disconnected');
  });
});
