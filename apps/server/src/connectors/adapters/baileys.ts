// Adapter WhatsApp nyata berbasis Baileys (@whiskeysockets/baileys).
//
// Sesi per connector disimpan sebagai SATU berkas terenkripsi
// (AES-256-GCM lewat Vault engine) di folder sesi server — kredensial
// Baileys tidak pernah tertulis plaintext ke disk dan tidak pernah
// masuk log. v1 hanya pairing QR + kirim pesan uji ke nomor pemilik;
// pesan masuk tidak diproses (tidak ada auto-reply/outreach).
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Vault } from '../../vault.js';
import type { AdapterResult, ConnectorStatus, WhatsAppAdapter } from '../types.js';

type BaileysModule = typeof import('@whiskeysockets/baileys');
type WASocket = ReturnType<BaileysModule['default']>;

interface SessionState {
  status: ConnectorStatus;
  qrDataUrl: string | null;
  sock: WASocket | null;
  attempts: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  waiters: Array<(s: SessionState) => void>;
  saveTimer: ReturnType<typeof setTimeout> | null;
  auth: { creds: unknown; keys: Record<string, Record<string, unknown>> } | null;
  lastError: string | null;
}

const silentLogger = {
  level: 'silent',
  trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {},
  child() { return silentLogger; },
};

const MAX_RECONNECT = 5;

export class BaileysWhatsAppAdapter implements WhatsAppAdapter {
  private sessions = new Map<string, SessionState>();
  private baileys: BaileysModule | null = null;

  constructor(
    private readonly sessionDir: string,
    private readonly vault: Vault,
  ) {
    mkdirSync(sessionDir, { recursive: true });
  }

  private async loadBaileys(): Promise<BaileysModule> {
    if (!this.baileys) this.baileys = await import('@whiskeysockets/baileys');
    return this.baileys;
  }

  private authFile(id: string): string {
    return join(this.sessionDir, `${id.replace(/[^a-zA-Z0-9-]/g, '_')}.enc`);
  }

  private session(id: string): SessionState {
    let s = this.sessions.get(id);
    if (!s) {
      s = {
        status: existsSync(this.authFile(id)) ? 'connecting' : 'disconnected',
        qrDataUrl: null, sock: null, attempts: 0,
        reconnectTimer: null, waiters: [], saveTimer: null, auth: null, lastError: null,
      };
      this.sessions.set(id, s);
    }
    return s;
  }

  private notify(s: SessionState): void {
    const waiters = s.waiters.splice(0);
    for (const w of waiters) w(s);
  }

