import { useEffect, useRef, useState } from 'react';
import { Link2, LogOut, Play, QrCode, Send, Trash2 } from 'lucide-react';
import { useStore } from '../lib/store';
import type { Connector, ConnectorKind } from '../lib/api';
import { connectorKindLabel, connectorKinds, connectorStatusLabel, connectorText } from '../lib/connector-i18n';
import { Button, Chip, EmptyState, Field, inputCls } from './ui';

const t = connectorText.id;

const kindFields: Record<ConnectorKind, Array<{ key: string; label: string; secret: boolean; placeholder?: string }>> = {
  whatsapp: [{ key: 'phone', label: 'Nomor WhatsApp pemilik', secret: false, placeholder: '62812…' }],
  telegram_bot: [{ key: 'token', label: 'Token bot (BotFather)', secret: true }],
  youtube: [{ key: 'apiKey', label: 'API key Google', secret: true }],
  github: [{ key: 'token', label: 'Personal Access Token', secret: true }],
  facebook_page: [
    { key: 'pageId', label: 'Page ID', secret: false },
    { key: 'token', label: 'Page access token', secret: true },
  ],
};

const kindDescriptions: Record<ConnectorKind, string> = {
  whatsapp: 'Hubungkan WhatsApp lewat pemindaian QR. v1: status + kirim pesan uji ke nomor pemilik.',
  telegram_bot: 'Bot Telegram dari token BotFather. v1: uji koneksi + kirim pesan uji; pesan masuk belum didukung.',
  youtube: 'YouTube Data API dengan API key. v1: uji validitas kunci.',
  github: 'GitHub dengan Personal Access Token. v1: uji identitas + daftar repo publik.',
  facebook_page: 'Facebook Page dengan Page access token. v1: uji identitas Page; posting belum didukung.',
};

function summaryText(connector: Connector): string | null {
  const summary = connector.config.summary as Record<string, unknown> | undefined;
  if (!summary) return null;
  if (typeof summary.username === 'string') return `@${summary.username}`;
  if (typeof summary.login === 'string') return summary.login;
  if (typeof summary.name === 'string') return summary.name;
  return null;
}

