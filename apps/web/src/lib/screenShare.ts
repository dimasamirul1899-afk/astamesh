export interface QualityPreset {
  id: string;
  label: string;
  width: number;
  height: number;
  frameRate: number;
  maxBitrate: number;
}

export const QUALITY_PRESETS: QualityPreset[] = [
  { id: 'hemat', label: 'Hemat · 720p', width: 1280, height: 720, frameRate: 15, maxBitrate: 800_000 },
  { id: 'seimbang', label: 'Seimbang · 1080p', width: 1920, height: 1080, frameRate: 30, maxBitrate: 2_500_000 },
  { id: 'tajam', label: 'Tajam · 1080p60', width: 1920, height: 1080, frameRate: 60, maxBitrate: 6_000_000 },
];

export interface StreamStats {
  fps: number;
  bitrateKbps: number;
  width: number;
  height: number;
  rttMs: number | null;
  path: 'relay' | 'direct' | 'unknown';
}

interface RtpStat {
  type: string;
  kind?: string;
  framesPerSecond?: number;
  bytesReceived?: number;
  frameWidth?: number;
  frameHeight?: number;
  timestamp?: number;
  state?: string;
  nominated?: boolean;
  currentRoundTripTime?: number;
  localCandidateId?: string;
  candidateType?: string;
}

/** Ringkas getStats() menjadi angka yang ditampilkan ke penonton. */
export function summarizeStats(report: Iterable<RtpStat>, prev: { bytes: number; at: number } | null, now: number): { stats: StreamStats; sample: { bytes: number; at: number } } {
  let fps = 0;
  let bytes = 0;
  let width = 0;
  let height = 0;
  let rttMs: number | null = null;
  let path: StreamStats['path'] = 'unknown';
  const candidates = new Map<string, RtpStat>();
  const stats = [...report];
  for (const s of stats) if (s.type === 'local-candidate') candidates.set((s as { id?: string }).id ?? '', s);
  for (const s of stats) {
    if (s.type === 'inbound-rtp' && s.kind === 'video') {
      fps = Math.round(s.framesPerSecond ?? 0);
      bytes = s.bytesReceived ?? 0;
      width = s.frameWidth ?? 0;
      height = s.frameHeight ?? 0;
    }
    if (s.type === 'candidate-pair' && (s.state === 'succeeded' || s.nominated)) {
      if (typeof s.currentRoundTripTime === 'number') rttMs = Math.round(s.currentRoundTripTime * 1000);
      const local = s.localCandidateId ? candidates.get(s.localCandidateId) : undefined;
      if (local?.candidateType) path = local.candidateType === 'relay' ? 'relay' : 'direct';
    }
  }
  const bitrateKbps = prev && now > prev.at ? Math.round(((bytes - prev.bytes) * 8) / (now - prev.at)) : 0;
  return { stats: { fps, bitrateKbps: Math.max(0, bitrateKbps), width, height, rttMs, path }, sample: { bytes, at: now } };
}

export function formatCountdown(expiresAt: number, now: number): string {
  const left = Math.max(0, Math.floor((expiresAt - now) / 1000));
  const m = Math.floor(left / 60);
  const s = left % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
