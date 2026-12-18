// Kuota routing terbaca dalam query routingInputs yang sama
// (penggabungan v0.22.1): agen dengan snapshot kuota habis tetap
// dilewati admission 'quota_exhausted' tanpa query kuota terpisah.
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { routingInputs } from '../src/store.js';
import { openDb } from '../src/db.js';

describe('routingInputs: cabang kuota', () => {
  it('exhausted hanya untuk snapshot terbaru remaining<=0 dan reset belum lewat', async () => {
    const db = await openDb(':memory:');
    try {
      const now = new Date().toISOString();
      const future = new Date(Date.now() + 3_600_000).toISOString();
      const past = new Date(Date.now() - 3_600_000).toISOString();
      const insert = (id: string, agent: string, remaining: number | null, reset: string | null, taken: string) =>
        db.run('INSERT INTO quota_snapshots(id,agent_id,remaining,reset_at,source,taken_at) VALUES (?,?,?,?,?,?)', [
          id, agent, remaining, reset, 'uji', taken,
        ]);
      await insert('q1', 'agen-habis', 0, future, now);
      await insert('q2', 'agen-ada', 5, future, now);
      await insert('q3', 'agen-reset', 0, past, now);
      await insert('q4', 'agen-null', null, future, now);
      // Snapshot lama habis, snapshot terbaru masih ada → tidak exhausted.
      await insert('q5', 'agen-pulih', 0, future, past);
      await insert('q6', 'agen-pulih', 3, future, now);

      const { quotaExhausted } = await routingInputs(db, 'ruang-uji', null, [
        'agen-habis', 'agen-ada', 'agen-reset', 'agen-null', 'agen-pulih', 'agen-tanpa-snapshot',
      ]);
      expect(quotaExhausted.get('agen-habis')).toBe(true);
      expect(quotaExhausted.get('agen-ada')).toBe(false);
      expect(quotaExhausted.get('agen-reset')).toBe(false);
      expect(quotaExhausted.get('agen-null')).toBe(false);
      expect(quotaExhausted.get('agen-pulih')).toBe(false);
      expect(quotaExhausted.get('agen-tanpa-snapshot')).toBe(false);
    } finally {
      await db.close();
    }
  });
});

describe('hub: agen kuota habis dilewati', () => {
  it('snapshot remaining 0 → tidak ada balasan, admission skip quota_exhausted', async () => {
    const built = await buildApp({ dbPath: ':memory:', passphrase: 'uji-pass' });
    try {
      const reg = await built.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { name: 'Ani', email: 'ani@kuota.test', password: 'kata-sandi-uji-123' },
      });
      const token = (reg.json() as { token: string }).token;
      const auth = { authorization: `Bearer ${token}` };
      const agentRes = await built.app.inject({
        method: 'POST',
        url: '/api/agents',
        headers: auth,
        payload: {
          handle: 'botkuota',
          displayName: 'Bot Kuota',
          brainType: 'mock',
          permissionLevel: 3,
          brainConfig: { defaultReply: 'Tidak boleh tampil.' },
        },
      });
      const agentId = (agentRes.json() as { agent: { id: string } }).agent.id;
      const roomRes = await built.app.inject({
        method: 'POST',
        url: '/api/rooms',
        headers: auth,
        payload: { name: 'Ruang Kuota', memberIds: [agentId] },
      });
      const roomId = (roomRes.json() as { room: { id: string } }).room.id;

      await built.db.run(
        'INSERT INTO quota_snapshots(id,agent_id,remaining,reset_at,source,taken_at) VALUES (?,?,?,?,?,?)',
        ['q-uji', agentId, 0, new Date(Date.now() + 3_600_000).toISOString(), 'uji', new Date().toISOString()],
      );
      await built.hub.postMessage(roomId, 'user', { kind: 'chat', text: 'halo' });
      await built.hub.whenIdle();

      const replies = await built.db.all<{ parts: string }>(
        "SELECT parts FROM messages WHERE room_id = ? AND sender_id = ?",
        [roomId, agentId],
      );
      expect(replies).toHaveLength(0);
      const admission = await built.db.get<{ decision: string; reason: string }>(
        'SELECT decision, reason FROM admissions WHERE agent_id = ?',
        [agentId],
      );
      expect(admission).toMatchObject({ decision: 'skip', reason: 'quota_exhausted' });
    } finally {
      await built.close();
    }
  });
});
