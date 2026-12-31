/**
 * plugin-counts.test.ts: plugin.json's description, the always-loaded query skill and CLAUDE.md
 * type corpus counts by hand. Each is checked against the agent manifest here, so a catalogue
 * change that moves a count fails this test until the text is updated with it. The file sizes
 * the skills state are checked here too, against the served files.
 */

import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, it, expect } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const read = (rel: string) => JSON.parse(readFileSync(join(REPO_ROOT, rel), 'utf-8'));

const plugin = read('plugin/.claude-plugin/plugin.json') as { description: string };
const index = read('site/public/api/index.json') as {
  counts: Record<string, number> & { papersBySection: Record<string, number> };
};
const matrix = read('site/public/api/matrix.json') as { methods: unknown[]; areas: unknown[] };
const datasets = read('site/public/api/datasets.json') as {
  inventory: { page: string }[];
  entries: { page: string }[];
};

/** The one capture of `re` in `text`; fails when it matches nowhere or more than once. */
const capture = (text: string, re: RegExp, where: string): string => {
  const all = [...text.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`))];
  if (all.length !== 1) {
    throw new Error(`${where} matches ${re} ${all.length} times, not once; update this test with it`);
  }
  return all[0][1];
};
const count = (re: RegExp): number => Number(capture(plugin.description, re, "plugin.json's description"));

describe('plugin.json description counts', () => {
  it('match the agent manifest', () => {
    expect(count(/(\d+) references/), 'references').toBe(index.counts.papersAllSections);
    expect(count(/across (\d+) methods/), 'methods').toBe(matrix.methods.length);
    expect(count(/(\d+) research areas/), 'research areas').toBe(matrix.areas.length);
    expect(count(/(\d+) software tools/), 'software tools').toBe(index.counts.software);
    expect(count(/(\d+) databases/), 'databases').toBe(index.counts.databases);
    expect(count(/(\d+) datasets/), 'datasets').toBe(index.counts.datasetsTotal);
    const pages = new Set([...datasets.inventory, ...datasets.entries].map((r) => r.page));
    // The pages that hold a dataset, which the description says, not every dataset page (the site counts an empty one too).
    expect(count(/on the (\d+) dataset pages that hold any/), 'dataset pages').toBe(pages.size);
  });
});

describe('file sizes typed into the shipped skills', () => {
  // An installed skill is read long after the files it names have grown, so it states a floor
  // ("over 500 KB") rather than a figure. Each floor is checked against every file its sentence names.
  const SKILLS = [
    'plugin/skills/caail/SKILL.md',
    'plugin-contribute/skills/caail-contribute/SKILL.md',
    'skills/caail-install/SKILL.md',
  ];
  const size = (name: string) => statSync(join(REPO_ROOT, 'site/public/api', name)).size;
  const sentences = (rel: string) =>
    readFileSync(join(REPO_ROOT, rel), 'utf-8').replace(/\s+/g, ' ').split(/(?<=[.:;]) /);

  it.each(SKILLS)('%s states only floors, and each one holds', (rel) => {
    for (const s of sentences(rel).filter((x) => /\d ?[KM]B\b/.test(x))) {
      const floors = [...s.matchAll(/\bover (\d+) KB\b/g)];
      expect(s.match(/\d ?[KM]B\b/g), `a size that is not a floor: ${s}`).toHaveLength(floors.length);
      const files = [...s.matchAll(/`([a-z-]+\.json)`/g)].map((m) => m[1]);
      expect(files.length, `a size naming no file: ${s}`).toBeGreaterThan(0);
      for (const f of files) {
        for (const [, kb] of floors) expect(size(f), `${f}: ${s}`).toBeGreaterThan(Number(kb) * 1000);
      }
    }
  });

  it('finds the floors both skills state, so the check above is reading something', () => {
    for (const rel of SKILLS.slice(0, 2)) {
      expect(sentences(rel).some((s) => /over 500 KB/.test(s)), rel).toBe(true);
    }
  });

  it('sends a reader to index.json to check a fetch, which is a sliver of what it checks', () => {
    expect(sentences(SKILLS[0]).some((s) => s.includes('`index.json` is a few percent of their size'))).toBe(true);
    for (const big of ['papers.json', 'catalog.json']) {
      expect(size('index.json') / size(big), big).toBeLessThan(0.05);
    }
  });
});

describe('llms.txt on the Citation Network', () => {
  it('names both of its edge sets', () => {
    const llms = readFileSync(join(REPO_ROOT, 'site/public/llms.txt'), 'utf-8');
    const line = capture(llms, /^- \[Citation Network\]\([^)]*\): (.*)$/m, 'llms.txt');
    expect(line).toMatch(/shared author/);
    expect(line).toMatch(/cit(es|ation)/);
  });
});

const inFile = (rel: string, re: RegExp): string =>
  capture(readFileSync(join(REPO_ROOT, rel), 'utf-8'), re, rel);
const NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const WORDS: Record<string, number> = Object.fromEntries(NUMBER_WORDS.map((w, i) => [w, i + 1]));
const WORD = NUMBER_WORDS.join('|');

describe('section counts typed into the query skill and CLAUDE.md', () => {
  const bySection = index.counts.papersBySection;
  const refWork = Object.entries(bySection).filter(([s]) => /Reference Work/.test(s));
  const refWorkTotal = refWork.reduce((n, [, v]) => n + v, 0);

  for (const rel of ['plugin/skills/caail/SKILL.md', 'CLAUDE.md']) {
    it(`${rel} matches the manifest`, () => {
      expect(WORDS[inFile(rel, new RegExp(`(?:holds|spans) (${WORD}) sections`))], 'sections').toBe(
        Object.keys(bySection).length,
      );
      expect(Number(inFile(rel, /References`? \((\d+)\)/)), 'References').toBe(bySection.References);
      expect(Number(inFile(rel, /Reviews\s+& Perspectives \((\d+)\)/)), 'Reviews & Perspectives').toBe(
        bySection['Reviews & Perspectives'],
      );
      expect(WORDS[inFile(rel, new RegExp(`\\b(${WORD}) [^()]*?Reference Work\`? sections`))], 'reference-work sections').toBe(
        refWork.length,
      );
      expect(Number(inFile(rel, /Reference Work`? sections \((\d+)\)/)), 'reference works').toBe(refWorkTotal);
      expect(Number(inFile(rel, /"(\d+) papers"/)), 'all sections').toBe(index.counts.papersAllSections);
    });
  }
});
