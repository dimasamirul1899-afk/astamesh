// Notifikasi push (v0.24.0): CRUD langganan + otorisasi, pemicu tiap
// kejadian, gerbang presence/preferensi/jam tenang, 410 menghapus
// langganan, retry outbox, dedupe, dan FCM belum terkonfigurasi jujur.
import { createECDH, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import webpush from 'web-push';
import { buildApp, type BuiltApp } from '../src/app.js';
import { isQuietHours, pushSnippet, type PushPayload, type PushSendResult, type PushSubscription } from '../src/push.js';
import { addMember, createRoom } from '../src/store.js';
import { startCommerceBotStub } from './fixtures/commerce-bot.js';

interface AuthPayload {
  token?: string;
  user: { id: string; email: string; displayName: string };
  activeWorkspaceId: string;
  agentId: string;
}

let built: BuiltApp;
let base: string;
let nowMs = Date.parse('2026-12-20T05:00:00.000Z'); // 12:00 WIB
let senderBehavior: (sub: PushSubscription, payload: PushPayload, callIndex: number) => PushSendResult =
  () => ({ ok: true, statusCode: 201 });
const senderCalls: { sub: PushSubscription; payload: PushPayload }[] = [];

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

function webpushKeys(): { p256dh: string; auth: string } {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: randomBytes(16).toString('base64url'),
  };
}

async function registerSub(token: string, endpoint: string): Promise<{ id: string }> {
  const r = await api<{ subscription: { id: string } }>('POST', '/api/push/subscriptions', token, {
    kind: 'webpush',
    endpoint,
    keys: webpushKeys(),
    userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/140',
  });
  expect(r.status).toBe(201);
  return r.json.subscription;
}

interface OutboxRow {
  id: string;
  user_id: string;
  subscription_id: string;
  kind: string;
  status: string;
  attempts: number;
  last_error: string | null;
  payload: string;
}

async function outboxFor(userId: string, kind?: string): Promise<OutboxRow[]> {
  const rows = (await built.db.all(
    'SELECT * FROM push_outbox WHERE user_id = ? ORDER BY created_at ASC, id ASC',
    [userId],
  )) as OutboxRow[];
  return kind ? rows.filter((r) => r.kind === kind) : rows;
}

