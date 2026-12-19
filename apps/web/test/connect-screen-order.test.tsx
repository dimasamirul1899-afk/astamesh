// Layar masuk: tombol Masuk utama di atas, Google di bawah pemisah.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = readFileSync(join(__dirname, '..', 'src', 'components', 'ConnectScreen.tsx'), 'utf8');

describe('urutan tombol layar masuk', () => {
  it('submit Masuk tampil sebelum pemisah "atau" dan tombol Google', () => {
    const submit = src.indexOf('type="submit" variant="primary"');
    const divider = src.indexOf('>atau</span>');
    const google = src.indexOf('Masuk dengan Google');
    expect(submit).toBeGreaterThan(-1);
    expect(divider).toBeGreaterThan(submit);
    expect(google).toBeGreaterThan(divider);
  });

  it('tautan passphrase engine tetap sesudah tombol Google', () => {
    const google = src.indexOf('Masuk dengan Google');
    const passphrase = src.indexOf('Masuk dengan passphrase engine');
    expect(passphrase).toBeGreaterThan(google);
  });
});
