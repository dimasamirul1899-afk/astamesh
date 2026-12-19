// Dropdown lipat sidebar: Ruang Aktif + Kehadiran Agen.
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CollapsibleSection } from '../src/components/Sidebar';

describe('CollapsibleSection sidebar', () => {
  it('bawaan terbuka: aria-expanded true, chevron tidak berputar, anak tampil', () => {
    const html = renderToString(
      <CollapsibleSection storageKey="ruang" title="Ruang Aktif" count={3} rail={false}>
        <p>Daftar ruang</p>
      </CollapsibleSection>,
    );
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('Ruang Aktif');
    expect(html).toContain('Daftar ruang');
    expect(html).toContain('grid-rows-[1fr]');
    expect(html).not.toContain('-rotate-90');
  });

  it('keadaan lipat tersimpan localStorage; jumlah tampil saat terlipat; animasi grid-rows', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'components', 'Sidebar.tsx'), 'utf8');
    expect(src).toContain('astamesh.sidebar.${storageKey}');
    expect(src).toContain("localStorage.setItem(`astamesh.sidebar.${storageKey}`, v ? '0' : '1')");
    expect(src).toContain("!open && count !== undefined ? ` · ${count}` : ''");
    expect(src).toContain('grid-rows-[0fr]');
    expect(src).toContain('transition-[grid-template-rows]');
    expect(src).toContain('-rotate-90');
  });

  it('Ruang Aktif + Kehadiran Agen memakai CollapsibleSection; tombol + terpisah', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'components', 'Sidebar.tsx'), 'utf8');
    expect(src).toContain('storageKey="ruang"');
    expect(src).toContain('storageKey="agen"');
    expect(src).toContain('headerExtra={<IconButton label="Buat ruang baru"');
    expect(src).toContain('Kehadiran Agen (${nonHuman.length})');
  });
});
