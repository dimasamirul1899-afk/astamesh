// Panel kanan: tombol kartu agent membungkus (tidak keluar kartu);
// lampiran HTML punya pratinjau sandboxed di chat.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const panel = readFileSync(join(__dirname, '..', 'src', 'components', 'RightPanel.tsx'), 'utf8');
const att = readFileSync(join(__dirname, '..', 'src', 'components', 'AttachmentView.tsx'), 'utf8');

describe('kartu agent panel kanan', () => {
  it('baris tombol Jeda/Handoff/Keluarkan membungkus dengan basis aman', () => {
    expect(panel).toContain('flex flex-wrap items-center gap-2 border-t border-outline-variant pt-3');
    expect(panel.match(/min-w-0 flex-1 basis-24/g)).toHaveLength(3);
    expect(panel).toContain('Handoff ke sini');
    expect(panel).toContain('Keluarkan');
  });

  it('baris detail ASTAC tidak mendorong kartu (label shrink-0, nilai min-w-0 rata kanan)', () => {
    expect(panel).toContain('flex min-w-0 items-start justify-between gap-2');
    expect(panel).toContain('Batas ASTAC hari ini');
    expect(panel).toContain('min-w-0 text-right font-mono');
  });
});

describe('pratinjau HTML lampiran chat', () => {
  it('tombol Pratinjau + dialog iframe sandbox allow-scripts tanpa allow-same-origin', () => {
    expect(att).toContain('Pratinjau');
    expect(att).toContain('HtmlPreviewDialog');
    expect(att).toContain('sandbox="allow-scripts"');
    expect(att).not.toContain('allow-same-origin');
    expect(att).toContain('aria-label="Tutup pratinjau"');
    expect(att).toContain("e.key === 'Escape'");
  });
});
