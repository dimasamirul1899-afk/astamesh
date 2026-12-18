// TTS lokal Piper (v0.18.0): sintesis suara tanpa key dan tanpa biaya
// provider. Piper dijalankan sebagai subprocess terpisah (lisensi GPL-3.0;
// tidak ditautkan ke kode engine). Runtime: ASTAMESH_PIPER_BIN bila diisi,
// selain itu venv Python lokal (<ttsRoot>/venv) dengan piper-tts terpin.
// Model suara diunduh sekali dari Hugging Face (rhasspy/piper-voices)
// dan diverifikasi sha256 terpin sebelum dipakai.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface PiperVoice {
  id: string;
  label: string;
  lang: string;
  onnxUrl: string;
  jsonUrl: string;
  onnxSha256: string;
  jsonSha256: string;
  license: string;
}

const HF = 'https://huggingface.co/rhasspy/piper-voices/resolve/main';

export const PIPER_VOICES: PiperVoice[] = [
  {
    id: 'id_ID-news_tts-medium',
    label: 'Indonesia — News TTS (medium)',
    lang: 'id',
    onnxUrl: `${HF}/id/id_ID/news_tts/medium/id_ID-news_tts-medium.onnx`,
    jsonUrl: `${HF}/id/id_ID/news_tts/medium/id_ID-news_tts-medium.onnx.json`,
    onnxSha256: '8c57c071ceef15308b56d7a6860b096d4c85d18195ad62fb118bfa7e7e48163f',
    jsonSha256: 'aaf5db003f2cfcd478340b52abe7cdea2f68dbdfe503c677f03470fa4f90b8fd',
    license: 'MIT (kartu model rhasspy/piper-voices)',
  },
  {
    id: 'en_US-lessac-medium',
    label: 'Inggris — Lessac (medium)',
    lang: 'en',
    onnxUrl: `${HF}/en/en_US/lessac/medium/en_US-lessac-medium.onnx`,
    jsonUrl: `${HF}/en/en_US/lessac/medium/en_US-lessac-medium.onnx.json`,
    onnxSha256: '5efe09e69902187827af646e1a6e9d269dee769f9877d17b16b1b46eeaaf019f',
    jsonSha256: 'efe19c417bed055f2d69908248c6ba650fa135bc868b0e6abb3da181dab690a0',
    license: 'lihat kartu model rhasspy/piper-voices',
  },
];

export const DEFAULT_TTS_VOICE = 'id_ID-news_tts-medium';
const PIPER_TTS_PIN = 'piper-tts==1.9.2';

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

async function download(url: string, dest: string, expectedSha: string): Promise<void> {
  const res = await fetch(url, { signal: AbortSignal.timeout(600_000), redirect: 'follow' });
  if (!res.ok) throw new Error(`unduh model TTS gagal: HTTP ${res.status} (${url})`);
  const data = Buffer.from(await res.arrayBuffer());
  const got = sha256(data);
  if (got !== expectedSha) {
    throw new Error(`sha256 model TTS tidak cocok (dapat ${got.slice(0, 12)}…, harap ${expectedSha.slice(0, 12)}…) — unduhan ditolak`);
  }
  writeFileSync(dest, data);
}

function run(cmd: string, args: string[], opts: { input?: string; timeoutMs: number; cwd?: string }): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`perintah TTS melewati batas waktu: ${cmd}`));
    }, opts.timeoutMs);
    child.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, stderr }); });
    if (opts.input !== undefined) child.stdin.write(opts.input);
    child.stdin.end();
  });
}

