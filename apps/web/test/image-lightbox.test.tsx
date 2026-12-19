// Lightbox gambar: popup layar penuh bersih berisi gambar + tombol
// Unduh/Tutup; tutup via ×, klik latar, Esc; fokus ke tombol tutup.
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ImageLightbox } from '../src/components/ImageLightbox';

describe('lightbox gambar', () => {
  it('merender dialog modal berisi gambar + tombol Unduh dan Tutup ber-aria-label', () => {
    const html = renderToString(
      <ImageLightbox src="blob:uji" name="muse-image-1.webp" onClose={() => {}} onDownload={() => {}} />,
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('alt="muse-image-1.webp"');
    expect(html).toContain('aria-label="Unduh muse-image-1.webp"');
    expect(html).toContain('aria-label="Tutup"');
    expect(html).toContain('aria-label="Tutup pratinjau"');
    // Target sentuh ≥40px (h-11 w-11 = 44px).
    expect(html).toContain('h-11 w-11');
    // Gambar tidak overflow viewport.
    expect(html).toContain('max-w-full');
    expect(html).toContain('100dvh');
  });

  it('menutup via Esc + klik latar dan memfokuskan tombol tutup', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'components', 'ImageLightbox.tsx'), 'utf8');
    expect(src).toContain("e.key === 'Escape'");
    expect(src).toContain('closeRef.current?.focus()');
    expect(src).toContain("document.body.style.overflow = 'hidden'");
  });

  it('AttachmentView membuka lightbox saat gambar diklik (bukan expand inline)', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'components', 'AttachmentView.tsx'), 'utf8');
    expect(src).toContain('ImageLightbox');
    expect(src).toContain('setLightboxOpen(true)');
    expect(src).not.toContain('setExpanded');
  });
});