function ConnectorCard({ connector, onChanged }: { connector: Connector; onChanged: () => Promise<void> }) {
  const s = useStore();
  const [busy, setBusy] = useState(false);
  const [qr, setQr] = useState<string | null>(null);
  const [waText, setWaText] = useState('Pesan uji dari AstaMesh');
  const [tgChatId, setTgChatId] = useState('');
  const [tgText, setTgText] = useState('Pesan uji dari AstaMesh');
  const polling = connector.kind === 'whatsapp' && (connector.status === 'connecting' || connector.status === 'pairing');

  const act = async (fn: () => Promise<unknown>, okMsg?: string) => {
    setBusy(true);
    try {
      await fn();
      await onChanged();
      if (okMsg) s.toast(okMsg, 'success');
    } catch (e) {
      s.toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!polling) return;
    const timer = window.setInterval(() => {
      void s.client.whatsappStatusConnector(connector.id).then(async (state) => {
        setQr(state.qr);
        if (state.status === 'connected' || state.status === 'error' || state.status === 'disconnected') {
          await onChanged();
        }
      }).catch(() => undefined);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [polling, connector.id, s.client, onChanged]);

  const startWhatsApp = () => act(async () => {
    const state = await s.client.startWhatsAppConnector(connector.id);
    setQr(state.qr);
  });

  const summary = summaryText(connector);

  return (
    <article className="glass-card flex flex-col gap-3 rounded-lg p-4" aria-label={connector.label}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-label text-label-lg text-on-surface">{connector.label}</h3>
          <p className="font-body text-body-sm text-on-surface-variant">
            {connectorKindLabel(connector.kind)}{summary ? ` · ${summary}` : ''}
          </p>
        </div>
        <Chip tone={connector.status === 'connected' ? 'primary' : 'neutral'}>{connectorStatusLabel(connector.status)}</Chip>
      </div>
      {connector.lastCheckedAt && (
        <p className="font-body text-body-sm text-on-surface-variant">
          Terakhir dicek: {new Date(connector.lastCheckedAt).toLocaleString('id-ID')}
        </p>
      )}
      {connector.lastError && <p className="font-body text-body-sm text-error">{connector.lastError}</p>}

      {connector.kind === 'whatsapp' && polling && (
        <div className="rounded-md bg-white p-3 text-center">
          {qr
            ? <img src={qr} alt={t.qr} className="mx-auto size-48" />
            : <p className="font-body text-body-sm text-black">Menyiapkan QR…</p>}
          <p className="mt-2 font-body text-body-sm text-black">{t.qr}. QR diperbarui otomatis; pindai dari WhatsApp → Perangkat tertaut.</p>
        </div>
      )}

      {connector.kind === 'whatsapp' && connector.status === 'connected' && (
        <div className="flex flex-col gap-2">
          <Field label="Pesan uji (ke nomor pemilik)">
            <input value={waText} onChange={(e) => setWaText(e.target.value)} className={inputCls} maxLength={500} />
          </Field>
          <Button
            variant="ghost"
            disabled={busy || !waText.trim()}
            onClick={() => void act(async () => {
              const r = await s.client.sendWhatsAppTest(connector.id, '', waText.trim());
              if (!r.connected) throw new Error(r.error ?? 'Gagal mengirim pesan uji');
            }, 'Pesan uji WhatsApp terkirim')}
          >
            <Send size={14} /> Kirim pesan uji
          </Button>
        </div>
      )}

      {connector.kind === 'telegram_bot' && connector.status === 'connected' && (
        <div className="flex flex-col gap-2">
          <Field label="Chat ID tujuan">
            <input value={tgChatId} onChange={(e) => setTgChatId(e.target.value)} className={inputCls} placeholder="123456789" />
          </Field>
          <Field label="Pesan uji">
            <input value={tgText} onChange={(e) => setTgText(e.target.value)} className={inputCls} maxLength={500} />
          </Field>
          <Button
            variant="ghost"
            disabled={busy || !tgChatId.trim() || !tgText.trim()}
            onClick={() => void act(async () => {
              const r = await s.client.sendTelegramTest(connector.id, tgChatId.trim(), tgText.trim());
              if (!r.connected) throw new Error(r.error ?? 'Gagal mengirim pesan uji');
            }, 'Pesan uji Telegram terkirim')}
          >
            <Send size={14} /> Kirim pesan uji
          </Button>
        </div>
      )}

      <p className="font-body text-body-sm text-on-surface-variant">{t.v1}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={busy} onClick={() => void act(async () => {
          const r = await s.client.testConnector(connector.id);
          if (!r.connected && r.error) throw new Error(r.error);
        }, 'Koneksi teruji')}>
          <Play size={14} /> {t.test}
        </Button>
        {connector.kind === 'whatsapp' && (
          connector.status === 'connected'
            ? (
              <Button variant="ghost" disabled={busy} onClick={() => void act(() => s.client.logoutWhatsAppConnector(connector.id), 'WhatsApp diputuskan')}>
                <LogOut size={14} /> {t.disconnect}
              </Button>
            )
            : (
              <Button variant="ghost" disabled={busy} onClick={() => void startWhatsApp()}>
                <QrCode size={14} /> Tampilkan QR
              </Button>
            )
        )}
        <Button variant="ghost" disabled={busy} onClick={() => void act(() => s.client.deleteConnector(connector.id), 'Connector dihapus')}>
          <Trash2 size={14} /> {t.remove}
        </Button>
      </div>
    </article>
  );
}

export function ConnectorView() {
  const s = useStore();
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState<ConnectorKind>('github');
  const [credentials, setCredentials] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [validated, setValidated] = useState<string | null>(null);
  const formRef = useRef<HTMLElement | null>(null);

  useEffect(() => { void s.refreshConnectors().catch(() => undefined); }, [s.refreshConnectors]);

  const pickKind = (k: ConnectorKind) => {
    setKind(k);
    setCredentials({});
    setValidated(null);
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const runValidate = async () => {
    setBusy(true);
    try {
      const r = await s.client.validateConnector(kind, credentials);
      if (r.connected) {
        setValidated('Kredensial valid. Simpan connector untuk menghubungkannya.');
        s.toast('Kredensial valid', 'success');
      } else if (kind === 'whatsapp') {
        setValidated('Nomor valid. Simpan connector, lalu pindai QR untuk menghubungkan.');
      } else {
        throw new Error(r.error ?? 'Kredensial ditolak layanan');
      }
    } catch (err) {
      setValidated(null);
      s.toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await s.client.createConnector(kind, label.trim(), credentials);
      setLabel('');
      setCredentials({});
      setValidated(null);
      await s.refreshConnectors();
      s.toast('Connector tersimpan', 'success');
    } catch (err) {
      s.toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="scroll-area flex-1 overflow-y-auto p-4 md:p-6">
      <div className="mx-auto max-w-5xl space-y-6">
        <header>
          <p className="font-label text-label-sm text-primary">Integrasi workspace</p>
          <h1 className="font-title text-title-lg text-on-surface">{t.title}</h1>
          <p className="mt-1 max-w-2xl font-body text-body-md text-on-surface-variant">
            Hubungkan layanan untuk menguji akses dari workspace ini. Kredensial tersimpan terenkripsi dan tidak pernah ditampilkan kembali.
          </p>
        </header>

        <section className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {connectorKinds.map((k) => (
            <article key={k} className="glass-card flex flex-col gap-2 rounded-lg p-4">
              <h2 className="font-label text-label-lg text-on-surface">{connectorKindLabel(k)}</h2>
              <p className="flex-1 font-body text-body-sm text-on-surface-variant">{kindDescriptions[k]}</p>
              <Button variant={kind === k ? 'primary' : 'secondary'} onClick={() => pickKind(k)}>
                <Link2 size={14} /> Hubungkan
              </Button>
            </article>
          ))}
        </section>

        <section ref={formRef} className="glass-panel rounded-xl p-4">
          <h2 className="font-title text-title-md text-on-surface">{t.add} — {connectorKindLabel(kind)}</h2>
          <form className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3" onSubmit={(e) => void save(e)}>
            <Field label="Label">
              <input required maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} className={inputCls} placeholder="Contoh: GitHub tim" />
            </Field>
            {kindFields[kind].map((field) => (
              <Field key={field.key} label={field.label}>
                <input
                  required
                  type={field.secret ? 'password' : 'text'}
                  autoComplete="new-password"
                  placeholder={field.placeholder}
                  value={credentials[field.key] ?? ''}
                  onChange={(e) => { setCredentials((current) => ({ ...current, [field.key]: e.target.value })); setValidated(null); }}
                  className={inputCls}
                />
              </Field>
            ))}
            <div className="flex flex-wrap items-center gap-2 md:col-span-3">
              <Button type="button" variant="secondary" disabled={busy} onClick={() => void runValidate()}>
                <Play size={14} /> Uji kredensial
              </Button>
              <Button type="submit" variant="primary" disabled={busy || !label.trim()}>
                <Link2 size={14} /> {t.save}
              </Button>
              {validated && <p className="font-body text-body-sm text-primary">{validated}</p>}
            </div>
          </form>
        </section>

        <section>
          <h2 className="mb-3 font-title text-title-md text-on-surface">{t.connected}</h2>
          {s.connectors.length === 0
            ? <EmptyState title="Belum ada connector" body="Pilih layanan di atas untuk mulai menghubungkan." />
            : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {s.connectors.map((c) => <ConnectorCard key={c.id} connector={c} onChanged={s.refreshConnectors} />)}
              </div>
            )}
        </section>
      </div>
    </main>
  );
}
