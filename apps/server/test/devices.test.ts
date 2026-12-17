// Perangkat & Remote: pairing sekali pakai + kedaluwarsa, isolasi
// antar-user, relay exec end-to-end dengan perangkat palsu (WS client),
// persetujuan perintah destruktif, dan pencabutan perangkat.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { buildApp, type BuiltApp } from '../src/app.js';
import { destructiveReason } from '../src/devices.js';

let built: BuiltApp;
let base: string;
let wsBase: string;

interface AuthPayload {
  token?: string;
  user: { id: string; email: string; displayName: string };
  activeWorkspaceId: string;
  agentId: string;
}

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

let ani: AuthPayload;
let budi: AuthPayload;
let deviceId: string;
let deviceToken: string;
let deviceWs: WebSocket;
let execCommands: string[] = [];

function connectDevice(token: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBase}/ws/device?token=${encodeURIComponent(token)}`);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function waitFor<T>(fn: () => T | undefined, timeoutMs = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const v = fn();
      if (v !== undefined) return resolve(v);
      if (Date.now() - started > timeoutMs) return reject(new Error('waitFor timeout'));
      setTimeout(tick, 25);
    };
    tick();
  });
}

async function waitExecStatus(token: string, devId: string, execId: string, status: string): Promise<Record<string, unknown>> {
  const started = Date.now();
  for (;;) {
    const res = await api<{ exec: Record<string, unknown> }>('GET', `/api/devices/${devId}/exec/${execId}`, token);
    if (res.json.exec?.status === status) return res.json.exec;
    if (Date.now() - started > 8000) throw new Error(`exec tidak mencapai status ${status}: ${JSON.stringify(res.json.exec)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

beforeAll(async () => {
  built = (await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass' }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
  wsBase = `ws://127.0.0.1:${addr.port}`;

  const regA = await api<AuthPayload>('POST', '/api/auth/register', undefined, {
    name: 'Ani', email: 'ani-dev@example.com', password: 'rahasia-ani-123',
  });
  expect(regA.status).toBe(201);
  ani = regA.json;
  const regB = await api<AuthPayload>('POST', '/api/auth/register', undefined, {
    name: 'Budi', email: 'budi-dev@example.com', password: 'rahasia-budi-123',
  });
  expect(regB.status).toBe(201);
  budi = regB.json;
});

afterAll(async () => {
  try { (await deviceWs?.close()); } catch { /* abaikan */ }
  await built.close();
});

describe('pairing perangkat', async () => {
  it('kode pairing menghasilkan device + token sekali tampil', async () => {
    const pairing = await api<{ code: string; expiresAt: string }>('POST', '/api/devices/pairing', ani.token, {});
    expect(pairing.status).toBe(200);
    expect(pairing.json.code).toHaveLength(8);

    const paired = await api<{ device: { id: string; name: string }; token: string }>(
      'POST', '/api/devices/pair', undefined,
      { code: pairing.json.code, name: 'PC Ani', platform: 'linux' },
    );
    expect(paired.status).toBe(201);
    expect(paired.json.token.startsWith('amd_')).toBe(true);
    deviceId = paired.json.device.id;
    deviceToken = paired.json.token;

    // Daftar perangkat tidak pernah memuat token.
    const list = await api<{ devices: Record<string, unknown>[] }>('GET', '/api/devices', ani.token);
    expect(list.json.devices).toHaveLength(1);
    expect(JSON.stringify(list.json)).not.toContain(deviceToken);
    expect(list.json.devices[0].online).toBe(false);
  });

  it('kode pairing sekali pakai: klaim kedua ditolak', async () => {
    const pairing = await api<{ code: string }>('POST', '/api/devices/pairing', ani.token, {});
    const first = await api('POST', '/api/devices/pair', undefined, { code: pairing.json.code, name: 'HP Ani', platform: 'android' });
    expect(first.status).toBe(201);
    const second = await api('POST', '/api/devices/pair', undefined, { code: pairing.json.code, name: 'HP Lain', platform: 'android' });
    expect(second.status).toBe(400);
  });

  it('kode kedaluwarsa ditolak', async () => {
    const pairing = await api<{ code: string }>('POST', '/api/devices/pairing', ani.token, {});
    (await built.db.run("UPDATE device_pairings SET expires_at = '2000-01-01T00:00:00.000Z' WHERE used_at IS NULL"));
    const res = await api('POST', '/api/devices/pair', undefined, { code: pairing.json.code, name: 'Telat', platform: 'other' });
    expect(res.status).toBe(400);
  });

  it('token perangkat salah ditolak di WS', async () => {
    await expect(connectDevice('amd_token-salah')).rejects.toThrow();
  });
});

describe('relay exec', async () => {
  beforeAll(async () => {
    deviceWs = await connectDevice(deviceToken);
    (await deviceWs.send(JSON.stringify({ type: 'hello', platform: 'linux', capabilities: ['exec'] })));
    deviceWs.on('message', async (data) => {
      const msg = JSON.parse(String(data)) as Record<string, unknown>;
      if (msg.type === 'exec') {
        execCommands.push(String(msg.command));
        const requestId = String(msg.requestId);
        (await deviceWs.send(JSON.stringify({ type: 'exec_output', requestId, stream: 'stdout', data: 'halo dari perangkat\n' })));
        (await deviceWs.send(JSON.stringify({ type: 'exec_output', requestId, stream: 'stderr', data: 'peringatan kecil\n' })));
        (await deviceWs.send(JSON.stringify({ type: 'exec_done', requestId, exitCode: 0 })));
      }
    });
    await waitFor(async () => ((await built.devices.isOnline(deviceId)) ? true : undefined));
  });

  it('perangkat tampil online setelah hello', async () => {
    // Hello diproses async: tunggu sampai capabilities tercatat.
    await expect
      .poll(
        async () => {
          const list = await api<{ devices: { id: string; online: boolean; capabilities: string[] }[] }>('GET', '/api/devices', ani.token);
          const dev = list.json.devices.find((d) => d.id === deviceId);
          return dev?.online === true && dev.capabilities.includes('exec');
        },
        { timeout: 10000 },
      )
      .toBe(true);
  });

  it('exec biasa mengalir end-to-end dan tercatat di audit', async () => {
    const created = await api<{ exec: { id: string; status: string } }>(
      'POST', `/api/devices/${deviceId}/exec`, ani.token, { command: 'echo halo' },
    );
    expect(created.status).toBe(201);
    expect(created.json.exec.status).toBe('running');
    const done = await waitExecStatus(ani.token, deviceId, created.json.exec.id, 'done');
    expect(done.exitCode).toBe(0);
    expect(String(done.output)).toContain('halo dari perangkat');
    expect(String(done.output)).toContain('peringatan kecil');
    expect(Number(done.outputBytes)).toBeGreaterThan(0);

    const history = await api<{ execs: { id: string; command: string }[] }>('GET', `/api/devices/${deviceId}/exec`, ani.token);
    expect(history.json.execs.some((e) => e.id === created.json.exec.id)).toBe(true);
  });

  it('user lain tidak bisa exec, melihat, atau mencabut perangkat Ani', async () => {
    const exec = await api('POST', `/api/devices/${deviceId}/exec`, budi.token, { command: 'echo jahat' });
    expect(exec.status).toBe(404);
    const list = await api<{ devices: unknown[] }>('GET', '/api/devices', budi.token);
    expect(list.json.devices).toHaveLength(0);
    const revoke = await api('DELETE', `/api/devices/${deviceId}`, budi.token);
    expect(revoke.status).toBe(404);
    const history = await api('GET', `/api/devices/${deviceId}/exec`, budi.token);
    expect(history.status).toBe(404);
  });

  it('perintah destruktif menunggu persetujuan dan tidak jalan sebelum approve', async () => {
    const before = execCommands.length;
    const created = await api<{ exec: { id: string; status: string; approvalReason: string } }>(
      'POST', `/api/devices/${deviceId}/exec`, ani.token, { command: 'rm -rf /' },
    );
    expect(created.status).toBe(201);
    expect(created.json.exec.status).toBe('pending_approval');
    expect(created.json.exec.approvalReason).toContain('destruktif');
    await new Promise((r) => setTimeout(r, 200));
    expect(execCommands.length).toBe(before); // belum dikirim ke perangkat

    const rejected = await api<{ exec: { status: string } }>(
      'POST', `/api/devices/${deviceId}/exec/${created.json.exec.id}/reject`, ani.token, {},
    );
    expect(rejected.json.exec.status).toBe('rejected');
    expect(execCommands.length).toBe(before);
  });

  it('approve menjalankan perintah destruktif yang menunggu', async () => {
    const created = await api<{ exec: { id: string } }>(
      'POST', `/api/devices/${deviceId}/exec`, ani.token, { command: 'shutdown -h now' },
    );
    const approved = await api<{ exec: { status: string } }>(
      'POST', `/api/devices/${deviceId}/exec/${created.json.exec.id}/approve`, ani.token, {},
    );
    expect(approved.json.exec.status).toBe('running');
    const done = await waitExecStatus(ani.token, deviceId, created.json.exec.id, 'done');
    expect(done.exitCode).toBe(0);
    expect(execCommands).toContain('shutdown -h now');
  });

  it('autoApprove mati: perintah biasa pun menunggu persetujuan', async () => {
    const patched = await api('PATCH', `/api/devices/${deviceId}`, ani.token, { autoApprove: false });
    expect(patched.status).toBe(200);
    const created = await api<{ exec: { id: string; status: string } }>(
      'POST', `/api/devices/${deviceId}/exec`, ani.token, { command: 'echo biasa' },
    );
    expect(created.json.exec.status).toBe('pending_approval');
    await api('POST', `/api/devices/${deviceId}/exec/${created.json.exec.id}/reject`, ani.token, {});
    await api('PATCH', `/api/devices/${deviceId}`, ani.token, { autoApprove: true });
  });

  it('cabut perangkat memutus WS dan akses exec', async () => {
    const closed = new Promise<void>((resolve) => deviceWs.once('close', () => resolve()));
    const revoked = await api('DELETE', `/api/devices/${deviceId}`, ani.token);
    expect(revoked.status).toBe(200);
    await closed;
    expect((await built.devices.isOnline(deviceId))).toBe(false);
    const exec = await api('POST', `/api/devices/${deviceId}/exec`, ani.token, { command: 'echo x' });
    expect(exec.status).toBe(404);
    await expect(connectDevice(deviceToken)).rejects.toThrow();
  });
});

describe('deteksi destruktif', async () => {
  it('mengenali pola berbahaya dan membiarkan perintah biasa', async () => {
    expect((await destructiveReason('rm -rf /'))).toBeTruthy();
    expect((await destructiveReason('sudo rm -rf /home'))).toBeTruthy();
    expect((await destructiveReason('format C:'))).toBeTruthy();
    expect((await destructiveReason('mkfs.ext4 /dev/sda1'))).toBeTruthy();
    expect((await destructiveReason('dd if=/dev/zero of=/dev/sda'))).toBeTruthy();
    expect((await destructiveReason('del /s /q C:\\data'))).toBeTruthy();
    expect((await destructiveReason('Remove-Item C:\\ -Recurse -Force'))).toBeTruthy();
    expect((await destructiveReason('echo halo'))).toBeNull();
    expect((await destructiveReason('ls -la'))).toBeNull();
    expect((await destructiveReason('rm file.txt'))).toBeNull();
    expect((await destructiveReason('git status'))).toBeNull();
  });
});
