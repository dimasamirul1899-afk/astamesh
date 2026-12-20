// Section Jadwal pada detail agent (v0.23.0): render awal, pemetaan
// formulir → payload API, dan label status riwayat.
import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { Agent } from '../src/lib/types';

vi.mock('../src/lib/store', () => ({
  useStore: () => ({
    rooms: [{ id: 'r1', name: 'Ruang Kerja', kind: 'room', memberIds: ['a1'] }],
    toast: () => {},
    client: {
      listSchedules: async () => [],
      createSchedule: async () => ({}),
      updateSchedule: async () => ({}),
      deleteSchedule: async () => {},
      runScheduleNow: async () => ({ run: { status: 'fired' }, schedule: null }),
      listScheduleRuns: async () => [],
    },
  }),
}));

import { ScheduleSection, formToInput, type FormState } from '../src/components/ScheduleSection';
import { schedulesText } from '../src/lib/schedules-i18n';

const agent: Agent = {
  id: 'a1',
  handle: '@sinta',
  displayName: 'Sinta',
  hue: 200,
  kind: 'api',
  status: 'online',
  aiState: 'idle',
  model: 'mock',
  brainType: 'mock',
  permissionLevel: 3,
  card: { skills: [], tags: [], capabilities: [], description: '', soul: '', instructions: '', guardrails: '' },
  tokensToday: 0,
};

describe('ScheduleSection', () => {
  it('render awal menampilkan tombol Buat jadwal', () => {
    const out = renderToString(<ScheduleSection agent={agent} />);
    expect(out).toContain('Buat jadwal');
  });

  it('formToInput mingguan membawa hari + jam + zona waktu', () => {
    const f: FormState = {
      name: ' Laporan ', prompt: ' Buat laporan ', roomId: 'r1', pattern: 'weekly',
      timeOfDay: '08:30', weekdays: [1, 3], intervalMinutes: 60,
      runAtLocal: '', timezone: 'Asia/Jakarta', endsAtLocal: '',
    };
    const input = formToInput(f);
    expect(input.name).toBe('Laporan');
    expect(input.prompt).toBe('Buat laporan');
    expect(input.pattern).toBe('weekly');
    expect(input.timeOfDay).toBe('08:30');
    expect(input.weekdays).toEqual([1, 3]);
    expect(input.timezone).toBe('Asia/Jakarta');
    expect(input.endsAt).toBeNull();
  });

  it('formToInput interval tidak membawa jam/hari', () => {
    const f: FormState = {
      name: 'Pantau', prompt: 'Pantau harga', roomId: 'r1', pattern: 'interval',
      timeOfDay: '08:30', weekdays: [1], intervalMinutes: 120,
      runAtLocal: '', timezone: 'Asia/Makassar', endsAtLocal: '2030-01-01T00:00',
    };
    const input = formToInput(f);
    expect(input.intervalMinutes).toBe(120);
    expect(input.timeOfDay).toBeUndefined();
    expect(input.weekdays).toBeUndefined();
    expect(input.endsAt).toBe(new Date('2030-01-01T00:00').toISOString());
  });

  it('label status riwayat lengkap id/en', () => {
    for (const status of ['fired', 'skipped_overlap', 'skipped_paused', 'skipped_missed', 'failed', 'agent_missing', 'room_missing', 'owner_missing', 'completed_once']) {
      expect(schedulesText.id.status[status]).toBeTruthy();
      expect(schedulesText.en.status[status]).toBeTruthy();
    }
  });
});
