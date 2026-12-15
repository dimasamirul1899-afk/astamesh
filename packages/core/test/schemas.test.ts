import { describe, expect, it } from 'vitest';
import { agentCardSchema, createAgentSchema, museNetworkSchema, partSchema, postMessageSchema } from '../src/schemas.js';

describe('partSchema', () => {
  it('accepts each part type', () => {
    expect(partSchema.safeParse({ type: 'text', text: 'hai' }).success).toBe(true);
    expect(partSchema.safeParse({ type: 'data', data: { a: 1 } }).success).toBe(true);
    expect(partSchema.safeParse({ type: 'file', name: 'a.pdf' }).success).toBe(true);
    expect(partSchema.safeParse({ type: 'artifact', artifactId: 'x1' }).success).toBe(true);
  });
  it('rejects unknown part type and missing fields', () => {
    expect(partSchema.safeParse({ type: 'video', url: 'x' }).success).toBe(false);
    expect(partSchema.safeParse({ type: 'text' }).success).toBe(false);
  });
});

describe('postMessageSchema', () => {
  it('enforces the kind whitelist', () => {
    expect(postMessageSchema.safeParse({ text: 'hai', kind: 'chat' }).success).toBe(true);
    expect(postMessageSchema.safeParse({ text: 'hai', kind: 'spam' }).success).toBe(false);
  });
  it('requires parts or text', () => {
    expect(postMessageSchema.safeParse({}).success).toBe(false);
    expect(postMessageSchema.safeParse({ parts: [{ type: 'text', text: 'x' }] }).success).toBe(true);
  });
});

describe('museNetworkSchema', () => {
  it('menerima mode server-proxy tanpa field tambahan', () => {
    expect(museNetworkSchema.safeParse({ mode: 'server-proxy' }).success).toBe(true);
    expect(museNetworkSchema.safeParse({ mode: 'server-proxy', proxyProfileId: 'x' }).success).toBe(false);
    expect(museNetworkSchema.safeParse({ mode: 'proxy' }).success).toBe(true);
    expect(museNetworkSchema.safeParse({ mode: 'langsung' }).success).toBe(false);
  });
});

describe('createAgentSchema', () => {
  it('validates handle charset and defaults', () => {
    const ok = createAgentSchema.safeParse({ handle: 'planner-1', displayName: 'Planner' });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.brainType).toBe('mock');
      expect(ok.data.permissionLevel).toBe(3);
    }
    expect(createAgentSchema.safeParse({ handle: 'bad handle!', displayName: 'X' }).success).toBe(false);
  });
});

describe('agentCardSchema soul/instruksi/guardrail', () => {
  const base = { name: 'Sinta', handle: 'sinta', brainType: 'mock' as const };
  it('menerima soul, instruksi, dan guardrail dalam batas', () => {
    const ok = agentCardSchema.safeParse({ ...base, soul: 'Hangat dan ringkas.', instructions: 'Fokus ke riset.', guardrails: 'Jangan kirim email tanpa izin.' });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.soul).toBe('Hangat dan ringkas.');
      expect(ok.data.guardrails).toBe('Jangan kirim email tanpa izin.');
    }
  });
  it('menolak teks melebihi 4000 karakter', () => {
    const long = 'x'.repeat(4001);
    expect(agentCardSchema.safeParse({ ...base, soul: long }).success).toBe(false);
    expect(agentCardSchema.safeParse({ ...base, instructions: long }).success).toBe(false);
    expect(agentCardSchema.safeParse({ ...base, guardrails: long }).success).toBe(false);
    expect(agentCardSchema.safeParse({ ...base, soul: 'x'.repeat(4000) }).success).toBe(true);
  });
  it('menerima skill dengan isi markdown (.md) dalam batas 20000', () => {
    const ok = agentCardSchema.safeParse({ ...base, skills: [{ id: 'seo', name: 'SEO', content: '# SEO\nChecklist.' }] });
    expect(ok.success).toBe(true);
    if (ok.success) expect(ok.data.skills[0].content).toContain('Checklist.');
    const tooLong = agentCardSchema.safeParse({ ...base, skills: [{ id: 'seo', name: 'SEO', content: 'x'.repeat(20_001) }] });
    expect(tooLong.success).toBe(false);
  });
});
