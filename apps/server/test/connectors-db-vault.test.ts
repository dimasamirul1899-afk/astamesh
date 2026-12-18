import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db.js';
import { Vault } from '../src/vault.js';

describe('connectors schema', () => {
  it('creates connector metadata with ownership indexes and constrained values', async () => {
    const db = await openDb(':memory:');
    await db.run("INSERT INTO users (id,email,password_hash,display_name,created_at) VALUES ('u1','u1@example.test','x','U1',CURRENT_TIMESTAMP)");
    await db.run("INSERT INTO workspaces (id,name,owner_user_id,created_at) VALUES ('w1','W1','u1',CURRENT_TIMESTAMP)");
    await db.run("INSERT INTO connectors (id,workspace_id,user_id,kind,label,status,config,created_at,updated_at) VALUES ('c1','w1','u1','github','GitHub','disconnected','{}',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)");
    await db.run("INSERT INTO connectors (id,workspace_id,user_id,kind,label,status,config,created_at,updated_at) VALUES ('c-pairing','w1','u1','whatsapp','WhatsApp','pairing','{}',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)");
    expect((await db.get<{ status: string }>("SELECT status FROM connectors WHERE id = 'c-pairing'"))?.status).toBe('pairing');
    await expect(db.run("INSERT INTO connectors (id,workspace_id,user_id,kind,label,status,config,created_at,updated_at) VALUES ('c2','w1','u1','invalid','Bad','disconnected','{}',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)"))
      .rejects.toThrow();
    await expect(db.run("INSERT INTO connectors (id,workspace_id,user_id,kind,label,status,config,created_at,updated_at) VALUES ('c3','w1','u1','github','Bad','invalid','{}',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)"))
      .rejects.toThrow();
    const isPg = !!process.env.ASTAMESH_DB_URL;
    const indexes = isPg
      ? await db.all<{ name: string }>("SELECT indexname AS name FROM pg_indexes WHERE tablename='connectors'")
      : await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='connectors'");
    expect(indexes.map((row) => row.name)).toEqual(expect.arrayContaining(['idx_connectors_workspace_owner', 'idx_connectors_user']));
    await db.close();
  });
});

describe('scoped connector Vault operations', () => {
  it('round-trips and deletes secrets only within the workspace/user scope', async () => {
    const db = await openDb(':memory:');
    const vault = await Vault.open(db, 'test-pass');
    await vault.setUserSecret(db, 'workspace-a', 'user-a', 'token', 'secret-a');
    await vault.setUserSecret(db, 'workspace-b', 'user-a', 'token', 'secret-b');
    await vault.setUserSecret(db, 'workspace-a', 'user-b', 'token', 'secret-c');

    expect(await vault.getUserSecret(db, 'workspace-a', 'user-a', 'token')).toBe('secret-a');
    expect(await vault.hasUserSecret(db, 'workspace-a', 'user-a', 'token')).toBe(true);
    expect(await vault.getUserSecret(db, 'workspace-b', 'user-a', 'token')).toBe('secret-b');
    await vault.deleteUserSecret(db, 'workspace-a', 'user-a', 'token');
    expect(await vault.getUserSecret(db, 'workspace-a', 'user-a', 'token')).toBeNull();
    expect(await vault.getUserSecret(db, 'workspace-b', 'user-a', 'token')).toBe('secret-b');
    expect(await vault.getUserSecret(db, 'workspace-a', 'user-b', 'token')).toBe('secret-c');
    const row = await db.get<{ ciphertext: string }>("SELECT ciphertext FROM secrets WHERE name = 'connector:token'");
    expect(row?.ciphertext).not.toContain('secret-a');
    await db.close();
  });
});
