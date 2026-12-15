import { describe, expect, it } from 'vitest';
import { MAX_SKILL_DOCS, mergeSkillDocs, parseSkillMarkdown } from '../src/lib/skillDoc';

describe('parseSkillMarkdown', () => {
  it('mengambil nama dari heading pertama', () => {
    const doc = parseSkillMarkdown('apa-aja.md', '# SEO Dasar\n\nIsi skill.');
    expect(doc.name).toBe('SEO Dasar');
    expect(doc.content).toContain('Isi skill.');
  });

  it('fallback ke nama file tanpa ekstensi', () => {
    const doc = parseSkillMarkdown('riset-pasar.md', 'Tanpa heading.');
    expect(doc.name).toBe('riset pasar');
  });
});

describe('mergeSkillDocs', () => {
  it('dokumen baru menimpa nama yang sama dan membuang yang kosong', () => {
    const merged = mergeSkillDocs(
      [{ name: 'SEO', content: 'lama' }, { name: 'Kosong', content: '  ' }],
      [{ name: 'seo', content: 'baru' }, { name: 'Riset', content: 'isi riset' }],
    );
    expect(merged).toEqual([
      { name: 'seo', content: 'baru' },
      { name: 'Riset', content: 'isi riset' },
    ]);
  });

  it('membatasi jumlah dokumen', () => {
    const many = Array.from({ length: MAX_SKILL_DOCS + 3 }, (_, i) => ({ name: `S${i}`, content: 'x' }));
    expect(mergeSkillDocs([], many)).toHaveLength(MAX_SKILL_DOCS);
  });
});
