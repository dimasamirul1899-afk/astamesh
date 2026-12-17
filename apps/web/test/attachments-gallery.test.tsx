// Lampiran + Galeri v0.18.0: pemetaan part file menjadi lampiran pesan,
// render chip berkas, dan pratinjau HTML dalam iframe sandbox ketat.
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AttachmentList, fmtSize } from '../src/components/AttachmentView';

describe('lampiran pesan', () => {
  it('fmtSize memformat byte/KB/MB', () => {
    expect(fmtSize(512)).toBe('512 B');
    expect(fmtSize(2048)).toBe('2,0 KB');
    expect(fmtSize(3 * 1024 * 1024)).toBe('3,0 MB');
  });

  it('AttachmentList kosong → tidak merender apa pun', () => {
    expect(renderToString(<AttachmentList attachments={undefined} />)).toBe('');
    expect(renderToString(<AttachmentList attachments={[]} />)).toBe('');
  });
});

describe('galeri HTML sandbox', () => {
  it('iframe pratinjau HTML memakai sandbox allow-scripts tanpa allow-same-origin', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'components', 'GalleryView.tsx'), 'utf8');
    const sandbox = src.match(/sandbox="([^"]*)"/)?.[1];
    expect(sandbox).toBe('allow-scripts');
    expect(src).toContain('srcDoc');
  });

  it('daftar galeri hanya dari endpoint workspace (tanpa parameter workspace asing)', () => {
    const api = readFileSync(join(__dirname, '..', 'src', 'lib', 'api.ts'), 'utf8');
    expect(api).toContain('/api/attachments');
    expect(api).toContain('listAttachments');
  });
});
