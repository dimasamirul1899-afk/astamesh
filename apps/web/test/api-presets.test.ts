import { describe, expect, it } from 'vitest';
import { detectPreset, presetHint, presetModelPlaceholder, presetModels, presetValues } from '../src/lib/api-presets';

describe('presetValues', () => {
  it('qwen fills the DashScope compatible-mode endpoint and a default model', () => {
    const values = presetValues('qwen');
    expect(values.endpoint).toBe('https://dashscope-intl.aliyuncs.com/compatible-mode/v1');
    expect(values.model).toBe('qwen3.7-plus');
  });

  it('deepseek keeps its previous endpoint and model', () => {
    expect(presetValues('deepseek')).toEqual({ endpoint: 'https://api.deepseek.com', model: 'deepseek-flash' });
  });

  it('openai sets only the endpoint, manual sets nothing', () => {
    expect(presetValues('openai')).toEqual({ endpoint: 'https://api.openai.com/v1' });
    expect(presetValues('manual')).toEqual({});
  });
});

describe('presetModels', () => {
  it('qwen suggestions include the coder line for builder agents', () => {
    expect(presetModels('qwen')).toContain('qwen3-coder-plus');
    expect(presetModels('qwen')).toContain('qwen3.7-plus');
  });

  it('manual and openai have no datalist suggestions', () => {
    expect(presetModels('manual')).toEqual([]);
    expect(presetModels('openai')).toEqual([]);
  });
});

describe('detectPreset', () => {
  it('recognizes Qwen hosts: international, Beijing, and workspace domains', () => {
    expect(detectPreset('https://dashscope-intl.aliyuncs.com/compatible-mode/v1')).toBe('qwen');
    expect(detectPreset('https://dashscope.aliyuncs.com/compatible-mode/v1')).toBe('qwen');
    expect(detectPreset('https://ws-123.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1')).toBe('qwen');
  });

  it('recognizes deepseek and openai, falls back to manual', () => {
    expect(detectPreset('https://api.deepseek.com')).toBe('deepseek');
    expect(detectPreset('https://api.openai.com/v1')).toBe('openai');
    expect(detectPreset('http://127.0.0.1:11434/v1')).toBe('manual');
    expect(detectPreset('')).toBe('manual');
  });
});

describe('placeholder and hint', () => {
  it('qwen placeholder is its default model and the hint names the Beijing host', () => {
    expect(presetModelPlaceholder('qwen')).toBe('qwen3.7-plus');
    expect(presetHint('qwen')).toContain('dashscope.aliyuncs.com');
  });

  it('manual keeps the generic placeholder and no hint', () => {
    expect(presetModelPlaceholder('manual')).toBe('Contoh: gpt-6.1-sol');
    expect(presetHint('manual')).toBeUndefined();
  });
});
