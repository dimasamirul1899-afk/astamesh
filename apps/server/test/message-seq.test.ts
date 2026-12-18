// Alokasi seq pesan (audit v22): konkuren tanpa tabrakan unik,
// urutan rapat per ruang di kedua dialek.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/app.js';
import { createSession, createUser, createWorkspace } from '../src/users.js';
import { authenticate } from '../src/auth.js';
import { createRoom, insertMessage, listMessages } from '../src/store.js';

let built: BuiltApp;
let roomId: string;
let agentId: string;

beforeEach(async () => {
  built = (await buildApp({ dbPath: ':memory:', passphrase: 'seq-test' }));
  const user = (await createUser(built.db, { email: 'seq@example.com', password: 'test-password', displayName: 'Seq' }));
  const workspaceId = (await createWorkspace(built.db, { name: 'Seq', ownerUserId: user.id })).id;
  const token = (await createSession(built.db, user.id, workspaceId)).token;
  agentId = (await authenticate(built.db, token))!.agentId;
  roomId = (await createRoom(built.db, { workspaceId, name: 'Room', createdBy: agentId })).id;
});

afterEach(async () => {
  await built.close();
});

describe('alokasi seq pesan', () => {
  it('20 insert konkuren menghasilkan seq 1..20 tanpa duplikat', async () => {
    const msgs = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        insertMessage(built.db, {
          roomId,
          senderId: agentId,
          kind: 'chat',
          parts: [{ type: 'text', text: `pesan ${i}` }],
        }),
      ),
    );
    const seqs = msgs.map((m) => m.seq).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    const stored = await listMessages(built.db, roomId, 0, 50);
    expect(stored.map((m) => m.seq)).toEqual(seqs);
  });

  it('seq ruang lain mulai dari 1 sendiri', async () => {
    const other = (await createRoom(built.db, { workspaceId: (await built.db.get('SELECT workspace_id AS w FROM rooms WHERE id = ?', [roomId]))!.w as string, name: 'Lain', createdBy: agentId })).id;
    const a = await insertMessage(built.db, { roomId, senderId: agentId, kind: 'chat', parts: [{ type: 'text', text: 'a' }] });
    const b = await insertMessage(built.db, { roomId: other, senderId: agentId, kind: 'chat', parts: [{ type: 'text', text: 'b' }] });
    expect(a.seq).toBe(1);
    expect(b.seq).toBe(1);
  });
});