  private waitFor(id: string, timeoutMs: number): Promise<SessionState> {
    const s = this.session(id);
    if (s.qrDataUrl || s.status === 'connected' || s.status === 'error') return Promise.resolve(s);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(s), timeoutMs);
      s.waiters.push((st) => { clearTimeout(timer); resolve(st); });
    });
  }

  private loadAuth(id: string, baileys: BaileysModule): { creds: unknown; keys: Record<string, Record<string, unknown>> } {
    const file = this.authFile(id);
    if (existsSync(file)) {
      try {
        const plain = this.vault.decrypt(readFileSync(file, 'utf8'));
        const parsed = JSON.parse(plain, baileys.BufferJSON.reviver) as { creds: unknown; keys: Record<string, Record<string, unknown>> };
        if (parsed && typeof parsed === 'object' && parsed.creds) return { creds: parsed.creds, keys: parsed.keys ?? {} };
      } catch {
        // Berkas rusak/tidak terbaca: mulai sesi baru, jangan crash engine.
      }
    }
    return { creds: baileys.initAuthCreds(), keys: {} };
  }

  private persist(id: string): void {
    const s = this.session(id);
    if (!s.auth || !this.baileys) return;
    if (s.saveTimer) clearTimeout(s.saveTimer);
    s.saveTimer = setTimeout(() => {
      try {
        const payload = JSON.stringify(s.auth, this.baileys!.BufferJSON.replacer);
        const file = this.authFile(id);
        const tmp = `${file}.tmp`;
        writeFileSync(tmp, this.vault.encrypt(payload), { mode: 0o600 });
        renameSync(tmp, file);
      } catch {
        // Kegagalan simpan tidak boleh menjatuhkan engine; sesi berikutnya
        // akan meminta pairing ulang secara jujur.
      }
    }, 250);
  }

  private async connect(id: string): Promise<void> {
    const s = this.session(id);
    if (s.sock) return;
    let baileys: BaileysModule;
    try {
      baileys = await this.loadBaileys();
    } catch {
      s.status = 'error';
      s.lastError = 'Adapter WhatsApp tidak tersedia';
      this.notify(s);
      return;
    }
    if (!s.auth) s.auth = this.loadAuth(id, baileys);
    const auth = s.auth;
    const state = {
      creds: auth.creds as never,
      keys: {
        get: async (type: string, ids: string[]) => {
          const out: Record<string, unknown> = {};
          for (const keyId of ids) {
            const value = auth.keys[type]?.[keyId];
            if (value !== undefined) out[keyId] = value;
          }
          return out;
        },
        set: async (data: Record<string, Record<string, unknown>>) => {
          for (const [type, entries] of Object.entries(data)) {
            auth.keys[type] ??= {};
            for (const [keyId, value] of Object.entries(entries)) {
              if (value === null || value === undefined) delete auth.keys[type][keyId];
              else auth.keys[type][keyId] = value;
            }
          }
          this.persist(id);
        },
      },
    };
    let sock: WASocket;
    try {
      sock = baileys.default({
        auth: state as never,
        printQRInTerminal: false,
        logger: silentLogger as never,
        browser: baileys.Browsers.ubuntu('AstaMesh'),
        syncFullHistory: false,
        markOnlineOnConnect: false,
      });
    } catch {
      s.status = 'error';
      s.lastError = 'Gagal memulai sesi WhatsApp';
      this.notify(s);
      return;
    }
    s.sock = sock;
    s.status = 'connecting';
    this.persist(id);
    sock.ev.on('creds.update', () => this.persist(id));
    sock.ev.on('connection.update', (update) => {
      void (async () => {
        if (update.qr) {
          try {
            const QRCode = (await import('qrcode')).default;
            s.qrDataUrl = await QRCode.toDataURL(update.qr, { margin: 1, width: 320 });
          } catch {
            s.qrDataUrl = null;
          }
          s.status = 'pairing';
          this.notify(s);
        }
        if (update.connection === 'open') {
          s.status = 'connected';
          s.qrDataUrl = null;
          s.attempts = 0;
          s.lastError = null;
          this.persist(id);
          this.notify(s);
        }
        if (update.connection === 'close') {
          const statusCode = (update.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
          s.sock = null;
          s.qrDataUrl = null;
          if (statusCode === baileys.DisconnectReason.loggedOut) {
            s.status = 'disconnected';
            s.auth = null;
            rmSync(this.authFile(id), { force: true });
            this.notify(s);
            return;
          }
          s.attempts += 1;
          if (s.attempts > MAX_RECONNECT) {
            s.status = 'error';
            s.lastError = 'Koneksi WhatsApp terputus berulang kali';
            this.notify(s);
            return;
          }
          s.status = 'connecting';
          this.notify(s);
          const delay = Math.min(30_000, 2_000 * s.attempts);
          s.reconnectTimer = setTimeout(() => { void this.connect(id); }, delay);
        }
      })();
    });
  }

  async start(id: string): Promise<{ qr?: string; status: ConnectorStatus }> {
    const s = this.session(id);
    s.attempts = 0;
    await this.connect(id);
    const settled = await this.waitFor(id, 20_000);
    return { qr: settled.qrDataUrl ?? undefined, status: settled.status };
  }

  status(id: string): ConnectorStatus {
    return this.session(id).status;
  }

  qr(id: string): string | undefined {
    return this.session(id).qrDataUrl ?? undefined;
  }

  lastError(id: string): string | null {
    return this.session(id).lastError;
  }

  async logout(id: string): Promise<void> {
    const s = this.session(id);
    if (s.reconnectTimer) clearTimeout(s.reconnectTimer);
    if (s.saveTimer) clearTimeout(s.saveTimer);
    try { await s.sock?.logout(); } catch { /* sesi mungkin sudah mati */ }
    try { s.sock?.end(undefined); } catch { /* abaikan */ }
    s.sock = null;
    s.qrDataUrl = null;
    s.auth = null;
    s.status = 'disconnected';
    rmSync(this.authFile(id), { force: true });
    this.notify(s);
  }

  async sendTest(id: string, to: string, text: string): Promise<AdapterResult> {
    const s = this.session(id);
    if (s.status !== 'connected' || !s.sock) throw new Error('WhatsApp belum terhubung');
    const digits = to.replace(/\D/g, '');
    if (!digits || !text.trim()) throw new Error('Nomor dan pesan wajib diisi');
    await s.sock.sendMessage(`${digits}@s.whatsapp.net`, { text });
    return { connected: true, summary: { sent: true } };
  }

  /** Sambungkan kembali sesi yang tersimpan (engine restart). */
  async restore(ids: string[]): Promise<void> {
    for (const id of ids) {
      if (existsSync(this.authFile(id))) void this.connect(id);
    }
  }
}
