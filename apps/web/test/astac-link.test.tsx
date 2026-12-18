// UI ASTAC: label status tautan, hitung mundur kode, persen meter,
// teks tarif, dan kunci form ASTA Free di halaman agent.
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { codeCountdown, linkStatusLabel, linkStatusTone, meterPercent, tariffText } from '../src/lib/astac';
import { AgentConfigForm } from '../src/components/AgentDetail';
import type { Agent } from '../src/lib/types';

describe('status tautan', () => {
  it('label + nada chip untuk kelima status', () => {
    expect(linkStatusLabel('active')).toBe('Aktif');
    expect(linkStatusLabel('pending')).toBe('Menunggu persetujuan admin');
    expect(linkStatusLabel('disabled')).toBe('Dinonaktifkan');
    expect(linkStatusLabel('disconnected')).toBe('Terputus');
    expect(linkStatusLabel('not_linked')).toBe('Belum terhubung');
    expect(linkStatusTone('active')).toBe('success');
    expect(linkStatusTone('pending')).toBe('warning');
    expect(linkStatusTone('not_linked')).toBe('neutral');
  });
});

describe('codeCountdown', () => {
  const expires = new Date('2026-12-16T06:10:00.000Z').toISOString();
  it('format mm:ss selama kode hidup', () => {
    expect(codeCountdown(expires, new Date('2026-12-16T06:00:00.000Z').getTime())).toBe('10:00');
    expect(codeCountdown(expires, new Date('2026-12-16T06:09:31.000Z').getTime())).toBe('00:29');
  });
  it('null setelah kedaluwarsa', () => {
    expect(codeCountdown(expires, new Date('2026-12-16T06:10:00.000Z').getTime())).toBeNull();
    expect(codeCountdown(expires, new Date('2026-12-16T06:11:00.000Z').getTime())).toBeNull();
  });
});

describe('meterPercent', () => {
  const meter = { balance: 1000, todayTokens: 50000, cap: 200000, lastDebitAstac: 1500, lastDebitAt: null, checkedAt: null };
  it('persen pemakaian batas harian, dibatasi 100', () => {
    expect(meterPercent(meter)).toBe(25);
    expect(meterPercent({ ...meter, todayTokens: 250000 })).toBe(100);
    expect(meterPercent({ ...meter, todayTokens: 0 })).toBe(0);
  });
  it('null bila meter belum diketahui', () => {
    expect(meterPercent(null)).toBeNull();
    expect(meterPercent(undefined)).toBeNull();
    expect(meterPercent({ ...meter, todayTokens: null })).toBeNull();
  });
});

describe('tariffText', () => {
  it('menyebut tarif, minimum, batas harian, dan bonus', () => {
    const text = tariffText({ tokensPerAstac: 4, minChargeAstac: 1500, capTokens: 200000, bonusAstac: 500 });
    expect(text).toContain('4 token per ASTAC');
    expect(text).toContain('1.500 ASTAC');
    expect(text).toContain('200.000 token');
    expect(text).toContain('500 ASTAC');
  });
});

describe('kunci form ASTA Free', () => {
  const freeAgent: Agent = {
    id: 'free1',
    handle: '@asta-free',
    displayName: 'ASTA Free',
    hue: 152,
    kind: 'api',
    status: 'online',
    aiState: 'idle',
    model: 'deepseek-flash',
    brainType: 'openai-compat',
    permissionLevel: 3,
    source: 'astac-free',
    card: {
      skills: [],
      tags: ['astac', 'gratis'],
      capabilities: ['streaming', 'tools', 'handoff', 'memory', 'web', 'files', 'code'],
      description: 'Agent gratis berbahan ASTAC.',
      soul: '',
      instructions: '',
      guardrails: '',
    },
    tokensToday: 0,
    astac: { balance: 248500, todayTokens: 150, cap: 200000, lastDebitAstac: 1500, lastDebitAt: null, checkedAt: null },
  };

  it('nama + handle + izin nonaktif, persona tetap dapat diubah', () => {
    const out = renderToString(<AgentConfigForm agent={freeAgent} onSave={() => {}} saving={false} />);
    expect(out).toContain('Nama ASTA Free terkunci.');
    expect(out).toContain('Handle ASTA Free terkunci.');
    expect(out).toContain('ASTA Free terkunci pada level 3 dengan tools web, file, dan kode.');
    expect(out).toContain('Web');
    expect(out).toContain('File');
    expect(out).toContain('Kode');
    expect(out).toContain('kuota 30 pencarian + 60 baca/hari');
    expect(out).toContain('kuota 20/hari, level izin ≥3');
    const disabled = out.match(/disabled=""/g) ?? [];
    // nama + handle + select izin + 8 checkbox kapabilitas
    expect(disabled.length).toBeGreaterThanOrEqual(11);
    // Soul/Instruksi/Guardrail tetap tampil sebagai persona yang dapat diubah.
    expect(out).toContain('Soul');
    expect(out).toContain('Instruksi');
    expect(out).toContain('Guardrail');
    expect(out).toContain('Simpan konfigurasi');
  });

  it('agent biasa tidak terkunci', () => {
    const normal: Agent = { ...freeAgent, source: null, displayName: 'Sinta', handle: '@sinta' };
    const out = renderToString(<AgentConfigForm agent={normal} onSave={() => {}} saving={false} />);
    expect(out).not.toContain('terkunci');
  });
});
