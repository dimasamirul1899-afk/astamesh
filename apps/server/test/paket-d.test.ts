import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { buildApp, type BuiltApp } from '../src/app.js';
import { createSession, createUser, createWorkspace } from '../src/users.js';
import { authenticate } from '../src/auth.js';
import { addMember, createAgent, createRoom } from '../src/store.js';
import { getTask, listVerifications } from '../src/tasks.js';

let built: BuiltApp;
let base: string;
let token: string;
let userId: string;
let workspaceId: string;
let ownerAgentId: string;
let roomId: string;
const sockets: WebSocket[] = [];

beforeEach(async () => {
  built = (await buildApp({ dbPath: ':memory:', passphrase: 'paket-d-test' }));
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  const user = (await createUser(built.db, { email: 'd@example.com', password: 'test-password', displayName: 'D' }));
  userId = user.id;
  workspaceId = (await createWorkspace(built.db, { name: 'D', ownerUserId: userId })).id;
  token = (await createSession(built.db, userId, workspaceId)).token;
  ownerAgentId = (await authenticate(built.db, token))!.agentId;
  roomId = (await createRoom(built.db, { workspaceId, name: 'Room', createdBy: ownerAgentId })).id;
  (await addMember(built.db, roomId, ownerAgentId, 'lead', false));
});

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  await built.hub.whenIdle();
  await built.close();
});

async function mkAgent(handle: string, brainConfig: Record<string, unknown> = {}): Promise<string> {
  const id = (await createAgent(built.db, {
      workspaceId, userId, handle, displayName: handle, kind: 'api', brainType: 'mock', brainConfig, permissionLevel: 4,
    })).id;
  (await addMember(built.db, roomId, id, 'member', true));
  return id;
}

function api(method: string, url: string, payload?: unknown) {
  return built.app.inject({ method: method as 'GET' | 'POST', url, headers: { authorization: `Bearer ${token}` }, payload: payload as never });
}

async function connectWs() {
  const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws?token=' + token);
  sockets.push(ws);
  const events: Record<string, unknown>[] = [];
  ws.on('message', (raw) => events.push(JSON.parse(String(raw))));
  await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  (await ws.send(JSON.stringify({ type: 'room.subscribe', roomId })));
  await (await expect.poll(() => events.some((e) => e.type === 'presence'))).toBe(true);
  await new Promise((r) => setTimeout(r, 120));
  events.length = 0;
  return events;
}

describe('B09 — transisi tugas atomik dan setara REST/tool', async () => {
  it('start yang gagal tidak mengubah owner', async () => {
    const worker = (await mkAgent('pekerja'));
    const created = await api('POST', '/api/tasks', { roomId, title: 'Tugas batal', ownerAgent: null, verifierAgent: null });
    const taskId = (created.json() as { task: { id: string } }).task.id;
    await api('POST', `/api/tasks/${taskId}/cancel`, {});
    const res = await api('POST', `/api/tasks/${taskId}/start`, {});
    expect(res.statusCode).toBe(409);
    expect((await getTask(built.db, taskId))!.ownerAgent).toBeNull();
    void worker;
  });

  it('transisi REST mengirim task.updated dan pesan task_update', async () => {
    const events = await connectWs();
    const created = await api('POST', '/api/tasks', { roomId, title: 'Tugas event', ownerAgent: ownerAgentId, verifierAgent: null });
    const taskId = (created.json() as { task: { id: string } }).task.id;
    await (await expect.poll(() => events.some((e) => e.type === 'task.updated'))).toBe(true);
    await api('POST', `/api/tasks/${taskId}/start`, {});
    await (await expect
          .poll(() => events.filter((e) => e.type === 'task.updated').length >= 2))
      .toBe(true);
    // announceTask mengirim task.updated sebelum pesan task_update
    // tersimpan; tunggu pesan kedua tiba (latensi PG membuat balapan ini nyata).
    const taskUpdates = () => events.filter(
      (e) => e.type === 'message.created' && (e.message as { kind?: string }).kind === 'task_update',
    );
    await (await expect.poll(() => taskUpdates().length >= 2)).toBe(true);
    expect(taskUpdates().length).toBeGreaterThanOrEqual(2);
  });
});

