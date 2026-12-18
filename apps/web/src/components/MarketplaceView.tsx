import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, ShoppingBag, Store, Upload, X } from 'lucide-react';
import { useStore } from '../lib/store';
import type { SkillListing, SkillPurchase } from '../lib/types';
import { Button, cx } from './ui';

const fmtAstac = (n: number) => n.toLocaleString('id-ID');
const statusLabel: Record<string, string> = {
  pending: 'Diproses', completed: 'Selesai', refunded: 'Direfund', failed: 'Gagal',
  active: 'Dijual', unlisted: 'Disembunyikan', removed: 'Ditarik operator',
};

function errText(e: unknown): string {
  const msg = e instanceof Error ? e.message : '';
  return msg || 'Terjadi kesalahan. Coba lagi.';
}

export function MarketplaceView() {
  const s = useStore();
  const [tab, setTab] = useState<'browse' | 'mine'>('browse');
  const [listings, setListings] = useState<SkillListing[] | null>(null);
  const [mine, setMine] = useState<{ listings: SkillListing[]; purchases: SkillPurchase[] } | null>(null);
  const [selected, setSelected] = useState<SkillListing | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [botBalance, setBotBalance] = useState<number | null>(null);
  const [balanceAt, setBalanceAt] = useState('');

  const load = useCallback(async () => {
    try {
      const [l, m] = await Promise.all([s.client.listSkillListings(), s.client.myMarketplace()]);
      setListings(l); setMine(m); setError('');
    } catch (e) { setError(errText(e)); }
  }, [s.client]);
  useEffect(() => { void load(); }, [load]);

  const openDetail = async (l: SkillListing) => {
    setSelected(l);
    try {
      const [detail, link] = await Promise.all([s.client.getSkillListing(l.id), s.client.telegramLinkStatus()]);
      setSelected(detail);
      setBotBalance(link.meter?.balance ?? null);
      setBalanceAt(new Date().toLocaleTimeString('id-ID'));
    } catch (e) { setError(errText(e)); }
  };

  const buy = async (l: SkillListing) => {
    setBusy('buy'); setError('');
    try {
      const p = await s.client.buySkillListing(l.id);
      s.toast(p.status === 'completed' ? `Skill "${l.title}" berhasil dibeli.` : p.status === 'pending' ? 'Pembelian sedang diproses — status akan diperbarui.' : `Pembelian ${statusLabel[p.status] ?? p.status}.`, p.status === 'completed' ? 'success' : 'info');
      setSelected(null);
      await load();
    } catch (e) { setError(errText(e)); } finally { setBusy(''); }
  };

  const ownedIds = new Set((mine?.purchases ?? []).filter((p) => p.status === 'completed').map((p) => p.listing_id));

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6">
      <header className="mb-5 flex flex-wrap items-center gap-3">
        <Store size={22} aria-hidden />
        <h1 className="text-xl font-semibold">Marketplace Skill</h1>
        <div className="ml-auto flex gap-2" role="tablist" aria-label="Marketplace">
          <Button variant={tab === 'browse' ? 'primary' : 'ghost'} onClick={() => setTab('browse')}>Jelajahi</Button>
          <Button variant={tab === 'mine' ? 'primary' : 'ghost'} onClick={() => setTab('mine')}>Skill Saya</Button>
        </div>
      </header>
      {error && <p className="mb-4 rounded-md border border-error/40 bg-error/10 px-3 py-2 text-sm" role="alert">{error}</p>}
      {tab === 'browse' ? (
        listings === null ? (
          <div className="flex h-40 items-center justify-center text-on-surface-variant"><Loader2 size={20} className="animate-spin" aria-hidden /></div>
        ) : listings.length === 0 ? (
          <p className="text-on-surface-variant">Belum ada skill yang dijual. Jadilah penjual pertama lewat tab Skill Saya.</p>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {listings.map((l) => (
              <article key={l.id} className="flex flex-col rounded-lg border border-outline-variant bg-surface p-4">
                <h2 className="font-semibold">{l.title}</h2>
                <p className="text-sm text-on-surface-variant">oleh {l.seller_name ?? 'Pengguna AstaMesh'} · terjual {l.sales_count}</p>
                <p className="mt-2 line-clamp-3 text-sm">{l.description}</p>
                <div className="mt-auto flex items-center justify-between pt-4">
                  <span className="font-mono font-semibold tnum">{fmtAstac(l.price_astac)} ASTAC</span>
                  <Button variant="ghost" onClick={() => void openDetail(l)}>{ownedIds.has(l.id) ? 'Dimiliki' : 'Lihat'}</Button>
                </div>
              </article>
            ))}
          </div>
        )
      ) : (
        <MySkills mine={mine} reload={load} setError={setError} />
      )}
      {selected && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label={selected.title}>
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-lg bg-surface p-5">
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">{selected.title}</h2>
                <p className="text-sm text-on-surface-variant">oleh {selected.seller_name ?? 'Pengguna AstaMesh'} · terjual {selected.sales_count}</p>
              </div>
              <Button variant="ghost" onClick={() => setSelected(null)} aria-label="Tutup"><X size={18} aria-hidden /></Button>
            </div>
            <p className="mb-3 text-sm">{selected.description}</p>
            <h3 className="mb-1 text-sm font-semibold">Pratinjau SKILL.md (10 baris pertama)</h3>
            <pre className="mb-3 max-h-56 overflow-auto whitespace-pre-wrap rounded-md bg-surface-container p-3 font-mono text-xs">{selected.preview}</pre>
            {selected.truncated && <p className="mb-3 text-sm text-on-surface-variant">Dokumen penuh {selected.original_length.toLocaleString('id-ID')} karakter — saat dipasang ke agent, 20.000 karakter pertama yang dipakai.</p>}
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-mono text-lg font-semibold tnum">{fmtAstac(selected.price_astac)} ASTAC</span>
              {botBalance !== null && <span className="text-sm text-on-surface-variant">Saldo bot kamu: {fmtAstac(botBalance)} ASTAC (diperiksa {balanceAt})</span>}
              {ownedIds.has(selected.id) ? (
                <span className="text-sm font-medium">Sudah dimiliki — pasang dari tab Skill Saya.</span>
              ) : (
                <Button variant="primary" disabled={busy === 'buy'} onClick={() => void buy(selected)}>
                  {busy === 'buy' ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <ShoppingBag size={16} aria-hidden />} Beli skill
                </Button>
              )}
            </div>
            <p className="mt-3 text-sm text-on-surface-variant">Pembelian memakai saldo ASTAC bot dan memerlukan tautan Telegram aktif untuk pembeli dan penjual. Penjual menerima harga penuh (fee 0%).</p>
          </div>
        </div>
      )}
    </div>
  );
}

