// Tools agent v0.19.0: SSRF guard, parse pencarian, ekstrak halaman,
// kuota harian, baca lampiran lintas-workspace, sandbox kode, dan
// integrasi tool-calling brain OpenAI-compatible.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Agent, BrainContext, Message, Room } from '@astamesh/core';
import {
  AgentToolsService,
  buildDockerCreateArgs,
  buildPinnedLookup,
  consumeToolQuota,
  decodeBingUrl,
  extractHtmlText,
  fetchPublicUrl,
  isDockerResourceLimitError,
  isPublicIpAddress,
  parseBingHtml,
  parseDuckDuckGoHtml,
  searchWebLayered,
  type PublicHttpRequest,
} from '../src/agent-tools.js';
import { saveAttachment } from '../src/attachments.js';
import { OpenAiCompatBrain } from '../src/brains/openai-compat.js';
import { openDb, type Db } from '../src/db.js';
import { addMember, createAgent, createRoom, ensureUserAgent, getRoom, USER_AGENT_ID } from '../src/store.js';
import { ToolGateway, type ToolHost } from '../src/tools.js';

const DDG_HTML = `
<html><body>
  <div class="result">
    <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fcuaca&amp;rut=x">Cuaca &amp; Iklim Hari Ini</a>
    <a class="result__snippet" href="#">Prakiraan <b>cuaca</b> terbaru untuk Indonesia.</a>
  </div>
  <div class="result">
    <a class="result__a" href="https://news.example.org/artikel">Berita Real-Time</a>
    <td class="result__snippet">Ringkasan berita &lt;terkini&gt;.</td>
  </div>
</body></html>`;

const PAGE_HTML = `
<html><head><title>Judul &amp; Halaman</title><style>.x{color:red}</style></head>
<body><script>alert(1)</script><h1>Judul Utama</h1><p>Isi pertama.</p>
<ul><li>Poin satu</li><li>Poin dua</li></ul><p>Angka &copy; 2026</p></body></html>`;

const BING_HTML = `
<html><body><ol id="b_results">
  <li class="b_algo"><h2><a target="_blank" href="https://www.bing.com/ck/a?!&amp;&amp;p=abc&amp;u=a1aHR0cHM6Ly9leGFtcGxlLmNvbS9iZXJpdGEtdGVya2luaQ&amp;ntb=1">Berita Terkini &amp; Fakta</a></h2>
  <div class="b_caption"><p>Ringkasan <strong>berita</strong> terbaru hari ini.</p></div></li>
  <li class="b_algo"><h2><a href="https://news.example.org/langsung">Tautan Langsung</a></h2>
  <div class="b_caption"><p>Cuplikan kedua.</p></div></li>
</ol></body></html>`;

interface Fixture {
  db: Db;
  agent: Agent;
  room: Room;
  root: string;
  cleanup(): Promise<void>;
}

