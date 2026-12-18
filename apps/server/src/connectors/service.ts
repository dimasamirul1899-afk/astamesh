import { randomUUID } from 'node:crypto';
import type { Vault } from '../vault.js';
import type { ConnectorAdapter, ConnectorKind, ConnectorSafe, Credentials, WhatsAppAdapter } from './types.js';
import { CONNECTOR_KINDS, isConnectorKind } from './registry.js';
import { ConnectorStore } from './store.js';

const clean = (e: unknown): string =>
  e instanceof Error && e.message.startsWith('Gagal') ? e.message : 'Gagal menghubungkan ke layanan eksternal';

const digitsOnly = (v: string): string => v.replace(/\D/g, '');

export class ConnectorService {
  constructor(
    private store: ConnectorStore,
    private vault: Vault,
    private deps: {
      adapters?: Partial<Record<ConnectorKind, ConnectorAdapter>>;
      whatsapp?: WhatsAppAdapter;
      sessionDir?: string;
    },
  ) {}

  private db() {
    return this.store.db;
  }

  private validateCredentials(kind: ConnectorKind, credentials: Credentials): void {
    const fields = new Map(CONNECTOR_KINDS[kind].credentials.map((f) => [f.key, f]));
    for (const key of Object.keys(credentials)) {
      if (!fields.has(key)) throw new Error(`Credential tidak dikenal: ${key}`);
    }
    for (const f of fields.values()) {
      if (f.required && !credentials[f.key]?.trim()) throw new Error(`${f.label} wajib diisi`);
    }
    if (kind === 'whatsapp' && digitsOnly(credentials.phone ?? '').length < 8) {
      throw new Error('Nomor pemilik tidak valid');
    }
  }

  /** Uji kredensial tanpa menyimpan apa pun (tombol Uji sebelum simpan). */
  async validate(kind: ConnectorKind, credentials: Credentials): Promise<{ connected: boolean; summary?: Record<string, unknown>; error?: string }> {
    if (!isConnectorKind(kind)) throw new Error('Jenis connector tidak valid');
    this.validateCredentials(kind, credentials);
    if (kind === 'whatsapp') {
      return { connected: false, summary: { note: 'WhatsApp terhubung lewat pemindaian QR setelah connector disimpan' } };
    }
    const adapter = this.deps.adapters?.[kind];
    if (!adapter) return { connected: false, error: 'Adapter tidak tersedia' };
    try {
      const r = await adapter.test(credentials, {});
      return { connected: r.connected, summary: r.summary };
    } catch (e) {
      return { connected: false, error: clean(e) };
    }
  }

  async create(i: { workspaceId: string; userId: string; kind: ConnectorKind; label: string; credentials: Credentials; validate?: boolean }): Promise<ConnectorSafe> {
    if (!isConnectorKind(i.kind)) throw new Error('Jenis connector tidak valid');
    const label = i.label.trim();
    if (!label) throw new Error('Label wajib diisi');
    if (label.length > 80) throw new Error('Label maksimal 80 karakter');
    this.validateCredentials(i.kind, i.credentials);
    const secretRef = `connector:${randomUUID()}:credentials`;
    await this.vault.setUserSecret(this.db(), i.workspaceId, i.userId, secretRef, JSON.stringify(i.credentials));
    const c = await this.store.create({ workspaceId: i.workspaceId, userId: i.userId, kind: i.kind, label, config: { secretRef } });
    if (i.validate !== false && this.deps.adapters?.[i.kind]) await this.test(c.id, i.workspaceId, i.userId);
    return this.pub((await this.store.getOwned(c.id, i.workspaceId, i.userId)) ?? c);
  }

  /** Proyeksi aman untuk API: secretRef tidak pernah keluar server. */
  private pub(c: ConnectorSafe): ConnectorSafe & { hasCredentials: boolean } {
    const { secretRef: _secretRef, ...config } = c.config;
    return { ...c, config, hasCredentials: true };
  }

  async get(id: string, w: string, u: string): Promise<(ConnectorSafe & { hasCredentials: boolean }) | null> {
    const c = await this.store.getOwned(id, w, u);
    return c ? this.pub(c) : null;
  }

  async list(w: string, u: string): Promise<Array<ConnectorSafe & { hasCredentials: boolean }>> {
    return (await this.store.list(w, u)).map((c) => this.pub(c));
  }

  async delete(id: string, w: string, u: string): Promise<boolean> {
    const c = await this.store.getOwned(id, w, u);
    if (!c) return false;
    if (c.kind === 'whatsapp') await this.deps.whatsapp?.logout(id).catch(() => undefined);
    await this.vault.deleteUserSecret(this.db(), w, u, String(c.config.secretRef));
    await this.store.delete(id);
    return true;
  }

