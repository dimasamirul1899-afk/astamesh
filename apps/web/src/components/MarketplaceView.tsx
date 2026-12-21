import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, BadgeCheck, Loader2, PackageSearch, Search, ShoppingBag, Star, Store, Upload, X } from 'lucide-react';
import { useStore } from '../lib/store';
import type { ListingSort, SellerProfile, SkillListing, SkillPurchase, SkillReview } from '../lib/types';
import { Button, cx } from './ui';

const fmtAstac = (n: number) => n.toLocaleString('id-ID');
const fmtRating = (n: number) => n.toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const statusLabel: Record<string, string> = {
  pending: 'Diproses', completed: 'Selesai', refunded: 'Direfund', failed: 'Gagal',
  active: 'Dijual', unlisted: 'Disembunyikan', removed: 'Ditarik operator',
};
const SORT_OPTIONS: { value: ListingSort; label: string }[] = [
  { value: 'newest', label: 'Terbaru' },
  { value: 'best_selling', label: 'Terlaris' },
  { value: 'rating', label: 'Rating tertinggi' },
  { value: 'price_asc', label: 'Harga terendah' },
  { value: 'price_desc', label: 'Harga tertinggi' },
];

function errText(e: unknown): string {
  const msg = e instanceof Error ? e.message : '';
  return msg || 'Terjadi kesalahan. Coba lagi.';
}