function MySkills({ mine, reload, setError }: { mine: { listings: SkillListing[]; purchases: SkillPurchase[] } | null; reload: () => Promise<void>; setError: (v: string) => void }) {
  const s = useStore();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [price, setPrice] = useState('100');
  const [file, setFile] = useState<{ name: string; content: string } | null>(null);
  const [busy, setBusy] = useState('');
  const [installAgent, setInstallAgent] = useState<Record<string, string>>({});
  const fileRef = useRef<HTMLInputElement>(null);
  const agents = s.agents.filter((a) => a.kind !== 'human');

  const pickFile = async (f: File | undefined) => {
    if (!f) return;
    if (!/\.md$/i.test(f.name)) { setError('File skill harus berekstensi .md'); return; }
    if (f.size > 262144) { setError('File SKILL.md maksimal 256 KB.'); return; }
    setFile({ name: f.name, content: await f.text() });
  };

  const upload = async () => {
    const priceNum = Number(price);
    if (!file) { setError('Pilih file SKILL.md terlebih dahulu.'); return; }
    if (!Number.isInteger(priceNum) || priceNum < 100) { setError('Harga minimal 100 ASTAC.'); return; }
    setBusy('upload'); setError('');
    try {
      await s.client.createSkillListing({ title, description, filename: file.name, skill_md: file.content, price_astac: priceNum });
      s.toast('Skill berhasil diterbitkan di Marketplace.', 'success');
      setTitle(''); setDescription(''); setPrice('100'); setFile(null);
      await reload();
    } catch (e) { setError(errText(e)); } finally { setBusy(''); }
  };

  const install = async (p: SkillPurchase) => {
    const agentId = installAgent[p.id] ?? agents[0]?.id;
    if (!agentId) { setError('Belum ada agent untuk dipasangi skill.'); return; }
    setBusy(p.id); setError('');
    try {
      const r = await s.client.installSkill(p.id, agentId);
      s.toast(r.truncated ? `Skill terpasang (20.000 dari ${r.original_length.toLocaleString('id-ID')} karakter pertama).` : 'Skill terpasang ke agent.', 'success');
    } catch (e) { setError(errText(e)); } finally { setBusy(''); }
  };

  const unlist = async (l: SkillListing) => {
    setBusy(l.id); setError('');
    try { await s.client.unlistSkillListing(l.id); await reload(); } catch (e) { setError(errText(e)); } finally { setBusy(''); }
  };

  if (!mine) return <div className="flex h-40 items-center justify-center text-on-surface-variant"><Loader2 size={20} className="animate-spin" aria-hidden /></div>;
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <section aria-label="Upload skill">
        <h2 className="mb-3 font-semibold">Jual skill baru</h2>
        <div className="space-y-3">
          <label className="block text-sm">Nama/Judul Skill
            <input className="mt-1 w-full rounded-md border border-outline-variant bg-surface px-3 py-2" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="Mis. Riset Pasar UMKM" />
          </label>
          <label className="block text-sm">Deskripsi Skill
            <textarea className="mt-1 w-full rounded-md border border-outline-variant bg-surface px-3 py-2" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} rows={3} placeholder="Jelaskan kemampuan yang diberikan skill ini ke agent." />
          </label>
          <div className="text-sm">
            <span>File SKILL.md</span>
            <div className="mt-1 flex items-center gap-2">
              <Button variant="ghost" onClick={() => fileRef.current?.click()}><Upload size={16} aria-hidden /> Pilih file .md</Button>
              <span className="text-on-surface-variant">{file ? `${file.name} (${file.content.length.toLocaleString('id-ID')} karakter)` : 'Belum dipilih'}</span>
              <input ref={fileRef} type="file" accept=".md,text/markdown" className="hidden" onChange={(e) => void pickFile(e.target.files?.[0])} />
            </div>
          </div>
          <label className="block text-sm">Harga (ASTAC, minimal 100)
            <input className="mt-1 w-full rounded-md border border-outline-variant bg-surface px-3 py-2" value={price} onChange={(e) => setPrice(e.target.value)} inputMode="numeric" />
          </label>
          <Button variant="primary" disabled={busy === 'upload'} onClick={() => void upload()}>
            {busy === 'upload' ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null} Terbitkan skill
          </Button>
          <p className="text-sm text-on-surface-variant">Kamu menerima harga penuh setiap penjualan (fee platform 0%). Pembeli dan penjual wajib memiliki tautan Telegram aktif.</p>
        </div>
        <h3 className="mb-2 mt-6 font-semibold">Listing saya</h3>
        {mine.listings.length === 0 ? <p className="text-sm text-on-surface-variant">Belum ada listing.</p> : (
          <ul className="space-y-2">
            {mine.listings.map((l) => (
              <li key={l.id} className="flex items-center justify-between gap-2 rounded-md border border-outline-variant px-3 py-2">
                <span className="text-sm"><span className="font-medium">{l.title}</span> · {fmtAstac(l.price_astac)} ASTAC · terjual {l.sales_count} · {statusLabel[l.status] ?? l.status}</span>
                {l.status === 'active' && <Button variant="ghost" disabled={busy === l.id} onClick={() => void unlist(l)}>Sembunyikan</Button>}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-label="Pembelian saya">
        <h2 className="mb-3 font-semibold">Pembelian saya</h2>
        {mine.purchases.length === 0 ? <p className="text-sm text-on-surface-variant">Belum ada pembelian.</p> : (
          <ul className="space-y-3">
            {mine.purchases.map((p) => (
              <li key={p.id} className={cx('rounded-md border border-outline-variant px-3 py-3')}>
                <p className="text-sm"><span className="font-medium">{p.title ?? p.listing_id}</span> · {fmtAstac(p.price_astac)} ASTAC · {statusLabel[p.status] ?? p.status}{p.last_error_code ? ` (${p.last_error_code})` : ''}</p>
                {p.status === 'completed' && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <select className="rounded-md border border-outline-variant bg-surface px-2 py-1 text-sm" value={installAgent[p.id] ?? agents[0]?.id ?? ''} onChange={(e) => setInstallAgent((v) => ({ ...v, [p.id]: e.target.value }))} aria-label="Pilih agent">
                      {agents.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
                    </select>
                    <Button variant="primary" disabled={busy === p.id || agents.length === 0} onClick={() => void install(p)}>
                      {busy === p.id ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null} Pasang ke agent
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
