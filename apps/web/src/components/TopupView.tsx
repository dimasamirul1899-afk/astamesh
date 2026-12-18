import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, Loader2, QrCode, RefreshCw, Wallet } from 'lucide-react';
import { useStore } from '../lib/store';
import type { TopupInvoice, WalletInfo } from '../lib/types';
import { Button, cx } from './ui';

const fmt = (n: number) => n.toLocaleString('id-ID');
const QUICK = [5000, 10000, 25000, 50000];
const statusLabel: Record<string, string> = { pending: 'Menunggu pembayaran', settled: 'Terbayar (SETTLED)', expired: 'Kedaluwarsa', failed: 'Gagal' };

function errText(e: unknown): string {
  return e instanceof Error && e.message ? e.message : 'Terjadi kesalahan. Coba lagi.';
}

export function TopupView() {
  const s = useStore();
  const [wallet, setWallet] = useState<WalletInfo | null>(null);
  const [history, setHistory] = useState<TopupInvoice[]>([]);
  const [amount, setAmount] = useState('5000');
  const [invoice, setInvoice] = useState<TopupInvoice | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [now, setNow] = useState(Date.now());
  const requestIdRef = useRef<string>('');
  const pollingRef = useRef(false);

  const load = useCallback(async () => {
    try {
      const [w, h] = await Promise.all([s.client.getWallet(), s.client.listTopups()]);
      setWallet(w); setHistory(h); setError('');
      const pending = h.find((i) => i.status === 'pending');
      if (pending) setInvoice((cur) => cur ?? pending);
    } catch (e) { setError(errText(e)); }
  }, [s.client]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const poll = useCallback(async (invoiceId: string) => {
    if (pollingRef.current) return;
    pollingRef.current = true;
    try {
      const r = await s.client.topupStatus(invoiceId);
      setInvoice(r.invoice);
      if (r.invoice.status !== 'pending') {
        if (r.invoice.status === 'settled') s.toast('Pembayaran terkonfirmasi (SETTLED). Saldo ASTAC masuk.', 'success');
        await load();
      }
    } catch { /* polling berikutnya mencoba lagi */ } finally { pollingRef.current = false; }
  }, [s.client, s, load]);

  useEffect(() => {
    if (!invoice || invoice.status !== 'pending') return;
    const t = setInterval(() => void poll(invoice.invoice_id), 5000);
    return () => clearInterval(t);
  }, [invoice, poll]);

  const create = async () => {
    const amountRp = Number(amount);
    if (!Number.isInteger(amountRp) || amountRp < 5000) { setError('Topup minimal Rp5.000 (250.000 ASTAC).'); return; }
    if (!requestIdRef.current) requestIdRef.current = crypto.randomUUID();
    setBusy('create'); setError('');
    try {
      const inv = await s.client.createTopup(amountRp, requestIdRef.current);
      requestIdRef.current = '';
      setInvoice(inv);
      await load();
    } catch (e) { setError(errText(e)); } finally { setBusy(''); }
  };

  const merge = async () => {
    setBusy('merge'); setError('');
    try { setWallet(await s.client.mergeWallet()); } catch (e) { setError(errText(e)); } finally { setBusy(''); }
  };

  const copyQr = async () => {
    if (!invoice?.qr_string) return;
    try { await navigator.clipboard.writeText(invoice.qr_string); s.toast('Payload QR disalin.', 'success'); } catch { setError('Gagal menyalin payload QR.'); }
  };

  const secondsLeft = invoice?.expires_at ? Math.max(0, Math.floor((Date.parse(invoice.expires_at) - now) / 1000)) : null;
  const w = wallet?.wallet;

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6">
      <header className="mb-5 flex items-center gap-3">
        <Wallet size={22} aria-hidden />
        <h1 className="text-xl font-semibold">Topup ASTAC</h1>
      </header>
      {error && <p className="mb-4 rounded-md border border-error/40 bg-error/10 px-3 py-2 text-sm" role="alert">{error}</p>}
      <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <section className="rounded-lg border border-outline-variant bg-surface p-4" aria-label="Saldo wallet mesh">
          <h2 className="text-sm text-on-surface-variant">Saldo wallet AstaMesh</h2>
          <p className="font-mono text-2xl font-semibold tnum">{w ? `${fmt(w.balance_astac)} ASTAC` : '…'}</p>
          {w?.frozen && <p className="mt-1 text-sm">Wallet dibekukan selama merge ke bot.</p>}
          {w?.needs_reconciliation && <p className="mt-1 text-sm">Sisa saldo setelah merge perlu rekonsiliasi operator — saldo tidak hilang, hubungi admin.</p>}
          {w && w.merge_status === 'error' && <p className="mt-1 text-sm">Merge terakhir gagal ({w.merge_error_code ?? 'tidak diketahui'}). Coba lagi.</p>}
          {wallet && !wallet.link.linked && <p className="mt-1 text-sm text-on-surface-variant">Belum terhubung Telegram — saldo topup masuk ke wallet ini, lalu digabung ke bot sekali saat kamu menghubungkan Telegram.</p>}
          {wallet?.link.linked && w && w.merge_status !== 'merged' && (
            <Button variant="ghost" disabled={busy === 'merge'} onClick={() => void merge()}>
              {busy === 'merge' ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <RefreshCw size={16} aria-hidden />} Gabungkan ke saldo bot
            </Button>
          )}
        </section>
        <section className="rounded-lg border border-outline-variant bg-surface p-4" aria-label="Saldo bot ASTAC">
          <h2 className="text-sm text-on-surface-variant">Saldo bot ASTAC (Telegram)</h2>
          <p className="font-mono text-2xl font-semibold tnum">
            {wallet === null ? '…' : wallet.bot_balance === null ? 'Tidak tersedia' : `${fmt(wallet.bot_balance)} ASTAC`}
          </p>
          <p className="mt-1 text-sm text-on-surface-variant">Dipakai agent gratis dan Marketplace Skill. Topup saat terhubung Telegram langsung masuk ke saldo ini.</p>
        </section>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section aria-label="Buat topup">
          <h2 className="mb-3 font-semibold">Topup via QRIS</h2>
          <div className="mb-3 flex flex-wrap gap-2">
            {QUICK.map((q) => (
              <Button key={q} variant={amount === String(q) ? 'primary' : 'ghost'} onClick={() => { setAmount(String(q)); requestIdRef.current = ''; }}>
                Rp{fmt(q)}
              </Button>
            ))}
          </div>
          <label className="block text-sm">Nominal (Rp, minimal 5.000)
            <input className="mt-1 w-full rounded-md border border-outline-variant bg-surface px-3 py-2" value={amount} onChange={(e) => { setAmount(e.target.value); requestIdRef.current = ''; }} inputMode="numeric" />
          </label>
          <p className="mt-2 text-sm text-on-surface-variant">Harga Rp0,02/ASTAC — Rp{fmt(Number(amount) || 0)} = {fmt((Number(amount) || 0) * 50)} ASTAC.</p>
          <Button variant="primary" className="mt-3" disabled={busy === 'create'} onClick={() => void create()}>
            {busy === 'create' ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <QrCode size={16} aria-hidden />} Buat QRIS
          </Button>
          <p className="mt-3 text-sm font-medium">Saldo masuk setelah pembayaran terkonfirmasi (SETTLED).</p>
        </section>

        <section aria-label="Invoice aktif">
          <h2 className="mb-3 font-semibold">Invoice</h2>
          {!invoice ? (
            <p className="text-sm text-on-surface-variant">Belum ada invoice aktif. Buat QRIS untuk mulai topup.</p>
          ) : (
            <div className="rounded-lg border border-outline-variant bg-surface p-4">
              <p className="text-sm">Rp{fmt(invoice.amount_rp)} → {fmt(invoice.astac_amount)} ASTAC · {statusLabel[invoice.status] ?? invoice.status}</p>
              {invoice.status === 'pending' && secondsLeft !== null && (
                <p className="text-sm text-on-surface-variant">Berlaku {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, '0')} lagi</p>
              )}
              {invoice.status === 'pending' && invoice.qr_image_url && (
                <img src={invoice.qr_image_url} alt="Kode QRIS pembayaran" className="mx-auto my-3 h-56 w-56 rounded-md bg-white object-contain p-2" />
              )}
              {invoice.status === 'pending' && !invoice.qr_image_url && invoice.qr_string && (
                <p className="my-3 break-all rounded-md bg-surface-container p-3 font-mono text-xs">{invoice.qr_string}</p>
              )}
              {invoice.status === 'pending' && invoice.qr_string && (
                <Button variant="ghost" onClick={() => void copyQr()}><Copy size={16} aria-hidden /> Salin payload QR</Button>
              )}
              {invoice.status === 'settled' && (
                <p className="mt-2 text-sm">Terkonfirmasi {invoice.settled_at ? new Date(invoice.settled_at).toLocaleString('id-ID') : ''} · masuk ke {invoice.credited_to === 'bot' ? 'saldo bot' : 'wallet AstaMesh'}.</p>
              )}
              <p className="mt-2 font-mono text-xs text-on-surface-variant">{invoice.invoice_id}</p>
            </div>
          )}
          <h3 className="mb-2 mt-6 font-semibold">Riwayat topup</h3>
          {history.length === 0 ? <p className="text-sm text-on-surface-variant">Belum ada topup.</p> : (
            <ul className="space-y-2">
              {history.map((h) => (
                <li key={h.invoice_id} className={cx('flex items-center justify-between rounded-md border border-outline-variant px-3 py-2 text-sm')}>
                  <span>Rp{fmt(h.amount_rp)} → {fmt(h.astac_amount)} ASTAC</span>
                  <span>{statusLabel[h.status] ?? h.status}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