async function setup(capabilities: Record<string, boolean> = { web: true, files: true, code: true }): Promise<Fixture> {
  const db = await openDb(':memory:');
  await ensureUserAgent(db);
  const agent = await createAgent(db, {
    handle: 'peneliti',
    displayName: 'Peneliti',
    kind: 'api',
    brainType: 'openai-compat',
    brainConfig: {},
    permissionLevel: 3,
    card: {
      capabilities: { streaming: true, tools: true, handoff: true, memory: true, ...capabilities },
    },
  });
  const room = await createRoom(db, { name: 'Ruang Tools', createdBy: USER_AGENT_ID });
  await addMember(db, room.id, USER_AGENT_ID, 'lead', false);
  await addMember(db, room.id, agent.id, 'member', true);
  const root = mkdtempSync(join(tmpdir(), 'astamesh-tools-test-'));
  return {
    db,
    agent,
    room: (await getRoom(db, room.id))!,
    root,
    cleanup: async () => {
      await db.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

function htmlRequest(html: string): PublicHttpRequest {
  return async () => ({
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    body: Buffer.from(html),
    truncated: false,
  });
}

function hostStub(): ToolHost {
  return {
    postAgentMessage: async () => { throw new Error('tidak dipakai'); },
    generateMedia: async () => { throw new Error('tidak dipakai'); },
    transitionTask: async () => { throw new Error('tidak dipakai'); },
    announceTask: async () => {},
    createHandoff: async () => { throw new Error('tidak dipakai'); },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SSRF guard', () => {
  it('klasifikasi IP publik vs privat/reserved', () => {
    expect(isPublicIpAddress('8.8.8.8')).toBe(true);
    expect(isPublicIpAddress('93.184.216.34')).toBe(true);
    expect(isPublicIpAddress('2606:2800:220:1:248:1893:25c:1946')).toBe(true);
    for (const ip of [
      '127.0.0.1', '10.0.0.5', '172.16.1.1', '192.168.1.1', '169.254.169.254',
      '100.64.1.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fd00::1',
      '::ffff:127.0.0.1', '2001:db8::1', 'ff02::1',
    ]) {
      expect(isPublicIpAddress(ip), ip).toBe(false);
    }
  });

  it('localhost dan metadata cloud ditolak tanpa request', async () => {
    let called = false;
    const request: PublicHttpRequest = async () => {
      called = true;
      return { status: 200, headers: {}, body: Buffer.from('x'), truncated: false };
    };
    await expect(fetchPublicUrl('http://localhost/admin', { lookup: publicLookup, httpRequest: request })).rejects.toThrow(/bukan alamat publik/);
    await expect(fetchPublicUrl('http://169.254.169.254/latest/meta-data/', { lookup: publicLookup, httpRequest: request })).rejects.toThrow(/bukan alamat publik/);
    await expect(fetchPublicUrl('https://internal.example/', {
      lookup: async () => [{ address: '10.1.2.3', family: 4 }],
      httpRequest: request,
    })).rejects.toThrow(/bukan alamat publik/);
    expect(called).toBe(false);
  });

  it('lookup ter-pin mendukung mode all (autoSelectFamily Node modern)', () => {
    const lookup = buildPinnedLookup({ address: '93.184.216.34', family: 4 });
    let single: unknown;
    lookup('example.com', {}, (_err, address, family) => { single = [address, family]; });
    expect(single).toEqual(['93.184.216.34', 4]);
    let all: unknown;
    lookup('example.com', { all: true }, (_err, address) => { all = address; });
    expect(all).toEqual([{ address: '93.184.216.34', family: 4 }]);
  });

  it('redirect ke alamat privat ditolak pada hop berikutnya', async () => {
    let calls = 0;
    const request: PublicHttpRequest = async () => {
      calls++;
      return { status: 302, headers: { location: 'http://127.0.0.1/secret' }, body: Buffer.alloc(0), truncated: false };
    };
    await expect(fetchPublicUrl('https://example.com/awal', { lookup: publicLookup, httpRequest: request })).rejects.toThrow(/bukan alamat publik/);
    expect(calls).toBe(1);
  });

  it('skema dan port non-web ditolak', async () => {
    await expect(fetchPublicUrl('file:///etc/passwd')).rejects.toThrow(/hanya http\/https/);
    await expect(fetchPublicUrl('https://example.com:8443/')).rejects.toThrow(/port non-standar/);
  });
});

describe('web tools', () => {
  it('parse DuckDuckGo: judul, URL uddg, cuplikan', () => {
    const results = parseDuckDuckGoHtml(DDG_HTML);
    expect(results).toHaveLength(2);
    expect(results[0]).toEqual({
      title: 'Cuaca & Iklim Hari Ini',
      url: 'https://example.com/cuaca',
      snippet: 'Prakiraan cuaca terbaru untuk Indonesia.',
    });
    expect(results[1].snippet).toBe('Ringkasan berita <terkini>.');
  });

  it('parse Bing: judul, URL ck/a terdekode, cuplikan', () => {
    const results = parseBingHtml(BING_HTML);
    expect(results).toHaveLength(2);
    expect(results[0]).toEqual({
      title: 'Berita Terkini & Fakta',
      url: 'https://example.com/berita-terkini',
      snippet: 'Ringkasan berita terbaru hari ini.',
    });
    expect(results[1].url).toBe('https://news.example.org/langsung');
    expect(decodeBingUrl('https://www.bing.com/ck/a?u=a1aHR0cHM6Ly9leGFtcGxlLmNvbS9iZXJpdGEtdGVya2luaQ')).toBe('https://example.com/berita-terkini');
  });

  it('pencarian berlapis: DDG diblokir (202) → Bing memberi hasil', async () => {
    const outcome = await searchWebLayered('berita terkini', {
      lookup: publicLookup,
      httpRequest: async (url) => url.hostname.includes('duckduckgo')
        ? { status: 202, headers: {}, body: Buffer.from('<html><body>anomaly</body></html>'), truncated: false }
        : { status: 200, headers: {}, body: Buffer.from(BING_HTML), truncated: false },
    });
    expect(outcome.engine).toBe('bing');
    expect(outcome.results).toHaveLength(2);
    expect(outcome.attempts[0]).toMatchObject({ engine: 'duckduckgo', status: 'empty' });
    expect(outcome.attempts[1]).toMatchObject({ engine: 'bing', status: 'ok' });
  });

  it('ekstrak teks membuang script/style dan mendekode entitas', () => {
    const out = extractHtmlText(PAGE_HTML);
    expect(out.title).toBe('Judul & Halaman');
    expect(out.text).toContain('Judul Utama');
    expect(out.text).toContain('- Poin satu');
    expect(out.text).toContain('Angka © 2026');
    expect(out.text).not.toContain('alert');
    expect(out.text).not.toContain('color:red');
  });

  it('web.search dan web.fetch memakai transport terinjeksi', async () => {
    const fx = await setup();
    try {
      const searchSvc = new AgentToolsService(fx.db, fx.root, { lookup: publicLookup, httpRequest: htmlRequest(DDG_HTML) });
      const search = await searchSvc.execute(fx.agent, fx.room, 'web.search', { query: 'cuaca hari ini' });
      expect(search.ok).toBe(true);
      expect((search.result as { results: unknown[] }).results).toHaveLength(2);

      const fetchSvc = new AgentToolsService(fx.db, fx.root, { lookup: publicLookup, httpRequest: htmlRequest(PAGE_HTML) });
      const fetched = await fetchSvc.execute(fx.agent, fx.room, 'web.fetch', { url: 'https://example.com/artikel' });
      expect(fetched.ok).toBe(true);
      expect((fetched.result as { text: string }).text).toContain('Isi pertama.');
    } finally {
      await fx.cleanup();
    }
  });

  it('web.search tanpa hasil (mesin pencari memblokir) → catatan jujur, bukan hasil karangan', async () => {
    const fx = await setup();
    try {
      const svc = new AgentToolsService(fx.db, fx.root, {
        lookup: publicLookup,
        httpRequest: async () => ({ status: 202, headers: {}, body: Buffer.from('<html><body>anomaly</body></html>'), truncated: false }),
      });
      const res = await svc.execute(fx.agent, fx.room, 'web.search', { query: 'kurs dolar' });
      expect(res.ok).toBe(true);
      const result = res.result as { results: unknown[]; attempts: { engine: string; status: string }[]; note: string };
      expect(result.results).toHaveLength(0);
      expect(result.attempts).toHaveLength(2);
      expect(result.attempts.every((a) => a.status !== 'ok')).toBe(true);
      expect(result.note).toContain('Semua mesin pencari gagal');
      expect(result.note).toContain('web.fetch');
      expect(result.note).toContain('jangan katakan tools tidak tersedia');
    } finally {
      await fx.cleanup();
    }
  });

  it('kegagalan transport → pesan Indonesia, bukan error TLS mentah', async () => {
    await expect(fetchPublicUrl('https://example.com/', {
      lookup: publicLookup,
      httpRequest: async () => { throw new Error('write EPROTO ssl3_read_bytes:ssl/tls alert handshake failure'); },
    })).rejects.toThrow(/tidak dapat dijangkau/);
  });

  it('kuota habis → pesan Indonesia jelas dan request tidak dijalankan', async () => {
    const fx = await setup();
    try {
      const owner = (await fx.db.get('SELECT owner_user_id FROM workspaces WHERE id = ?', [fx.room.workspaceId])) as { owner_user_id: string };
      for (let i = 0; i < 30; i++) {
        expect((await consumeToolQuota(fx.db, owner.owner_user_id, 'web.search')).ok).toBe(true);
      }
      let called = false;
      const svc = new AgentToolsService(fx.db, fx.root, {
        lookup: publicLookup,
        httpRequest: async () => {
          called = true;
          return { status: 200, headers: {}, body: Buffer.from(DDG_HTML), truncated: false };
        },
      });
      const res = await svc.execute(fx.agent, fx.room, 'web.search', { query: 'lagi' });
      expect(res.ok).toBe(false);
      expect(res.error).toContain('Kuota harian pencarian web habis (30/hari)');
      expect(res.error).toContain('reset tengah malam WIB');
      expect(called).toBe(false);
    } finally {
      await fx.cleanup();
    }
  });
});

describe('file tools', () => {
  it('list/read workspace sendiri; lintas-workspace dan biner ditangani jujur', async () => {
    const fx = await setup();
    try {
      const textAtt = await saveAttachment(fx.db, fx.root, {
        workspaceId: fx.room.workspaceId,
        roomId: fx.room.id,
        uploaderId: fx.agent.id,
        name: 'catatan.md',
        mimeType: 'text/markdown',
        data: Buffer.from('# Catatan\nIsi penting untuk agent.'),
      });
      const binAtt = await saveAttachment(fx.db, fx.root, {
        workspaceId: fx.room.workspaceId,
        roomId: fx.room.id,
        uploaderId: fx.agent.id,
        name: 'data.bin',
        mimeType: 'application/octet-stream',
        data: Buffer.from([0, 1, 2, 3]),
      });
      const foreignAtt = await saveAttachment(fx.db, fx.root, {
        workspaceId: 'workspace-lain',
        roomId: null,
        uploaderId: 'orang-lain',
        name: 'rahasia.txt',
        mimeType: 'text/plain',
        data: Buffer.from('rahasia'),
      });

      const svc = new AgentToolsService(fx.db, fx.root);
      const list = await svc.execute(fx.agent, fx.room, 'file.list', {});
      expect(list.ok).toBe(true);
      const files = (list.result as { files: { id: string }[] }).files;
      expect(files.map((f) => f.id)).toEqual(expect.arrayContaining([textAtt.id, binAtt.id]));
      expect(files.map((f) => f.id)).not.toContain(foreignAtt.id);

      const read = await svc.execute(fx.agent, fx.room, 'file.read', { attachmentId: textAtt.id });
      expect(read.ok).toBe(true);
      expect((read.result as { text: string }).text).toContain('Isi penting');

      const bin = await svc.execute(fx.agent, fx.room, 'file.read', { attachmentId: binAtt.id });
      expect(bin.ok).toBe(true);
      expect((bin.result as { text: null }).text).toBeNull();

      const foreign = await svc.execute(fx.agent, fx.room, 'file.read', { attachmentId: foreignAtt.id });
      expect(foreign.ok).toBe(false);
      expect(foreign.error).toContain('tidak ditemukan di workspace ini');
    } finally {
      await fx.cleanup();
    }
  });

  it('file.write menghasilkan lampiran berkas; ekstensi berbahaya ditolak', async () => {
    const fx = await setup();
    try {
      const svc = new AgentToolsService(fx.db, fx.root);
      const html = await svc.execute(fx.agent, fx.room, 'file.write', {
        name: 'index.html',
        content: '<!DOCTYPE html><html><body><h1>Menu</h1></body></html>',
      });
      expect(html.ok).toBe(true);
      expect(html.files).toHaveLength(1);
      expect(html.files![0].name).toBe('index.html');
      expect(html.files![0].mimeType).toBe('text/html');
      expect(Buffer.from(html.files![0].dataBase64, 'base64').toString('utf8')).toContain('<h1>Menu</h1>');
      expect((html.result as { note: string }).note).toContain('terlampir');

      const evil = await svc.execute(fx.agent, fx.room, 'file.write', { name: 'jalan.exe', content: 'MZ' });
      expect(evil.ok).toBe(false);
      expect(evil.error).toContain('ditolak');

      const traversal = await svc.execute(fx.agent, fx.room, 'file.write', { name: '../../etc/keluar.html', content: '<p>x</p>' });
      expect(traversal.ok).toBe(true);
      expect(traversal.files![0].name).toBe('keluar.html');
    } finally {
      await fx.cleanup();
    }
  });
});

describe('code.run', () => {
  it('argumen Docker mengunci jaringan, resource, dan filesystem', () => {
    const args = buildDockerCreateArgs('python', 'uji-sandbox');
    // create terpisah dari start: batas 10 detik hanya waktu eksekusi.
    expect(args[0]).toBe('create');
    expect(args).not.toContain('--rm');
    expect(args).toEqual(expect.arrayContaining([
      '--network', 'none', '--memory', '256m', '--cpus', '0.5',
      '--pids-limit', '64', '--read-only', '--cap-drop', 'ALL',
      'python:3.12-alpine', 'python', '-',
    ]));
    expect(buildDockerCreateArgs('javascript', 'uji-sandbox')).toEqual(expect.arrayContaining(['node:22-alpine', 'node', '--input-type=module']));
  });

  it('fallback tanpa batas cgroup tetap mengunci jaringan dan filesystem', () => {
    const args = buildDockerCreateArgs('python', 'uji-sandbox', { resourceLimits: false });
    expect(args).toEqual(expect.arrayContaining(['--network', 'none', '--read-only', '--cap-drop', 'ALL', 'python:3.12-alpine']));
    expect(args).not.toContain('--cpus');
    expect(args).not.toContain('--memory');
    expect(args).not.toContain('--pids-limit');
    expect(isDockerResourceLimitError('docker: Error response from daemon: NanoCPUs can not be set, as your kernel does not support CPU CFS scheduler')).toBe(true);
    expect(isDockerResourceLimitError('Traceback: boom')).toBe(false);
  });

  it('tanpa Docker → pesan jujur dan kuota tidak terkonsumsi', async () => {
    const fx = await setup();
    try {
      const svc = new AgentToolsService(fx.db, fx.root, { dockerAvailable: async () => false });
      const res = await svc.execute(fx.agent, fx.room, 'code.run', { language: 'python', code: 'print(1)' });
      expect(res.ok).toBe(true);
      expect((res.result as { status: string }).status).toBe('unavailable');
      const row = await fx.db.get('SELECT count FROM tool_usage_daily WHERE tool = ?', ['code.run']);
      expect(row).toBeUndefined();
    } finally {
      await fx.cleanup();
    }
  });

  it('timeout dari runner diteruskan; kode terlalu panjang ditolak sebelum runner', async () => {
    const fx = await setup();
    try {
      let calls = 0;
      const svc = new AgentToolsService(fx.db, fx.root, {
        dockerAvailable: async () => true,
        dockerRun: async () => {
          calls++;
          return { status: 'timeout', exitCode: null, stdout: '', stderr: '', truncated: false, message: 'kode melewati batas waktu 10 detik dan dihentikan' };
        },
      });
      const timeout = await svc.execute(fx.agent, fx.room, 'code.run', { language: 'python', code: 'while True: pass' });
      expect((timeout.result as { status: string }).status).toBe('timeout');
      const tooLong = await svc.execute(fx.agent, fx.room, 'code.run', { language: 'python', code: 'x'.repeat(20_001) });
      expect(tooLong.ok).toBe(false);
      expect(calls).toBe(1);
    } finally {
      await fx.cleanup();
    }
  });

  it('berkas keluaran sandbox diteruskan sebagai lampiran; yang berbahaya disaring', async () => {
    const fx = await setup();
    try {
      const svc = new AgentToolsService(fx.db, fx.root, {
        dockerAvailable: async () => true,
        dockerRun: async () => ({
          status: 'done', exitCode: 0, stdout: 'selesai', stderr: '', truncated: false,
          files: [
            { name: 'index.html', mimeType: 'text/html', dataBase64: Buffer.from('<h1>Menu</h1>').toString('base64') },
            { name: 'jahat.sh', mimeType: 'text/x-shellscript', dataBase64: Buffer.from('rm -rf /').toString('base64') },
          ],
        }),
      });
      const res = await svc.execute(fx.agent, fx.room, 'code.run', { language: 'python', code: 'open("index.html","w").write("<h1>Menu</h1>")' });
      expect(res.ok).toBe(true);
      expect(res.files).toHaveLength(1);
      expect(res.files![0].name).toBe('index.html');
      const meta = (res.result as { files: { name: string; size: number }[] }).files;
      expect(meta).toEqual([{ name: 'index.html', mimeType: 'text/html', size: 13 }]);
    } finally {
      await fx.cleanup();
    }
  });
});

describe('gerbang kapabilitas dan integrasi brain', () => {
  it('specs mengikuti kapabilitas web/files/code dan level izin', async () => {
    const off = await setup({});
    try {
      const gateway = new ToolGateway(off.db, () => {}, hostStub());
      const names = gateway.specsFor(off.agent).map((t) => t.name);
      expect(names).not.toContain('web.search');
      expect(names).not.toContain('file.read');
      expect(names).not.toContain('code.run');
      const denied = await gateway.execute(off.agent, off.room, 'web.search', { query: 'x' });
      expect(denied.ok).toBe(false);
      expect(denied.error).toContain('kapabilitas web');
    } finally {
      await off.cleanup();
    }

    const on = await setup();
    try {
      const gateway = new ToolGateway(on.db, () => {}, hostStub());
      const names = gateway.specsFor(on.agent).map((t) => t.name);
      expect(names).toEqual(expect.arrayContaining(['web.search', 'web.fetch', 'file.list', 'file.read', 'code.run']));
      const level2 = { ...on.agent, permissionLevel: 2 };
      expect(gateway.specsFor(level2).map((t) => t.name)).not.toContain('code.run');
    } finally {
      await on.cleanup();
    }
  });

  it('brain OpenAI-compatible memanggil web.search lalu menjawab dari hasilnya', async () => {
    const fx = await setup();
    try {
      const svc = new AgentToolsService(fx.db, fx.root, { lookup: publicLookup, httpRequest: htmlRequest(DDG_HTML) });
      const gateway = new ToolGateway(fx.db, () => {}, hostStub(), svc);
      const requests: Record<string, unknown>[] = [];
      const fetchMock = vi.fn(async (_url: string, init: { body: string }) => {
        const body = JSON.parse(init.body) as Record<string, unknown>;
        requests.push(body);
        const payloads = requests.length === 1
          ? [
              { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'web_search', arguments: '{"query":"cuaca hari ini"}' } }] }, finish_reason: null }] },
              { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 100, completion_tokens: 10 } },
            ]
          : [
              { choices: [{ delta: { content: 'Cuaca terbaru tersedia di hasil pencarian.' }, finish_reason: null }] },
              { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 200, completion_tokens: 12 } },
            ];
        return new Response(payloads.map((p) => `data: ${JSON.stringify(p)}\n\n`).join('') + 'data: [DONE]\n\n', {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      const trigger: Message = {
        id: 'm1', roomId: fx.room.id, seq: 1, senderId: USER_AGENT_ID, kind: 'chat',
        parts: [{ type: 'text', text: 'cuaca hari ini bagaimana?' }], replyTo: null, taskId: null,
        hop: 0, stretchId: null, audience: null, causationId: null, meta: {}, createdAt: '',
      };
      const ctx: BrainContext = {
        agent: fx.agent,
        room: fx.room,
        members: [{ handle: fx.agent.handle, displayName: fx.agent.displayName, kind: 'api' }],
        trigger,
        history: [trigger],
        memory: [],
        tools: gateway.specsFor(fx.agent),
        callTool: async (name, args) => gateway.execute(fx.agent, fx.room, name, args),
        signal: new AbortController().signal,
      };
      const brain = new OpenAiCompatBrain({ baseUrl: 'https://provider.example/v1', model: 'mock', apiKey: 'uji' });
      let text = '';
      const toolCalls: string[] = [];
      for await (const ev of brain.run(ctx)) {
        if (ev.type === 'brain.delta') text += ev.text;
        if (ev.type === 'brain.tool_call') toolCalls.push(ev.name);
      }
      expect(toolCalls).toEqual(['web.search']);
      expect(text).toContain('Cuaca terbaru');
      const secondMessages = requests[1].messages as { role: string; content?: string }[];
      expect(secondMessages.some((m) => m.role === 'tool' && m.content?.includes('Cuaca & Iklim'))).toBe(true);
    } finally {
      await fx.cleanup();
    }
  });
});
