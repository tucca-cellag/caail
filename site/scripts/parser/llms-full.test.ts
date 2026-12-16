/**
 * llms-full.test.ts — the public/llms-full.txt full-text agent index.
 *
 * Verifies the source list (CLAUDE.md excluded, README first) and that the
 * concatenated text is non-trivial and carries a per-file delimiter for the
 * key canonical sources.
 *
 * The coverage block checks the list against the REPO rather than against
 * itself. The older delimiter test iterated `llmsFullSources()`, so a file
 * missing from the list was also missing from the expectations, and
 * `Taxonomy.md` and `AIAgentsFoundationModels.md` were left out of the served
 * text for months with every test green.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, it, expect } from 'vitest';

import { CAAIL_PAGES } from '../../src/content/caail-pages.js';
import { CANONICAL_SOURCES } from '../../src/content/canonical-sources.js';
import { isExcludedFromCorpus, isPublishedMarkdown } from '../../src/lib/canonical-files.js';
import { nonAbsoluteMarkdownTargets } from './agent-api.js';
import { corpusDateNote } from './llms-corpus-date.js';
import { buildLlmsFullText, llmsFullSection, llmsFullSources } from './llms-full.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
/** A fixed corpus date, so the build under test depends on neither git nor the clock. */
const CORPUS_DATE = '2026-01-02';
const SITE_DOCS = 'site/src/content/docs';

/**
 * The site page renders a canonical file the full text carries. The per-item
 * figures it adds on top (license tiers, citation counts, topic tags, GitHub
 * stars, depending on the page) are in no carried file, and are not claimed to be.
 */
const SHELL =
  'renders a canonical file the full text carries; the per-item figures it adds (license tiers, citation counts, topic tags, stars) are in no carried file';
/**
 * The site page is an interactive view over figures computed at build time,
 * several from data the canonical Markdown does not hold at all. The full text
 * carries the items, not these per-item figures.
 */
const DERIVED =
  'an interactive view over build-time figures, several (citation counts, license tiers, topic tags) from data no carried file holds';
/** Loaded by an agent as instructions; the library is what it reads. */
const SKILL = 'a Claude Code skill, loaded as instructions rather than read as library content';

/**
 * Published files deliberately kept out of llms-full.txt, each with its reason.
 * A key ending in `/` covers everything under that directory.
 *
 * Every Markdown file git would publish must be in `llmsFullSources()` or
 * covered here, so a new page, or a new directory of them, fails until someone
 * decides. `site/` is deliberately not a key: a prefix that broad would let a
 * new prose page under the site's docs default to absent, which is the failure
 * this list exists to stop. The same goes for every directory key, so keep
 * each one as narrow as the files it describes.
 *
 * "Fails" means any run of this suite. CI runs it only on the paths `test.yml`
 * runs its suites on, so a PR adding Markdown outside them (a new top-level
 * directory, say) merges without it and the next PR that does run it goes red.
 */
