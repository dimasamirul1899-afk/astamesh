// Halaman agent: klik card membuka konfigurasi Identitas, Soul,
// Instruksi, dan Guardrail agent.
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { AgentConfigForm } from '../src/components/AgentDetail';
import type { Agent } from '../src/lib/types';

const agent: Agent = {
  id: 'a1',
  handle: '@sinta',
  displayName: 'Sinta',
  hue: 200,
  kind: 'api',
  status: 'online',
  aiState: 'idle',
  model: 'qwen3-coder-plus',
  brainType: 'openai-compat',
  permissionLevel: 4,
  card: {
    skills: ['riset'],
    tags: ['pasar'],
    capabilities: ['tools', 'memory', 'streaming'],
    description: 'Agent riset pasar.',
    soul: 'Hangat dan ringkas.',
    instructions: 'Fokus riset pasar Indonesia.',
    guardrails: 'Jangan kirim email tanpa izin.',
  },
  tokensToday: 0,
};

describe('halaman agent (AgentConfigForm)', () => {
  it('menampilkan empat bagian konfigurasi dengan nilai agent', () => {
    const out = renderToString(<AgentConfigForm agent={agent} onSave={() => {}} saving={false} />);
    expect(out).toContain('Identitas');
    expect(out).toContain('Soul');
    expect(out).toContain('Instruksi');
    expect(out).toContain('Guardrail');
    expect(out).toContain('Hangat dan ringkas.');
    expect(out).toContain('Fokus riset pasar Indonesia.');
    expect(out).toContain('Jangan kirim email tanpa izin.');
    expect(out).toContain('Agent riset pasar.');
    expect(out).toContain('Simpan konfigurasi');
  });

  it('kapabilitas dari card tercermin sebagai checkbox tercentang', () => {
    const out = renderToString(<AgentConfigForm agent={agent} onSave={() => {}} saving={false} />);
    const checked = out.match(/checked=""/g) ?? [];
    // tools + memory + streaming aktif, handoff tidak.
    expect(checked.length).toBe(3);
  });
});
