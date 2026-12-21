// Marketplace: kartu listing, ringkasan rating, bintang.
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { ListingCard, RatingSummary, Stars } from '../src/components/MarketplaceView';
import type { SkillListing } from '../src/lib/types';

const listing: SkillListing = {
  id: 'l1', seller_user_id: 'u1', seller_name: 'Budi Penjual', title: 'QA Master',
  description: 'Gerbang GO/NO-GO berbasis bukti untuk keputusan rilis.',
  preview: '# QA', original_length: 100, truncated: false,
  price_astac: 2500, status: 'active', sales_count: 7, created_at: '2026-12-19T00:00:00Z',
  avg_rating: 4.5, review_count: 12,
};

describe('kartu listing marketplace', () => {
  it('menampilkan judul, penjual, harga, rating, dan terjual', () => {
    const out = renderToString(<ListingCard listing={listing} owned={false} onOpen={() => {}} onSeller={() => {}} />);
    expect(out).toContain('QA Master');
    expect(out).toContain('Budi Penjual');
    expect(out).toContain('2.500');
    expect(out).toContain('ASTAC');
    expect(out).toContain('terjual');
    expect(out).toContain('ulasan');
    expect(out).toContain('4,5');
    expect(out).not.toContain('Dimiliki');
  });

  it('menandai listing yang sudah dimiliki', () => {
    const out = renderToString(<ListingCard listing={listing} owned onOpen={() => {}} onSeller={() => {}} />);
    expect(out).toContain('Dimiliki');
    expect(out).toContain('Lihat &amp; ulas');
  });

  it('rating kosong ditampilkan jujur', () => {
    const out = renderToString(<RatingSummary avg={null} count={0} />);
    expect(out).toContain('Belum ada ulasan');
  });

  it('bintang terisi sesuai rating terbulatkan', () => {
    const out = renderToString(<Stars value={4.5} />);
    expect(out.match(/fill-amber-500/g)).toHaveLength(5);
    const low = renderToString(<Stars value={2} />);
    expect(low.match(/fill-amber-500/g)).toHaveLength(2);
  });
});