const LEFT_OUT: Record<string, string> = {
  'CODE_OF_CONDUCT.md': 'conduct rules for contributors, not library content',
  'DESIGN.md': "the website's design system",
  'GLOSSARY.md':
    "mostly notes for maintainers, which would crowd an agent's context; the reader-facing part (the two subject axes and how they pair) is in Taxonomy.md, which the full text carries",
  // The only key spanning a whole top-level directory: everything under .claude/
  // is maintainer tooling.
  '.claude/': 'rules, skills and reviewer agents for maintaining the repository',
  'plugin/skills/': SKILL,
  'plugin-contribute/skills/': SKILL,
  'skills/caail-install/': SKILL,
  'site/README.md': "the website's developer guide",
  'site/HANDOFF-M2.md': 'a handoff note from building the website',
  'site/public/setup.md': 'a generated copy of skills/caail-install/SKILL.md, served at its own URL',
  'site/scripts/parser/fixtures/': 'parser test fixtures',
  'site/scripts/parser/taxonomy.fixture.md': 'a parser test fixture',
  'site/scripts/parser/taxonomy.collision.fixture.md': 'a parser test fixture',
  'site/scripts/parser/taxonomy.unknown-axis.fixture.md': 'a parser test fixture',
  'site/scripts/parser/taxonomy.unserved.fixture.md': 'a parser test fixture',
  'site/src/assets/tucca/README.md': "notes on the website's TUCCA logo files",
  [`${SITE_DOCS}/about.mdx`]:
    "a guide to the website's navigation; README.md, which the full text carries, describes the library itself",
  [`${SITE_DOCS}/privacy.mdx`]: "the website's data practices, not library content",
  [`${SITE_DOCS}/index.mdx`]: 'the homepage, assembled from components',
  [`${SITE_DOCS}/cite.mdx`]: 'README.md, which the full text carries, gives the same citation',
  [`${SITE_DOCS}/report.mdx`]: 'a form for reporting a wrong entry',
  [`${SITE_DOCS}/agent-api.mdx`]:
    'describes the agent API for people: its counts, dates and endpoint notes are read from api/index.json, and its terms and guidance restate that manifest and the install and query skills, all of which agents read directly',
  [`${SITE_DOCS}/awesome-lists.mdx`]: SHELL,
  [`${SITE_DOCS}/databases.mdx`]: SHELL,
  [`${SITE_DOCS}/field-reports.mdx`]: SHELL,
  [`${SITE_DOCS}/software.mdx`]: SHELL,
  [`${SITE_DOCS}/talks.mdx`]: SHELL,
  [`${SITE_DOCS}/papers/explorer.mdx`]: SHELL,
  [`${SITE_DOCS}/papers/reviews.mdx`]: SHELL,
  [`${SITE_DOCS}/primers/ai.mdx`]: SHELL,
  [`${SITE_DOCS}/primers/cell-ag.mdx`]: SHELL,
  [`${SITE_DOCS}/papers/network.mdx`]:
    'an interactive graph over author and citation data no carried file holds; its note on how edges are built is not carried, since inlining the page would inline its component markup too',
  [`${SITE_DOCS}/by-the-numbers.mdx`]: DERIVED,
  [`${SITE_DOCS}/citations.mdx`]: DERIVED,
  [`${SITE_DOCS}/licenses.mdx`]: DERIVED,
  [`${SITE_DOCS}/topics.mdx`]: DERIVED,
};

/** True when the LEFT_OUT key `key` covers the repo-relative `file`. */
function covers(key: string, file: string): boolean {
  return key.endsWith('/') ? file.startsWith(key) : file === key;
}

/**
 * Markdown by extension, in any case. Deliberately wider than
 * `isPublishedMarkdown`, which is case-sensitive to match the loader: GitHub
 * still renders a `FAQ.MD` or a `.markdown` file, so the walk has to see one
 * and fail on it rather than let it default to absent.
 */
const MARKDOWN_PATHSPECS = [':(icase)*.md', ':(icase)*.mdx', ':(icase)*.markdown'];

/**
 * Not excluded by name: the same `isExcludedFromCorpus` that
 * `isPublishedMarkdown` asks, so the walk and `llmsFullSources()` agree on which
 * NAMES are kept out. They deliberately disagree on extensions (see
 * MARKDOWN_PATHSPECS), which is how a `Foo.MD` reaches the walk as undecided.
 * The name rule is exact, so a differently cased `Claude.md` passes both and
 * would be inlined; the "excludes CLAUDE.md" test below refuses it.
 */
function isPublishable(file: string): boolean {
  return !isExcludedFromCorpus(file.split('/').pop() ?? file);
}

let publishedCache: string[] | undefined;