export function Stars({ value, size = 14 }: { value: number; size?: number }) {
  const filled = Math.round(value);
  return (
    <span className="inline-flex items-center gap-0.5" role="img" aria-label={`Rating ${fmtRating(value)} dari 5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <Star key={i} size={size} aria-hidden className={i <= filled ? 'fill-amber-500 text-amber-500' : 'text-outline-variant'} />
      ))}
    </span>
  );
}

export function RatingSummary({ avg, count }: { avg?: number | null; count?: number }) {
  if (avg == null || !count) return <span className="text-sm text-on-surface-variant">Belum ada ulasan</span>;
  return (
    <span className="inline-flex items-center gap-1.5 text-sm">
      <Stars value={avg} />
      <span className="font-medium tnum">{fmtRating(avg)}</span>
      <span className="text-on-surface-variant">({count} ulasan)</span>
    </span>
  );
}

export function ListingCard({ listing, owned, onOpen, onSeller }: { listing: SkillListing; owned: boolean; onOpen: (l: SkillListing) => void; onSeller: (sellerId: string) => void }) {
  return (
    <article
      className="group flex cursor-pointer flex-col rounded-lg border border-outline-variant bg-surface p-4 shadow-sm transition-shadow hover:shadow-md focus-within:ring-2 focus-within:ring-primary"
      onClick={() => onOpen(listing)}
    >
      <div className="flex items-start justify-between gap-2">
        <h2 className="min-w-0 font-semibold leading-snug">
          <button type="button" className="text-left hover:underline focus-visible:outline-none" onClick={(e) => { e.stopPropagation(); onOpen(listing); }}>{listing.title}</button>
        </h2>
        {owned && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
            <BadgeCheck size={12} aria-hidden /> Dimiliki
          </span>
        )}
      </div>
      <p className="mt-1 text-sm text-on-surface-variant">
        oleh{' '}
        <button type="button" className="font-medium text-on-surface hover:underline" onClick={(e) => { e.stopPropagation(); onSeller(listing.seller_user_id); }}>
          {listing.seller_name ?? 'Pengguna AstaMesh'}
        </button>
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <RatingSummary avg={listing.avg_rating} count={listing.review_count} />
        <span className="inline-flex items-center gap-1 text-sm text-on-surface-variant"><ShoppingBag size={13} aria-hidden /> terjual {listing.sales_count}</span>
      </div>
      <p className="mt-2 line-clamp-3 text-sm text-on-surface-variant">{listing.description}</p>
      <div className="mt-auto flex items-end justify-between gap-2 pt-4">
        <span className="text-lg font-semibold text-primary tnum">{fmtAstac(listing.price_astac)} <span className="text-sm font-medium">ASTAC</span></span>
        <span className="text-sm font-medium text-primary group-hover:underline">{owned ? 'Lihat & ulas' : 'Lihat detail'}</span>
      </div>
    </article>
  );
}

function CardSkeleton() {
  return (
    <div className="flex flex-col rounded-lg border border-outline-variant bg-surface p-4" aria-hidden>
      <div className="h-5 w-3/4 animate-pulse rounded bg-surface-container" />
      <div className="mt-2 h-4 w-1/3 animate-pulse rounded bg-surface-container" />
      <div className="mt-3 h-4 w-full animate-pulse rounded bg-surface-container" />
      <div className="mt-2 h-4 w-5/6 animate-pulse rounded bg-surface-container" />
      <div className="mt-6 h-6 w-1/2 animate-pulse rounded bg-surface-container" />
    </div>
  );
}

interface Filters { q: string; sort: ListingSort; minPrice: string; maxPrice: string; ownedOnly: boolean }
const DEFAULT_FILTERS: Filters = { q: '', sort: 'newest', minPrice: '', maxPrice: '', ownedOnly: false };

function filtersFromUrl(): Filters {
  try {
    const p = new URLSearchParams(window.location.search);
    const sort = p.get('sort');
    return {
      q: p.get('q') ?? '',
      sort: SORT_OPTIONS.some((o) => o.value === sort) ? (sort as ListingSort) : 'newest',
      minPrice: p.get('min') ?? '',
      maxPrice: p.get('max') ?? '',
      ownedOnly: p.get('owned') === '1',
    };
  } catch { return DEFAULT_FILTERS; }
}

function filtersToUrl(f: Filters) {
  try {
    const p = new URLSearchParams(window.location.search);
    const set = (k: string, v: string) => { if (v) p.set(k, v); else p.delete(k); };
    set('q', f.q.trim()); set('sort', f.sort === 'newest' ? '' : f.sort);
    set('min', f.minPrice); set('max', f.maxPrice); set('owned', f.ownedOnly ? '1' : '');
    const qs = p.toString();
    window.history.replaceState(null, '', qs ? `${window.location.pathname}?${qs}` : window.location.pathname);
  } catch { /* URL sync best-effort */ }
}

export function MarketplaceView() {
  const s = useStore();
  const [tab, setTab] = useState<'browse' | 'purchased' | 'mine'>('browse');
  const [filters, setFilters] = useState<Filters>(filtersFromUrl);
  const [applied, setApplied] = useState<Filters>(filters);
  const [listings, setListings] = useState<SkillListing[] | null>(null);
  const [total, setTotal] = useState(0);
  const [mine, setMine] = useState<{ listings: SkillListing[]; purchases: SkillPurchase[] } | null>(null);
  const [selected, setSelected] = useState<SkillListing | null>(null);
  const [sellerView, setSellerView] = useState<SellerProfile | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [botBalance, setBotBalance] = useState<number | null>(null);
  const [balanceAt, setBalanceAt] = useState('');

  useEffect(() => {
    const t = setTimeout(() => { setApplied(filters); filtersToUrl(filters); }, 300);
    return () => clearTimeout(t);
  }, [filters]);

  const loadMine = useCallback(async () => {
    try { setMine(await s.client.myMarketplace()); } catch (e) { setError(errText(e)); }
  }, [s.client]);
  useEffect(() => { void loadMine(); }, [loadMine]);

  const loadListings = useCallback(async () => {
    try {
      const r = await s.client.listSkillListings({
        q: applied.q, sort: applied.sort, ownedOnly: applied.ownedOnly,
        minPrice: applied.minPrice ? Number(applied.minPrice) : undefined,
        maxPrice: applied.maxPrice ? Number(applied.maxPrice) : undefined,
      });
      setListings(r.listings); setTotal(r.total); setError('');
    } catch (e) { setError(errText(e)); }
  }, [s.client, applied]);
  useEffect(() => { if (tab === 'browse' && !sellerView) void loadListings(); }, [loadListings, tab, sellerView]);

  const reload = useCallback(async () => { await Promise.all([loadMine(), loadListings()]); }, [loadMine, loadListings]);

  const openDetail = async (l: SkillListing) => {
    setSelected(l);
    try {
      const [detail, link] = await Promise.all([s.client.getSkillListing(l.id), s.client.telegramLinkStatus()]);
      setSelected(detail);
      setBotBalance(link.meter?.balance ?? null);
      setBalanceAt(new Date().toLocaleTimeString('id-ID'));
    } catch (e) { setError(errText(e)); }
  };

  const openSeller = async (sellerId: string) => {
    setBusy('seller'); setError('');
    try { setSellerView(await s.client.getSellerProfile(sellerId)); setTab('browse'); }
    catch (e) { setError(errText(e)); } finally { setBusy(''); }
  };

  const buy = async (l: SkillListing) => {
    setBusy('buy'); setError('');
    try {
      const p = await s.client.buySkillListing(l.id);
      s.toast(p.status === 'completed' ? `Skill "${l.title}" berhasil dibeli.` : p.status === 'pending' ? 'Pembelian sedang diproses — status akan diperbarui.' : `Pembelian ${statusLabel[p.status] ?? p.status}.`, p.status === 'completed' ? 'success' : 'info');
      await reload();
      if (p.status === 'completed') await openDetail(l);
    } catch (e) { setError(errText(e)); } finally { setBusy(''); }
  };

  const ownedIds = new Set((mine?.purchases ?? []).filter((p) => p.status === 'completed').map((p) => p.listing_id));
  const hasActiveFilter = applied.q.trim() !== '' || applied.minPrice !== '' || applied.maxPrice !== '' || applied.ownedOnly;
  const resetFilters = () => setFilters(DEFAULT_FILTERS);

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6">
      <header className="mb-4 flex flex-wrap items-center gap-3">
        <Store size={22} aria-hidden />
        <div>
          <h1 className="text-xl font-semibold">Marketplace Skill</h1>
          <p className="text-sm text-on-surface-variant">Skill agent dari komunitas — dibayar ASTAC, penjual menerima harga penuh.</p>
        </div>
        <div className="ml-auto flex flex-wrap gap-2" role="tablist" aria-label="Marketplace">
          <Button variant={tab === 'browse' ? 'primary' : 'ghost'} onClick={() => { setTab('browse'); setSellerView(null); }}>Jelajahi</Button>
          <Button variant={tab === 'purchased' ? 'primary' : 'ghost'} onClick={() => setTab('purchased')}>Sudah Dibeli</Button>
          <Button variant={tab === 'mine' ? 'primary' : 'ghost'} onClick={() => setTab('mine')}>Skill Saya</Button>
        </div>
      </header>
      {error && <p className="mb-4 rounded-md border border-error/40 bg-error/10 px-3 py-2 text-sm" role="alert">{error}</p>}

      {tab === 'browse' && sellerView ? (
        <SellerPanel profile={sellerView} ownedIds={ownedIds} onBack={() => setSellerView(null)} onOpen={(l) => void openDetail(l)} onSeller={(id) => void openSeller(id)} />
      ) : tab === 'browse' ? (
        <>
          <div className="sticky top-0 z-10 -mx-4 mb-4 border-b border-outline-variant bg-surface/95 px-4 py-3 backdrop-blur">
            <div className="flex flex-wrap items-center gap-2">
              <label className="relative min-w-52 flex-1">
                <Search size={16} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-variant" />
                <input
                  className="min-h-10 w-full rounded-md border border-outline-variant bg-surface py-2 pl-9 pr-3 text-sm"
                  value={filters.q} onChange={(e) => setFilters((f) => ({ ...f, q: e.target.value }))}
                  placeholder="Cari skill, deskripsi, atau penjual…" aria-label="Cari skill"
                />
              </label>
              <select className="min-h-10 rounded-md border border-outline-variant bg-surface px-2 py-2 text-sm" value={filters.sort} onChange={(e) => setFilters((f) => ({ ...f, sort: e.target.value as ListingSort }))} aria-label="Urutan">
                {SORT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
              <label className="flex items-center gap-1 text-sm">
                <span className="text-on-surface-variant">Harga</span>
                <input className="min-h-10 w-24 rounded-md border border-outline-variant bg-surface px-2 py-2 text-sm tnum" value={filters.minPrice} onChange={(e) => setFilters((f) => ({ ...f, minPrice: e.target.value.replace(/\D/g, '') }))} placeholder="Min" inputMode="numeric" aria-label="Harga minimum ASTAC" />
                <span aria-hidden>–</span>
                <input className="min-h-10 w-24 rounded-md border border-outline-variant bg-surface px-2 py-2 text-sm tnum" value={filters.maxPrice} onChange={(e) => setFilters((f) => ({ ...f, maxPrice: e.target.value.replace(/\D/g, '') }))} placeholder="Maks" inputMode="numeric" aria-label="Harga maksimum ASTAC" />
              </label>
              <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm">
                <input type="checkbox" className="h-4 w-4" checked={filters.ownedOnly} onChange={(e) => setFilters((f) => ({ ...f, ownedOnly: e.target.checked }))} />
                Sudah saya beli
              </label>
              {hasActiveFilter && <Button variant="ghost" size="sm" onClick={resetFilters}>Reset filter</Button>}
            </div>
            {listings !== null && <p className="mt-2 text-sm text-on-surface-variant" aria-live="polite">{total} skill{applied.q.trim() ? ` untuk “${applied.q.trim()}”` : ''}</p>}
          </div>
          {listings === null ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-label="Memuat skill"><CardSkeleton /><CardSkeleton /><CardSkeleton /></div>
          ) : listings.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-16 text-center">
              <PackageSearch size={36} aria-hidden className="text-on-surface-variant" />
              <p className="max-w-sm text-on-surface-variant">{hasActiveFilter ? 'Tidak ada skill yang cocok — coba kata lain atau longgarkan filter harga.' : 'Belum ada skill yang dijual. Jadilah penjual pertama lewat tab Skill Saya.'}</p>
              {hasActiveFilter && <Button variant="primary" onClick={resetFilters}>Reset filter</Button>}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {listings.map((l) => (
                <ListingCard key={l.id} listing={l} owned={ownedIds.has(l.id)} onOpen={(x) => void openDetail(x)} onSeller={(id) => void openSeller(id)} />
              ))}
            </div>
          )}
        </>
      ) : tab === 'purchased' ? (
        <Purchases mine={mine} setError={setError} onReview={(listingId) => { void s.client.getSkillListing(listingId).then((d) => openDetail(d)).catch((e) => setError(errText(e))); }} />
      ) : (
        <MySkills mine={mine} reload={reload} setError={setError} />
      )}

      {selected && (
        <ListingDetail
          listing={selected}
          owned={ownedIds.has(selected.id)}
          isSeller={mine?.listings.some((l) => l.id === selected.id) ?? false}
          botBalance={botBalance}
          balanceAt={balanceAt}
          busy={busy === 'buy'}
          onClose={() => setSelected(null)}
          onBuy={() => void buy(selected)}
          onSeller={(id) => { setSelected(null); void openSeller(id); }}
          onReviewed={() => void reload()}
          setError={setError}
        />
      )}
      {busy === 'seller' && <p className="mt-3 flex items-center gap-2 text-sm text-on-surface-variant"><Loader2 size={16} className="animate-spin" aria-hidden /> Memuat halaman penjual…</p>}
    </div>
  );
}

function SellerPanel({ profile, ownedIds, onBack, onOpen, onSeller }: { profile: SellerProfile; ownedIds: Set<string>; onBack: () => void; onOpen: (l: SkillListing) => void; onSeller: (id: string) => void }) {
  const s = profile.seller;
  return (
    <section aria-label={`Penjual ${s.name}`}>
      <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={16} aria-hidden /> Kembali ke Jelajahi</Button>
      <div className="mb-5 mt-3 flex flex-wrap items-center gap-4 rounded-lg border border-outline-variant bg-surface p-4">
        <span className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-lg font-semibold text-primary" aria-hidden>{s.name.trim().charAt(0).toUpperCase() || '?'}</span>
        <div>
          <h2 className="text-lg font-semibold">{s.name}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-on-surface-variant">
            <span><span className="font-medium text-on-surface tnum">{s.listing_count}</span> skill dijual</span>
            <span><span className="font-medium text-on-surface tnum">{s.total_sales}</span> terjual</span>
            <RatingSummary avg={s.avg_rating} count={s.review_count} />
          </div>
        </div>
      </div>
      {profile.listings.length === 0 ? (
        <p className="text-on-surface-variant">Penjual ini belum memiliki skill yang dijual.</p>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {profile.listings.map((l) => <ListingCard key={l.id} listing={l} owned={ownedIds.has(l.id)} onOpen={onOpen} onSeller={onSeller} />)}
        </div>
      )}
    </section>
  );
}

function ListingDetail({ listing, owned, isSeller, botBalance, balanceAt, busy, onClose, onBuy, onSeller, onReviewed, setError }: {
  listing: SkillListing; owned: boolean; isSeller: boolean; botBalance: number | null; balanceAt: string; busy: boolean;
  onClose: () => void; onBuy: () => void; onSeller: (id: string) => void; onReviewed: () => void; setError: (v: string) => void;
}) {
  const s = useStore();
  const [reviews, setReviews] = useState<SkillReview[] | null>(null);
  const [rating, setRating] = useState(listing.my_review?.rating ?? 0);
  const [body, setBody] = useState(listing.my_review?.body ?? '');
  const [reviewBusy, setReviewBusy] = useState(false);
  const [hasReview, setHasReview] = useState(!!listing.my_review);
  const [agg, setAgg] = useState<{ avg: number | null; count: number }>({ avg: listing.avg_rating ?? null, count: listing.review_count ?? 0 });

  useEffect(() => { setRating(listing.my_review?.rating ?? 0); setBody(listing.my_review?.body ?? ''); setAgg({ avg: listing.avg_rating ?? null, count: listing.review_count ?? 0 }); }, [listing.id, listing.my_review, listing.avg_rating, listing.review_count]);
  useEffect(() => {
    let alive = true;
    s.client.listSkillReviews(listing.id).then((r) => { if (alive) setReviews(r); }).catch((e) => { if (alive) { setReviews([]); setError(errText(e)); } });
    return () => { alive = false; };
  }, [s.client, listing.id, setError]);

  const submitReview = async () => {
    if (rating < 1) { setError('Pilih rating bintang terlebih dahulu.'); return; }
    setReviewBusy(true); setError('');
    try {
      const r = await s.client.submitSkillReview(listing.id, { rating, body });
      setAgg({ avg: r.avg_rating, count: r.review_count });
      setReviews(await s.client.listSkillReviews(listing.id));
      setHasReview(true);
      s.toast('Ulasan tersimpan. Terima kasih!', 'success');
      onReviewed();
    } catch (e) { setError(errText(e)); } finally { setReviewBusy(false); }
  };

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label={listing.title}>
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg bg-surface">
        <div className="flex items-start justify-between gap-3 border-b border-outline-variant p-5 pb-3">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold leading-snug">{listing.title}</h2>
            <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-on-surface-variant">
              <span>oleh <button type="button" className="font-medium text-on-surface hover:underline" onClick={() => onSeller(listing.seller_user_id)}>{listing.seller_name ?? 'Pengguna AstaMesh'}</button></span>
              <span className="inline-flex items-center gap-1"><ShoppingBag size={13} aria-hidden /> terjual {listing.sales_count}</span>
              <RatingSummary avg={agg.avg} count={agg.count} />
            </p>
          </div>
          <Button variant="ghost" onClick={onClose} aria-label="Tutup"><X size={18} aria-hidden /></Button>
        </div>
        <div className="overflow-y-auto p-5 pt-3">
          <p className="mb-3 text-sm">{listing.description}</p>
          <h3 className="mb-1 text-sm font-semibold">Pratinjau SKILL.md (10 baris pertama)</h3>
          <pre className="mb-3 max-h-56 overflow-auto whitespace-pre-wrap rounded-md bg-surface-container p-3 font-mono text-xs">{listing.preview}</pre>
          {listing.truncated && <p className="mb-3 text-sm text-on-surface-variant">Dokumen penuh {listing.original_length.toLocaleString('id-ID')} karakter — saat dipasang ke agent, 20.000 karakter pertama yang dipakai.</p>}

          <h3 className="mb-2 mt-5 text-sm font-semibold">Ulasan pembeli</h3>
          {owned && !isSeller && (
            <div className="mb-4 rounded-md border border-outline-variant p-3">
              <p className="mb-2 text-sm font-medium">{hasReview ? 'Ulasan kamu' : 'Beri ulasan'}</p>
              <div className="flex items-center gap-1" role="radiogroup" aria-label="Rating bintang">
                {[1, 2, 3, 4, 5].map((i) => (
                  <button key={i} type="button" role="radio" aria-checked={rating === i} aria-label={`${i} bintang`} className="flex min-h-10 min-w-10 items-center justify-center rounded-md hover:bg-surface-container focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary" onClick={() => setRating(i)}>
                    <Star size={22} aria-hidden className={i <= rating ? 'fill-amber-500 text-amber-500' : 'text-outline-variant'} />
                  </button>
                ))}
                {rating > 0 && <span className="ml-1 text-sm text-on-surface-variant">{rating}/5</span>}
              </div>
              <textarea className="mt-2 w-full rounded-md border border-outline-variant bg-surface px-3 py-2 text-sm" value={body} onChange={(e) => setBody(e.target.value)} maxLength={1000} rows={3} placeholder="Bagaimana pengalamanmu memakai skill ini? (maks. 1.000 karakter)" aria-label="Isi ulasan" />
              <Button variant="primary" className="mt-2" disabled={reviewBusy} onClick={() => void submitReview()}>
                {reviewBusy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null} {hasReview ? 'Perbarui ulasan' : 'Kirim ulasan'}
              </Button>
            </div>
          )}
          {reviews === null ? (
            <p className="flex items-center gap-2 text-sm text-on-surface-variant"><Loader2 size={16} className="animate-spin" aria-hidden /> Memuat ulasan…</p>
          ) : reviews.length === 0 ? (
            <p className="text-sm text-on-surface-variant">Belum ada ulasan. Pembeli pertama yang selesai membeli dapat memberi ulasan.</p>
          ) : (
            <ul className="space-y-3">
              {reviews.map((r) => (
                <li key={r.id} className="rounded-md border border-outline-variant px-3 py-2">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                    <span className="font-medium">{r.buyer_name}</span>
                    <Stars value={r.rating} />
                    <span className="text-on-surface-variant">{new Date(r.created_at).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })}</span>
                  </p>
                  {r.body && <p className="mt-1 whitespace-pre-wrap text-sm">{r.body}</p>}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3 border-t border-outline-variant bg-surface p-4">
          <span className="text-lg font-semibold text-primary tnum">{fmtAstac(listing.price_astac)} ASTAC</span>
          {botBalance !== null && <span className="text-sm text-on-surface-variant">Saldo bot kamu: {fmtAstac(botBalance)} ASTAC (diperiksa {balanceAt})</span>}
          <span className="ml-auto">
            {owned ? (
              <span className="inline-flex items-center gap-1 text-sm font-medium text-primary"><BadgeCheck size={16} aria-hidden /> Sudah dimiliki</span>
            ) : isSeller ? (
              <span className="text-sm text-on-surface-variant">Skill kamu sendiri</span>
            ) : (
              <Button variant="primary" disabled={busy} onClick={onBuy}>
                {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <ShoppingBag size={16} aria-hidden />} Beli skill
              </Button>
            )}
          </span>
          <p className="w-full text-sm text-on-surface-variant">Pembelian memakai saldo ASTAC bot dan memerlukan tautan Telegram aktif untuk pembeli dan penjual. Penjual menerima harga penuh (fee 0%).</p>
        </div>
      </div>
    </div>
  );
}

function Purchases({ mine, setError, onReview }: { mine: { listings: SkillListing[]; purchases: SkillPurchase[] } | null; setError: (v: string) => void; onReview: (listingId: string) => void }) {
  const s = useStore();
  const [busy, setBusy] = useState('');
  const [installAgent, setInstallAgent] = useState<Record<string, string>>({});
  const agents = s.agents.filter((a) => a.kind !== 'human');

  const install = async (p: SkillPurchase) => {
    const agentId = installAgent[p.id] ?? agents[0]?.id;
    if (!agentId) { setError('Belum ada agent untuk dipasangi skill.'); return; }
    setBusy(p.id); setError('');
    try {
      const r = await s.client.installSkill(p.id, agentId);
      s.toast(r.truncated ? `Skill terpasang (20.000 dari ${r.original_length.toLocaleString('id-ID')} karakter pertama).` : 'Skill terpasang ke agent.', 'success');
    } catch (e) { setError(errText(e)); } finally { setBusy(''); }
  };

  if (!mine) return <div className="grid grid-cols-1 gap-4 sm:grid-cols-2" aria-label="Memuat pembelian"><CardSkeleton /><CardSkeleton /></div>;
  if (mine.purchases.length === 0) return <p className="text-on-surface-variant">Belum ada pembelian. Jelajahi skill dan beli yang pertama.</p>;
  return (
    <ul className="space-y-3">
      {mine.purchases.map((p) => (
        <li key={p.id} className="rounded-lg border border-outline-variant bg-surface p-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium">{p.title ?? p.listing_id}</span>
            <span className="text-sm text-on-surface-variant tnum">{fmtAstac(p.price_astac)} ASTAC</span>
            <span className="rounded-full bg-surface-container px-2 py-0.5 text-xs font-medium">{statusLabel[p.status] ?? p.status}{p.last_error_code ? ` (${p.last_error_code})` : ''}</span>
            {p.my_rating != null && <span className="inline-flex items-center gap-1 text-sm text-on-surface-variant">Ulasanmu: <Stars value={p.my_rating} size={12} /></span>}
          </div>
          {p.status === 'completed' && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <select className="min-h-10 rounded-md border border-outline-variant bg-surface px-2 py-2 text-sm" value={installAgent[p.id] ?? agents[0]?.id ?? ''} onChange={(e) => setInstallAgent((v) => ({ ...v, [p.id]: e.target.value }))} aria-label="Pilih agent">
                {agents.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
              </select>
              <Button variant="primary" disabled={busy === p.id || agents.length === 0} onClick={() => void install(p)}>
                {busy === p.id ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null} Pasang ke agent
              </Button>
              <Button variant="ghost" onClick={() => onReview(p.listing_id)}>{p.my_rating != null ? 'Ubah ulasan' : 'Beri ulasan'}</Button>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function MySkills({ mine, reload, setError }: { mine: { listings: SkillListing[]; purchases: SkillPurchase[] } | null; reload: () => Promise<void>; setError: (v: string) => void }) {
  const s = useStore();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [price, setPrice] = useState('100');
  const [file, setFile] = useState<{ name: string; content: string } | null>(null);
  const [busy, setBusy] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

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

  const unlist = async (l: SkillListing) => {
    setBusy(l.id); setError('');
    try { await s.client.unlistSkillListing(l.id); await reload(); } catch (e) { setError(errText(e)); } finally { setBusy(''); }
  };

  if (!mine) return <div className="grid grid-cols-1 gap-4 sm:grid-cols-2" aria-label="Memuat skill saya"><CardSkeleton /><CardSkeleton /></div>;
  const totalSales = mine.listings.reduce((n, l) => n + l.sales_count, 0);
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <section aria-label="Upload skill">
        <h2 className="mb-3 font-semibold">Jual skill baru</h2>
        <div className="space-y-3">
          <label className="block text-sm">Nama/Judul Skill
            <input className="mt-1 min-h-10 w-full rounded-md border border-outline-variant bg-surface px-3 py-2" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="Mis. Riset Pasar UMKM" />
          </label>
          <label className="block text-sm">Deskripsi Skill
            <textarea className="mt-1 w-full rounded-md border border-outline-variant bg-surface px-3 py-2" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} rows={3} placeholder="Jelaskan kemampuan yang diberikan skill ini ke agent." />
          </label>
          <div className="text-sm">
            <span>File SKILL.md</span>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <Button variant="ghost" onClick={() => fileRef.current?.click()}><Upload size={16} aria-hidden /> Pilih file .md</Button>
              <span className="text-on-surface-variant">{file ? `${file.name} (${file.content.length.toLocaleString('id-ID')} karakter)` : 'Belum dipilih'}</span>
              <input ref={fileRef} type="file" accept=".md,text/markdown" className="hidden" onChange={(e) => void pickFile(e.target.files?.[0])} />
            </div>
          </div>
          <label className="block text-sm">Harga (ASTAC, minimal 100)
            <input className="mt-1 min-h-10 w-full rounded-md border border-outline-variant bg-surface px-3 py-2 tnum" value={price} onChange={(e) => setPrice(e.target.value)} inputMode="numeric" />
          </label>
          <Button variant="primary" disabled={busy === 'upload'} onClick={() => void upload()}>
            {busy === 'upload' ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null} Terbitkan skill
          </Button>
          <p className="text-sm text-on-surface-variant">Kamu menerima harga penuh setiap penjualan (fee platform 0%). Pembeli dan penjual wajib memiliki tautan Telegram aktif.</p>
        </div>
      </section>
      <section aria-label="Listing saya">
        <h2 className="mb-1 font-semibold">Listing saya</h2>
        <p className="mb-3 text-sm text-on-surface-variant">{mine.listings.length} listing · {totalSales} terjual</p>
        {mine.listings.length === 0 ? <p className="text-sm text-on-surface-variant">Belum ada listing.</p> : (
          <ul className="space-y-2">
            {mine.listings.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-outline-variant px-3 py-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{l.title}</span>
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-on-surface-variant">
                    <span className="tnum">{fmtAstac(l.price_astac)} ASTAC</span>
                    <span>terjual {l.sales_count}</span>
                    <RatingSummary avg={l.avg_rating} count={l.review_count} />
                    <span className={cx('rounded-full bg-surface-container px-2 py-0.5 text-xs font-medium')}>{statusLabel[l.status] ?? l.status}</span>
                  </span>
                </span>
                {l.status === 'active' && <Button variant="ghost" size="sm" disabled={busy === l.id} onClick={() => void unlist(l)}>Sembunyikan</Button>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
