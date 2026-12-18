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
    expect((await adapters.github.test({ token: 'secret' }, {})).summary).toEqual({ login: 'octo', publicRepos: 0 });
    expect((await adapters.facebook_page.test({ token: 'secret', pageId: 'p' }, {})).summary).toEqual({ name: 'Page' });
    expect(http).toHaveBeenCalledTimes(5);
  });

  it('keeps WhatsApp lifecycle behind a deterministic stub boundary', async () => {
    const adapter = new StubWhatsAppAdapter();
    expect((await adapter.start('c1')).qr).toMatch(/^data:image\/png;base64,/);
    expect(adapter.status('c1')).toBe('connecting');
    await expect(adapter.sendTest('c1', '62812', 'hai')).rejects.toThrow('belum terhubung');
    expect(adapter.status('c1')).toBe('pairing');
    expect(adapter.status('c1')).toBe('connected');
    await expect(adapter.sendTest('c1', '62812', 'hai')).resolves.toMatchObject({ connected: true });
    await adapter.logout('c1');
    expect(adapter.status('c1')).toBe('disconnected');
  });

  it('rejects unknown and missing credential fields per connector kind', async () => {
    const db = await openDb(':memory:');
    await db.run("INSERT INTO users (id,email,password_hash,display_name,created_at) VALUES ('u1','u1@x.test','x','U1',CURRENT_TIMESTAMP)");
    await db.run("INSERT INTO workspaces (id,name,owner_user_id,created_at) VALUES ('w1','W1','u1',CURRENT_TIMESTAMP)");
    const vault = await Vault.open(db, 'pass');
    const service = new ConnectorService(new ConnectorStore(db), vault, { adapters: {} });
    await expect(service.create({ workspaceId: 'w1', userId: 'u1', kind: 'github', label: 'Git', credentials: { token: 'x', extra: 'nope' }, validate: false })).rejects.toThrow('Credential tidak dikenal');
    await expect(service.create({ workspaceId: 'w1', userId: 'u1', kind: 'facebook_page', label: 'Page', credentials: { token: 'x' }, validate: false })).rejects.toThrow('Page ID wajib diisi');
    await expect(service.create({ workspaceId: 'w1', userId: 'u1', kind: 'whatsapp', label: 'WA', credentials: {}, validate: false })).rejects.toThrow('Nomor pemilik wajib diisi');
    await db.close();
  });

  it('deletes the scoped Vault secret when deleting a connector', async () => {
    const db = await openDb(':memory:');
    await db.run("INSERT INTO users (id,email,password_hash,display_name,created_at) VALUES ('u1','u1@x.test','x','U1',CURRENT_TIMESTAMP)");
    await db.run("INSERT INTO workspaces (id,name,owner_user_id,created_at) VALUES ('w1','W1','u1',CURRENT_TIMESTAMP)");
    const vault = await Vault.open(db, 'pass');
    const service = new ConnectorService(new ConnectorStore(db), vault, { adapters: {} });
    const created = await service.create({ workspaceId: 'w1', userId: 'u1', kind: 'github', label: 'Git', credentials: { token: 'x' }, validate: false });
    // secretRef tidak lagi keluar lewat proyeksi publik; baca dari DB.
    expect(created.config).not.toHaveProperty('secretRef');
    const ref = String(JSON.parse((await db.get<{ config: string }>('SELECT config FROM connectors WHERE id = ?', [created.id]))!.config).secretRef);
    expect(await vault.hasUserSecret(db, 'w1', 'u1', ref)).toBe(true);
    expect(await service.delete(created.id, 'w1', 'u1')).toBe(true);
    expect(await vault.hasUserSecret(db, 'w1', 'u1', ref)).toBe(false);
    await db.close();
  });

  it('distinguishes timeout from upstream HTTP errors', async () => {
    const timeout = createHttpAdapters(async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); });
    await expect(timeout.github.test({ token: 'x' }, {})).rejects.toThrow('Waktu tunggu layanan eksternal habis');
    const timedOut = createHttpAdapters(async () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); });
    await expect(timedOut.github.test({ token: 'x' }, {})).rejects.toThrow('Waktu tunggu layanan eksternal habis');
    const upstream = createHttpAdapters(async () => new Response('{}', { status: 503 }));
    await expect(upstream.github.test({ token: 'x' }, {})).rejects.toThrow('Layanan eksternal menolak permintaan');
  });
});
