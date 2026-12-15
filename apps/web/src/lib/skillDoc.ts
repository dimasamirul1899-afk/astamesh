export interface SkillDoc {
  name: string;
  content: string;
}

export const MAX_SKILL_DOC_CHARS = 20_000;
export const MAX_SKILL_DOCS = 10;

/** Nama skill dari heading `#` pertama; fallback nama file tanpa ekstensi. */
export function parseSkillMarkdown(filename: string, text: string): SkillDoc {
  const heading = text.match(/^#\s+(.+)$/m)?.[1]?.trim();
  const fromFile = filename.replace(/\.(md|markdown)$/i, '').replace(/[-_]+/g, ' ').trim();
  return { name: heading || fromFile || 'Skill tanpa nama', content: text.trim() };
}

/** Gabungkan skill nama-saja dan skill dokumen; dokumen menang saat nama sama. */
export function mergeSkillDocs(existing: SkillDoc[], incoming: SkillDoc[]): SkillDoc[] {
  const byName = new Map<string, SkillDoc>();
  for (const doc of [...existing, ...incoming]) {
    const key = doc.name.trim().toLowerCase();
    if (!key || !doc.content.trim()) continue;
    byName.set(key, { name: doc.name.trim(), content: doc.content.trim() });
  }
  return [...byName.values()].slice(0, MAX_SKILL_DOCS);
}