/**
 * Every Markdown file git would publish: tracked, or untracked and not
 * ignored, and still on disk. Asking git rather than walking the disk keeps a
 * gitignored scratch file at the root (an audit report, say) from failing this
 * locally while CI, which never sees it, stays green. The disk check drops a
 * file deleted with `rm` but not yet `git rm`, which git still lists and
 * `llmsFullSources()` no longer reads. Lazy, so a missing work tree fails the
 * tests that need it rather than the collection of this file.
 */
function publishedMarkdown(): string[] {
  if (!publishedCache) {
    let listing: string;
    try {
      listing = execFileSync(
        'git',
        ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...MARKDOWN_PATHSPECS],
        { cwd: REPO_ROOT, encoding: 'utf-8' },
      );
    } catch (err) {
      throw new Error(
        `llms-full coverage asks git which files are published and needs a git work tree at ${REPO_ROOT}: ${String(err)}`,
      );
    }
    // A Set, because during a merge conflict git lists an unmerged path once
    // per stage, and a file reported three times reads as three problems.
    publishedCache = [...new Set(listing.split('\0'))]
      .filter((f) => f && isPublishable(f) && existsSync(join(REPO_ROOT, f)))
      .sort();
  }
  return publishedCache;
}

let sourcesCache: string[] | undefined;
let textCache: string | undefined;

/**
 * `llmsFullSources()` and `buildLlmsFullText()`, computed on first use inside a
 * test rather than while the file is collected. Both read the canonical
 * directories, and a throw during collection aborts every test in this file
 * instead of failing the one that names the cause.
 */
function sources(): string[] {
  return (sourcesCache ??= llmsFullSources());
}
function fullText(): string {
  return (textCache ??= buildLlmsFullText(REPO_ROOT, CORPUS_DATE));
}

describe('llmsFullSources coverage, checked against the repo', () => {
  const carried = (): Set<string> => new Set(sources());

  it('carries every Markdown file git would publish, or says why not', () => {
    const inText = carried();
    const undecided = publishedMarkdown().filter(
      (f) => !inText.has(f) && !Object.keys(LEFT_OUT).some((k) => covers(k, f)),
    );
    expect(undecided).toEqual([]);
  });

  it('carries every page the site renders from a canonical file, with no exception', () => {
    const inText = carried();
    // README.md is the converse case: in the full text, but rendered by no loader.
    expect(CAAIL_PAGES.missingTopLevelSources([...inText])).toEqual([]);
    // The loader's own rule, so a `Foo.MD` (which it never renders) is left to
    // the walk above to report as undecided rather than named here as a page.
    const inLoaderDirs = publishedMarkdown().filter(
      (f) =>
        isPublishedMarkdown(f) &&
        CANONICAL_SOURCES.dirs.some((d) => f.startsWith(`${d}/`) && !f.slice(d.length + 1).includes('/')),
    );
    expect(inLoaderDirs.filter((f) => !inText.has(f))).toEqual([]);
  });

  it('keeps every exclusion current: it matches a published file, and none it matches is carried', () => {
    const inText = carried();
    const files = publishedMarkdown();
    const stale = Object.keys(LEFT_OUT).filter((k) => {
      const matched = files.filter((f) => covers(k, f));
      return matched.length === 0 || matched.some((f) => inText.has(f));
    });
    expect(stale).toEqual([]);
  });
});

describe('llmsFullSources', () => {
  it('includes the core canonical files', () => {
    for (const f of ['README.md', 'Papers.md', 'Software.md', 'Databases.md', 'CONTRIBUTING.md']) {
      expect(sources()).toContain(f);
    }
  });

  it('includes dataset and research-area pages', () => {
    expect(sources()).toContain('Datasets/Mammals.md');
    expect(sources()).toContain('ResearchAreas/Bioprocess.md');
  });

  it('excludes CLAUDE.md agent-instruction files, in any case', () => {
    // Case-insensitive on purpose: `isPublishedMarkdown` drops only the exact
    // name, so a `Claude.md` beside the pages would otherwise be served.
    expect(sources().filter((s) => /(^|\/)claude\.md$/i.test(s))).toEqual([]);
  });

  it('orders each directory with README first', () => {
    const datasets = sources().filter((s) => s.startsWith('Datasets/'));
    expect(datasets[0]).toBe('Datasets/README.md');
  });
});

