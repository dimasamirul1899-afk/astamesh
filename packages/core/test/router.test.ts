import { describe, expect, it } from 'vitest';
import { parseMentions, selectSpeakers, type RouterMember } from '../src/router.js';
import type { Message } from '../src/types.js';

const members: RouterMember[] = [
  { agentId: 'user', handle: 'bung', role: 'lead', autoReply: false, status: 'online', isHuman: true },
  { agentId: 'a1', handle: 'planner', role: 'lead', autoReply: true, status: 'online', isHuman: false },
  { agentId: 'a2', handle: 'builder', role: 'member', autoReply: true, status: 'online', isHuman: false },
  { agentId: 'a3', handle: 'reviewer', role: 'member', autoReply: true, status: 'online', isHuman: false },
  { agentId: 'a4', handle: 'watcher', role: 'observer', autoReply: true, status: 'online', isHuman: false },
];

function msg(senderId: string, text: string, extra: Partial<Message> = {}): Message {
  return {
    id: 'm1',
    roomId: 'r1',
    seq: 1,
    senderId,
    kind: 'chat',
    parts: [{ type: 'text', text }],
    replyTo: null,
    taskId: null,
    hop: 0,
    stretchId: null,
    audience: null,
    causationId: null,
    meta: {},
    createdAt: new Date().toISOString(),
    ...extra,
  };
}

describe('parseMentions', () => {
  it('extracts handles in order, deduplicated, lowercased', () => {
    expect(parseMentions('@Builder tolong, cc @planner dan @builder lagi')).toEqual(['builder', 'planner']);
  });
  it('returns empty when no mention', () => {
    expect(parseMentions('halo semua')).toEqual([]);
  });
});

describe('selectSpeakers', () => {
  it('explicit mention wins over fallback', () => {
    const out = selectSpeakers({ message: msg('user', '@reviewer cek ini'), members });
    expect(out.chosen).toEqual(['a3']);
    expect(out.candidates[0]).toEqual({ agentId: 'a3', reason: 'mention' });
  });

  it('human mention of two agents chooses both', () => {
    const out = selectSpeakers({ message: msg('user', '@planner @builder mulai'), members });
    expect(out.chosen).toEqual(['a1', 'a2']);
  });

  it('agent mention in relay mode caps at 2 targets per hop', () => {
    const out = selectSpeakers({
      message: msg('a1', '@builder @reviewer @planner kerjakan'),
      members,
    });
    expect(out.chosen).toEqual(['a2', 'a3']);
  });

  it('reply-to gives the floor to the replied agent', () => {
    const out = selectSpeakers({
      message: msg('user', 'lanjutkan', { replyTo: 'm0' }),
      members,
      replyToSenderId: 'a2',
    });
    expect(out.chosen).toEqual(['a2']);
  });

  it('active handoff target beats thread participants', () => {
    const out = selectSpeakers({
      message: msg('a1', 'serahkan', { kind: 'handoff' }),
      members,
      activeHandoffTargets: ['a3'],
      threadParticipants: ['a2'],
    });
    expect(out.chosen).toEqual(['a3']);
  });

  it('watch kind subscription is admitted', () => {
    const withWatch = members.map((m) =>
      m.agentId === 'a3' ? { ...m, watchKinds: ['task_update'] } : m,
    );
    const out = selectSpeakers({
      message: msg('user', 'status tugas', { kind: 'task_update' }),
      members: withWatch,
    });
    expect(out.chosen).toEqual(['a3']);
    expect(out.candidates[0].reason).toBe('watch_kind');
  });

  it('fallback chooses exactly one auto-reply agent by default', () => {
    const out = selectSpeakers({ message: msg('user', 'halo'), members });
    expect(out.chosen).toHaveLength(1);
    expect(out.chosen[0]).toBe('a1');
  });

  it('parallel mode chooses up to 4 candidates', () => {
    const out = selectSpeakers({ message: msg('user', 'halo'), members, groupMode: 'parallel' });
    expect(out.chosen).toEqual(['a1', 'a2', 'a3']);
  });

  it('sender, humans, observers and offline agents are never chosen', () => {
    const mod = members.map((m) => (m.agentId === 'a2' ? { ...m, status: 'offline' } : m));
    const out = selectSpeakers({ message: msg('a1', 'halo'), members: mod, groupMode: 'parallel' });
    expect(out.chosen).toEqual(['a3']);
    expect(out.candidates.map((c) => c.agentId)).not.toContain('a4');
    expect(out.candidates.map((c) => c.agentId)).not.toContain('user');
  });

  it('admissions record admit for chosen and skip for the rest', () => {
    const out = selectSpeakers({ message: msg('user', 'halo'), members });
    const admit = out.admissions.filter((a) => a.decision === 'admit');
    expect(admit).toHaveLength(1);
    expect(out.admissions.length).toBe(out.candidates.length);
  });
});
