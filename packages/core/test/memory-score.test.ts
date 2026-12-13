import { describe, expect, it } from 'vitest';
import { bm25ToRelevance, keywordRelevance, recencyScore, scoreMemoryItem } from '../src/memory-score.js';

const NOW = Date.parse('2026-12-14T00:00:00Z');

describe('recencyScore', () => {
  it('fresh item scores ~1, old item decays', () => {
    expect(recencyScore('2026-12-14T00:00:00Z', null, NOW)).toBeCloseTo(1, 5);
    const weekOld = recencyScore('2026-12-07T00:00:00Z', null, NOW);
    expect(weekOld).toBeLessThan(0.5);
    expect(weekOld).toBeGreaterThan(0);
  });
  it('last access refreshes recency', () => {
    const s = recencyScore('2026-12-01T00:00:00Z', '2026-12-14T00:00:00Z', NOW);
    expect(s).toBeCloseTo(1, 5);
  });
});

describe('scoreMemoryItem', () => {
  it('relevance dominates, importance breaks ties', () => {
    const relevant = scoreMemoryItem({ createdAt: '2026-12-13T00:00:00Z', importance: 5, relevance: 0.9, now: NOW });
    const irrelevant = scoreMemoryItem({ createdAt: '2026-12-14T00:00:00Z', importance: 10, relevance: 0.1, now: NOW });
    expect(relevant).toBeGreaterThan(irrelevant);
    const important = scoreMemoryItem({ createdAt: '2026-12-13T00:00:00Z', importance: 10, relevance: 0.5, now: NOW });
    const trivial = scoreMemoryItem({ createdAt: '2026-12-13T00:00:00Z', importance: 1, relevance: 0.5, now: NOW });
    expect(important).toBeGreaterThan(trivial);
  });
  it('clamps relevance and importance ranges', () => {
    const s = scoreMemoryItem({ createdAt: '2026-12-14T00:00:00Z', importance: 99, relevance: 5, now: NOW });
    expect(s).toBeLessThanOrEqual(0.5 + 3 + 2);
  });
});

describe('bm25ToRelevance', () => {
  it('more negative bm25 → higher relevance', () => {
    expect(bm25ToRelevance(-5)).toBeGreaterThan(bm25ToRelevance(-1));
    expect(bm25ToRelevance(0)).toBeCloseTo(0.5, 5);
  });
});

describe('keywordRelevance', () => {
  it('counts term overlap', () => {
    expect(keywordRelevance('harga token pln', 'harga token pln naik')).toBe(1);
    expect(keywordRelevance('harga token pln', 'cuaca cerah')).toBe(0);
  });
});
