// Muse-session brain: unit tests + E2E against a local fixture page that
// mimics the muse.ai chat UI. No real Muse account is ever touched.
import { bootstrapOwnerId } from '../src/db.js';
import { createServer, type Server } from 'node:http';
import { deflateSync, crc32 } from 'node:zlib';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';
import {
  classifyMuseError,
  dispositionFileName,
  filterMuseCookies,
  hasHatchSession,
  isAllowedMuseMediaUrl,
  isMuseMediaMime,
  looksLikeMuseAppShell,
  mergeSelectors,
  museCodeBlockFile,
  museFileName,
  museMediaFileName,
  MuseRunTiming,
  newMuseMedia,
  parseCookiesInput,
  SerialQueue,
  SettleTracker,
} from '../src/muse-accounts.js';
import { buildMusePrompt } from '../src/brains/muse-session.js';
import type { BrainContext, Message } from '@astamesh/core';

// ---------- unit ----------

describe('MuseRunTiming', () => {
  it('mencatat tahap dan ringkasan jejak', async () => {
    const t = new MuseRunTiming();
    await new Promise((r) => setTimeout(r, 5));
    t.mark('browserLaunch');
    t.markFromStart('firstBubble');
    t.markFromStart('settleDone');
    expect(t.get('browserLaunch')).toBeGreaterThanOrEqual(5);
    expect(t.get('firstBubble')).toBeGreaterThanOrEqual(t.get('browserLaunch'));
    expect(t.summary()).toContain('total=');
    expect(t.summary()).toContain('browserLaunch=');
    expect(t.traceText()).toContain('Waktu balasan: total');
  });
});

describe('media Muse: gerbang URL + dedupe + nama berkas', () => {
  const base = 'https://muse.ai';
  it('elemen media + tautan unduhan DOM: https CDN diizinkan; http asing & skema lain ditolak', () => {
    expect(isAllowedMuseMediaUrl('https://muse.ai/api/media/1.png', base, true)).toBe(true);
    expect(isAllowedMuseMediaUrl('https://cdn.muse.ai/x.png', base, false)).toBe(true);
    // CDN yang dirujuk DOM balasan (elemen maupun tautan unduhan):
    // gerbang kerasnya validasi content-type saat unduhan.
    expect(isAllowedMuseMediaUrl('https://storage.example-cdn.com/x.png', base, true)).toBe(true);
    expect(isAllowedMuseMediaUrl('https://storage.example-cdn.com/x.png', base, false)).toBe(true);
    expect(isAllowedMuseMediaUrl('http://storage.example-cdn.com/x.png', base, true)).toBe(false);
    expect(isAllowedMuseMediaUrl('data:image/png;base64,AAAA', base, true)).toBe(true);
    expect(isAllowedMuseMediaUrl('data:text/html;base64,AAAA', base, true)).toBe(false);
    expect(isAllowedMuseMediaUrl('blob:https://muse.ai/abc-123', base, true)).toBe(true);
    expect(isAllowedMuseMediaUrl('blob:https://muse.ai/abc-123', base, false)).toBe(false);
    expect(isAllowedMuseMediaUrl('bukan-url', base, true)).toBe(false);
    // Fixture lokal: http host-dasar yang sama diizinkan.
    expect(isAllowedMuseMediaUrl('http://127.0.0.1:9999/media/peta.png', 'http://127.0.0.1:9999', true)).toBe(true);
  });

  it('dedupe: media lama dari snapshot sebelum kirim tidak diunduh ulang', () => {
    const before = [{ url: 'https://muse.ai/a.png#x', kind: 'image' as const, fromElement: true }];
    const after = [
      { url: 'https://muse.ai/a.png', kind: 'image' as const, fromElement: true },
      { url: 'https://muse.ai/b.png', kind: 'image' as const, fromElement: true },
      { url: 'https://muse.ai/b.png', kind: 'image' as const, fromElement: true },
    ];
    expect(newMuseMedia(before, after).map((m) => m.url)).toEqual(['https://muse.ai/b.png']);
  });

  it('nama berkas + validasi mime', () => {
    expect(museMediaFileName({ url: 'https://muse.ai/media/peta%20indonesia.png', kind: 'image', fromElement: true }, 'image/png', 0)).toBe('peta indonesia.png');
    expect(museMediaFileName({ url: 'https://muse.ai/api/media/abc', kind: 'image', fromElement: true }, 'image/webp', 1)).toBe('muse-image-2.webp');
    expect(isMuseMediaMime('image/png; charset=binary')).toBe(true);
    expect(isMuseMediaMime('text/html')).toBe(false);
    expect(isMuseMediaMime('application/pdf')).toBe(false);
  });

  it('berkas artefak: nama dari judul/disposition, shell aplikasi ditolak, blok kode jadi berkas', () => {
    expect(museFileName({ url: 'https://muse.ai/spaces/abc', kind: 'file', fromElement: false, title: 'Menu Interaktif' }, 'text/html', 0)).toBe('menu-interaktif.html');
    expect(museFileName({ url: 'https://muse.ai/spaces/abc', kind: 'file', fromElement: false }, 'text/html', 0, 'laporan.pdf')).toBe('laporan.pdf');
    expect(museFileName({ url: 'https://muse.ai/files/data.csv', kind: 'file', fromElement: false }, 'text/csv', 0)).toBe('data.csv');
    expect(dispositionFileName('attachment; filename="menu final.html"')).toBe('menu final.html');
    expect(dispositionFileName("attachment; filename*=UTF-8''menu%20final.html")).toBe('menu final.html');
    expect(looksLikeMuseAppShell('<!DOCTYPE html><html><head><script src="/assets/muse-app.js"></script></head><body><div id="root"></div></body></html>')).toBe(true);
    expect(looksLikeMuseAppShell('<!DOCTYPE html><html><head><title>Menu</title></head><body><h1>Menu</h1></body></html>')).toBe(false);
    const htmlBlock = museCodeBlockFile({ lang: 'html', text: '<!DOCTYPE html><html><body>halo</body></html>', truncated: false }, 0);
    expect(htmlBlock?.name).toBe('index.html');
    expect(museCodeBlockFile({ lang: 'html', text: '<html>terpotong', truncated: true }, 0)).toBeNull();
    expect(museCodeBlockFile({ lang: 'python', text: 'print(1)', truncated: false }, 0)?.name).toBe('kode.py');
  });
});

