/**
 * class-page-lists.test.ts: hand-written prose that lists the class pages, held to SPECIES_PAGES so that a new class
 * page cannot leave a list a name short (tucca-cellag/caail-planning#907, rounds 18 and 19 of its review).
 *
 * The lists are found, not named: round 18 checked llms.txt's line alone, and five more like it went unchecked. Any
 * line of the published Markdown or llms.txt naming four or more class pages is taken for a list of them, and must name
 * every one. A line naming fewer is a set of examples ("mammals, birds, fish and more"), which a new page leaves true.
 * On 2026-12-02 every line naming four or more named all six and none named four or five, so the threshold sits in
 * that gap. Datasets/README.md's index table, one class page a row, is held to the same list in both directions.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { SPECIES_PAGES } from './datasets.ts';

/** parser/ → scripts/ → site/ → repo root. */
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** A line naming at least this many class pages is a list of them, not a set of examples. */
const LIST_THRESHOLD = 4;

/**
 * Every Markdown file git would publish, and llms.txt: tracked, or untracked and not ignored, and still on disk.
 * Asking git keeps a gitignored scratch file from failing this locally while CI, which never sees it, stays green.
 */
function sweptFiles(): string[] {
  const listing = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ':(icase)*.md', ':(icase)*.mdx', 'site/public/llms.txt'],
    { cwd: REPO_ROOT, encoding: 'utf-8' },
  );
  return [...new Set(listing.split('\0'))].filter((f) => f && existsSync(join(REPO_ROOT, f))).sort();
}

const names = (line: string, page: string): boolean => new RegExp(`\\b${page}\\b`, 'i').test(line);

describe('lists of the class pages', () => {
  it('name every class page, on any line naming four or more', () => {
    const found: string[] = [];
    const short: string[] = [];
    for (const file of sweptFiles()) {
      readFileSync(join(REPO_ROOT, file), 'utf-8').split('\n').forEach((line, i) => {
        const named = SPECIES_PAGES.filter((page) => names(line, page));
        if (named.length < LIST_THRESHOLD) return;
        found.push(file);
        const missing = SPECIES_PAGES.filter((page) => !named.includes(page));
        if (missing.length) short.push(`${file}:${i + 1} does not name ${missing.join(', ')}`);
      });
    }
    // The repo's landing page and the agent index both carry a list, so finding neither means the sweep read nothing.
    expect(found).toEqual(expect.arrayContaining(['README.md', 'site/public/llms.txt']));
    expect(short).toEqual([]);
  });

  it("are Datasets/README.md's class-page index, row for row", () => {
    const readme = readFileSync(join(REPO_ROOT, 'Datasets', 'README.md'), 'utf-8');
    const section = readme.split(/^## /m).find((s) => s.startsWith('Cell-ag class pages\n'));
    expect(section, 'Datasets/README.md has a "## Cell-ag class pages" section').toBeDefined();
    const rows = [...section!.matchAll(/^\| \[[^\]]+\]\(\.\/([^)]+)\.md\) \|/gm)].map((m) => m[1]);
    expect(rows.sort()).toEqual([...SPECIES_PAGES].sort());
  });
});
