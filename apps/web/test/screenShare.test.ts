import { describe, expect, it } from 'vitest';
import { QUALITY_PRESETS, formatCountdown, summarizeStats } from '../src/lib/screenShare';

describe('summarizeStats', () => {
  it('menghitung fps, bitrate, resolusi, RTT, dan jalur relay', () => {
    const report = [
      { type: 'inbound-rtp', kind: 'video', framesPerSecond: 29.7, bytesReceived: 1_250_000, frameWidth: 1920, frameHeight: 1080 },
      { type: 'local-candidate', id: 'c1', candidateType: 'relay' },
      { type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.042, localCandidateId: 'c1' },
    ];
    const { stats } = summarizeStats(report as never, { bytes: 250_000, at: 1000 }, 2000);
    expect(stats).toEqual({ fps: 30, bitrateKbps: 8000, width: 1920, height: 1080, rttMs: 42, path: 'relay' });
  });

  it('tanpa sampel sebelumnya bitrate nol dan jalur unknown', () => {
    const { stats } = summarizeStats([{ type: 'inbound-rtp', kind: 'video', bytesReceived: 10 }] as never, null, 1000);
    expect(stats.bitrateKbps).toBe(0);
    expect(stats.path).toBe('unknown');
  });
});

describe('formatCountdown', () => {
  it('memformat sisa waktu m:ss', () => {
    expect(formatCountdown(125_000, 0)).toBe('2:05');
    expect(formatCountdown(0, 5000)).toBe('0:00');
  });
});

describe('QUALITY_PRESETS', () => {
  it('preset terurut dari hemat ke tajam', () => {
    expect(QUALITY_PRESETS.map((p) => p.id)).toEqual(['hemat', 'seimbang', 'tajam']);
    expect(QUALITY_PRESETS[2].maxBitrate).toBeGreaterThan(QUALITY_PRESETS[0].maxBitrate);
  });
});