describe('parseCookiesInput', () => {
  it('memparse array JSON ekspor ekstensi', () => {
    const cookies = parseCookiesInput(
      JSON.stringify([{ name: 'hatch_sess', value: 'abc', domain: '.muse.ai', path: '/' }]),
    );
    expect(cookies).toHaveLength(1);
    // Domain dinormalisasi: titik di depan dibuang.
    expect(cookies[0]).toMatchObject({ name: 'hatch_sess', value: 'abc', domain: 'muse.ai' });
  });

  it('memparse objek {cookies: [...]}', () => {
    const cookies = parseCookiesInput(JSON.stringify({ cookies: [{ name: 'a', value: '1' }] }));
    expect(cookies[0].name).toBe('a');
  });

  it('memparse header Cookie mentah', () => {
    const cookies = parseCookiesInput('hatch_sess=xyz; theme=dark');
    expect(cookies.map((c) => c.name)).toEqual(['hatch_sess', 'theme']);
    expect(cookies[0].value).toBe('xyz');
  });

  it('menolak masukan tidak dikenal', () => {
    expect(() => parseCookiesInput('bukan cookie sama sekali')).toThrow('format cookie tidak dikenali');
    expect(() => parseCookiesInput('')).toThrow('cookie kosong');
    expect(() => parseCookiesInput('[{')).toThrow('format cookie JSON tidak valid');
  });
});

describe('filterMuseCookies + hasHatchSession', () => {
  const base = 'https://muse.ai';
  it('menyimpan cookie muse.ai/meta, membuang domain asing', () => {
    const filtered = filterMuseCookies(
      [
        { name: 'hatch_sess', value: 's1', domain: '.muse.ai' },
        { name: 'fb', value: 's2', domain: '.facebook.com' },
        { name: 'asing', value: 's3', domain: '.example.com' },
        { name: 'jahat', value: 's4', domain: 'muse.ai.evil.com' },
      ],
      base,
    );
    expect(filtered.map((c) => c.name).sort()).toEqual(['fb', 'hatch_sess']);
    expect(hasHatchSession(filtered)).toBe(true);
  });

  it('cookie header tanpa domain diatribusikan ke host dasar', () => {
    const filtered = filterMuseCookies([{ name: 'hatch_sess', value: 's1' }], base);
    expect(filtered[0].domain).toBe('muse.ai');
  });

  it('hasHatchSession false tanpa cookie sesi', () => {
    expect(hasHatchSession([{ name: 'theme', value: 'dark', domain: 'muse.ai' }])).toBe(false);
    expect(hasHatchSession([{ name: 'hatch_sess', value: '', domain: 'muse.ai' }])).toBe(false);
  });
});

describe('classifyMuseError', () => {
  it('memetakan sinyal HTTP dan teks ke kode terstruktur', () => {
    expect(classifyMuseError({ status: 401 })).toBe('session_expired');
    expect(classifyMuseError({ status: 403 })).toBe('session_expired');
    expect(classifyMuseError({ text: 'Kuota tercapai, coba lagi nanti' })).toBe('quota_exhausted');
    expect(classifyMuseError({ text: 'usage limit reached' })).toBe('quota_exhausted');
    expect(classifyMuseError({ status: 429 })).toBe('busy');
    expect(classifyMuseError({ message: 'rate limit exceeded' })).toBe('busy');
    expect(classifyMuseError({ status: 502 })).toBe('warming');
    expect(classifyMuseError({ status: 503 })).toBe('warming');
    expect(classifyMuseError({ message: 'locator.click: selector not found' })).toBe('ui_changed');
    expect(classifyMuseError({ message: 'session expired' })).toBe('session_expired');
    expect(classifyMuseError({ message: 'sesuatu yang lain' })).toBe('unknown');
  });
});