describe('F01 — alur verifikasi independen', async () => {
  it('submit meminta verifier agen; tool task.verify menyetujui; catatan tersimpan', async () => {
    const worker = (await mkAgent('owner1'));
    const verifier = (await mkAgent('verifier1', {
          script: [{ match: 'Permintaan verifikasi', reply: 'Bukti cukup.', toolCalls: [] }],
          defaultReply: 'Siap.',
        }));
    // Verifier memakai tool lewat skrip mock: ganti skrip agar memanggil task.verify.
    const events = await connectWs();
    const created = await api('POST', '/api/tasks', {
      roomId,
      title: 'Periksa laporan',
      ownerAgent: worker,
      verifierAgent: verifier,
      contract: { acceptanceCriteria: ['Angka cocok'], expectedOutputs: ['Laporan'] },
    });
    const taskId = (created.json() as { task: { id: string } }).task.id;
    (await built.db.run('UPDATE agents SET brain_config = ? WHERE id = ?', [JSON.stringify({
              script: [
                {
                  match: 'Permintaan verifikasi',
                  reply: 'Saya verifikasi.',
                  toolCalls: [{ name: 'task.verify', args: { taskId, decision: 'approve', note: 'Angka cocok dengan bukti' } }],
                },
              ],
              defaultReply: 'Siap.',
            }), verifier]));

    // Owner (agen) mulai + bukti + submit lewat tool agen.
    const agentRow = async (id: string) => (await built.db.get('SELECT * FROM agents WHERE id = ?', [id]));
    void agentRow;
    const tools = built.hub.tools;
    const room = (await (await import('../src/store.js')).getRoom(built.db, roomId))!;
    const { getAgent } = await import('../src/store.js');
    const workerAgent = (await getAgent(built.db, worker))!;
    expect((await tools.execute(workerAgent, room, 'task.start', { taskId })).ok).toBe(true);
    expect((await tools.execute(workerAgent, room, 'task.evidence', { taskId, kind: 'checks', payload: '42 passed' })).ok).toBe(true);
    expect((await tools.execute(workerAgent, room, 'task.submit', { taskId })).ok).toBe(true);

    // Permintaan verifikasi terkirim ke verifier dan ia memutuskan via tool.
    await (await expect.poll(async () => (await getTask(built.db, taskId))!.status === 'completed', { timeout: 20000 })).toBe(true);
    const verifications = (await listVerifications(built.db, taskId));
    expect(verifications).toHaveLength(1);
    expect(verifications[0].agentId).toBe(verifier);
    expect(verifications[0].decision).toBe('approve');
    expect(verifications[0].note).toContain('Angka cocok');
    await expect.poll(() => events.some((e) => e.type === 'task.updated' && (e.task as { status?: string }).status === 'completed'), { timeout: 10000 }).toBe(true);
  });

  it('owner tidak bisa memverifikasi sendiri; reject mengembalikan ke working', async () => {
    const worker = (await mkAgent('owner2'));
    const created = await api('POST', '/api/tasks', { roomId, title: 'Tugas tolak', ownerAgent: ownerAgentId, verifierAgent: worker });
    const taskId = (created.json() as { task: { id: string } }).task.id;
    await api('POST', `/api/tasks/${taskId}/start`, {});
    await api('POST', `/api/tasks/${taskId}/evidence`, { kind: 'note', payload: 'selesai' });
    await api('POST', `/api/tasks/${taskId}/submit`, {});

    const selfVerify = await api('POST', `/api/tasks/${taskId}/verify`, { decision: 'approve' });
    expect(selfVerify.statusCode).toBe(403);
    expect((await getTask(built.db, taskId))!.status).toBe('input_required');

    const { getAgent, getRoom } = await import('../src/store.js');
    const verifierAgent = (await getAgent(built.db, worker))!;
    const room = (await getRoom(built.db, roomId))!;
    const res = await built.hub.tools.execute(verifierAgent, room, 'task.verify', { taskId, decision: 'reject', note: 'Bukti kurang' });
    expect(res.ok).toBe(true);
    expect((await getTask(built.db, taskId))!.status).toBe('working');
    expect((await listVerifications(built.db, taskId))[0].decision).toBe('reject');

    // Owner bisa submit ulang setelah menambah bukti.
    await api('POST', `/api/tasks/${taskId}/evidence`, { kind: 'checks', payload: '10 passed' });
    const resubmit = await api('POST', `/api/tasks/${taskId}/submit`, {});
    expect(resubmit.statusCode).toBe(200);
    expect((await getTask(built.db, taskId))!.status).toBe('input_required');
  });

  it('filter daftar tugas bekerja', async () => {
    const worker = (await mkAgent('owner3'));
    await api('POST', '/api/tasks', { roomId, title: 'A', ownerAgent: worker, verifierAgent: null });
    await api('POST', '/api/tasks', { roomId, title: 'B', ownerAgent: ownerAgentId, verifierAgent: worker });
    const byOwner = await api('GET', `/api/tasks?ownerAgent=${worker}`);
    expect((byOwner.json() as { tasks: unknown[] }).tasks).toHaveLength(1);
    const byVerifier = await api('GET', `/api/tasks?verifierAgent=${worker}`);
    expect((byVerifier.json() as { tasks: unknown[] }).tasks).toHaveLength(1);
    const byStatus = await api('GET', '/api/tasks?status=submitted');
    expect((byStatus.json() as { tasks: unknown[] }).tasks).toHaveLength(2);
  });
});