describe('buildLlmsFullText', () => {
  // The build resolves every page's links (tucca-cellag/caail-planning#810), about as much
  // work as the fixtures `budgets.ts` lists, and the link check parses the whole text once
  // more. Both are done once here, under the hook budget, rather than charged to whichever
  // test happens to run first, which is where they timed out under a loaded full suite.
  let relative: string[] = [];
  beforeAll(() => {
    relative = nonAbsoluteMarkdownTargets(fullText(), { page: true });
  });

  it('is substantial (full library, not a stub)', () => {
    expect(fullText().length).toBeGreaterThan(50_000);
  });

  it('starts with the agent-facing header', () => {
    expect(fullText().startsWith('# CAAIL — Cellular Agriculture AI Library (full canonical text)')).toBe(
      true,
    );
  });

  it('dates its header with the corpus date it is given', () => {
    const header = fullText().split('\n# ===== ')[0]!;
    expect(header).toContain(corpusDateNote(CORPUS_DATE, 'llms-full.txt'));
  });

  it('carries a per-file delimiter for each source', () => {
    for (const rel of sources()) {
      expect(fullText()).toContain(`# ===== ${rel} =====`);
    }
  });

  it('contains real canonical content (Papers references section)', () => {
    expect(fullText()).toContain('## References');
  });

  it('serves every Markdown link target as an absolute URL (tucca-cellag/caail-planning#810)', () => {
    // An agent fetching this one file off-site resolves a page-relative link against the
    // file's own URL, where `../Papers.md#193` is a 404.
    expect(relative).toEqual([]);
  });
});

