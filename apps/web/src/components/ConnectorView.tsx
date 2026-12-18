import { useEffect, useState } from 'react';
import { Link2, LogOut, Play, QrCode, Trash2 } from 'lucide-react';
import { useStore } from '../lib/store';
import type { Connector, ConnectorKind } from '../lib/api';
import { connectorKindLabel, connectorKinds, connectorStatusLabel, connectorText } from '../lib/connector-i18n';
import { Button, Chip, EmptyState, Field, inputCls } from './ui';

const fields: Record<ConnectorKind, string[]> = {
  whatsapp: ['phone'], telegram_bot: ['token'], youtube: ['apiKey'], github: ['token'], facebook_page: ['pageId', 'token'],
};

function ConnectorCard({ connector, onChanged }: { connector: Connector; onChanged: () => Promise<void> }) {
  const s = useStore(); const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn(); await onChanged(); } catch (e) { s.toast((e as Error).message, 'error'); } finally { setBusy(false); } };
  return <article className="glass-card flex flex-col gap-3 rounded-lg p-4" aria-label={connector.label}>
    <div className="flex items-start justify-between gap-3"><div><h3 className="font-label text-label-lg text-on-surface">{connector.label}</h3><p className="font-body text-body-sm text-on-surface-variant">{connectorKindLabel(connector.kind)}</p></div><Chip tone={connector.status === 'connected' ? 'primary' : 'neutral'}>{connectorStatusLabel(connector.status)}</Chip></div>
    {connector.lastError && <p className="font-body text-body-sm text-error">{connector.lastError}</p>}
    {connector.kind === 'whatsapp' && connector.qr && <div className="rounded-md bg-white p-3 text-center"><img src={connector.qr} alt={connectorText.id.qr} className="mx-auto size-48" /><p className="mt-2 font-body text-body-sm text-black">{connectorText.id.qr}</p></div>}
    <p className="font-body text-body-sm text-on-surface-variant">{connectorText.id.v1}</p>{connector.kind === 'telegram_bot' && <Button variant="ghost" disabled={busy} onClick={() => void act(() => s.client.sendTelegramTest(connector.id, window.prompt('Chat ID Telegram') ?? '', window.prompt('Pesan') ?? ''))}>Kirim uji Telegram</Button>}
    <div className="flex flex-wrap gap-2"><Button variant="secondary" disabled={busy} onClick={() => void act(() => s.client.testConnector(connector.id))}><Play size={14} /> {connectorText.id.test}</Button>{connector.kind === 'whatsapp' && <Button variant="ghost" disabled={busy} onClick={() => void act(() => connector.status === 'connected' ? s.client.logoutWhatsAppConnector(connector.id) : s.client.startWhatsAppConnector(connector.id))}>{connector.status === 'connected' ? <LogOut size={14} /> : <QrCode size={14} />} {connector.status === 'connected' ? connectorText.id.disconnect : 'Tampilkan QR'}</Button>}<Button variant="ghost" disabled={busy} onClick={() => void act(() => s.client.deleteConnector(connector.id))}><Trash2 size={14} /> {connectorText.id.remove}</Button></div>
  </article>;
}

export function ConnectorView() {
  const s = useStore(); const [label, setLabel] = useState(''); const [kind, setKind] = useState<ConnectorKind>('github'); const [credentials, setCredentials] = useState<Record<string, string>>({}); const [busy, setBusy] = useState(false);
  useEffect(() => { void s.refreshConnectors().catch(() => undefined); }, [s.refreshConnectors]);
  useEffect(() => { const whatsapp = s.connectors.some((c) => c.kind === 'whatsapp' && c.status === 'connecting'); if (!whatsapp) return; const timer = window.setInterval(() => void s.refreshConnectors(), 2000); return () => window.clearInterval(timer); }, [s.connectors, s.refreshConnectors]);
  const save = async (e: React.FormEvent) => { e.preventDefault(); setBusy(true); try { await s.client.createConnector(kind, label.trim(), credentials); setLabel(''); setCredentials({}); await s.refreshConnectors(); } catch (err) { s.toast((err as Error).message, 'error'); } finally { setBusy(false); } };
  return <main className="scroll-area flex-1 overflow-y-auto p-4 md:p-6"><div className="mx-auto max-w-5xl space-y-6"><header><p className="font-label text-label-sm text-primary">Integrasi workspace</p><h1 className="font-title text-title-lg text-on-surface">{connectorText.id.title}</h1><p className="mt-1 max-w-2xl font-body text-body-md text-on-surface-variant">Hubungkan layanan untuk menguji akses dari workspace ini. Kredensial tidak pernah ditampilkan kembali.</p></header><section className="glass-panel rounded-xl p-4"><h2 className="font-title text-title-md text-on-surface">{connectorText.id.add}</h2><form className="mt-4 grid gap-4 md:grid-cols-3" onSubmit={(e) => void save(e)}><Field label="Jenis"><select value={kind} onChange={(e) => { setKind(e.target.value as ConnectorKind); setCredentials({}); }} className={inputCls}>{connectorKinds.map((k) => <option key={k} value={k}>{connectorKindLabel(k)}</option>)}</select></Field><Field label="Label"><input required maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} className={inputCls} placeholder="Contoh: GitHub tim" /></Field>{fields[kind].map((field) => <Field key={field} label={field}><input required type={field === 'token' || field === 'apiKey' ? 'password' : 'text'} autoComplete="new-password" value={credentials[field] ?? ''} onChange={(e) => setCredentials((current) => ({ ...current, [field]: e.target.value }))} className={inputCls} /></Field>)}<div className="md:col-span-3"><Button type="submit" variant="primary" disabled={busy || !label.trim()}><Link2 size={14} /> {connectorText.id.save}</Button></div></form></section><section><h2 className="mb-3 font-title text-title-md text-on-surface">{connectorText.id.connected}</h2>{s.connectors.length === 0 ? <EmptyState title="Belum ada connector" body="Tambahkan connector untuk mulai menguji koneksi." /> : <div className="grid gap-4 md:grid-cols-2">{s.connectors.map((c) => <ConnectorCard key={c.id} connector={c} onChanged={s.refreshConnectors} />)}</div>}</section></div></main>;
}
