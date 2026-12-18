// Perbaikan mobile v0.22.1: grid form tidak boleh melebar mengikuti
// konten terpanjang (penyebab tombol terpotong di layar 360px), dan
// target sentuh chip/swatch minimal 40px di mobile. Markdown malas:
// render awal menampilkan teks polos sebelum chunk renderer tiba.
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { AgentConfigForm } from '../src/components/AgentDetail';
import { MarkdownText } from '../src/components/MarkdownText';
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

describe('layout mobile form agent', () => {
  const html = renderToString(<AgentConfigForm agent={agent} onSave={() => {}} saving={false} />);

  it('grid form eksplisit satu kolom di mobile (grid-cols-1)', () => {
    expect(html).toContain('grid-cols-1');
    expect(html).not.toMatch(/class="grid gap-4 sm:grid-cols-2"/);
  });

  it('swatch warna avatar punya target sentuh mobile >=40px', () => {
    expect(html).toContain('max-md:h-10');
    expect(html).toContain('max-md:w-10');
  });
});

describe('MarkdownText malas', () => {
  it('render awal menampilkan teks polos (chunk renderer belum tiba)', () => {
    const html = renderToString(<MarkdownText text="Ini **tebal**" />);
    expect(html).toContain('Ini **tebal**');
    expect(html).not.toContain('<strong>');
  });
});
