import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { Vault } from '../src/vault.js';
import { ConnectorService } from '../src/connectors/service.js';
import { ConnectorStore } from '../src/connectors/store.js';
import { BaileysWhatsAppAdapter } from '../src/connectors/adapters/baileys.js';

async function setup(deps: ConstructorParameters<typeof ConnectorService>[2]) {
  const db = await openDb(':memory:');
  await db.run("INSERT INTO users (id,email,password_hash,display_name,created_at) VALUES ('u1','u1@x.test','x','U1',CURRENT_TIMESTAMP)");
  await db.run("INSERT INTO workspaces (id,name,owner_user_id,created_at) VALUES ('w1','W1','u1',CURRENT_TIMESTAMP)");
  const vault = await Vault.open(db, 'pass');
  return { db, vault, service: new ConnectorService(new ConnectorStore(db), vault, deps) };
}

describe('connector v021 hardening', () => {
  it('validate menguji kredensial tanpa menyimpan connector', async () => {
    const test = vi.fn().mockResolvedValue({ connected: true, summary: { login: 'octo' } });
    const { db, service } = await setup({ adapters: { github: { test } } });
    const r = await service.validate('github', { token: 'x' });
    expect(r.connected).toBe(true);
    expect((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM connectors'))?.n).toBe(0);
    expect((await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM secrets WHERE name LIKE 'connector:%'"))?.n).toBe(0);
    await db.close();
  });

  it('proyeksi publik tidak membawa secretRef dan ringkasan uji tersimpan', async () => {
    const test = vi.fn().mockResolvedValue({ connected: true, summary: { login: 'octo', publicRepos: 2 } });
    const { db, service } = await setup({ adapters: { github: { test } } });
    const created = await service.create({ workspaceId: 'w1', userId: 'u1', kind: 'github', label: 'Git', credentials: { token: 'x' } });
    expect(JSON.stringify(created)).not.toContain('secretRef');
    expect(created.hasCredentials).toBe(true);
    expect(created.status).toBe('connected');
    expect((created.config.summary as { login: string }).login).toBe('octo');
    expect(created.lastCheckedAt).toBeTruthy();
    const listed = await service.list('w1', 'u1');
    expect(JSON.stringify(listed)).not.toContain('secretRef');
    await db.close();
  });

  it('pesan uji WhatsApp hanya ke nomor pemilik', async () => {
    const sendTest = vi.fn().mockResolvedValue({ connected: true, summary: { sent: true } });
    const whatsapp = {
      start: vi.fn().mockResolvedValue({ qr: 'data:image/png;base64,qr', status: 'pairing' as const }),
      logout: vi.fn().mockResolvedValue(undefined),
      sendTest,
      status: vi.fn().mockReturnValue('connected' as const),
    };
    const { db, service } = await setup({ adapters: {}, whatsapp });
    const created = await service.create({ workspaceId: 'w1', userId: 'u1', kind: 'whatsapp', label: 'WA', credentials: { phone: '628123456789' }, validate: false });
    const wrong = await service.whatsappSendTest(created.id, 'w1', 'u1', { to: '628999999999', text: 'halo' });
    expect(wrong.connected).toBe(false);
    expect(sendTest).not.toHaveBeenCalled();
    const ok = await service.whatsappSendTest(created.id, 'w1', 'u1', { to: '', text: 'halo' });
    expect(ok.connected).toBe(true);
    expect(sendTest).toHaveBeenCalledWith(created.id, '628123456789', 'halo');
    await db.close();
  });

  it('menghapus connector WhatsApp ikut logout sesi', async () => {
    const logout = vi.fn().mockResolvedValue(undefined);
    const whatsapp = {
      start: vi.fn().mockResolvedValue({ status: 'disconnected' as const }),
      logout,
      sendTest: vi.fn(),
      status: vi.fn().mockReturnValue('disconnected' as const),
    };
    const { db, service } = await setup({ adapters: {}, whatsapp });
    const created = await service.create({ workspaceId: 'w1', userId: 'u1', kind: 'whatsapp', label: 'WA', credentials: { phone: '628123456789' }, validate: false });
    expect(await service.delete(created.id, 'w1', 'u1')).toBe(true);
    expect(logout).toHaveBeenCalledWith(created.id);
    await db.close();
  });

  it('adapter Baileys: auth terenkripsi di disk, QR pairing, logout menghapus sesi', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'astamesh-wa-test-'));
    const db = await openDb(':memory:');
    const vault = await Vault.open(db, 'pass');
    const adapter = new BaileysWhatsAppAdapter(dir, vault);
    // Tanpa jaringan WhatsApp, start tidak boleh crash dan tidak boleh
    // mengklaim connected; auth awal tetap tersimpan terenkripsi.
    const r = await adapter.start('conn-test-1');
    expect(r.status).not.toBe('connected');
    await new Promise((res) => setTimeout(res, 600));
    const file = join(dir, 'conn-test-1.enc');
    expect(existsSync(file)).toBe(true);
    const raw = readFileSync(file, 'utf8');
    expect(raw).not.toContain('noiseKey');
    expect(raw).not.toContain('signedIdentityKey');
    await adapter.logout('conn-test-1');
    expect(adapter.status('conn-test-1')).toBe('disconnected');
    expect(existsSync(file)).toBe(false);
    await db.close();
  });
});