  async test(id: string, w: string, u: string): Promise<{ connected: boolean; summary?: Record<string, unknown>; error?: string }> {
    const c = await this.store.getOwned(id, w, u);
    if (!c) return { connected: false, error: 'Connector tidak ditemukan' };
    if (c.kind === 'whatsapp') {
      const status = this.deps.whatsapp?.status(id) ?? c.status;
      await this.store.updateTest(id, status, status === 'error' ? (this.deps.whatsapp?.lastError?.(id) ?? 'Koneksi WhatsApp bermasalah') : null, { status });
      return { connected: status === 'connected', summary: { status } };
    }
    const a = this.deps.adapters?.[c.kind];
    if (!a) return { connected: c.status === 'connected', summary: { status: c.status } };
    try {
      const raw = await this.vault.getUserSecret(this.db(), w, u, String(c.config.secretRef));
      const r = await a.test(JSON.parse(raw ?? '{}'), c.config);
      await this.store.updateTest(id, r.connected ? 'connected' : 'error', r.connected ? null : 'Layanan eksternal menolak permintaan', r.summary);
      return r;
    } catch (e) {
      const error = clean(e);
      await this.store.updateTest(id, 'error', error);
      return { connected: false, error };
    }
  }

  async sendTest(id: string, w: string, u: string, input: { chatId: string; text: string }): Promise<{ connected: boolean; summary?: Record<string, unknown>; error?: string }> {
    const c = await this.store.getOwned(id, w, u);
    if (!c || c.kind !== 'telegram_bot') return { connected: false, error: 'send-test hanya tersedia untuk Telegram' };
    const a = this.deps.adapters?.telegram_bot;
    if (!a?.sendTest) return { connected: false, error: 'Adapter Telegram tidak tersedia' };
    try {
      const raw = await this.vault.getUserSecret(this.db(), w, u, String(c.config.secretRef));
      return await a.sendTest(JSON.parse(raw ?? '{}'), input);
    } catch (e) {
      return { connected: false, error: clean(e) };
    }
  }

  async whatsappStart(id: string, w: string, u: string): Promise<{ connector?: ConnectorSafe; qr?: string; status?: string; error?: string }> {
    const c = await this.store.getOwned(id, w, u);
    if (!c || c.kind !== 'whatsapp') return { error: 'Aksi WhatsApp hanya tersedia untuk connector WhatsApp' };
    const a = this.deps.whatsapp;
    if (!a) return { error: 'Adapter WhatsApp tidak tersedia' };
    const result = await a.start(id, this.deps.sessionDir);
    await this.store.update(id, result.status, result.status === 'error' ? (a.lastError?.(id) ?? 'Gagal memulai sesi WhatsApp') : null);
    return { connector: this.pub((await this.store.getOwned(id, w, u)) ?? c), qr: result.qr, status: result.status };
  }

  async whatsappLogout(id: string, w: string, u: string): Promise<{ connector?: ConnectorSafe; status?: string; error?: string }> {
    const c = await this.store.getOwned(id, w, u);
    if (!c || c.kind !== 'whatsapp') return { error: 'Aksi WhatsApp hanya tersedia untuk connector WhatsApp' };
    await this.deps.whatsapp?.logout(id);
    await this.store.update(id, 'disconnected', null);
    return { connector: this.pub((await this.store.getOwned(id, w, u)) ?? c), status: 'disconnected' };
  }

  async whatsappStatus(id: string, w: string, u: string): Promise<{ connector?: ConnectorSafe; qr?: string; status?: string; error?: string }> {
    const c = await this.store.getOwned(id, w, u);
    if (!c || c.kind !== 'whatsapp') return { error: 'Aksi WhatsApp hanya tersedia untuk connector WhatsApp' };
    const status = this.deps.whatsapp?.status(id) ?? c.status;
    if (status !== c.status) {
      await this.store.update(id, status, status === 'error' ? (this.deps.whatsapp?.lastError?.(id) ?? 'Koneksi WhatsApp bermasalah') : null);
    }
    return { connector: this.pub((await this.store.getOwned(id, w, u)) ?? c), qr: this.deps.whatsapp?.qr?.(id), status };
  }

  async whatsappSendTest(id: string, w: string, u: string, input: { to: string; text: string }): Promise<{ connected: boolean; summary?: Record<string, unknown>; error?: string }> {
    const c = await this.store.getOwned(id, w, u);
    if (!c || c.kind !== 'whatsapp') return { connected: false, error: 'Aksi WhatsApp hanya tersedia untuk connector WhatsApp' };
    const raw = await this.vault.getUserSecret(this.db(), w, u, String(c.config.secretRef));
    const credentials = JSON.parse(raw ?? '{}') as Credentials;
    const ownerPhone = digitsOnly(credentials.phone ?? '');
    // v1: pesan uji HANYA ke nomor pemilik connector (tanpa outreach).
    // Tujuan selalu nomor pemilik; `to` dari klien hanya diperiksa bila diisi.
    if (!ownerPhone || (input.to && digitsOnly(input.to) !== ownerPhone)) {
      return { connected: false, error: 'Pesan uji hanya boleh dikirim ke nomor pemilik connector' };
    }
    if (!this.deps.whatsapp) return { connected: false, error: 'Adapter WhatsApp tidak tersedia' };
    try {
      return await this.deps.whatsapp.sendTest(id, ownerPhone, input.text);
    } catch (e) {
      return { connected: false, error: e instanceof Error ? e.message : 'Gagal mengirim pesan uji' };
    }
  }

  /** Sambungkan kembali sesi WhatsApp tersimpan setelah engine restart. */
  async restoreWhatsApp(): Promise<void> {
    if (!this.deps.whatsapp?.restore) return;
    const rows = await this.store.listByKind('whatsapp');
    await this.deps.whatsapp.restore(rows.map((r) => r.id));
  }
}
