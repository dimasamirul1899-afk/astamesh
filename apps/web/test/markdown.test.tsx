// Rendering Markdown pesan: format dasar jalan, mention tetap ter-highlight,
// dan kasus XSS (script, onerror, javascript:) terbukti netral.
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { MarkdownText } from '../src/components/Markdown';

const html = (text: string) => renderToString(<MarkdownText text={text} />);

describe('markdown pesan chat', () => {
  it('bold, italic, underline, strikethrough', () => {
    const out = html('Ini **tebal**, *miring*, __garis bawah__, dan ~~coret~~.');
    expect(out).toContain('<strong>tebal</strong>');
    expect(out).toContain('<em>miring</em>');
    expect(out).toContain('<u');
    expect(out).toContain('garis bawah');
    expect(out).toContain('<del');
    expect(out).toContain('coret');
  });

  it('__x__ adalah underline, bukan bold', () => {
    const out = html('__penting__');
    expect(out).toContain('<u');
    expect(out).not.toContain('<strong>');
  });

  it('inline code dan blok kode dengan tombol salin', () => {
    const out = html('Pakai `npm run build` lalu:\n\n```ts\nconst x = 1;\n```');
    expect(out).toContain('<code');
    expect(out).toContain('npm run build');
    expect(out).toContain('<pre');
    expect(out).toContain('const x = 1;');
    expect(out).toContain('Salin');
    expect(out).toContain('ts');
  });

  it('daftar, blockquote, heading kecil, garis horizontal, tabel', () => {
    const out = html('# Judul\n\n- satu\n- dua\n\n1. pertama\n2. kedua\n\n> kutipan\n\n---\n\n| A | B |\n|---|---|\n| 1 | 2 |');
    expect(out).toContain('<ul');
    expect(out).toContain('<ol');
    expect(out).toContain('<li');
    expect(out).toContain('<blockquote');
    expect(out).toContain('<hr');
    expect(out).toContain('<table');
    expect(out).toContain('<td');
    // Heading dipetakan ke ukuran chat (h3), bukan h1 raksasa.
    expect(out).toContain('<h3');
    expect(out).not.toContain('<h1');
  });

  it('tautan aman: target _blank + rel noopener', () => {
    const out = html('Lihat [dokumentasi](https://example.com/docs).');
    expect(out).toContain('href="https://example.com/docs"');
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noopener noreferrer"');
  });

  it('mention @handle tetap ter-highlight dengan warna agent', () => {
    const out = html('Halo @kilua, tolong cek **ini** ya.');
    expect(out).toContain('astamesh-mention');
    expect(out).toContain('@kilua');
    expect(out).toContain('color:');
    expect(out).toContain('<strong>ini</strong>');
  });

  it('mention di dalam code tidak diwarnai', () => {
    const out = html('Tulis `@kilua` persis begitu.');
    expect(out).not.toContain('astamesh-mention');
  });

  it('gambar eksternal tidak dimuat: menjadi tautan', () => {
    const out = html('![diagram](https://example.com/d.png)');
    expect(out).not.toContain('<img');
    expect(out).toContain('href="https://example.com/d.png"');
  });

  it('markdown belum tertutup (streaming) tidak crash', () => {
    const out = html('Sedang menulis **belum selesai dan `kode');
    expect(out).toContain('Sedang menulis');
  });
});

describe('keamanan XSS', () => {
  it('script mentah tidak dieksekusi', () => {
    const out = html('Halo <script>alert(1)</script> dunia');
    expect(out).not.toContain('<script');
    expect(out).not.toContain('alert(1)</script>');
  });

  it('event handler onerror tidak lolos', () => {
    const out = html('<img src="x" onerror="alert(1)">');
    expect(out).not.toContain('onerror');
    expect(out).not.toContain('<img');
  });

  it('URL javascript: ditolak', () => {
    const out = html('[klik di sini](javascript:alert(1))');
    expect(out).not.toContain('javascript:');
    expect(out).toContain('klik di sini');
  });

  it('gambar javascript: ditolak', () => {
    const out = html('![x](javascript:alert(1))');
    expect(out).not.toContain('javascript:');
    expect(out).not.toContain('<img');
  });

  it('iframe mentah tidak dirender', () => {
    const out = html('<iframe src="https://evil.example"></iframe>');
    expect(out).not.toContain('<iframe');
  });
});
