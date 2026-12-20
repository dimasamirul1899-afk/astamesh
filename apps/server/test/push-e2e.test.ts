// E2E push (v0.24.0): pengirim web-push SUNGGUHAN (enkripsi
// aes128gcm + VAPID) ke endpoint stub HTTPS lokal. Stub mencatat
// header/body POST — bukti payload benar-benar terkirim ke endpoint
// langganan (dekripsi tidak wajib: stub membuktikan transport).
import { createECDH, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Agent as HttpsAgent, createServer, type Server } from 'node:https';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import webpush from 'web-push';
import { buildApp, type BuiltApp } from '../src/app.js';
import { addMember, createRoom } from '../src/store.js';

interface StubHit {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

let stub: Server;
let stubPort: number;
const hits: StubHit[] = [];
let built: BuiltApp;
let base: string;
let token: string;
let roomId: string;

const fixturesDir = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures');

async function api<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as T };
}

async function waitHit(index: number, label: string): Promise<StubHit> {
  const deadline = Date.now() + 20_000;
  while (hits.length <= index) {
    if (Date.now() > deadline) throw new Error(`timeout menunggu stub hit ${label} (hits=${hits.length})`);
    await new Promise((r) => setTimeout(r, 50));
  }
  return hits[index];
}

beforeAll(async () => {
  stub = createServer(
    {
      key: readFileSync(join(fixturesDir, 'push-stub-key.pem')),
      cert: readFileSync(join(fixturesDir, 'push-stub-cert.pem')),
    },
    (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        hits.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks) });
        res.writeHead(201, { 'content-type': 'text/plain' });
        res.end('created');
      });
    },
  );
  await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
  stubPort = (stub.address() as { port: number }).port;

  const vapidKeys = webpush.generateVAPIDKeys();
  built = await buildApp({
    dbPath: ':memory:',
    passphrase: 'uji-pass-push-e2e',
    push: {
      workerIntervalMs: 0,
      vapid: { publicKey: vapidKeys.publicKey, privateKey: vapidKeys.privateKey, subject: 'mailto:uji@astamesh.test' },
      webPushAgent: new HttpsAgent({ rejectUnauthorized: false }),
    },
  });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;

  const reg = await fetch(`${base}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'E2E', email: 'e2e@push.test', password: 'kata-sandi-uji-123' }),
  });
  expect(reg.status).toBe(201);
  const auth = (await reg.json()) as { token: string; agentId: string; activeWorkspaceId: string };
  token = auth.token;

  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const sub = await api('POST', '/api/push/subscriptions', {
    kind: 'webpush',
    endpoint: `https://127.0.0.1:${stubPort}/push/e2e-device`,
    keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') },
    userAgent: 'E2E Chromium',
  });
  expect(sub.status).toBe(201);

  const agent = await api<{ agent: { id: string } }>('POST', '/api/agents', {
    handle: 'agen-e2e-push', displayName: 'Agen E2E', brainType: 'mock',
  });
  expect(agent.status).toBe(201);
  const room = await createRoom(built.db, { workspaceId: auth.activeWorkspaceId, name: 'Ruang E2E Push', createdBy: auth.agentId });
  roomId = room.id;
  await addMember(built.db, roomId, auth.agentId, 'lead', false);
  await addMember(built.db, roomId, agent.json.agent.id, 'member', true);
});

afterAll(async () => {
  await built.close();
  await new Promise<void>((resolve) => stub.close(() => resolve()));
});

describe('web-push sungguhan ke stub endpoint', () => {
  it('notifikasi uji: stub menerima POST terenkripsi aes128gcm + header VAPID', async () => {
    const r = await api<{ sent: number; failed: number }>('POST', '/api/push/test', {});
    expect(r.status).toBe(200);
    expect(r.json.sent).toBe(1);
    expect(r.json.failed).toBe(0);
    const hit = await waitHit(0, 'notifikasi uji');
    expect(hit.method).toBe('POST');
    expect(hit.url).toBe('/push/e2e-device');
    expect(String(hit.headers['content-encoding'])).toBe('aes128gcm');
    expect(String(hit.headers.authorization)).toMatch(/^vapid /i);
    expect(hit.headers.ttl).toBeTruthy();
    // Body terenkripsi aes128gcm: header 86 byte + ciphertext payload.
    expect(hit.body.length).toBeGreaterThan(86);
    const rows = (await built.db.all("SELECT status FROM push_outbox WHERE kind = 'test'")) as { status: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('sent');
  });

  it('balasan agent: stub menerima POST kedua dari pemicu nyata', async () => {
    const send = await api('POST', `/api/rooms/${roomId}/messages`, { text: 'Halo agen e2e' });
    expect(send.status).toBe(201);
    const hit = await waitHit(1, 'balasan agent');
    expect(hit.method).toBe('POST');
    expect(String(hit.headers['content-encoding'])).toBe('aes128gcm');
    expect(hit.body.length).toBeGreaterThan(86);
    // Status outbox diperbarui sesaat setelah stub menerima POST — tunggu sampai sent.
    let rows: { status: string; payload: string }[] = [];
    const deadline = Date.now() + 10000;
    for (;;) {
      rows = (await built.db.all("SELECT status, payload FROM push_outbox WHERE kind = 'agent_reply'")) as { status: string; payload: string }[];
      if (rows[0]?.status === 'sent' || Date.now() > deadline) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('sent');
    expect(JSON.parse(rows[0].payload).title).toBe('Agen E2E');
  });
});