describe('SerialQueue', async () => {
  it('menjalankan tugas berurutan dengan konkurensi 1', async () => {
    const queue = new SerialQueue();
    const order: number[] = [];
    let active = 0;
    let maxActive = 0;
    const task = (n: number) => async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 10));
      order.push(n);
      active--;
      return n;
    };
    const results = await Promise.all([queue.run('a', task(1)), queue.run('a', task(2)), queue.run('a', task(3))]);
    expect(results).toEqual([1, 2, 3]);
    expect(order).toEqual([1, 2, 3]);
    expect(maxActive).toBe(1);
  });
});

describe('SettleTracker', () => {
  it('mengalirkan delta dan selesai setelah teks stabil tanpa streaming', () => {
    const tracker = new SettleTracker();
    const full = 'Halo dunia, ini balasan fixture yang cukup panjang untuk tail-hold.';
    let emitted = '';
    let done = false;
    for (let i = 10; i <= full.length; i += 10) {
      const r = tracker.push(full.slice(0, i), true);
      emitted += r.delta;
      done = r.done;
    }
    expect(done).toBe(false);
    // Teks stabil butuh beberapa tick identik tanpa streaming sebelum done.
    for (let i = 0; i < 5 && !done; i++) {
      const r = tracker.push(full, false);
      emitted += r.delta;
      done = r.done;
    }
    expect(done).toBe(true);
    expect(emitted).toBe(full);
    expect(tracker.text).toBe(full);
  });

  it('menyerap penulisan ulang ekor oleh tail-hold', () => {
    const tracker = new SettleTracker();
    let emitted = '';
    let done = false;
    emitted += tracker.push('Jawaban sementara yang masih berubah', true).delta;
    emitted += tracker.push('Jawaban final yang sudah berubah total', true).delta;
    for (let i = 0; i < 5 && !done; i++) {
      const r = tracker.push('Jawaban final yang sudah berubah total', false);
      emitted += r.delta;
      done = r.done;
    }
    expect(done).toBe(true);
    expect(emitted).toBe('Jawaban final yang sudah berubah total');
  });
});

describe('mergeSelectors', () => {
  it('override menggantikan default, sisanya tetap', () => {
    const merged = mergeSelectors({ composer: '#kotak' });
    expect(merged.composer).toEqual(['#kotak']);
    expect(merged.sendButton.length).toBeGreaterThan(0);
  });
});

describe('buildMusePrompt', async () => {
  it('memuat prefix anti-polusi, riwayat, dan pemicu', async () => {
    const msg = (text: string, senderId = 'human-1'): Message =>
      ({
        id: 'm1', roomId: 'r1', seq: 1, senderId, senderKind: 'human', kind: 'text',
        parts: [{ type: 'text', text }], audience: ['all'], causationId: null, hop: 0,
        replyTo: null, createdAt: new Date().toISOString(),
      }) as Message;
    const ctx = {
      agent: {
        id: 'a1', handle: 'muse', displayName: 'Muse Uji', brainType: 'muse-session', permissionLevel: 3, brainConfig: {},
        card: { description: 'Agent uji fixture.', skills: [{ name: 'uji' }] },
      },
      room: { id: 'r1', name: 'Ruang Uji', topic: '' },
      members: [{ handle: 'muse', displayName: 'Muse Uji', kind: 'muse-session' }],
      history: [msg('pesan lama')],
      trigger: msg('@muse halo fixture'),
      memory: [],
      tools: [],
      hop: 1,
      signal: new AbortController().signal,
    } as unknown as BrainContext;
    const prompt = (await buildMusePrompt(ctx));
    expect(prompt).toContain('bukan obrolan personal pemilik akun');
    expect(prompt).toContain('Jangan simpan isi obrolan ini sebagai memori personal');
    expect(prompt).toContain('pesan lama');
    expect(prompt).toContain('@muse halo fixture');
    expect(prompt).toContain('[PASS]');
  });
});

// ---------- E2E fixture ----------

