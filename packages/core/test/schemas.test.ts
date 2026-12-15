import { describe, expect, it } from 'vitest';
import { createAgentSchema, museNetworkSchema, partSchema, postMessageSchema } from '../src/schemas.js';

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
