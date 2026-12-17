// Composer satu baris: tombol +, kolom pesan, tombol Kirim.
// Keyboard: Enter mengirim, Shift+Enter baris baru, popup mention
// mengambil alih Enter, komposisi IME tidak pernah mengirim.
import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { composerKeyAction } from '../src/lib/composerKeys';

vi.mock('../src/lib/store', () => ({
  useStore: () => ({
    rooms: [{ id: 'r1', name: 'Umum', memberIds: [] }],
    activeRoomId: 'r1',
    agents: [],
    messages: [],
    draftTick: 0,
    queuedCount: 0,
    meId: 'me',
    getDraft: () => ({ text: '', version: 0 }),
    setDraft: () => 1,
    sendMessage: async () => {},
    toast: () => {},
    client: { stopRun: async () => {} },
  }),
}));

import { Composer } from '../src/components/Composer';

describe('composerKeyAction', () => {
  it('Enter mengirim', () => {
    expect(composerKeyAction({ key: 'Enter' }, false)).toBe('send');
  });

  it('Shift+Enter membuat baris baru, bukan mengirim', () => {
    expect(composerKeyAction({ key: 'Enter', shiftKey: true }, false)).toBe('newline');
  });

  it('Enter saat popup mention terbuka memilih mention, bukan mengirim', () => {
    expect(composerKeyAction({ key: 'Enter' }, true)).toBe('pick-mention');
    expect(composerKeyAction({ key: 'Tab' }, true)).toBe('pick-mention');
  });

  it('panah dan Escape mengendalikan popup mention', () => {
    expect(composerKeyAction({ key: 'ArrowDown' }, true)).toBe('mention-next');
    expect(composerKeyAction({ key: 'ArrowUp' }, true)).toBe('mention-prev');
    expect(composerKeyAction({ key: 'Escape' }, true)).toBe('mention-close');
    expect(composerKeyAction({ key: 'ArrowDown' }, false)).toBe('none');
  });

  it('Enter selama komposisi IME tidak mengirim dan tidak memilih mention', () => {
    expect(composerKeyAction({ key: 'Enter', isComposing: true }, false)).toBe('none');
    expect(composerKeyAction({ key: 'Enter', isComposing: true }, true)).toBe('none');
    expect(composerKeyAction({ key: 'Enter', keyCode: 229 }, false)).toBe('none');
  });

  it('tombol lain tidak melakukan apa-apa', () => {
    expect(composerKeyAction({ key: 'a' }, false)).toBe('none');
    expect(composerKeyAction({ key: 'Tab' }, false)).toBe('none');
  });
});

describe('struktur composer satu baris', () => {
  const out = renderToString(<Composer />);

  it('menampilkan tombol +, textarea, dan tombol Kirim dalam satu baris', () => {
    const plus = out.indexOf('aria-label="Lampirkan berkas atau generate media"');
    const area = out.indexOf('id="composer"');
    const send = out.indexOf('aria-label="Kirim pesan"');
    expect(plus).toBeGreaterThan(-1);
    expect(area).toBeGreaterThan(plus);
    expect(send).toBeGreaterThan(area);
    expect(out).toContain('items-end');
    expect(out).toContain('rows="1"');
  });

  it('placeholder tetap, tanpa label Ctrl+Enter dan tanpa baris petunjuk', () => {
    expect(out).toContain('Tulis pesan atau ketik @ untuk memanggil agen...');
    expect(out).not.toContain('Ctrl+Enter');
    expect(out).not.toContain('Sebut agent dengan @ agar agent tertentu yang menjawab');
  });

  it('tombol Kirim nonaktif saat teks kosong', () => {
    expect(out).toContain('disabled=""');
  });
});