const FIXTURE_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Muse Fixture</title></head>
<body>
<button aria-label="Obrolan baru" id="new-chat">Obrolan baru</button>
<div id="messages"></div>
<div id="typing" aria-label="Muse sedang mengetik" style="display:none">mengetik…</div>
<button aria-label="Hentikan" id="stop" style="display:none">Hentikan</button>
<div id="composer" data-testid="composer-input" contenteditable="true" role="textbox" aria-label="Tulis pesan"></div>
<button aria-label="Kirim" id="send">Kirim</button>
<script>
const messages = document.getElementById('messages');
const typing = document.getElementById('typing');
const stopBtn = document.getElementById('stop');
const composer = document.getElementById('composer');
let timer = null;
document.getElementById('new-chat').addEventListener('click', () => { messages.innerHTML = ''; });
stopBtn.addEventListener('click', () => { if (timer) clearInterval(timer); typing.style.display = 'none'; stopBtn.style.display = 'none'; });
function doSend() {
  const promptFull = composer.textContent;
  // Cocokkan hanya pada pesan pemicu (riwayat memuat pemicu lama).
  const prompt = promptFull.split('[Pesan pemicu]').pop() ?? promptFull;
  composer.textContent = '';
  const user = document.createElement('div');
  user.className = 'user-bubble';
  user.textContent = promptFull;
  messages.appendChild(user);
  let reply = 'Balasan fixture.';
  let mediaSrc = '';
  let mediaOnly = false;
  if (prompt.includes('Balas persis: OK')) reply = 'OK';
  else if (prompt.includes('uji kuota')) reply = 'Kuota tercapai. Coba lagi nanti.';
  else if (prompt.includes('gambar rusak')) { reply = 'Ini gambarnya.'; mediaSrc = '/media/rusak.png'; }
  else if (prompt.includes('gambar blob')) { reply = 'Ini gambar blob.'; mediaSrc = 'blob'; }
  else if (prompt.includes('gambar saja')) { mediaSrc = '/media/peta.png'; mediaOnly = true; }
  else if (prompt.includes('artefak shell')) { reply = 'Ini artefaknya.'; mediaSrc = 'shell'; }
  else if (prompt.includes('kartu artefak')) { reply = 'Web menu interaktifnya sudah jadi.'; mediaSrc = 'card'; }
  else if (prompt.includes('artefak web')) { reply = 'Web menu interaktifnya sudah jadi.'; mediaSrc = 'artifact'; }
  else if (prompt.includes('blok kode web')) { reply = 'Ini kodenya.'; mediaSrc = 'codeblock'; }
  else if (prompt.includes('gambar')) { reply = 'Ini peta buatannya.'; mediaSrc = '/media/peta.png'; }
  else if (prompt.includes('halo')) reply = 'Halo dari fixture Muse.';
  const bubble = document.createElement('div');
  bubble.className = 'prose';
  messages.appendChild(bubble);
  typing.style.display = 'block';
  stopBtn.style.display = 'block';
  const words = mediaOnly ? [] : reply.split(' ');
  let i = 0;
  timer = setInterval(() => {
    i++;
    bubble.textContent = words.slice(0, i).join(' ');
    if (i >= words.length) {
      clearInterval(timer);
      typing.style.display = 'none';
      stopBtn.style.display = 'none';
      // Media hasil generate muncul sesaat sesudah teks selesai.
      if (mediaSrc) setTimeout(async () => {
        if (mediaSrc === 'card') {
          const card = document.createElement('button');
          card.textContent = 'menu-sederhana.html HTML';
          card.addEventListener('click', () => {
            const viewer = document.createElement('div');
            viewer.id = 'artifact-viewer';
            const frame = document.createElement('iframe');
            frame.src = '/artifact/menu';
            viewer.appendChild(frame);
            const dl = document.createElement('button');
            dl.textContent = 'Download';
            dl.addEventListener('click', () => {
              const a = document.createElement('a');
              a.href = '/artifact/menu';
              a.download = 'menu-sederhana.html';
              document.body.appendChild(a);
              a.click();
            });
            viewer.appendChild(dl);
            document.body.appendChild(viewer);
          });
          bubble.appendChild(card);
          return;
        }
        if (mediaSrc === 'artifact' || mediaSrc === 'shell') {
          const a = document.createElement('a');
          a.href = mediaSrc === 'artifact' ? '/artifact/menu' : '/artifact/shell';
          a.textContent = 'Menu Interaktif';
          bubble.appendChild(a);
          return;
        }
        if (mediaSrc === 'codeblock') {
          const pre = document.createElement('pre');
          const code = document.createElement('code');
          code.className = 'language-html';
          code.textContent = '<!DOCTYPE html>\\n<html><head><title>Menu Fixture</title></head><body><h1>Menu Fixture</h1><p>' + 'isi menu '.repeat(30) + '</p><script>document.body.dataset.ok="1"<\\/script></body></html>';
          pre.appendChild(code);
          bubble.appendChild(pre);
          return;
        }
        const img = document.createElement('img');
        if (mediaSrc === 'blob') {
          const blob = await (await fetch('/media/peta.png')).blob();
          img.src = URL.createObjectURL(blob);
        } else {
          img.src = mediaSrc;
        }
        img.alt = 'hasil generate';
        bubble.appendChild(img);
      }, 300);
    }
  }, 150);
}
document.getElementById('send').addEventListener('click', doSend);
composer.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSend(); } });
</script>
</body></html>`;

let fixture: Server;
let fixtureBase: string;
let built: BuiltApp;
let base: string;
let ownerToken: string;
let agentToken: string;
let tmp: string;
let accountId: string;
let profileDir: string;

async function api<T = Record<string, unknown>>(
  method: string,
  path: string,
  token?: string,
  body?: unknown,
): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, json };
}

async function waitFor<T>(fn: () => Promise<T | null>, timeoutMs = 45_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, 400));
  }
}

/** Tunggu akun mencapai status final (verifikasi kini asinkron). */
async function waitFinal(id: string) {
  return waitFor(async () => {
    const info = await built.muse.getAccount(id);
    return info && info.status !== 'verifying' && info.status !== 'connecting' ? info : null;
  }, 420_000);
}

beforeAll(async () => {
  fixture = createServer((req, res) => {
    if (req.url === '/media/peta.png') {
      // PNG 64x64 valid (dibangun manual: IHDR + IDAT zlib + IEND).
      const chunk = (type: string, data: Buffer) => {
        const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
        const body = Buffer.concat([Buffer.from(type), data]);
        const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0);
        return Buffer.concat([len, body, crc]);
      };
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(64, 0); ihdr.writeUInt32BE(64, 4);
      ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
      const raw = Buffer.alloc(64 * (1 + 64 * 3));
      for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
        const o = y * (1 + 64 * 3) + 1 + x * 3;
        raw[o] = 0; raw[o + 1] = 120; raw[o + 2] = 200;
      }
      const png = Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
      ]);
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(png);
      return;
    }
    if (req.url === '/artifact/menu') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!DOCTYPE html><html><head><title>Menu Interaktif Fixture</title></head><body><h1>Daftar Menu</h1><p>Nasi Goreng Spesial</p></body></html>');
      return;
    }
    if (req.url === '/artifact/shell') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!DOCTYPE html><html><head><title>Muse</title><script src="/assets/muse-app.js"></script></head><body><div id="root"></div></body></html>');
      return;
    }
    if (req.url === '/media/rusak.png') {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('tidak ada');
      return;
    }
    if (req.url === '/api/session') {
      const cookie = req.headers.cookie ?? '';
      if (cookie.includes('hatch_sess=') && !cookie.includes('hatch_sess=expired')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } else {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
      }
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(FIXTURE_HTML);
  });
  await new Promise<void>((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  const fixturePort = (fixture.address() as { port: number }).port;
  fixtureBase = `http://127.0.0.1:${fixturePort}`;

  tmp = mkdtempSync((await join(tmpdir(), 'astamesh-muse-')));
  built = (await buildApp({
      dbPath: (await join(tmp, 'test.db')),
      passphrase: 'uji-pass',
      muse: { profileRoot: (await join(tmp, 'profiles')), baseUrl: fixtureBase, headless: true, pollMs: 120, verifyDeadlineMs: 60_000, verifyAttempts: 3, verifyRetryDelayMs: 1000 },
    }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;

  const login = await api<{ token: string }>('POST', '/api/auth/login', undefined, { passphrase: 'uji-pass' });
  ownerToken = login.json.token;
  expect(ownerToken).toBeTruthy();
}, 60_000);

