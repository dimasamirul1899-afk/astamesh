// Perangkat & Remote: registri perangkat + relay perintah lewat WS.
//
// Model keamanan:
// - Perangkat milik satu user. Device agent menghubung KELUAR ke engine
//   (WS /ws/device) dengan device token (hash-only di DB, plaintext
//   ditampilkan sekali saat pairing) — tanpa port masuk di perangkat,
//   bekerja di belakang NAT seperti Tailscale.
// - Hanya sesi user pemilik yang bisa melihat/memerintah/mencabut
//   perangkatnya; token agent API tidak bisa mengelola perangkat.
// - Perintah destruktif selalu menunggu persetujuan pemilik; perangkat
//   dengan autoApprove=false meminta persetujuan untuk semua perintah.
// - Setiap eksekusi tercatat di device_exec_log (audit).
import { randomBytes } from 'node:crypto';
import { WebSocket } from 'ws';
import {
  nowIso,
  uuidv7,
  type ClientEvent,
  type DeviceExecInfo,
  type DeviceExecStatus,
  type DeviceInfo,
  type DevicePlatform,
} from '@astamesh/core';
import { hashToken } from './auth.js';
import type { Db } from './db.js';

export const PAIRING_TTL_MS = 10 * 60 * 1000;
export const EXEC_OUTPUT_CAP_BYTES = 200 * 1024;
export const EXEC_DEFAULT_TIMEOUT_MS = 120_000;
export const EXEC_MAX_TIMEOUT_MS = 600_000;

// Huruf/angka tanpa karakter ambigu (0/O, 1/I/L) agar mudah diketik.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function randomPairingCode(): string {
  const bytes = randomBytes(8);
  let code = '';
  for (const b of bytes) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return code;
}

/** Normalisasi kode pairing dari input manusia (spasi/strip diabaikan). */
export function normalizePairingCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

interface DeviceRow {
  id: string;
  user_id: string;
  name: string;
  platform: string;
  token_hash: string;
  capabilities_json: string;
  auto_approve: number;
  last_seen_at: string | null;
  created_at: string;
  revoked_at: string | null;
}

interface ExecRow {
  id: string;
  device_id: string;
  user_id: string;
  command: string;
  cwd: string | null;
  status: string;
  approval_reason: string | null;
  exit_code: number | null;
  error: string | null;
  output_text: string;
  output_bytes: number;
  truncated: number;
  started_at: string;
  finished_at: string | null;
}

