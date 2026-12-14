#!/usr/bin/env node
// AstaMesh Device Agent — menghubungkan perangkat ini ke akun AstaMesh.
//
// Cara kerja (seperti Tailscale): agent menghubung KELUAR ke engine
// lewat WebSocket, jadi tidak perlu port masuk / port forwarding —
// bekerja di belakang NAT/router rumah. Pemilik akun bisa menjalankan
// perintah di perangkat ini dari web/HP selama agent menyala.
//
// Pemakaian:
//   node agent.mjs --engine https://mesh.astastore.id --pair KODE1234
//   node agent.mjs            (jalan sebagai daemon memakai config tersimpan)
//
// Token perangkat disimpan di file config lokal (0600) dan tidak pernah
// dicetak ke log setelah pairing.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { hostname, homedir, platform as osPlatform } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';

const CONFIG_PATH =
  process.env.ASTAMESH_DEVICE_CONFIG ?? join(homedir(), '.astamesh-device.json');
const HEARTBEAT_MS = 20_000;
const OUTPUT_CHUNK = 16 * 1024;

function log(msg) {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--engine') args.engine = argv[++i];
    else if (a === '--pair') args.pair = argv[++i];
    else if (a === '--name') args.name = argv[++i];
    else if (a === '--config') args.config = argv[++i];
    else if (a === '--help' || a === '-h') args.help = true;
  }
  return args;
}

function detectPlatform() {
  const p = osPlatform();
  if (p === 'win32') return 'windows';
  if (p === 'linux') return 'linux';
  if (p === 'darwin') return 'macos';
  if (p === 'android') return 'android';
  return 'other';
}

