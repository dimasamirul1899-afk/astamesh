// Label pengirim: pesan sistem hub berlabel "Sistem", agent yang
// dihapus tetap "Agent terhapus", agent dikenal memakai namanya.
import { describe, expect, it } from 'vitest';
import { actorDisplayLabel, actorHandleLabel, isSystemMessage } from '../src/lib/message-labels';

const kilua = { displayName: 'Kilua', handle: '@kilua' };

describe('label pengirim pesan', () => {
  it('pesan sistem terdeteksi dari senderId system', () => {
    expect(isSystemMessage({ senderId: 'system' })).toBe(true);
    expect(isSystemMessage({ senderId: 'agent-1' })).toBe(false);
  });

  it('pesan rem sistem berlabel Sistem, bukan Agent terhapus', () => {
    // postSystem memakai senderId 'system' untuk kind approval_request
    // ("Batas run otonom tercapai …") dan memory_note.
    expect(actorDisplayLabel('system', undefined)).toBe('Sistem');
    expect(actorHandleLabel('system', undefined)).toBe('Sistem');
  });

  it('agent terhapus tetap berlabel Agent terhapus', () => {
    expect(actorDisplayLabel('agent-sudah-dihapus', undefined)).toBe('Agent terhapus');
    expect(actorHandleLabel('agent-sudah-dihapus', undefined)).toBe('Agent terhapus');
  });

  it('agent dikenal memakai nama dan handle-nya', () => {
    expect(actorDisplayLabel('agent-1', kilua)).toBe('Kilua');
    expect(actorHandleLabel('agent-1', kilua)).toBe('@kilua');
  });
});
