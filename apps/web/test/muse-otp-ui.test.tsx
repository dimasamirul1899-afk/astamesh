// Langkah kode OTP: pesan error engine tampil persis (termasuk sisa
// percobaan) dan petunjuk email terbaru + waktu kirim selalu ada.
import { describe, expect, it } from 'vitest';
import { otpCodeHint, otpErrorMessage } from '../src/components/BrainAccounts';

describe('pesan error OTP', () => {
  it('menampilkan pesan server persis', () => {
    expect(otpErrorMessage({ message: 'Kode verifikasi salah. Periksa emailmu lalu coba lagi. Sisa percobaan: 3.', attemptsLeft: 3 }))
      .toBe('Kode verifikasi salah. Periksa emailmu lalu coba lagi. Sisa percobaan: 3.');
  });

  it('menambahkan sisa percobaan bila pesan server belum memuatnya', () => {
    expect(otpErrorMessage({ message: 'Kode verifikasi salah.', attemptsLeft: 4 }))
      .toBe('Kode verifikasi salah. Sisa percobaan: 4.');
  });

  it('fallback hanya bila engine tidak mengirim pesan', () => {
    expect(otpErrorMessage({})).toBe('Kode verifikasi gagal diproses.');
    expect(otpErrorMessage({}, 'Kode verifikasi gagal dikirim.')).toBe('Kode verifikasi gagal dikirim.');
  });
});

describe('petunjuk langkah kode', () => {
  it('memuat waktu kirim, batas berlaku, dan peringatan email terbaru', () => {
    const hint = otpCodeHint('2026-12-18T09:20:29.000Z', Date.parse('2026-12-18T09:30:29.000Z'));
    expect(hint).toContain('Kode dikirim pukul');
    expect(hint).toContain('Berlaku sampai');
    expect(hint).toContain('Gunakan kode dari email TERBARU. Mengirim ulang kode menggugurkan kode sebelumnya.');
  });

  it('tetap memberi peringatan email terbaru tanpa waktu kirim', () => {
    expect(otpCodeHint(null, null)).toContain('email TERBARU');
  });
});