function loadConfig(path) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function saveConfig(path, cfg) {
  writeFileSync(path, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  try { chmodSync(path, 0o600); } catch { /* Windows: abaikan */ }
}

async function pair(engine, code, name, configPath) {
  const res = await fetch(`${engine.replace(/\/$/, '')}/api/devices/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, name, platform: detectPlatform() }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body.error ?? `Pairing gagal (${res.status}). Periksa kode pairing.`);
  }
  const cfg = {
    engine: engine.replace(/\/$/, ''),
    deviceId: body.device.id,
    deviceName: body.device.name,
    token: body.token,
  };
  saveConfig(configPath, cfg);
  log(`Pairing berhasil: perangkat "${cfg.deviceName}" terhubung ke akun AstaMesh.`);
  return cfg;
}

function shellCommand(command) {
  if (osPlatform() === 'win32') {
    return { file: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/s', '/c', command] };
  }
  return { file: '/bin/sh', args: ['-c', command] };
}

class Agent {
  constructor(cfg) {
    this.cfg = cfg;
    this.ws = null;
    this.running = new Map(); // requestId -> child
    this.backoffMs = 1000;
    this.heartbeatTimer = null;
    this.stopped = false;
  }

  start() {
    this.connect();
  }

  stop() {
    this.stopped = true;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    for (const child of this.running.values()) this.killChild(child);
    this.running.clear();
    try { this.ws?.close(); } catch { /* abaikan */ }
  }

  connect() {
    if (this.stopped) return;
    const base = this.cfg.engine.replace(/^http/, 'ws');
    const url = `${base}/ws/device`;
    log(`Menghubungkan ke ${this.cfg.engine} …`);
    const ws = new WebSocket(url, {
      headers: { authorization: `Bearer ${this.cfg.token}` },
    });
    this.ws = ws;

    ws.on('open', () => {
      this.backoffMs = 1000;
      log('Terhubung. Perangkat ini sekarang bisa di-remote dari akun AstaMesh Anda.');
      this.send({
        type: 'hello',
        name: this.cfg.deviceName,
        platform: detectPlatform(),
        capabilities: ['exec'],
      });
      if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = setInterval(() => this.send({ type: 'heartbeat' }), HEARTBEAT_MS);
    });

    ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(String(data)); } catch { return; }
      if (msg.type === 'exec') this.runExec(msg);
      else if (msg.type === 'cancel') this.cancelExec(msg.requestId);
    });

    ws.on('close', (code) => {
      if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
      if (code === 4003) {
        log('Perangkat dicabut oleh pemilik akun. Agent berhenti. Pairing ulang untuk menghubungkan kembali.');
        this.stopped = true;
        process.exit(0);
      }
      if (this.stopped) return;
      log(`Koneksi terputus (kode ${code}). Mencoba lagi dalam ${Math.round(this.backoffMs / 1000)} detik…`);
      setTimeout(() => this.connect(), this.backoffMs);
      this.backoffMs = Math.min(this.backoffMs * 2, 30_000);
    });

    ws.on('error', (err) => {
      log(`Kesalahan koneksi: ${err.message}`);
      try { ws.close(); } catch { /* abaikan */ }
    });
  }

  send(msg) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  killChild(child) {
    try {
      if (osPlatform() !== 'win32' && child.pid) {
        process.kill(-child.pid, 'SIGTERM');
      } else {
        child.kill('SIGTERM');
      }
    } catch {
      try { child.kill('SIGKILL'); } catch { /* abaikan */ }
    }
  }

  cancelExec(requestId) {
    const child = this.running.get(requestId);
    if (child) {
      this.killChild(child);
      this.running.delete(requestId);
      log(`Perintah ${requestId} dibatalkan.`);
    }
  }

  runExec(msg) {
    const { requestId, command, cwd, timeoutMs } = msg;
    if (typeof requestId !== 'string' || typeof command !== 'string') return;
    log(`Menjalankan perintah: ${command.slice(0, 120)}`);
    const { file, args } = shellCommand(command);
    let child;
    try {
      child = spawn(file, args, {
        cwd: typeof cwd === 'string' && cwd ? cwd : undefined,
        detached: osPlatform() !== 'win32',
        windowsHide: true,
      });
    } catch (err) {
      this.send({ type: 'exec_done', requestId, exitCode: null, error: String(err.message ?? err) });
      return;
    }
    this.running.set(requestId, child);

    const timer = setTimeout(() => {
      this.killChild(child);
    }, typeof timeoutMs === 'number' ? timeoutMs : 120_000);

    const forward = (stream) => (chunk) => {
      const text = chunk.toString('utf8');
      for (let i = 0; i < text.length; i += OUTPUT_CHUNK) {
        this.send({ type: 'exec_output', requestId, stream, data: text.slice(i, i + OUTPUT_CHUNK) });
      }
    };
    child.stdout?.on('data', forward('stdout'));
    child.stderr?.on('data', forward('stderr'));
    child.on('error', (err) => {
      clearTimeout(timer);
      this.running.delete(requestId);
      this.send({ type: 'exec_done', requestId, exitCode: null, error: String(err.message ?? err) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      this.running.delete(requestId);
      this.send({ type: 'exec_done', requestId, exitCode: code });
    });
  }
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    console.log([
      'AstaMesh Device Agent',
      '',
      'Pairing pertama:',
      '  node agent.mjs --engine https://mesh.astastore.id --pair <KODE>',
      '',
      'Jalankan daemon (memakai config tersimpan):',
      '  node agent.mjs',
      '',
      'Opsi: --name <nama perangkat>  --config <path file config>',
    ].join('\n'));
    return;
  }

  const configPath = args.config ?? CONFIG_PATH;
  let cfg = loadConfig(configPath);
  if (args.pair) {
    const engine = args.engine ?? cfg?.engine ?? 'https://mesh.astastore.id';
    cfg = await pair(engine, args.pair, args.name ?? hostname(), configPath);
  }
  if (!cfg?.token) {
    console.error('Belum terhubung. Buat kode pairing di AstaMesh (halaman Perangkat → Hubungkan perangkat), lalu jalankan:');
    console.error('  node agent.mjs --engine https://mesh.astastore.id --pair <KODE>');
    process.exit(1);
  }
  if (args.engine) cfg.engine = args.engine.replace(/\/$/, '');

  const agent = new Agent(cfg);
  const shutdown = () => { agent.stop(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  agent.start();
}

main().catch((err) => {
  console.error(`Gagal: ${err.message ?? err}`);
  process.exit(1);
});
