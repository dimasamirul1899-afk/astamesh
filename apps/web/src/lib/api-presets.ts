/**
 * Preset penyedia API untuk otak OpenAI-compat.
 *
 * Preset hanya mengisi Endpoint + Model bawaan di form agent; engine
 * tetap memakai jalur OpenAI-compat yang sama untuk semua preset.
 * Qwen berjalan lewat endpoint OpenAI-compatible Alibaba Cloud Model
 * Studio (DashScope): base internasional di bawah, akun region Beijing
 * memakai host dashscope.aliyuncs.com dengan path yang sama.
 */

export type ApiPreset = 'manual' | 'deepseek' | 'qwen' | 'openai';

export interface ApiPresetDef {
  endpoint: string;
  /** Model bawaan saat preset dipilih; kosong = biarkan isian user. */
  model: string;
  /** Saran model untuk datalist; user bebas mengetik model lain. */
  models: string[];
  /** Catatan singkat yang tampil di bawah pilihan preset. */
  hint?: string;
}

export const API_PRESETS: Record<Exclude<ApiPreset, 'manual'>, ApiPresetDef> = {
  deepseek: {
    endpoint: 'https://api.deepseek.com',
    model: 'deepseek-flash',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
  },
  qwen: {
    endpoint: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    model: 'qwen3.7-plus',
    models: ['qwen3.7-plus', 'qwen3.8-max', 'qwen3-coder-plus', 'qwen3-coder-flash', 'qwen3.7-flash'],
    hint: 'Endpoint internasional Alibaba Cloud Model Studio. Akun region Beijing: ganti host menjadi dashscope.aliyuncs.com. API key dari konsol Model Studio (DASHSCOPE_API_KEY).',
  },
  openai: {
    endpoint: 'https://api.openai.com/v1',
    model: '',
    models: [],
  },
};

/** Nilai Endpoint/Model yang diterapkan saat preset dipilih. */
export function presetValues(preset: ApiPreset): { endpoint?: string; model?: string } {
  if (preset === 'manual') return {};
  const def = API_PRESETS[preset];
  return {
    endpoint: def.endpoint,
    ...(def.model ? { model: def.model } : {}),
  };
}

/** Saran model datalist untuk preset aktif (kosong untuk manual/openai). */
export function presetModels(preset: ApiPreset): string[] {
  return preset === 'manual' ? [] : API_PRESETS[preset].models;
}

/** Placeholder kolom Model mengikuti model bawaan preset bila ada. */
export function presetModelPlaceholder(preset: ApiPreset): string {
  const model = preset === 'manual' ? '' : API_PRESETS[preset].model;
  return model || 'Contoh: gpt-6.1-sol';
}

export function presetHint(preset: ApiPreset): string | undefined {
  return preset === 'manual' ? undefined : API_PRESETS[preset].hint;
}

/**
 * Kenali preset dari Base URL tersimpan (form edit agent). Host Qwen
 * mencakup dashscope-intl/dashscope-us/dashscope.aliyuncs.com serta
 * domain workspace *.maas.aliyuncs.com.
 */
export function detectPreset(baseUrl: string): ApiPreset {
  const url = baseUrl.toLowerCase();
  if (url.includes('deepseek.com')) return 'deepseek';
  if (url.includes('dashscope') || url.includes('maas.aliyuncs.com')) return 'qwen';
  if (url.includes('api.openai.com')) return 'openai';
  return 'manual';
}