afterAll(async () => {
  await built?.close();
  await new Promise<void>(async (resolve) => (await fixture?.close(() => resolve())));
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe('E2E fixture muse-session', async () => {
  it('endpoint akun Muse menolak tanpa sesi dan token agent', async () => {
    const noAuth = await api('GET', '/api/muse-accounts');
    expect(noAuth.status).toBe(401);

    const agent = await api<{ agent: { id: string } }>('POST', '/api/agents', ownerToken, {
      handle: 'penjaga',
      displayName: 'Penjaga',
      brainType: 'mock',
      permissionLevel: 3,
      brainConfig: { defaultReply: 'siap' },
    });
    const issued = await api<{ token: string }>('POST', `/api/agents/${agent.json.agent.id}/token`, ownerToken, {});
    agentToken = issued.json.token;
    expect(agentToken).toBeTruthy();
    const asAgent = await api('GET', '/api/muse-accounts', agentToken);
    expect(asAgent.status).toBe(403);
  }, 30_000);

  it('impor cookie menghubungkan akun; rahasia tidak tampil di respons', async () => {
    const ownerId = (await bootstrapOwnerId(built.db));
    expect(ownerId).toBeTruthy();
    accountId = (await built.muse.createAccount('Fixture Utama', ownerId!)).id;
    (await built.muse.updateNetwork(accountId, ownerId!, { mode: 'direct' }));
    profileDir = (await join(tmp, 'profiles', accountId));

    const cookies = JSON.stringify([
      { name: 'hatch_sess', value: 'fixture-valid', domain: '127.0.0.1', path: '/' },
      { name: 'asing', value: 'buang-saya', domain: '.example.com', path: '/' },
    ]);
    const imported = await built.muse.importCookies(accountId, cookies);
    expect(imported.status).toBe('verifying');
    expect(JSON.stringify(imported)).not.toContain('fixture-valid');
    expect(JSON.stringify(imported)).not.toContain('buang-saya');
    expect(existsSync(profileDir)).toBe(true);

    const final = await waitFinal(accountId);
    expect(final.status).toBe('connected');
    const list = await api<{ accounts: Array<{ id: string; status: string }> }>('GET', '/api/muse-accounts', ownerToken);
    expect(list.json.accounts.find((a) => a.id === accountId)?.status).toBe('connected');
  }, 900_000);

  it('agent Sesi Muse menjawab di room dan usage tercatat', async () => {
    const agent = await api<{ agent: { id: string } }>('POST', '/api/agents', ownerToken, {
      handle: 'muse',
      displayName: 'Muse Fixture',
      brainType: 'muse-session',
      permissionLevel: 3,
      brainConfig: { accountId, threadMode: 'side' },
    });
    expect(agent.status).toBe(201);
    const museAgentId = agent.json.agent.id;

    const room = await api<{ room: { id: string } }>('POST', '/api/rooms', ownerToken, {
      name: 'Ruang Fixture',
      memberIds: [museAgentId],
    });
    const roomId = room.json.room.id;

    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@muse halo fixture' });

    const reply = await waitFor(async () => {
      const msgs = await api<{ messages: Array<{ senderId: string; kind: string; parts: Array<{ type: string; text?: string }> }> }>(
        'GET',
        `/api/rooms/${roomId}/messages`,
        ownerToken,
      );
      const found = msgs.json.messages.find(
        (m) => m.senderId === museAgentId && m.parts.some((p) => p.text?.includes('Halo dari fixture Muse.')),
      );
      return found ?? null;
    });
    expect(reply).toBeTruthy();

    const usage = await api<{
      usage: Array<{
        agentId: string;
        tokensIn: number;
        tokensOut: number;
        estTokensIn: number;
        estTokensOut: number;
        estimated: boolean;
        runs: number;
      }>;
    }>('GET', '/api/usage/summary', ownerToken);
    const row = usage.json.usage.find((u) => u.agentId === museAgentId);
    expect(row).toBeTruthy();
    // Muse usage is a chars/4 estimate: it lands in the est columns and
    // is labeled, never mixed into measured counts.
    expect(row!.estTokensOut).toBeGreaterThan(0);
    expect(row!.estTokensIn).toBeGreaterThan(0);
    expect(row!.estimated).toBe(true);
    expect(row!.runs).toBeGreaterThan(0);
  }, 900_000);

  it('pool browser hangat dipakai ulang + jejak waktu balasan tercatat', async () => {
    // Setelah balasan pertama, browser mode cookie tetap hangat di pool.
    const pool = (built.muse as unknown as { warmPool: Map<string, unknown> }).warmPool;
    expect(pool.has(accountId)).toBe(true);

    const agent = await api<{ agent: { id: string } }>('POST', '/api/agents', ownerToken, {
      handle: 'muse-hangat',
      displayName: 'Muse Hangat',
      brainType: 'muse-session',
      permissionLevel: 3,
      brainConfig: { accountId, threadMode: 'side' },
    });
    const warmAgentId = agent.json.agent.id;
    const room = await api<{ room: { id: string } }>('POST', '/api/rooms', ownerToken, {
      name: 'Ruang Hangat',
      memberIds: [warmAgentId],
    });
    const roomId = room.json.room.id;
    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@muse-hangat halo lagi' });

    const traced = await waitFor(async () => {
      const msgs = await api<{ messages: Array<{ senderId: string; kind: string; parts: Array<{ type: string; text?: string }> }> }>(
        'GET',
        `/api/rooms/${roomId}/messages`,
        ownerToken,
      );
      const reply = msgs.json.messages.find(
        (m) => m.senderId === warmAgentId && m.parts.some((p) => p.text?.includes('Halo dari fixture Muse.')),
      );
      if (!reply) return null;
      const trace = msgs.json.messages.find(
        (m) => m.kind === 'tool_trace' && m.parts.some((p) => p.text?.includes('Waktu balasan: total')),
      );
      return trace ?? null;
    });
    expect(traced).toBeTruthy();
    expect(pool.has(accountId)).toBe(true);
  }, 900_000);

  it('sesi kedaluwarsa fixture → status expired', async () => {
    const id = (await built.muse.createAccount('Fixture Kedaluwarsa', (await bootstrapOwnerId(built.db))!)).id;
    (await built.muse.updateNetwork(id, (await bootstrapOwnerId(built.db))!, { mode: 'direct' }));
    const imported = await built.muse.importCookies(id, JSON.stringify([
      { name: 'hatch_sess', value: 'expired', domain: '127.0.0.1', path: '/' },
    ]));
    expect(imported.status).toBe('verifying');
    const final = await waitFinal(id);
    expect(final.status).toBe('expired');
    expect(final.lastError).toContain('kedaluwarsa');
    await api('DELETE', `/api/muse-accounts/${id}`, ownerToken);
  }, 900_000);

  it('rute cookies/test: akun otak jalan, akun manual 410', async () => {
    const ownerId = (await bootstrapOwnerId(built.db))!;
    const brain = await api<{ account: { id: string; manualOnly: boolean } }>('POST', '/api/muse-accounts', ownerToken, { label: 'Rute Otak' });
    expect(brain.status).toBe(201);
    expect(brain.json.account.manualOnly).toBe(false);
    const brainId = brain.json.account.id;

    const badBody = await api('POST', `/api/muse-accounts/${brainId}/cookies`, ownerToken, {});
    expect(badBody.status).toBe(400);

    const imported = await api<{ account: { status: string } }>('POST', `/api/muse-accounts/${brainId}/cookies`, ownerToken, {
      cookies: JSON.stringify([{ name: 'hatch_sess', value: 'fixture-valid', domain: '127.0.0.1', path: '/' }]),
    });
    expect(imported.status).toBe(200);
    expect(imported.json.account.status).toBe('verifying');
    expect(JSON.stringify(imported.json)).not.toContain('fixture-valid');
    expect((await waitFinal(brainId)).status).toBe('connected');

    const tested = await api<{ account: { status: string } }>('POST', `/api/muse-accounts/${brainId}/test`, ownerToken, {});
    expect(tested.status).toBe(200);
    expect(tested.json.account.status).toBe('verifying');
    expect((await waitFinal(brainId)).status).toBe('connected');

    const manual = await api<{ account: { id: string; manualOnly: boolean } }>('POST', '/api/muse-accounts', ownerToken, { label: 'Rute Manual', mode: 'manual' });
    expect(manual.status).toBe(201);
    expect(manual.json.account.manualOnly).toBe(true);
    const manualId = manual.json.account.id;
    expect((await api('POST', `/api/muse-accounts/${manualId}/cookies`, ownerToken, { cookies: 'hatch_sess=x' })).status).toBe(410);
    expect((await api('POST', `/api/muse-accounts/${manualId}/test`, ownerToken, {})).status).toBe(410);
    expect((await api('POST', `/api/muse-accounts/${manualId}/adopt-manual`, ownerToken, {})).status).toBe(410);

    const blocked = await api('POST', '/api/agents', ownerToken, {
      handle: 'manual-block', displayName: 'Manual Block', kind: 'muse-session', brainType: 'muse-session',
      brainConfig: { accountId: manualId },
    });
    expect(blocked.status).toBe(400);
    expect(JSON.stringify(blocked.json)).toContain('mode otak agent');
    expect(ownerId).toBeTruthy();
    await api('DELETE', `/api/muse-accounts/${brainId}`, ownerToken);
    await api('DELETE', `/api/muse-accounts/${manualId}`, ownerToken);
  }, 900_000);

  it('adopsi sesi manual: tanpa sesi error jelas, dengan sesi fixture terhubung', async () => {
    const ownerId = (await bootstrapOwnerId(built.db))!;
    const id = (await built.muse.createAccount('Fixture Adopsi', ownerId)).id;
    await expect(built.muse.adoptManualSession(id, ownerId)).rejects.toThrow('Belum ada sesi login di browser slot');

    const { chromium } = await import('playwright-core');
    const { findChromiumPath } = await import('../src/muse-accounts.js');
    const manualDir = (await join(tmp, 'profiles', id, 'manual-browser'));
    const executablePath = findChromiumPath(process.env);
    const ctx = await chromium.launchPersistentContext(manualDir, {
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    await ctx.addCookies([{ name: 'hatch_sess', value: 'fixture-valid', url: `${fixtureBase}/`, expires: Math.floor(Date.now() / 1000) + 3600 }]);
    await ctx.close();

    const adopted = await built.muse.adoptManualSession(id, ownerId);
    expect(adopted.status).toBe('verifying');
    expect(JSON.stringify(adopted)).not.toContain('fixture-valid');
    expect((await waitFinal(id)).status).toBe('connected');
    await api('DELETE', `/api/muse-accounts/${id}`, ownerToken);
  }, 900_000);

  it('media gambar Muse tertangkap jadi lampiran pesan (termasuk media-saja + gagal jujur)', async () => {
    const agent = await api<{ agent: { id: string } }>('POST', '/api/agents', ownerToken, {
      handle: 'muse-media',
      displayName: 'Muse Media',
      brainType: 'muse-session',
      permissionLevel: 3,
      brainConfig: { accountId, threadMode: 'side' },
    });
    const mediaAgentId = agent.json.agent.id;
    const room = await api<{ room: { id: string } }>('POST', '/api/rooms', ownerToken, {
      name: 'Ruang Media',
      memberIds: [mediaAgentId],
    });
    const roomId = room.json.room.id;
    type Msg = { id: string; senderId: string; kind: string; parts: Array<{ type: string; text?: string; uri?: string; mimeType?: string; name?: string }> };
    const listMsgs = async () => (await api<{ messages: Msg[] }>('GET', `/api/rooms/${roomId}/messages`, ownerToken)).json.messages;

    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@muse-media buatkan gambar peta' });
    const withImage = await waitFor(async () => {
      const msgs = await listMsgs();
      return msgs.find((m) => m.senderId === mediaAgentId && m.parts.some((p) => p.type === 'file' && p.mimeType === 'image/png')) ?? null;
    });
    expect(withImage.parts.some((p) => p.text?.includes('Ini peta buatannya.'))).toBe(true);
    const filePart = withImage.parts.find((p) => p.type === 'file')!;
    expect(filePart.name).toBe('peta.png');
    const attRes = await fetch(`${base}${filePart.uri}`, { headers: { authorization: `Bearer ${ownerToken}` } });
    expect(attRes.status).toBe(200);
    const bytes = Buffer.from(await attRes.arrayBuffer());
    expect(bytes.subarray(0, 4).toString('hex')).toBe('89504e47');
    const trace = (await listMsgs()).find((m) => m.kind === 'tool_trace' && m.parts.some((p) => p.text?.includes('berkas hasil generate Muse')));
    expect(trace).toBeTruthy();

    // Media-saja (tanpa teks) tetap balasan, bukan pass.
    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@muse-media gambar saja' });
    const mediaOnly = await waitFor(async () => {
      const msgs = await listMsgs();
      const files = msgs.filter((m) => m.senderId === mediaAgentId && m.parts.some((p) => p.type === 'file'));
      return files.length >= 2 ? files[1] : null;
    });
    expect(mediaOnly.id).not.toBe(withImage.id);

    // Media rusak: catatan jujur + tautan thread, tanpa lampiran.
    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@muse-media gambar rusak' });
    const failed = await waitFor(async () => {
      const msgs = await listMsgs();
      return msgs.find((m) => m.senderId === mediaAgentId && m.parts.some((p) => p.text?.includes('gagal diambil'))) ?? null;
    });
    expect(failed.parts.some((p) => p.text?.includes('Buka di Muse:'))).toBe(true);
    expect(failed.parts.some((p) => p.text?.includes(fixtureBase))).toBe(true);
    expect(failed.parts.some((p) => p.type === 'file')).toBe(false);

    // Gambar blob: (object URL halaman) tertangkap lewat fetch in-page.
    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@muse-media gambar blob' });
    const blobMsg = await waitFor(async () => {
      const msgs = await listMsgs();
      const files = msgs.filter((m) => m.senderId === mediaAgentId && m.parts.some((p) => p.type === 'file'));
      return files.length >= 3 ? files[2] : null;
    });
    expect(blobMsg.parts.some((p) => p.text?.includes('Ini gambar blob.'))).toBe(true);

    // Artefak web Muse (tautan artefak) tertangkap sebagai lampiran HTML.
    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@muse-media artefak web' });
    const artifactMsg = await waitFor(async () => {
      const msgs = await listMsgs();
      const files = msgs.filter((m) => m.senderId === mediaAgentId && m.parts.some((p) => p.type === 'file'));
      return files.length >= 4 ? files[3] : null;
    });
    const artifactPart = artifactMsg.parts.find((p) => p.type === 'file')!;
    expect(artifactPart.name).toBe('menu-interaktif.html');
    expect(artifactPart.mimeType).toBe('text/html');

    // Blok kode HTML di teks balasan menjadi berkas index.html.
    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@muse-media blok kode web' });
    const codeMsg = await waitFor(async () => {
      const msgs = await listMsgs();
      const files = msgs.filter((m) => m.senderId === mediaAgentId && m.parts.some((p) => p.type === 'file'));
      return files.length >= 5 ? files[4] : null;
    });
    expect(codeMsg.parts.find((p) => p.type === 'file')!.name).toBe('index.html');

    // Artefak yang membuka halaman aplikasi Muse: gagal jujur, tanpa lampiran.
    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@muse-media artefak shell' });
    const shellFailed = await waitFor(async () => {
      const msgs = await listMsgs();
      return msgs.find((m) => m.senderId === mediaAgentId && m.parts.some((p) => p.text?.includes('halaman aplikasi Muse'))) ?? null;
    });
    expect(shellFailed.parts.some((p) => p.type === 'file')).toBe(false);
    expect(shellFailed.parts.some((p) => p.text?.includes('Buka di Muse:'))).toBe(true);

    // Kartu artefak Muse (chip berkas, bukan tautan): diklik →
    // penampil → unduhan → lampiran HTML.
    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@muse-media kartu artefak' });
    const cardMsg = await waitFor(async () => {
      const msgs = await listMsgs();
      const files = msgs.filter((m) => m.senderId === mediaAgentId && m.parts.some((p) => p.type === 'file'));
      return files.length >= 6 ? files[5] : null;
    });
    const cardPart = cardMsg.parts.find((p) => p.type === 'file')!;
    expect(cardPart.name).toBe('menu-sederhana.html');
    expect(cardPart.mimeType).toBe('text/html');
  }, 900_000);

  it('teks kuota → error quota_exhausted di room dan status akun', async () => {
    const roomList = await api<{ rooms: Array<{ id: string; name: string }> }>('GET', '/api/rooms', ownerToken);
    const roomId = roomList.json.rooms.find((r) => r.name === 'Ruang Fixture')!.id;

    await api('POST', `/api/rooms/${roomId}/messages`, ownerToken, { text: '@muse uji kuota sekarang' });

    await waitFor(async () => {
      const msgs = await api<{ messages: Array<{ kind: string; parts: Array<{ type: string; text?: string }> }> }>(
        'GET',
        `/api/rooms/${roomId}/messages`,
        ownerToken,
      );
      const found = msgs.json.messages.find(
        (m) => m.kind === 'error' && m.parts.some((p) => p.text?.includes('Kuota')),
      );
      return found ?? null;
    });

    const list = await api<{ accounts: Array<{ id: string; status: string }> }>('GET', '/api/muse-accounts', ownerToken);
    expect(list.json.accounts.find((a) => a.id === accountId)?.status).toBe('quota_exhausted');
  }, 900_000);

  it('DELETE menghapus akun dan profilnya', async () => {
    const del = await api('DELETE', `/api/muse-accounts/${accountId}`, ownerToken);
    expect(del.status).toBe(200);
    const list = await api<{ accounts: Array<{ id: string }> }>('GET', '/api/muse-accounts', ownerToken);
    expect(list.json.accounts.find((a) => a.id === accountId)).toBeUndefined();
    expect(existsSync(profileDir)).toBe(false);
  }, 60_000);
});
