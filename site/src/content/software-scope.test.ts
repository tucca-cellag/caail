/**
 * software-scope.test.ts: what the Software list holds is worded in one place.
 *
 * `Software.md` lists proprietary tools beside open-source ones, and for a while
 * a dozen files called the whole list open-source. Correcting them missed one,
 * `Primers/AI.md`, because the copies were found by hand
 * (tucca-cellag/caail-planning#568). So the sweep below reads every tracked file
 * and names the ones it leaves out, rather than naming the ones it reads.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SOFTWARE_LICENSING } from './software-scope';

const REPO_DIR = fileURLToPath(new URL('../../../', import.meta.url));
const read = (file: string) => readFileSync(join(REPO_DIR, file), 'utf-8');

/**
 * A phrase calling a set of software open-source and nothing else: "open-source
 * tools", "open-source AI / ML tools", "open-source software". The nouns are
 * plural or uncountable, so "an open-source Python package" (one tool) is left
 * alone, and the lookahead leaves "open-source and proprietary tools" alone.
 */
const OPEN_SOURCE_ONLY =
  /\bopen[- ]sourced?\s+(?!and\s+proprietary\b)(?:[\w/&-]+\s+){0,3}?(?:tools|tooling|software|code|packages|programs|applications|libraries)\b/i;

/** Undo string concatenation, so a phrase split across two source literals still matches. */
const joined = (text: string) => text.replace(/(['"`])\s*\+\s*\1/g, '');

/** Files whose "open-source …" phrases are about something other than the Software list. */
const NOT_SWEPT: Array<[pattern: RegExp, why: string]> = [
  [/^(ResearchAreas|Methods|Datasets)\//, 'curated prose about individual tools and papers'],
  [
    /^(Papers|Software|Databases|OtherResources|FieldReports|Funding|Talks|ReferenceWorks|AwesomeLists)\.md$/,
    "curated entries, each about its own item; Software.md's introduction is checked below",
  ],
  [/^site\/db\/ndjson\//, 'the records those entries are generated from'],
  [/^site\/public\/api\//, 'generated: its wording is checked in the parser that writes it'],
  [/^manuscript\//, 'working material about the literature'],
  [/\.test\.tsx?$|\/fixtures\/|\.fixture\./, 'tests and their fixtures, this file included'],
];

/** The hand-typed copies that cannot import the constant, each with the one line that describes the list. */
const PINNED: Array<[file: string, description: RegExp]> = [
  ['README.md', /^\* \[Software & Code\]\(\.\/Software\.md\):.*$/gm],
  ['CLAUDE.md', /^Software\.md {2,}.*$/gm],
  ['Primers/AI.md', /^\* \[Software\]\(\.\.\/Software\.md\):.*$/gm],
  ['site/public/llms.txt', /^- \[Software\]\(.*$/gm],
  ['site/src/content/docs/software.mdx', /^description: .*$/gm],
];

describe('software-scope', () => {
  it('recognises the wordings that were wrong, and not the ones that are right', () => {
    // Every one of these was published until tucca-cellag/caail-planning#554.
    for (const wrong of [
      'Open-source tools grouped by application area, framed for cell-ag use.',
      'papers and preprints, open-source software, databases, and per-species datasets',
      'Links to open-source tools, code repositories, and specialized algorithms',
      'open-source AI / ML tools grouped by application area',
      'The open-source tools themselves are catalogued under',
      'a method × research-area\n  matrix, open-source\n  software, datasets',
    ]) {
      expect(OPEN_SOURCE_ONLY.test(joined(wrong)), wrong).toBe(true);
    }
    expect(OPEN_SOURCE_ONLY.test(joined("'Open-source ' +\n      'tools and lookup resources'"))).toBe(true);

    for (const right of [
      `Software tools, ${SOFTWARE_LICENSING}, grouped by application area`,
      `${SOFTWARE_LICENSING} software tools`,
      'an open-source Python package for Raman spectroscopy',
      'papers and preprints, software tools, databases',
    ]) {
      expect(OPEN_SOURCE_ONLY.test(joined(right)), right).toBe(false);
    }
  });

  it('is described nowhere as open-source only', () => {
    const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
      cwd: REPO_DIR,
      encoding: 'utf-8',
    })
      .split('\n')
      .filter((f) => f !== '' && !NOT_SWEPT.some(([pattern]) => pattern.test(f)));
    // An empty listing would pass vacuously; the floor only has to catch that.
    expect(files.length).toBeGreaterThan(300);
    const wrong: string[] = [];
    for (const f of files) {
      let text: string;
      try {
        text = read(f);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue; // deleted in a dirty tree
        throw e;
      }
      if (text.includes('\0')) continue; // binary
      const m = joined(text).match(OPEN_SOURCE_ONLY);
      if (m) wrong.push(`${f}: "${m[0].replace(/\s+/g, ' ')}"`);
    }
    expect(wrong, wrong.join('\n')).toEqual([]);
  });

  it.each(PINNED)('%s describes the list as the constant does', (file, description) => {
    const lines = read(file).match(description) ?? [];
    expect(lines, `${file} should have one line describing the Software list`).toHaveLength(1);
    expect(lines[0]).toContain(SOFTWARE_LICENSING);
  });

  it("is what Software.md's own introduction says", () => {
    // Worded for a reader rather than as the phrase, so both halves are checked.
    const intro = read('Software.md').split('\n\n')[1];
    expect(intro).toMatch(/^This library collects /);
    expect(intro.split('. ')[0], 'the sentence saying what the list collects').not.toMatch(OPEN_SOURCE_ONLY);
    for (const half of SOFTWARE_LICENSING.split(' and ')) expect(intro).toContain(half);
  });
});