describe('llmsFullSection', () => {
  const section = (rel: string, body: string) => llmsFullSection(rel, body);
  const CURATION = 'site/src/content/docs/curation.mdx';

  it("resolves a site page's fragment and relative links against the page's own route, as a browser does", () => {
    expect(section(CURATION, 'See [the roadmap](#6-roadmap) and [privacy](../privacy/).\n'))
      .toContain('See [the roadmap](https://caail.tufts.edu/curation/#6-roadmap) and [privacy](https://caail.tufts.edu/privacy/).');
  });

  it("refuses a site page's link under a retired base, which would publish as a 404", () => {
    expect(() => section(CURATION, '[old](/caail/taxonomy/)\n')).toThrow(/llms-full: site\/src\/content\/docs\/curation\.mdx: link target "\/caail\/taxonomy\/"/);
  });

  it('refuses a link to a file git does not track: a wrong case, a gitignored file, a missing page', () => {
    for (const target of ['./license', './site/src/content/data/papers.json', './NoSuchPage.md']) {
      expect(() => section('README.md', `[x](${target})\n`), target).toThrow(`llms-full: README.md: link target "${target}"`);
    }
  });

  it('serves an image from a repo file raw, and keeps a query on a repo file', () => {
    expect(section('README.md', '![card](./site/public/og.png)\n'))
      .toContain('![card](https://github.com/tucca-cellag/caail/blob/main/site/public/og.png?raw=true)');
    expect(section('README.md', '[cite](./CITATION.cff?plain=1)\n'))
      .toContain('[cite](https://github.com/tucca-cellag/caail/blob/main/CITATION.cff?plain=1)');
  });

  it('says an HTML href is checked and never rewritten when it refuses one', () => {
    expect(() => section('README.md', '<a href="./Papers.md">matrix</a>\n'))
      .toThrow(/llms-full: README\.md: link target "\.\/Papers\.md".*an HTML href or src is checked, never rewritten/);
  });

  it('resolves each link from its own page as the site resolves it, leaving the rest as written', () => {
    expect(section('README.md', 'See [the matrix](./Papers.md) and [Birds data](./Datasets/Birds.md) here.\n'))
      .toContain('See [the matrix](https://caail.tufts.edu/papers/explorer/) and [Birds data](https://caail.tufts.edu/datasets/birds/) here.');
    expect(section('Datasets/Birds.md', '[Papers.md #193](../Papers.md#193)\n'))
      .toContain('[Papers.md #193](https://github.com/tucca-cellag/caail/blob/main/Papers.md#193)');
  });

  it("resolves a fragment against its own page, which the file's URL is not", () => {
    expect(section('Papers.md', '[Cosenza et al. 2022](#3)\n'))
      .toContain('[Cosenza et al. 2022](https://github.com/tucca-cellag/caail/blob/main/Papers.md#3)');
  });

  it("makes a site page's root-relative link its site route, not a repository path", () => {
    expect(section('site/src/content/docs/curation.mdx', 'See [the taxonomy](/taxonomy/).\n'))
      .toContain('See [the taxonomy](https://caail.tufts.edu/taxonomy/).');
  });

  it('makes a link to a repository file that is no page its GitHub blob, and a directory its tree', () => {
    expect(section('README.md', '[MIT](./LICENSE)\n')).toContain('[MIT](https://github.com/tucca-cellag/caail/blob/main/LICENSE)');
    expect(section('README.md', '[the data](./Datasets)\n')).toContain('[the data](https://github.com/tucca-cellag/caail/tree/main/Datasets)');
  });

  it('refuses a reference definition, which the concatenated file would share across every page', () => {
    expect(() => section('README.md', '[matrix][m]\n\n[m]: ./Papers.md\n'))
      .toThrow(/llms-full: README\.md: a reference definition \(\[m\]: \.\/Papers\.md\) would be shared/);
  });

  it('refuses a link with no path, rather than serving its directory, in a page under a subdirectory', () => {
    for (const target of ['#', '?plain=1']) {
      expect(() => section('Datasets/Birds.md', `[x](${target})\n`), target).toThrow(`llms-full: Datasets/Birds.md: link target "${target}"`);
    }
  });

  it('gives a directory written with its slash and no README its tree too', () => {
    expect(section('README.md', '[f](./site/scripts/parser/fixtures/)\n'))
      .toContain('[f](https://github.com/tucca-cellag/caail/tree/main/site/scripts/parser/fixtures)');
  });

  it('refuses a footnote definition, which the concatenated file would share as it would a reference', () => {
    expect(() => section('README.md', 'A claim.[^1]\n\n[^1]: Its source.\n'))
      .toThrow(/llms-full: README\.md: a footnote definition \(\[\^1\]\) would be shared/);
  });

  it("resolves a site page's links against its frontmatter slug, and refuses a path that is no slug", () => {
    expect(section(CURATION, '---\ntitle: Curation\nslug: methods/curation\n---\n\n[r](#a)\n'))
      .toContain('[r](https://caail.tufts.edu/methods/curation/#a)');
    expect(() => section('site/src/content/docs/Odd Name.mdx', '[r](#a)\n')).toThrow(/llms-full: site\/src\/content\/docs\/Odd Name\.mdx: link target "#a"/);
  });

  it("refuses a site page's link that a backslash sends to another host", () => {
    expect(() => section(CURATION, '[x](/\\example.org/p)\n')).toThrow(/llms-full: site\/src\/content\/docs\/curation\.mdx: link target/);
  });

  it('fails, naming the page, on a target it cannot make absolute', () => {
    expect(() => section('README.md', '[gone](./no-such-file.txt)\n'))
      .toThrow('llms-full: README.md: link target "./no-such-file.txt" cannot be made absolute');
    expect(() => section('README.md', '[out](../../outside.md)\n')).toThrow(/llms-full: README\.md: link target "\.\.\/\.\.\/outside\.md"/);
  });
});
