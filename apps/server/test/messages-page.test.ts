import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';

// Regresi bug login 18 Des 2026: listMessagesPage memakai sentinel
// Number.MAX_SAFE_INTEGER sebagai kursor "before" tanpa kursor, yang ditolak
// kolom INTEGER PostgreSQL ("out of range for type integer"). Di SQLite
// (INTEGER 64-bit) bug ini tidak terlihat — test ini menjaga perilaku API-nya,
// dan suite PG menjalankan test yang sama terhadap PostgreSQL.
let built: BuiltApp;
let base: string;
let token: string;
let roomId: string;

beforeAll(async () => {
  built = await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass' });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
  const reg = await fetch(`${base}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Uji Halaman', email: `halaman-${Date.now()}@uji.id`, password: 'uji-pass-123' }),
  });
  const body = (await reg.json()) as { token: string };
  token = body.token;
  const rooms = await fetch(`${base}/api/rooms`, { headers: { authorization: `Bearer ${token}` } });
  const roomsBody = (await rooms.json()) as { rooms: { id: string }[] };
  roomId = roomsBody.rooms[0].id;
  for (const text of ['satu', 'dua', 'tiga']) {
    await fetch(`${base}/api/rooms/${roomId}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    });
  }
});

afterAll(async () => {
  await built.close();
});

describe('halaman pesan tanpa kursor', () => {
  it('GET messages default (tanpa kursor) → 200 dengan pesan terbaru', async () => {
    const res = await fetch(`${base}/api/rooms/${roomId}/messages`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { messages: { parts: { text?: string }[] }[] };
    expect(body.messages.length).toBeGreaterThanOrEqual(3);
  });

  it('latest=1 (jalur sentinel lama) → 200', async () => {
    const res = await fetch(`${base}/api/rooms/${roomId}/messages?latest=1`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
  });

  it('before_seq → hanya pesan lebih lama', async () => {
    const first = await fetch(`${base}/api/rooms/${roomId}/messages?latest=1&limit=2`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const firstBody = (await first.json()) as { page: { oldestSeq: number } };
    const res = await fetch(`${base}/api/rooms/${roomId}/messages?before_seq=${firstBody.page.oldestSeq}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { messages: { seq: number }[] };
    for (const m of body.messages) expect(m.seq).toBeLessThan(firstBody.page.oldestSeq);
  });
});