/** Durasi WAV dari header RIFF (detik); melempar bila bukan WAV valid. */
export function wavDurationSeconds(data: Buffer): number {
  if (data.length < 44 || data.subarray(0, 4).toString('ascii') !== 'RIFF' || data.subarray(8, 12).toString('ascii') !== 'WAVE') {
    throw new Error('hasil TTS bukan WAV valid');
  }
  let offset = 12;
  let sampleRate = 0;
  let byteRate = 0;
  let dataBytes = 0;
  while (offset + 8 <= data.length) {
    const chunkId = data.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = data.readUInt32LE(offset + 4);
    if (chunkId === 'fmt ') {
      sampleRate = data.readUInt32LE(offset + 12);
      byteRate = data.readUInt32LE(offset + 16);
    } else if (chunkId === 'data') {
      dataBytes = chunkSize;
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  if (!byteRate || !dataBytes) throw new Error('WAV TTS tidak punya data audio');
  void sampleRate;
  return dataBytes / byteRate;
}

export class LocalTts {
  private ready: Promise<string> | null = null;

  constructor(private root: string) {}

  voices(): PiperVoice[] {
    return PIPER_VOICES;
  }

  private voiceDir(): string {
    return join(this.root, 'voices');
  }

  private async ensureVoice(voice: PiperVoice): Promise<string> {
    const dir = this.voiceDir();
    mkdirSync(dir, { recursive: true });
    const onnx = join(dir, `${voice.id}.onnx`);
    // Seam uji: lewati unduhan model (mock binary tidak membaca model).
    if (process.env.ASTAMESH_TTS_SKIP_DOWNLOAD === '1') return onnx;
    const json = `${onnx}.json`;
    if (!existsSync(onnx) || sha256(readFileSync(onnx)) !== voice.onnxSha256) {
      await download(voice.onnxUrl, onnx, voice.onnxSha256);
    }
    if (!existsSync(json) || sha256(readFileSync(json)) !== voice.jsonSha256) {
      await download(voice.jsonUrl, json, voice.jsonSha256);
    }
    return onnx;
  }

  /** Mengembalikan perintah piper siap pakai (binary env atau venv Python). */
  private async ensureRuntime(): Promise<{ cmd: string; args: string[] }> {
    const envBin = process.env.ASTAMESH_PIPER_BIN;
    if (envBin) return { cmd: envBin, args: [] };
    if (!this.ready) {
      this.ready = (async () => {
        const venv = join(this.root, 'venv');
        const python = process.platform === 'win32' ? join(venv, 'Scripts', 'python.exe') : join(venv, 'bin', 'python');
        const marker = join(this.root, '.piper-ready');
        if (!existsSync(marker) || !existsSync(python)) {
          mkdirSync(this.root, { recursive: true });
          const mk = await run('python3', ['-m', 'venv', venv], { timeoutMs: 300_000 }).catch((e: Error) => {
            throw new Error(`TTS lokal butuh Python 3 (venv gagal: ${e.message}). Pasang Python 3 atau gunakan TTS provider.`);
          });
          if (mk.code !== 0) throw new Error(`TTS lokal butuh Python 3 (venv gagal: ${mk.stderr.slice(0, 200)}). Pasang Python 3 atau gunakan TTS provider.`);
          const pip = await run(python, ['-m', 'pip', 'install', '--quiet', PIPER_TTS_PIN], { timeoutMs: 900_000 });
          if (pip.code !== 0) throw new Error(`pasang piper-tts gagal: ${pip.stderr.slice(0, 300)}`);
          writeFileSync(marker, PIPER_TTS_PIN);
        }
        return python;
      })();
      this.ready.catch(() => { this.ready = null; });
    }
    const python = await this.ready;
    return { cmd: python, args: ['-m', 'piper'] };
  }

  async synthesize(text: string, voiceId: string): Promise<{ data: Buffer; mimeType: string; name: string }> {
    const voice = PIPER_VOICES.find((v) => v.id === voiceId) ?? PIPER_VOICES[0];
    const model = await this.ensureVoice(voice);
    const { cmd, args } = await this.ensureRuntime();
    const out = join(this.root, `tts-${Date.now()}-${Math.floor(Math.random() * 1e6)}.wav`);
    try {
      const res = await run(cmd, [...args, '--model', model, '--output_file', out], { input: text, timeoutMs: 180_000 });
      if (res.code !== 0 || !existsSync(out)) {
        throw new Error(`Piper gagal mensintesis: ${res.stderr.slice(0, 300) || `exit ${res.code}`}`);
      }
      const data = readFileSync(out);
      const dur = wavDurationSeconds(data);
      if (dur <= 0) throw new Error('WAV TTS berdurasi nol');
      return { data, mimeType: 'audio/wav', name: 'suara.wav' };
    } finally {
      rmSync(out, { force: true });
    }
  }
}