async function waitFor<T>(fn: () => Promise<T | null>, label: string, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`timeout menunggu ${label}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function waitOutbox(userId: string, kind: string, status: string, minCount = 1): Promise<OutboxRow[]> {
  return waitFor(async () => {
    const rows = (await outboxFor(userId, kind)).filter((r) => r.status === status);
    return rows.length >= minCount ? rows : null;
  }, `outbox ${kind}/${status} untuk ${userId}`);
}

let owner: AuthPayload;
let ani: AuthPayload;
let budi: AuthPayload;
let citra: AuthPayload;
let mockAgentId: string;
let roomId: string;
let ownerSubId: string;

beforeAll(async () => {
  const vapidKeys = webpush.generateVAPIDKeys();
  built = await buildApp({
    dbPath: ':memory:',
    passphrase: 'uji-pass-push',
    push: {
      workerIntervalMs: 0,
      now: () => nowMs,
      vapid: { publicKey: vapidKeys.publicKey, privateKey: vapidKeys.privateKey, subject: 'mailto:uji@astamesh.test' },
      sender: async (sub, payload) => {
        const result = senderBehavior(sub, payload, senderCalls.length);
        senderCalls.push({ sub, payload });
        return result;
      },
    },
  });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = built.app.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;

  const reg = async (name: string, email: string) => {
    const r = await api<AuthPayload>('POST', '/api/auth/register', undefined, { name, email, password: 'kata-sandi-uji-123' });
    expect(r.status).toBe(201);
    return r.json;
  };
  owner = await reg('Pemilik', 'pemilik@push.test');
  ani = await reg('Ani', 'ani@push.test');
  budi = await reg('Budi', 'budi@push.test');
  citra = await reg('Citra', 'citra@push.test');

  const agent = await api<{ agent: { id: string } }>('POST', '/api/agents', owner.token, {
    handle: 'agen-push', displayName: 'Agen Push', brainType: 'mock',
  });
  expect(agent.status).toBe(201);
  mockAgentId = agent.json.agent.id;

  const room = await createRoom(built.db, { workspaceId: owner.activeWorkspaceId, name: 'Ruang Push', createdBy: owner.agentId });
  roomId = room.id;
  await addMember(built.db, roomId, owner.agentId, 'lead', false);
  await addMember(built.db, roomId, mockAgentId, 'member', true);
});

afterAll(async () => {
  await built.close();
});

describe('kunci VAPID + CRUD langganan', () => {
  it('vapid-public-key publik: kunci publik + fcmConfigured false', async () => {
    const r = await api<{ publicKey: string; fcmConfigured: boolean }>('GET', '/api/push/vapid-public-key');
    expect(r.status).toBe(200);
    expect(r.json.publicKey.length).toBeGreaterThan(50);
    expect(r.json.fcmConfigured).toBe(false);
  });

  it('tanpa sesi → 401 untuk langganan', async () => {
    const r = await api('GET', '/api/push/subscriptions');
    expect(r.status).toBe(401);
  });

  it('daftar langganan webpush → 201, muncul di daftar, upsert endpoint sama tidak dobel', async () => {
    const sub = await registerSub(owner.token!, 'https://push.example.test/send/owner-1');
    ownerSubId = sub.id;
    const again = await registerSub(owner.token!, 'https://push.example.test/send/owner-1');
    expect(again.id).toBe(ownerSubId);
    const list = await api<{ subscriptions: Array<{ id: string; kind: string }> }>('GET', '/api/push/subscriptions', owner.token);
    expect(list.json.subscriptions).toHaveLength(1);
    expect(list.json.subscriptions[0].kind).toBe('webpush');
  });

  it('validasi: endpoint http non-lokal dan kunci rusak ditolak 400', async () => {
    const badEndpoint = await api('POST', '/api/push/subscriptions', owner.token, {
      kind: 'webpush', endpoint: 'http://push.example.test/send/x', keys: webpushKeys(),
    });
    expect(badEndpoint.status).toBe(400);
    const badKeys = await api('POST', '/api/push/subscriptions', owner.token, {
      kind: 'webpush', endpoint: 'https://push.example.test/send/x', keys: { p256dh: 'AAAA', auth: 'AAAA' },
    });
    expect(badKeys.status).toBe(400);
  });

  it('lintas pengguna: hapus langganan orang lain → 404; daftar orang lain kosong', async () => {
    const del = await api('DELETE', `/api/push/subscriptions/${ownerSubId}`, ani.token);
    expect(del.status).toBe(404);
    const listAni = await api<{ subscriptions: unknown[] }>('GET', '/api/push/subscriptions', ani.token);
    expect(listAni.json.subscriptions).toHaveLength(0);
    const listOwner = await api<{ subscriptions: unknown[] }>('GET', '/api/push/subscriptions', owner.token);
    expect(listOwner.json.subscriptions).toHaveLength(1);
  });

  it('langganan FCM tercatat (token sebagai endpoint)', async () => {
    const r = await api<{ subscription: { kind: string }; fcmConfigured: boolean }>('POST', '/api/push/subscriptions', budi.token, {
      kind: 'fcm', token: 'fcm-token-budi-1234567890', userAgent: 'Android',
    });
    expect(r.status).toBe(201);
    expect(r.json.subscription.kind).toBe('fcm');
    expect(r.json.fcmConfigured).toBe(false);
  });
});

describe('preferensi', () => {
  it('bawaan semua aktif, jam tenang mati, zona Asia/Jakarta', async () => {
    const r = await api<{ preferences: Record<string, unknown> }>('GET', '/api/push/preferences', owner.token);
    expect(r.json.preferences).toMatchObject({
      agentReply: true, dm: true, friendRequest: true, scheduledRun: true, marketplaceSale: true,
      quietStart: null, quietEnd: null, timezone: 'Asia/Jakarta',
    });
  });

  it('PUT parsial menyimpan; zona tidak dikenal dan jam tenang sepihak ditolak', async () => {
    const ok = await api<{ preferences: { dm: boolean } }>('PUT', '/api/push/preferences', owner.token, { dm: false });
    expect(ok.status).toBe(200);
    expect(ok.json.preferences.dm).toBe(false);
    await api('PUT', '/api/push/preferences', owner.token, { dm: true });
    const badTz = await api('PUT', '/api/push/preferences', owner.token, { timezone: 'Zona/Ngawur' });
    expect(badTz.status).toBe(400);
    const oneSided = await api('PUT', '/api/push/preferences', owner.token, { quietStart: '22:00' });
    expect(oneSided.status).toBe(400);
  });
});

describe('pemicu balasan agent + gerbang presence', () => {
  it('balasan agent selesai → push terkirim dengan judul agent + cuplikan', async () => {
    const send = await api('POST', `/api/rooms/${roomId}/messages`, owner.token, { text: 'Halo agen, tolong ringkas' });
    expect(send.status).toBe(201);
    const rows = await waitOutbox(owner.user.id, 'agent_reply', 'sent');
    const payload = JSON.parse(rows[0].payload) as PushPayload;
    expect(payload.title).toBe('Agen Push');
    expect(payload.body).toContain('Siap, saya terima');
    expect(payload.roomId).toBe(roomId);
    expect(payload.url).toBe(`/?room=${roomId}`);
    expect(senderCalls.some((c) => c.payload.kind === 'agent_reply' && c.sub.id === ownerSubId)).toBe(true);
  });

  it('sedang membuka ruang itu (presence aktif) → dilewati viewing_room, tidak terkirim', async () => {
    const callsBefore = senderCalls.length;
    await built.bus.presenceUp('conn-uji-1', { userId: owner.user.id, workspaceId: owner.activeWorkspaceId });
    await built.bus.presenceSetActiveRoom('conn-uji-1', roomId);
    const send = await api('POST', `/api/rooms/${roomId}/messages`, owner.token, { text: 'Pesan kedua saat menonton' });
    expect(send.status).toBe(201);
    const rows = await waitOutbox(owner.user.id, 'agent_reply', 'skipped');
    expect(rows[rows.length - 1].last_error).toBe('viewing_room');
    expect(senderCalls.length).toBe(callsBefore);
    await built.bus.presenceDown('conn-uji-1');
  });

  it('preferensi agentReply mati → dilewati preference_off', async () => {
    await api('PUT', '/api/push/preferences', owner.token, { agentReply: false });
    const send = await api('POST', `/api/rooms/${roomId}/messages`, owner.token, { text: 'Pesan ketiga' });
    expect(send.status).toBe(201);
    const rows = await waitFor(async () => {
      const skipped = (await outboxFor(owner.user.id, 'agent_reply')).filter((r) => r.status === 'skipped' && r.last_error === 'preference_off');
      return skipped.length >= 1 ? skipped : null;
    }, 'skipped preference_off');
    expect(rows).toHaveLength(1);
    await api('PUT', '/api/push/preferences', owner.token, { agentReply: true });
  });

  it('jam tenang aktif → dilewati quiet_hours (dilewati, bukan diantrekan)', async () => {
    // nowMs = 12:00 WIB; jam tenang 11:00–13:00 Asia/Jakarta mencakupnya.
    await api('PUT', '/api/push/preferences', owner.token, { quietStart: '11:00', quietEnd: '13:00', timezone: 'Asia/Jakarta' });
    const send = await api('POST', `/api/rooms/${roomId}/messages`, owner.token, { text: 'Pesan keempat jam tenang' });
    expect(send.status).toBe(201);
    const rows = await waitFor(async () => {
      const skipped = (await outboxFor(owner.user.id, 'agent_reply')).filter((r) => r.status === 'skipped' && r.last_error === 'quiet_hours');
      return skipped.length >= 1 ? skipped : null;
    }, 'skipped quiet_hours');
    expect(rows).toHaveLength(1);
    await api('PUT', '/api/push/preferences', owner.token, { quietStart: null, quietEnd: null });
  });
});

describe('pemicu DM + pertemanan', () => {
  let dmRoomId: string;

  it('permintaan teman → push ke penerima saja; penerima online → dilewati online', async () => {
    await registerSub(ani.token!, 'https://push.example.test/send/ani-1');
    const req = await api<{ friend: { friendshipId: string } }>('POST', '/api/friends/request', citra.token, { email: 'ani@push.test' });
    expect(req.status).toBe(201);
    const rows = await waitOutbox(ani.user.id, 'friend_request', 'sent');
    const payload = JSON.parse(rows[0].payload) as PushPayload;
    expect(payload.body).toContain('Citra ingin berteman');
    expect(payload.url).toBe('/?view=friends');
    expect(await outboxFor(citra.user.id, 'friend_request')).toHaveLength(0);

    // Ani online (WS aktif tanpa ruang terkait): kejadian tanpa ruang ditahan.
    await built.bus.presenceUp('conn-ani-1', { userId: ani.user.id, workspaceId: ani.activeWorkspaceId });
    const req2 = await api('POST', '/api/friends/request', budi.token, { email: 'ani@push.test' });
    expect(req2.status).toBe(201);
    const skipped = await waitOutbox(ani.user.id, 'friend_request', 'skipped');
    expect(skipped[skipped.length - 1].last_error).toBe('online');
    await built.bus.presenceDown('conn-ani-1');

    // Terima pertemanan Citra→Ani lalu buka DM untuk uji berikutnya.
    const accept = await api('POST', `/api/friends/${req.json.friend.friendshipId}/accept`, ani.token, {});
    expect(accept.status).toBe(200);
    const dm = await api<{ room: { id: string } }>('POST', `/api/friends/${req.json.friend.friendshipId}/dm`, ani.token, {});
    expect(dm.status).toBe(201);
    dmRoomId = dm.json.room.id;
  });

  it('DM masuk → push "Pesan baru dari <nama>" tanpa isi; pengirim tidak menerima', async () => {
    await registerSub(citra.token!, 'https://push.example.test/send/citra-1');
    const secret = 'ISI-RAHASIA-DM-12345';
    const send = await api('POST', `/api/rooms/${dmRoomId}/messages`, ani.token, { text: secret });
    expect(send.status).toBe(201);
    const rows = await waitOutbox(citra.user.id, 'dm', 'sent');
    const payload = JSON.parse(rows[0].payload) as PushPayload;
    expect(payload.body).toBe('Pesan baru dari Ani');
    expect(JSON.stringify(payload)).not.toContain(secret);
    expect(payload.roomId).toBe(dmRoomId);
    expect(await outboxFor(ani.user.id, 'dm')).toHaveLength(0);
  });
});

describe('pemicu run terjadwal', () => {
  it('run-now selesai → push scheduled_run completed ke pemilik', async () => {
    const created = await api<{ schedule: { id: string } }>('POST', `/api/agents/${mockAgentId}/schedules`, owner.token, {
      name: 'Laporan uji push', prompt: 'Buat laporan singkat.', roomId, pattern: 'daily', timeOfDay: '07:00', timezone: 'Asia/Jakarta',
    });
    expect(created.status).toBe(201);
    const run = await api('POST', `/api/schedules/${created.json.schedule.id}/run-now`, owner.token, {});
    expect(run.status).toBe(200);
    const rows = await waitOutbox(owner.user.id, 'scheduled_run', 'sent');
    const payload = JSON.parse(rows[0].payload) as PushPayload;
    expect(payload.title).toBe('Jadwal selesai');
    expect(payload.body).toContain('Laporan uji push');
  });

  it('agent bukan peserta ruang → run gagal → push scheduled_run failed', async () => {
    const created = await api<{ schedule: { id: string } }>('POST', `/api/agents/${mockAgentId}/schedules`, owner.token, {
      name: 'Jadwal gagal uji', prompt: 'Kerjakan sesuatu.', roomId, pattern: 'daily', timeOfDay: '08:00', timezone: 'Asia/Jakarta',
    });
    expect(created.status).toBe(201);
    await built.db.run('DELETE FROM room_members WHERE room_id = ? AND agent_id = ?', [roomId, mockAgentId]);
    const run = await api('POST', `/api/schedules/${created.json.schedule.id}/run-now`, owner.token, {});
    expect(run.status).toBe(200);
    const rows = await waitFor(async () => {
      const sent = (await outboxFor(owner.user.id, 'scheduled_run')).filter((r) => r.status === 'sent');
      const failedPayload = sent.find((r) => (JSON.parse(r.payload) as PushPayload).title === 'Jadwal gagal');
      return failedPayload ? [failedPayload] : null;
    }, 'push jadwal gagal');
    const payload = JSON.parse(rows[0].payload) as PushPayload;
    expect(payload.body).toContain('Jadwal gagal uji');
    await addMember(built.db, roomId, mockAgentId, 'member', true);
  });
});

describe('outbox: dedupe, retry, 410', () => {
  it('kejadian sama dua kali → satu baris outbox per perangkat, satu kiriman', async () => {
    const input = {
      kind: 'agent_reply' as const,
      eventId: 'pesan-dedupe-1',
      userIds: [owner.user.id],
      roomId,
      title: 'Agen Push',
      body: 'Balasan dedupe',
      url: `/?room=${roomId}`,
    };
    const callsBefore = senderCalls.length;
    await built.push.notify(input);
    await built.push.notify(input);
    await built.push.processOutboxOnce();
    const rows = (await outboxFor(owner.user.id, 'agent_reply')).filter((r) => r.payload.includes('Balasan dedupe'));
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('sent');
    expect(senderCalls.length).toBe(callsBefore + 1);
  });

  it('gagal 500 dua kali lalu berhasil: retry backoff tercatat, attempts=3', async () => {
    let failuresLeft = 2;
    senderBehavior = () => {
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        return { ok: false, statusCode: 500, code: 'http_500' };
      }
      return { ok: true, statusCode: 201 };
    };
    await built.push.notify({
      kind: 'agent_reply', eventId: 'pesan-retry-1', userIds: [owner.user.id], roomId,
      title: 'Agen Push', body: 'Balasan retry', url: `/?room=${roomId}`,
    });
    const rowOf = async () => (await outboxFor(owner.user.id, 'agent_reply')).find((r) => r.payload.includes('Balasan retry')) ?? null;
    const afterFirst = await waitFor(async () => {
      const r = await rowOf();
      return r && r.attempts >= 1 ? r : null;
    }, 'percobaan pertama');
    expect(afterFirst.status).toBe('pending');
    nowMs += 31_000;
    await built.push.processOutboxOnce();
    const afterSecond = await rowOf();
    expect(afterSecond!.attempts).toBe(2);
    expect(afterSecond!.status).toBe('pending');
    nowMs += 121_000;
    await built.push.processOutboxOnce();
    const afterThird = await rowOf();
    expect(afterThird!.attempts).toBe(3);
    expect(afterThird!.status).toBe('sent');
    senderBehavior = () => ({ ok: true, statusCode: 201 });
  });

  it('push service 410 → langganan terhapus otomatis, outbox failed subscription_expired', async () => {
    const temp = await registerSub(citra.token!, 'https://push.example.test/send/citra-gone');
    senderBehavior = (sub) => (sub.id === temp.id ? { ok: false, statusCode: 410, code: 'http_410' } : { ok: true, statusCode: 201 });
    await built.push.notify({
      kind: 'dm', eventId: 'dm-gone-1', userIds: [citra.user.id], roomId,
      title: 'AstaMesh', body: 'Pesan baru dari Ani', url: `/?room=${roomId}`,
    });
    await built.push.processOutboxOnce();
    const rows = (await outboxFor(citra.user.id, 'dm')).filter((r) => r.subscription_id === temp.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('failed');
    expect(rows[0].last_error).toBe('subscription_expired');
    const list = await api<{ subscriptions: Array<{ id: string }> }>('GET', '/api/push/subscriptions', citra.token);
    expect(list.json.subscriptions.some((s) => s.id === temp.id)).toBe(false);
    senderBehavior = () => ({ ok: true, statusCode: 201 });
  });

  it('POST /api/push/test mengirim ke perangkat terdaftar', async () => {
    const r = await api<{ subscriptions: number; sent: number }>('POST', '/api/push/test', owner.token, {});
    expect(r.status).toBe(200);
    expect(r.json.subscriptions).toBeGreaterThanOrEqual(1);
    expect(r.json.sent).toBeGreaterThanOrEqual(1);
  });
});

describe('unit: jam tenang + cuplikan', () => {
  it('isQuietHours rentang normal dan melewati tengah malam', () => {
    const at = (iso: string) => Date.parse(iso);
    // 12:00 WIB = 05:00Z
    expect(isQuietHours({ quietStart: '11:00', quietEnd: '13:00', timezone: 'Asia/Jakarta' }, at('2026-12-20T05:00:00Z'))).toBe(true);
    expect(isQuietHours({ quietStart: '11:00', quietEnd: '13:00', timezone: 'Asia/Jakarta' }, at('2026-12-20T08:00:00Z'))).toBe(false);
    // 23:30 WIB = 16:30Z, rentang 22:00–07:00
    expect(isQuietHours({ quietStart: '22:00', quietEnd: '07:00', timezone: 'Asia/Jakarta' }, at('2026-12-20T16:30:00Z'))).toBe(true);
    // 06:30 WIB = 23:30Z hari sebelumnya
    expect(isQuietHours({ quietStart: '22:00', quietEnd: '07:00', timezone: 'Asia/Jakarta' }, at('2026-12-19T23:30:00Z'))).toBe(true);
    // 12:00 WIB di luar rentang malam
    expect(isQuietHours({ quietStart: '22:00', quietEnd: '07:00', timezone: 'Asia/Jakarta' }, at('2026-12-20T05:00:00Z'))).toBe(false);
    expect(isQuietHours({ quietStart: null, quietEnd: null, timezone: 'Asia/Jakarta' }, at('2026-12-20T05:00:00Z'))).toBe(false);
    expect(isQuietHours({ quietStart: '22:00', quietEnd: '22:00', timezone: 'Asia/Jakarta' }, at('2026-12-20T16:30:00Z'))).toBe(false);
  });

  it('pushSnippet: satu baris, maks 80 karakter, markdown dibersihkan', () => {
    expect(pushSnippet('Halo   dunia\n\n**tebal**')).toBe('Halo dunia tebal');
    const long = pushSnippet('a'.repeat(200));
    expect(long.length).toBeLessThanOrEqual(80);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('FCM belum terkonfigurasi: jujur fcm_not_configured', () => {
  it('pengirim bawaan tanpa service account → outbox failed fcm_not_configured', async () => {
    const bare = await buildApp({ dbPath: ':memory:', passphrase: 'uji-fcm', push: { workerIntervalMs: 0 } });
    try {
      await bare.app.listen({ port: 0, host: '127.0.0.1' });
      const addr = bare.app.server.address() as { port: number };
      const bareBase = `http://127.0.0.1:${addr.port}`;
      const reg = await fetch(`${bareBase}/api/auth/register`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Fcm', email: 'fcm@push.test', password: 'kata-sandi-uji-123' }),
      });
      const auth = (await reg.json()) as AuthPayload;
      const subRes = await fetch(`${bareBase}/api/push/subscriptions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${auth.token}` },
        body: JSON.stringify({ kind: 'fcm', token: 'fcm-token-tanpa-konfigurasi-123' }),
      });
      expect(subRes.status).toBe(201);
      const testRes = await fetch(`${bareBase}/api/push/test`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${auth.token}` },
        body: '{}',
      });
      const testJson = (await testRes.json()) as { sent: number; failed: number; fcmConfigured: boolean };
      expect(testJson.fcmConfigured).toBe(false);
      expect(testJson.sent).toBe(0);
      expect(testJson.failed).toBe(1);
      const rows = (await bare.db.all('SELECT * FROM push_outbox WHERE user_id = ?', [auth.user.id])) as OutboxRow[];
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe('failed');
      expect(rows[0].last_error).toBe('fcm_not_configured');
    } finally {
      await bare.close();
    }
  });
});

describe('pemicu penjualan marketplace', () => {
  it('skill terjual → push ke penjual, pembeli tidak menerima', async () => {
    const stub = await startCommerceBotStub();
    const shop = await buildApp({
      dbPath: ':memory:',
      passphrase: 'uji-shop-push',
      astac: { intervals: false, botBaseUrl: stub.baseUrl, secretFile: stub.secretFile },
      push: {
        workerIntervalMs: 0,
        now: () => nowMs,
        sender: async (sub, payload) => {
          senderCalls.push({ sub, payload });
          return { ok: true, statusCode: 201 };
        },
      },
    });
    try {
      await shop.app.listen({ port: 0, host: '127.0.0.1' });
      const addr = shop.app.server.address() as { port: number };
      const shopBase = `http://127.0.0.1:${addr.port}`;
      const call = async <T = Record<string, unknown>>(method: string, path: string, token?: string, body?: unknown) => {
        const res = await fetch(`${shopBase}${path}`, {
          method,
          headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: res.status, json: (await res.json().catch(() => ({}))) as T };
      };
      const seller = (await call<AuthPayload>('POST', '/api/auth/register', undefined, { name: 'Penjual', email: 'penjual@push.test', password: 'kata-sandi-uji-123' })).json;
      const buyer = (await call<AuthPayload>('POST', '/api/auth/register', undefined, { name: 'Pembeli', email: 'pembeli@push.test', password: 'kata-sandi-uji-123' })).json;
      for (const [user, tg] of [[seller, 'tg-penjual'], [buyer, 'tg-pembeli']] as const) {
        await shop.db.run(
          "INSERT INTO astac_links(user_id,telegram_id,status,updated_at) VALUES (?,?,'active',?)",
          [user.user.id, tg, new Date().toISOString()],
        );
        stub.state.accounts.set(tg, { balance: 1000, active: true });
      }
      const subRes = await call('POST', '/api/push/subscriptions', seller.token, {
        kind: 'webpush', endpoint: 'https://push.example.test/send/penjual-1', keys: webpushKeys(),
      });
      expect(subRes.status).toBe(201);
      const listing = await call<{ listing: { id: string } }>('POST', '/api/marketplace/listings', seller.token, {
        title: 'Skill Uji Push', description: 'Skill untuk uji notifikasi penjualan', filename: 'SKILL.md', skill_md: '# Uji', price_astac: 100,
      });
      expect(listing.status).toBe(200);
      const buy = await call<{ purchase: { status: string } }>('POST', `/api/marketplace/listings/${listing.json.listing.id}/buy`, buyer.token, {});
      expect(buy.status).toBe(200);
      expect(buy.json.purchase.status).toBe('completed');
      const rows = await waitFor(async () => {
        const found = (await shop.db.all('SELECT * FROM push_outbox WHERE user_id = ? AND kind = ?', [seller.user.id, 'marketplace_sale'])) as OutboxRow[];
        return found.length >= 1 ? found : null;
      }, 'outbox marketplace_sale penjual');
      await shop.push.processOutboxOnce();
      const after = (await shop.db.all('SELECT * FROM push_outbox WHERE id = ?', [rows[0].id])) as OutboxRow[];
      expect(after[0].status).toBe('sent');
      const payload = JSON.parse(after[0].payload) as PushPayload;
      expect(payload.title).toBe('Skill terjual');
      expect(payload.body).toContain('Skill Uji Push');
      expect(payload.url).toBe('/?view=marketplace');
      const buyerRows = (await shop.db.all('SELECT * FROM push_outbox WHERE user_id = ?', [buyer.user.id])) as OutboxRow[];
      expect(buyerRows).toHaveLength(0);
    } finally {
      await shop.close();
      await stub.close();
    }
  });
});
