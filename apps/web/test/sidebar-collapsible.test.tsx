// Dropdown tombol nav sidebar: tombol "Ruang" & "Agent" itu sendiri
// yang membuka daftar di bawahnya (koreksi Bung 19 Des 2026 09:57).
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MessageSquare } from 'lucide-react';
import { NavDropdownItem } from '../src/components/Sidebar';

const src = readFileSync(join(__dirname, '..', 'src', 'components', 'Sidebar.tsx'), 'utf8');

describe('NavDropdownItem', () => {
  it('bawaan terbuka: aria-expanded true, chevron tidak berputar, anak tampil', () => {
    const html = renderToString(
      <NavDropdownItem storageKey="ruang" label="Ruang" Icon={MessageSquare} active rail={false} onNavigate={() => {}}>
        <p>Daftar ruang</p>
      </NavDropdownItem>,
    );
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('Ruang');
    expect(html).toContain('Daftar ruang');
    expect(html).toContain('grid-rows-[1fr]');
    expect(html).not.toContain('-rotate-90');
  });

  it('mode rail: daftar disembunyikan di lg, klik hanya navigasi', () => {
    const html = renderToString(
      <NavDropdownItem storageKey="agen" label="Agent" Icon={MessageSquare} active={false} rail onNavigate={() => {}}>
        <p>Daftar agent</p>
      </NavDropdownItem>,
    );
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('lg:hidden');
    expect(src).toContain('if (rail) {');
    expect(src).toContain('onNavigate();');
  });

  it('keadaan lipat tersimpan localStorage dengan kunci ruang/agen', () => {
    expect(src).toContain('astamesh.sidebar.${storageKey}');
    expect(src).toContain('storageKey="ruang"');
    expect(src).toContain('storageKey="agen"');
    expect(src).toContain('grid-rows-[0fr]');
    expect(src).toContain('-rotate-90');
  });

  it('daftar ruang + agent di bawah tombol nav; bagian lama di bawah Pengaturan dihapus', () => {
    expect(src).toContain('label="Ruang"');
    expect(src).toContain('label="Agent"');
    expect(src).toContain('Ruang baru');
    expect(src).toContain('s.setActiveRoomId(room.id); s.setView(\'chat\'); onClose();');
    expect(src).not.toContain('Ruang Aktif');
    expect(src).not.toContain('Kehadiran Agen');
    expect(src).not.toContain('CollapsibleSection');
  });
});