function parseCapabilities(json: string): string[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function rowToDevice(row: DeviceRow, online: boolean): DeviceInfo {
  return {
    id: row.id,
    name: row.name,
    platform: row.platform as DevicePlatform,
    capabilities: parseCapabilities(row.capabilities_json),
    autoApprove: Number(row.auto_approve) !== 0,
    online,
    lastSeenAt: row.last_seen_at,
    createdAt: row.created_at,
  };
}

export function rowToExec(row: ExecRow): DeviceExecInfo {
  return {
    id: row.id,
    deviceId: row.device_id,
    command: row.command,
    cwd: row.cwd,
    status: row.status as DeviceExecStatus,
    approvalReason: row.approval_reason,
    exitCode: row.exit_code === null ? null : Number(row.exit_code),
    error: row.error,
    output: row.output_text,
    outputBytes: Number(row.output_bytes),
    truncated: Number(row.truncated) !== 0,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

// ---------- deteksi perintah destruktif ----------

interface DestructiveRule {
  pattern: RegExp;
  reason: string;
}

const DESTRUCTIVE_RULES: DestructiveRule[] = [
  { pattern: /\brm\s+(?:-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|--recursive\s+--force|--force\s+--recursive)\b[^;&|]*\s(?:\/|~|\$HOME|\*|\.\s*$)/i, reason: 'menghapus rekursif dari root/home' },
  { pattern: /\brm\s+-[a-z]*r[a-z]*\b[^;&|]*\s\/(?:\s|$)/i, reason: 'menghapus rekursif dari root' },
  { pattern: /\bformat(?:\.com)?\s+[a-z]:/i, reason: 'memformat drive' },
  { pattern: /\bmkfs(?:\.[a-z0-9]+)?\b/i, reason: 'membuat filesystem (mkfs)' },
  { pattern: /\bdd\b[^;&|]*\bof=\/dev\//i, reason: 'menulis langsung ke device (dd)' },
  { pattern: /\b(?:shutdown|poweroff|halt)\b/i, reason: 'mematikan perangkat' },
  { pattern: /\breboot\b/i, reason: 'me-restart perangkat' },
  { pattern: /\bdel\s+\/[sq]/i, reason: 'menghapus rekursif (del /s)' },
  { pattern: /\b(?:rd|rmdir)\s+\/s/i, reason: 'menghapus rekursif (rmdir /s)' },
  { pattern: /Remove-Item\b(?=[^;&|]*-Recurse\b)(?=[^;&|]*(?:[a-z]:\\|\$env:(?:SystemDrive|USERPROFILE)|~))/i, reason: 'menghapus rekursif dari root/home (PowerShell)' },
  { pattern: /\b(?:diskpart|Clear-Disk|Initialize-Disk)\b/i, reason: 'mengubah partisi disk' },
  { pattern: />\s*\/dev\/(?:sd[a-z]|nvme|hd[a-z])/i, reason: 'menulis langsung ke disk' },
];

/** Alasan persetujuan wajib, atau null bila perintah biasa. */
export function destructiveReason(command: string): string | null {
  for (const rule of DESTRUCTIVE_RULES) {
    if (rule.pattern.test(command)) return `Perintah destruktif: ${rule.reason}`;
  }
  return null;
}

// ---------- store ----------

export class DeviceStore {
  constructor(private db: Db) {}

  createPairing(userId: string): { code: string; expiresAt: string } {
    const code = randomPairingCode();
    const expiresAt = new Date(Date.now() + PAIRING_TTL_MS).toISOString();
    this.db
      .prepare('INSERT INTO device_pairings (id, user_id, code_hash, expires_at, used_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)')
      .run(uuidv7(), userId, hashToken(code), expiresAt, nowIso());
    return { code, expiresAt };
  }

  /**
   * Klaim kode pairing: sekali pakai, kedaluwarsa 10 menit. Mengembalikan
   * device + token plaintext (sekali tampil) atau null bila kode tidak sah.
   */
  claimPairing(code: string, name: string, platform: DevicePlatform): { device: DeviceInfo; token: string } | null {
    const normalized = normalizePairingCode(code);
    if (!normalized) return null;
    const row = this.db
      .prepare('SELECT id, user_id, expires_at, used_at FROM device_pairings WHERE code_hash = ?')
      .get(hashToken(normalized)) as { id: string; user_id: string; expires_at: string; used_at: string | null } | undefined;
    if (!row || row.used_at) return null;
    if (Date.parse(row.expires_at) < Date.now()) return null;
    const used = this.db
      .prepare('UPDATE device_pairings SET used_at = ? WHERE id = ? AND used_at IS NULL')
      .run(nowIso(), row.id);
    if (Number(used.changes) === 0) return null;

    const token = `amd_${randomBytes(32).toString('base64url')}`;
    const id = uuidv7();
    this.db
      .prepare(
        `INSERT INTO devices (id, user_id, name, platform, token_hash, capabilities_json, auto_approve, last_seen_at, created_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, '[]', 1, NULL, ?, NULL)`,
      )
      .run(id, row.user_id, name, platform, hashToken(token), nowIso());
    const deviceRow = this.getOwnedDevice(row.user_id, id)!;
    return { device: rowToDevice(deviceRow, false), token };
  }

  authenticateDevice(token: string | undefined): DeviceRow | null {
    if (!token) return null;
    const row = this.db
      .prepare('SELECT * FROM devices WHERE token_hash = ? AND revoked_at IS NULL')
      .get(hashToken(token)) as DeviceRow | undefined;
    return row ?? null;
  }

  getOwnedDevice(userId: string, id: string): DeviceRow | null {
    const row = this.db
      .prepare('SELECT * FROM devices WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
      .get(id, userId) as DeviceRow | undefined;
    return row ?? null;
  }

  listDevices(userId: string): DeviceRow[] {
    return this.db
      .prepare('SELECT * FROM devices WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at')
      .all(userId) as unknown as DeviceRow[];
  }

  updateDevice(userId: string, id: string, patch: { name?: string; autoApprove?: boolean }): DeviceRow | null {
    const device = this.getOwnedDevice(userId, id);
    if (!device) return null;
    if (patch.name !== undefined) {
      this.db.prepare('UPDATE devices SET name = ? WHERE id = ?').run(patch.name, id);
    }
    if (patch.autoApprove !== undefined) {
      this.db.prepare('UPDATE devices SET auto_approve = ? WHERE id = ?').run(patch.autoApprove ? 1 : 0, id);
    }
    return this.getOwnedDevice(userId, id);
  }

  revokeDevice(userId: string, id: string): boolean {
    const res = this.db
      .prepare('UPDATE devices SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
      .run(nowIso(), id, userId);
    return Number(res.changes) > 0;
  }

  touchDevice(id: string, hello?: { name?: string; platform?: string; capabilities?: string[] }): void {
    this.db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(nowIso(), id);
    if (hello?.capabilities) {
      this.db
        .prepare('UPDATE devices SET capabilities_json = ? WHERE id = ?')
        .run(JSON.stringify(hello.capabilities.slice(0, 20)), id);
    }
    if (hello?.platform) {
      this.db.prepare('UPDATE devices SET platform = ? WHERE id = ?').run(hello.platform, id);
    }
  }

  createExec(input: {
    deviceId: string;
    userId: string;
    command: string;
    cwd?: string | null;
    status: DeviceExecStatus;
    approvalReason?: string | null;
  }): DeviceExecInfo {
    const id = uuidv7();
    this.db
      .prepare(
        `INSERT INTO device_exec_log (id, device_id, user_id, command, cwd, status, approval_reason, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.deviceId, input.userId, input.command, input.cwd ?? null, input.status, input.approvalReason ?? null, nowIso());
    return this.getExec(input.userId, input.deviceId, id)!;
  }

  getExec(userId: string, deviceId: string, id: string): DeviceExecInfo | null {
    const row = this.db
      .prepare('SELECT * FROM device_exec_log WHERE id = ? AND device_id = ? AND user_id = ?')
      .get(id, deviceId, userId) as ExecRow | undefined;
    return row ? rowToExec(row) : null;
  }

  listExecs(userId: string, deviceId: string, limit = 20): DeviceExecInfo[] {
    const rows = this.db
      .prepare('SELECT * FROM device_exec_log WHERE device_id = ? AND user_id = ? ORDER BY started_at DESC LIMIT ?')
      .all(deviceId, userId, limit) as unknown as ExecRow[];
    return rows.map(rowToExec);
  }

  updateExec(id: string, patch: Partial<{
    status: DeviceExecStatus;
    exitCode: number | null;
    error: string | null;
    output: string;
    outputBytes: number;
    truncated: boolean;
    finishedAt: string | null;
  }>): void {
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (patch.status !== undefined) { sets.push('status = ?'); vals.push(patch.status); }
    if (patch.exitCode !== undefined) { sets.push('exit_code = ?'); vals.push(patch.exitCode); }
    if (patch.error !== undefined) { sets.push('error = ?'); vals.push(patch.error); }
    if (patch.output !== undefined) { sets.push('output_text = ?'); vals.push(patch.output); }
    if (patch.outputBytes !== undefined) { sets.push('output_bytes = ?'); vals.push(patch.outputBytes); }
    if (patch.truncated !== undefined) { sets.push('truncated = ?'); vals.push(patch.truncated ? 1 : 0); }
    if (patch.finishedAt !== undefined) { sets.push('finished_at = ?'); vals.push(patch.finishedAt); }
    if (sets.length === 0) return;
    this.db.prepare(`UPDATE device_exec_log SET ${sets.join(', ')} WHERE id = ?`).run(...(vals as never[]), id);
  }
}

// ---------- hub relay ----------

interface DeviceConn {
  ws: WebSocket;
  device: DeviceRow;
  lastHeartbeatAt: number;
}

interface RunningExec {
  execId: string;
  deviceId: string;
  userId: string;
  output: string;
  outputBytes: number;
  truncated: boolean;
  timer: ReturnType<typeof setTimeout>;
}

export type DeviceEventSink = (userId: string, ev: ClientEvent) => void;

/**
 * Relay exec engine ↔ perangkat. Engine tidak pernah membuka koneksi ke
 * perangkat; perangkat yang menghubung keluar dan menerima perintah.
 */
export class DeviceHub {
  readonly store: DeviceStore;
  private conns = new Map<string, DeviceConn>();
  private running = new Map<string, RunningExec>();

  constructor(
    private db: Db,
    private sink: DeviceEventSink,
  ) {
    this.store = new DeviceStore(db);
  }

  isOnline(deviceId: string): boolean {
    const conn = this.conns.get(deviceId);
    return !!conn && conn.ws.readyState === WebSocket.OPEN;
  }

  private emitPresence(device: DeviceRow): void {
    const fresh = this.store.getOwnedDevice(device.user_id, device.id);
    this.sink(device.user_id, {
      type: 'device.presence',
      deviceId: device.id,
      online: this.isOnline(device.id),
      lastSeenAt: fresh?.last_seen_at ?? device.last_seen_at,
    });
  }

  private emitExec(exec: DeviceExecInfo): void {
    this.sink(execUserId(this.db, exec.id), { type: 'device.exec.updated', exec });
  }

  /** Dipanggil WsHub setelah upgrade /ws/device berhasil diautentikasi. */
  onDeviceConnect(ws: WebSocket, device: DeviceRow): void {
    const previous = this.conns.get(device.id);
    if (previous && previous.ws !== ws) {
      try { previous.ws.close(4001, 'digantikan koneksi baru'); } catch { /* abaikan */ }
    }
    const conn: DeviceConn = { ws, device, lastHeartbeatAt: Date.now() };
    this.conns.set(device.id, conn);
    this.store.touchDevice(device.id);
    this.send(ws, { type: 'welcome', deviceId: device.id, heartbeatMs: 20_000 });
    this.emitPresence(device);

    ws.on('message', (data) => this.onDeviceMessage(conn, String(data)));
    const drop = () => {
      if (this.conns.get(device.id) !== conn) return;
      this.conns.delete(device.id);
      this.failRunningForDevice(device.id, 'Perangkat terputus saat perintah berjalan.');
      this.emitPresence(device);
    };
    ws.on('close', drop);
    ws.on('error', drop);
  }

  disconnectDevice(deviceId: string): void {
    const conn = this.conns.get(deviceId);
    if (!conn) return;
    this.conns.delete(deviceId);
    try { conn.ws.close(4003, 'perangkat dicabut'); } catch { /* abaikan */ }
    this.failRunningForDevice(deviceId, 'Perangkat dicabut.');
    this.emitPresence(conn.device);
  }

  private send(ws: WebSocket, msg: Record<string, unknown>): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  private onDeviceMessage(conn: DeviceConn, raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = String(msg.type ?? '');
    if (type === 'hello') {
      conn.lastHeartbeatAt = Date.now();
      this.store.touchDevice(conn.device.id, {
        platform: typeof msg.platform === 'string' ? msg.platform : undefined,
        capabilities: Array.isArray(msg.capabilities)
          ? msg.capabilities.filter((c): c is string => typeof c === 'string')
          : undefined,
      });
      this.emitPresence(conn.device);
      return;
    }
    if (type === 'heartbeat') {
      conn.lastHeartbeatAt = Date.now();
      this.store.touchDevice(conn.device.id);
      return;
    }
    if (type === 'exec_output' && typeof msg.requestId === 'string') {
      const run = this.running.get(msg.requestId);
      if (!run || run.deviceId !== conn.device.id) return;
      const data = typeof msg.data === 'string' ? msg.data : '';
      const stream = msg.stream === 'stderr' ? 'stderr' : 'stdout';
      const bytes = Buffer.byteLength(data, 'utf8');
      if (run.outputBytes + bytes <= EXEC_OUTPUT_CAP_BYTES) {
        run.output += data;
        run.outputBytes += bytes;
        this.sink(run.userId, {
          type: 'device.exec.output',
          deviceId: run.deviceId,
          requestId: run.execId,
          stream,
          data,
        });
      } else if (!run.truncated) {
        const room = EXEC_OUTPUT_CAP_BYTES - run.outputBytes;
        if (room > 0) {
          const slice = Buffer.from(data, 'utf8').subarray(0, room).toString('utf8');
          run.output += slice;
          run.outputBytes += Buffer.byteLength(slice, 'utf8');
          this.sink(run.userId, {
            type: 'device.exec.output',
            deviceId: run.deviceId,
            requestId: run.execId,
            stream,
            data: slice,
          });
        }
        run.truncated = true;
      }
      return;
    }
    if (type === 'exec_done' && typeof msg.requestId === 'string') {
      const run = this.running.get(msg.requestId);
      if (!run || run.deviceId !== conn.device.id) return;
      const exitCode = typeof msg.exitCode === 'number' ? msg.exitCode : null;
      const error = typeof msg.error === 'string' && msg.error ? msg.error.slice(0, 500) : null;
      this.finishExec(run, error ? 'error' : 'done', exitCode, error);
    }
  }

  private finishExec(run: RunningExec, status: DeviceExecStatus, exitCode: number | null, error: string | null): void {
    clearTimeout(run.timer);
    this.running.delete(run.execId);
    this.store.updateExec(run.execId, {
      status,
      exitCode,
      error,
      output: run.output,
      outputBytes: run.outputBytes,
      truncated: run.truncated,
      finishedAt: nowIso(),
    });
    const exec = this.store.getExec(run.userId, run.deviceId, run.execId);
    if (exec) this.emitExec(exec);
  }

  private failRunningForDevice(deviceId: string, message: string): void {
    for (const run of [...this.running.values()]) {
      if (run.deviceId === deviceId) this.finishExec(run, 'error', null, message);
    }
  }

  /**
   * Buat permintaan exec. Perintah destruktif (atau autoApprove mati)
   * berhenti di pending_approval; selain itu langsung dikirim ke
   * perangkat. Mengembalikan exec, atau { error } bila perangkat offline.
   */
  requestExec(input: {
    userId: string;
    device: DeviceRow;
    command: string;
    cwd?: string;
    timeoutMs?: number;
  }): { exec: DeviceExecInfo } | { error: string } {
    const destructive = destructiveReason(input.command);
    const needsApproval = destructive !== null || Number(input.device.auto_approve) === 0;
    if (!needsApproval && !this.isOnline(input.device.id)) {
      return { error: 'perangkat offline' };
    }
    const exec = this.store.createExec({
      deviceId: input.device.id,
      userId: input.userId,
      command: input.command,
      cwd: input.cwd ?? null,
      status: needsApproval ? 'pending_approval' : 'running',
      approvalReason: needsApproval
        ? (destructive ?? 'Persetujuan manual aktif untuk perangkat ini (autoApprove mati).')
        : null,
    });
    if (needsApproval) {
      this.emitExec(exec);
      return { exec };
    }
    const dispatched = this.dispatch(exec, input.timeoutMs);
    return dispatched ? { exec } : { error: 'perangkat offline' };
  }

  approveExec(userId: string, deviceId: string, execId: string, timeoutMs?: number): { exec: DeviceExecInfo } | { error: string } {
    const exec = this.store.getExec(userId, deviceId, execId);
    if (!exec) return { error: 'exec tidak ditemukan' };
    if (exec.status !== 'pending_approval') return { error: 'exec tidak menunggu persetujuan' };
    if (!this.isOnline(deviceId)) return { error: 'perangkat offline' };
    this.store.updateExec(execId, { status: 'running' });
    const running = this.store.getExec(userId, deviceId, execId)!;
    const dispatched = this.dispatch(running, timeoutMs);
    if (!dispatched) return { error: 'perangkat offline' };
    const after = this.store.getExec(userId, deviceId, execId)!;
    this.emitExec(after);
    return { exec: after };
  }

  rejectExec(userId: string, deviceId: string, execId: string): DeviceExecInfo | null {
    const exec = this.store.getExec(userId, deviceId, execId);
    if (!exec || exec.status !== 'pending_approval') return null;
    this.store.updateExec(execId, { status: 'rejected', finishedAt: nowIso() });
    const after = this.store.getExec(userId, deviceId, execId)!;
    this.emitExec(after);
    return after;
  }

  cancelExec(userId: string, deviceId: string, execId: string): DeviceExecInfo | null {
    const exec = this.store.getExec(userId, deviceId, execId);
    if (!exec) return null;
    if (exec.status === 'pending_approval') {
      return this.rejectExec(userId, deviceId, execId);
    }
    const run = this.running.get(execId);
    if (!run) return null;
    const conn = this.conns.get(deviceId);
    if (conn) this.send(conn.ws, { type: 'cancel', requestId: execId });
    this.finishExec(run, 'cancelled', null, null);
    return this.store.getExec(userId, deviceId, execId);
  }

  private dispatch(exec: DeviceExecInfo, timeoutMs?: number): boolean {
    const conn = this.conns.get(exec.deviceId);
    if (!conn || conn.ws.readyState !== WebSocket.OPEN) return false;
    const timeout = Math.min(Math.max(timeoutMs ?? EXEC_DEFAULT_TIMEOUT_MS, 1000), EXEC_MAX_TIMEOUT_MS);
    const userId = execUserId(this.db, exec.id);
    const run: RunningExec = {
      execId: exec.id,
      deviceId: exec.deviceId,
      userId,
      output: '',
      outputBytes: 0,
      truncated: false,
      timer: setTimeout(() => {
        const c = this.conns.get(exec.deviceId);
        if (c) this.send(c.ws, { type: 'cancel', requestId: exec.id });
        this.finishExec(run, 'timeout', null, `Perintah melewati batas waktu ${Math.round(timeout / 1000)} detik.`);
      }, timeout),
    };
    this.running.set(exec.id, run);
    this.send(conn.ws, {
      type: 'exec',
      requestId: exec.id,
      command: exec.command,
      cwd: exec.cwd ?? undefined,
      timeoutMs: timeout,
    });
    return true;
  }

  close(): void {
    for (const run of this.running.values()) clearTimeout(run.timer);
    this.running.clear();
    for (const conn of this.conns.values()) {
      try { conn.ws.close(); } catch { /* abaikan */ }
    }
    this.conns.clear();
  }
}

function execUserId(db: Db, execId: string): string {
  const row = db.prepare('SELECT user_id FROM device_exec_log WHERE id = ?').get(execId) as
    | { user_id: string }
    | undefined;
  return row?.user_id ?? '';
}
