/**
 * site-config.test.ts — the deployed origin and base are written in exactly one
 * place (site-config.ts), and that place is what Astro deploys with.
 *
 * The sweep is the check, not the docstring: a hand-typed copy of the origin
 * or the `/caail` base anywhere in site code fails here, because the last
 * attempt to derive "every remaining copy" missed four of them by searching
 * from memory rather than from the tree.
 *
 * Files that cannot import site-config.ts (static assets, a TOML config, a
 * plain-node script) are pinned instead: each must contain the value derived
 * from it, so changing site-config.ts fails here and names every file to edit.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { findCorpusDateLine } from '../../scripts/parser/llms-corpus-date.js';
import {
  isUnderBase,
  REPO_BLOB_BASE,
  REPO_BRANCH,
  REPO_RAW_BASE,
  REPO_SLUG,
  REPO_TREE_BASE,
  REPO_URL,
  repoRawBase,
  RETIRED_BASES,
  RETIRED_ORIGINS,
  SEARCH_CONSOLE_TOKENS,
  SITE_BASE,
  SITE_ORIGIN,
  SITE_URL,
} from './site-config';

const SITE_DIR = fileURLToPath(new URL('../../', import.meta.url));
const REPO_DIR = fileURLToPath(new URL('../../../', import.meta.url));

/** Every base code must not hand-type: the current one (when non-empty) and every retired one. */
const SWEPT_BASES = [SITE_BASE, ...RETIRED_BASES].filter((b) => b !== '');
const SWEPT_ORIGINS = [SITE_ORIGIN, ...RETIRED_ORIGINS];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const anyOf = (values: string[]) => new RegExp(values.map(escapeRe).join('|'));
// A base as the FIRST path segment of a URL, wherever the URL starts: after a
// quote, after an interpolation (`localhost:${PORT}/caail/`), or after a host
// ('https://host/caail'). A later segment that happens to be spelled the same
// (the repo name tucca-cellag/caail, the Slack workspace /t/caail) is not a copy
// of the base; repo coordinates are tucca-cellag/caail-planning#373.
const firstSegmentRe = (bases: string[]) =>
  new RegExp(
    `(?:['"\`}]|(?:localhost|[\\w-]+\\.[a-z]{2,})(?::\\d+)?)(?:${bases.map(escapeRe).join('|')})(?=[/'"\`)\\s]|$)`,
  );
const originRe = anyOf(SWEPT_ORIGINS);
const baseRe = firstSegmentRe(SWEPT_BASES);
/**
 * The repository wherever a coordinate names it: the slug on its own, or under
 * either host that serves it, since both URL forms contain the slug. Derived
 * from REPO_SLUG, so a rename moves the sweep with the value.
 *
 * **The boundary is the whole rule.** Without it the pattern matches anything
 * whose path merely starts with the slug, and the sibling planning repository
 * is exactly that: `tucca-cellag/caail-planning#373` and
 * `https://github.com/tucca-cellag/caail-planning/issues/373` are ticket
 * references written throughout, not coordinates. Refusing a following word
 * character or hyphen leaves those alone, and leaves the `<owner>/<repo>/<ref>`
 * placeholder `frozen-api.ts` documents alone too, while still reaching a bare
 * slug a reader is told to copy. Round 1 of tucca-cellag/caail-planning#373
 * found the unbounded form reporting a planning URL as a copy, against this
 * docstring's own claim, with the test passing because its negative case
 * exercised only the bare ticket-reference form, without a host.
 *
 * A `#` is excluded for the same reason and is the measured half: the
 * cross-repository issue reference `tucca-cellag/caail#159` is written
 * throughout, the reliability register alone carrying several, while a
 * coordinate ending in a fragment (`github.com/<slug>#readme`) appears nowhere
 * in the repository. The boundary refuses the form that occurs and keeps the
 * one that does not.
 */
const repoCoordRe = new RegExp(`${escapeRe(REPO_SLUG)}(?![\\w#-])`);

/**
 * Files allowed to spell the origin or base out in code, each for a reason a
 * derived value cannot serve.
 */
const ALLOWED: Record<string, string> = {
  'src/content/site-config.ts': 'the one definition, of the repository coordinates as well as the site address',
  'scripts/favicons.mjs': 'a one-off generator run with plain `node`, which cannot import TypeScript (pinned below)',
  'src/content/docs/privacy.mdx': 'reader-facing disclosure prose naming where the site is published',
};

/**
 * Static copies, repo-relative, each with the derived value it must contain: every
 * non-Markdown file in the repo that names the deployed site and cannot import
 * site-config.ts. Markdown prose (skills, READMEs, CLAUDE.md) is documentation and
 * is not pinned. The e2e specs are not swept either: they assert rendered hrefs,
 * so a base change already fails them by name.
 */
const PINNED: Array<[file: string, mustContain: string]> = [
  ['site/public/robots.txt', SITE_URL],
  ['site/public/llms.txt', SITE_URL],
  ['site/public/site.webmanifest', `"start_url": "${SITE_BASE}/"`],
  ['site/lighthouserc.json', `"http://localhost:4321${SITE_BASE}/"`],
  ['site/scripts/favicons.mjs', `start_url: '${SITE_BASE}/'`],
  ['workers/events/wrangler.toml', `ALLOWED_ORIGIN = "${SITE_ORIGIN}"`],
  ['workers/events/src/index.test.ts', `'${SITE_ORIGIN}'`],
  ['workers/events/scripts/burst.sh', SITE_ORIGIN],
  ['workers/ask/wrangler.toml', `ALLOWED_ORIGIN = "${SITE_ORIGIN}"`],
  ['workers/ask/src/test-env.ts', `'${SITE_ORIGIN}'`],
  ['.claude-plugin/marketplace.json', SITE_URL],
  ['plugin/.claude-plugin/plugin.json', SITE_URL],
  ['plugin-contribute/.claude-plugin/plugin.json', SITE_URL],
  ['.github/ISSUE_TEMPLATE/config.yml', SITE_URL],
  ['.github/ISSUE_TEMPLATE/entry-correction.yml', SITE_URL],
  ['.claude/skills/caail-pr-wrapup/ship-pr.sh', `PAGES_BASE="${SITE_ORIGIN}${SITE_BASE}"`],
  // The repository's own coordinates, in the static files that name them.
  ['CITATION.cff', `url: "${REPO_URL}"`],
  ['CITATION.cff', `repository-code: "${REPO_URL}"`],
  ['plugin/.claude-plugin/plugin.json', `"repository": "${REPO_URL}"`],
  ['plugin-contribute/.claude-plugin/plugin.json', `"repository": "${REPO_URL}"`],
  ['site/public/llms.txt', `(${REPO_URL})`],
  ['site/public/llms.txt', `${REPO_RAW_BASE}/site/public/api/`],
];

/**
 * Pinned files that carry a corpus-date line, which `pnpm parse` writes from SITE_URL. The pin
 * checks only the hand-typed lines: that line always contains SITE_URL, so it would let the pin
 * pass with every hand-typed link stale.
 */
const CORPUS_DATED = new Set(['site/public/llms.txt']);

const pinnedTexts = new Map<string, string>();

/** A pinned file's text, read on first use and shared by every test that checks it. */
function pinnedText(file: string): string {
  let text = pinnedTexts.get(file);
  if (text === undefined) pinnedTexts.set(file, (text = readFileSync(join(REPO_DIR, file), 'utf-8')));
  return text;
}

/**
 * A pinned file's hand-typed text: the file without its corpus-date line, if it carries one.
 * `findCorpusDateLine` throws when a corpus-dated file has no such line or two, so the
 * exclusion cannot drift into setting aside nothing.
 */
function handTyped(file: string): string {
  const text = pinnedText(file);
  if (!CORPUS_DATED.has(file)) return text;
  const lines = text.split('\n');
  const dated = findCorpusDateLine(lines, file);
  return lines.filter((_, i) => i !== dated).join('\n');
}

describe('site-config', () => {
  it('sweeps with patterns that can both match and miss', () => {
    // An empty base alternative would make baseRe match every quote character,
    // and the sweeps below would then fail on everything or, inverted, pass on
    // nothing. Pin both directions so neither can happen silently.
    expect(SWEPT_BASES.length).toBeGreaterThan(0);
    for (const b of SWEPT_BASES) {
      expect(baseRe.test(`href="${b}/papers/"`)).toBe(true);
      expect(baseRe.test(`fetch('https://example.org${b}/api')`)).toBe(true);
    }
    for (const o of SWEPT_ORIGINS) expect(originRe.test(`'${o}/x'`)).toBe(true);
    expect(baseRe.test(`href="/papers/"`)).toBe(false);
    expect(baseRe.test(`'${REPO_URL}'`)).toBe(false);
    expect(originRe.test(`'https://example.org/'`)).toBe(false);
  });

  it('sweeps the repository coordinates with a pattern that can both match and miss', () => {
    // Matches every shape a hand-typed copy takes.
    for (const u of [REPO_URL, REPO_BLOB_BASE, REPO_TREE_BASE, REPO_RAW_BASE]) {
      expect(repoCoordRe.test(`'${u}/x'`), u).toBe(true);
    }
    // It also reaches a bare slug, which is what a reader is told to copy.
    expect(repoCoordRe.test(`{ t: '${REPO_SLUG}', copy: true }`)).toBe(true);
    // And misses what looks like a copy and is not. The planning repository is
    // the case that matters, in both the forms it is written in: an unbounded
    // pattern matches each of them, which is what round 1 found.
    expect(repoCoordRe.test('// see tucca-cellag/caail-planning#373')).toBe(false);
    expect(repoCoordRe.test(`const u = 'https://github.com/tucca-cellag/caail-planning/issues/373';`)).toBe(false);
    expect(repoCoordRe.test(`'https://raw.githubusercontent.com/<owner>/<repo>/<ref>/site/public/api/'`)).toBe(false);
    expect(repoCoordRe.test(`'https://github.com/tucca-cellag'`)).toBe(false);
    expect(repoCoordRe.test(`'https://github.com/someone/else'`)).toBe(false);
    expect(repoCoordRe.test(`'https://github.com/tucca-cellag/caailx'`)).toBe(false);
    // The measured false positive: an issue reference on this repository.
    expect(repoCoordRe.test(`    tickets: ['${REPO_SLUG}#159'],`)).toBe(false);
  });

  it('composes every coordinate from the slug and the branch', () => {
    expect(REPO_URL).toBe(`https://github.com/${REPO_SLUG}`);
    expect(REPO_BLOB_BASE).toBe(`${REPO_URL}/blob/${REPO_BRANCH}`);
    expect(REPO_TREE_BASE).toBe(`${REPO_URL}/tree/${REPO_BRANCH}`);
    expect(REPO_RAW_BASE).toBe(repoRawBase(REPO_SLUG));
    // The ref is what lets frozen-api.ts build a tag's mirror from this one rule.
    expect(repoRawBase(REPO_SLUG, 'v1.1.0')).toBe(`https://raw.githubusercontent.com/${REPO_SLUG}/v1.1.0`);
  });

  it('decides what lies under a base at a segment boundary', () => {
    for (const p of ['/caail', '/caail/', '/caail/x/', '/caail?t=a', '/caail#m']) expect(isUnderBase(p, '/caail')).toBe(true);
    for (const p of ['/caailx', '/caailx/', '/x/caail/', '/']) expect(isUnderBase(p, '/caail')).toBe(false);
  });

  it('lists each Search Console token once, as a bare token', () => {
    const tokens = SEARCH_CONSOLE_TOKENS;
    expect(tokens.length).toBeGreaterThan(0);
    expect(new Set(tokens).size).toBe(tokens.length);
    // Catches pasting the whole <meta ... content="..."> Search Console shows.
    for (const t of tokens) expect(t).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('composes SITE_URL from the origin and base', () => {
    expect(SITE_URL).toBe(`${SITE_ORIGIN}${SITE_BASE}/`);
  });

  it('is what astro.config.mjs deploys with', () => {
    const cfg = readFileSync(join(SITE_DIR, 'astro.config.mjs'), 'utf-8');
    expect(cfg).toMatch(/from '\.\/src\/content\/site-config\.ts'/);
    expect(cfg).toMatch(/\bsite:\s*SITE_ORIGIN\b/);
    expect(cfg).toMatch(/\bbase:\s*SITE_BASE\b/);
  });

  /**
   * Every site source file the sweeps read: tracked AND untracked-but-not-ignored,
   * so a new file is checked before it is committed. Shared by the two sweeps
   * below rather than listed twice, since a file set written out twice drifts in
   * one of them (tucca-cellag/caail-planning#1027).
   */
  const sweptSiteFiles = (): string[] =>
    execFileSync(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard', 'src', 'scripts', 'astro.config.mjs', 'playwright.config.ts'],
      { cwd: SITE_DIR, encoding: 'utf-8' },
    )
      .split('\n')
      // .mdx is prose, where `*` starts a list item rather than a comment; it has
      // its own check below.
      .filter((f) => /\.(ts|tsx|mjs|js|astro|css)$/.test(f) && !/\.test\.tsx?$/.test(f) && !(f in ALLOWED));

  /**
   * Each line of each swept file that matches, with its location. Only whole
   * comment lines are skipped: they may explain the value. Trailing comments are
   * scanned with the code, which errs toward reporting rather than toward missing
   * a copy.
   */
  function sweep(files: string[], matches: (line: string) => boolean): string[] {
    const offenders: string[] = [];
    for (const f of files) {
      readFileSync(join(SITE_DIR, f), 'utf-8')
        .split('\n')
        .forEach((line, i) => {
          const t = line.trim();
          if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return;
          if (matches(line)) offenders.push(`${f}:${i + 1}: ${t}`);
        });
    }
    return offenders;
  }

  it('is the only place site code spells out the origin or the base', () => {
    const files = sweptSiteFiles();
    // An empty file list would pass vacuously; the tree has well over a hundred.
    expect(files.length).toBeGreaterThan(100);
    const offenders = sweep(files, (line) => originRe.test(line) || baseRe.test(line));
    expect(offenders, offenders.join('\n')).toEqual([]);
  });

  it("is the only place site code spells out the repository's coordinates", () => {
    // The defect this closes: the blob base, the raw mirror, the setup tabs' raw
    // base and the repository links in the hero, footer, changelog link and
    // Starlight social row were each typed by hand, so a rename or a transfer
    // would have updated some and left the rest stale with nothing failing
    // (tucca-cellag/caail-planning#373). A GitHub rename redirects, which is why
    // this went unnoticed; a transfer to another owner does not.
    const files = sweptSiteFiles();
    expect(files.length).toBeGreaterThan(100);
    const offenders = sweep(files, (line) => repoCoordRe.test(line));
    expect(offenders, offenders.join('\n')).toEqual([]);
  });

  it('is the base every MDX page links under', () => {
    // Markdown links in MDX are not base-rewritten, so each spells the base out.
    // They cannot import it; instead every root-relative link must start with the
    // current base and with no retired one, so changing site-config.ts fails here
    // and names each page. At a domain root the first half holds for every
    // root-relative link, so the retired-base half is what still catches a copy.
    const pages = execFileSync(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard', 'src/content/docs'],
      { cwd: SITE_DIR, encoding: 'utf-8' },
    )
      .split('\n')
      .filter((f) => f.endsWith('.mdx'));
    expect(pages.length).toBeGreaterThan(5);
    const bad: string[] = [];
    let seen = 0;
    for (const f of pages) {
      const text = readFileSync(join(SITE_DIR, f), 'utf-8');
      for (const m of text.matchAll(/\]\((\/[^)\s]*)|href="(\/[^"]*)"/g)) {
        const target = m[1] ?? m[2];
        if (target.startsWith('//')) continue; // protocol-relative, not site-relative
        seen++;
        const retired = RETIRED_BASES.some((b) => isUnderBase(target, b));
        if (!target.startsWith(`${SITE_BASE}/`) || retired) bad.push(`${f}: ${target}`);
      }
      const origin = f in ALLOWED ? null : text.match(originRe);
      if (origin) bad.push(`${f}: spells out ${origin[0]}`);
    }
    expect(seen).toBeGreaterThan(0);
    expect(bad).toEqual([]);
  });

  it('is the repository every MDX page links to', () => {
    // An MDX page's GitHub links are Markdown, so they cannot import the slug and
    // are spelled out; `sweptSiteFiles` reads only code extensions and so cannot
    // see them. Instead every link under this owner must name the CURRENT
    // repository, so a rename or a transfer fails here and names each page rather
    // than 404ing a reader-facing link silently. Round 1 of
    // tucca-cellag/caail-planning#373 found 14 such links across 9 pages, under a
    // test whose name claimed to cover them.
    const owner = REPO_SLUG.split('/')[0];
    const pages = execFileSync(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard', 'src/content/docs'],
      { cwd: SITE_DIR, encoding: 'utf-8' },
    )
      .split('\n')
      .filter((f) => f.endsWith('.mdx'));
    expect(pages.length).toBeGreaterThan(5);
    const ownerRe = new RegExp(`github\\.com/${escapeRe(owner)}/[A-Za-z0-9._-]+`, 'g');
    const bad: string[] = [];
    let seen = 0;
    for (const f of pages) {
      for (const m of readFileSync(join(SITE_DIR, f), 'utf-8').matchAll(ownerRe)) {
        seen++;
        if (m[0] !== `github.com/${REPO_SLUG}`) bad.push(`${f}: ${m[0]}`);
      }
    }
    // An owner that appears in no page would pass vacuously; it is in nine.
    expect(seen).toBeGreaterThan(10);
    expect(bad, bad.join('\n')).toEqual([]);
  });

  it('is the branch every MDX page links a repository file on', () => {
    // REPO_BRANCH exists so "main" is one value, and the slug sweeps above
    // cannot see the branch at all: a `/blob/main/` link whose repository comes
    // from an interpolation (`${agentIndex.canonical}/blob/main/LICENSE`) has no
    // slug literal in it. A default-branch rename would 404 every one of those
    // links with every other check clean. Round 2 of
    // tucca-cellag/caail-planning#373; round 3 widened it past `/blob/`, since
    // `/tree/`, `/raw/` and a raw-mirror link name a ref the same way and the
    // raw form escapes the sibling slug sweep too, whose pattern is anchored on
    // `github.com/<owner>/`.
    const pages = execFileSync(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard', 'src/content/docs'],
      { cwd: SITE_DIR, encoding: 'utf-8' },
    )
      .split('\n')
      .filter((f) => f.endsWith('.mdx'));
    const refRe = /(?:\/(?:blob|tree|raw)\/|raw\.githubusercontent\.com\/[^/\s)'"`]+\/[^/\s)'"`]+\/)([^/\s)'"`]+)\//g;
    const bad: string[] = [];
    let seen = 0;
    for (const f of pages) {
      for (const m of readFileSync(join(SITE_DIR, f), 'utf-8').matchAll(refRe)) {
        seen++;
        if (m[1] !== REPO_BRANCH) bad.push(`${f}: ref ${m[1]}`);
      }
    }
    // Snapshot of 2026-12-17: 12 refs across 8 pages, all `/blob/`. Reprint it
    // with `git -C site ls-files src/content/docs` piped through the same
    // pattern; the floor below only has to catch a listing that found none, and
    // a snapshot is not an assertion. An earlier comment here said eleven, from
    // counting grep's LINES rather than its matches, which is the hand-typed
    // figure beside a derived one that this repo keeps paying for.
    expect(seen).toBeGreaterThan(8);
    expect(bad, bad.join('\n')).toEqual([]);
  });

  it('is the repository and branch the shipped skills fetch from', () => {
    // These are Markdown and cannot import the slug, and unlike a README they
    // are INSTALLED: an agent carrying the query skill fetches these URLs at
    // run time. A transfer to another owner does not redirect, which is this
    // change's whole rationale, so a stale URL here is a broken skill in every
    // installation. Only one of the 21 was pinned before round 2 of
    // tucca-cellag/caail-planning#373 (`agent-api-guide.test.ts` asserts the
    // query skill names the index endpoint), which left twenty to go stale.
    // Derived from git rather than listed, so a fourth installed skill is covered
    // the day it lands: the `caail-hooks` plugin the root CLAUDE.md records as
    // planned (tucca-cellag/caail-planning#194) would otherwise sit outside a
    // hand-typed array with the `seen` floor still satisfied by the existing
    // URLs, which is how an omission hides. Round 3 of
    // tucca-cellag/caail-planning#373.
    const skills = execFileSync(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard', 'plugin', 'plugin-contribute', 'skills'],
      { cwd: REPO_DIR, encoding: 'utf-8' },
    )
      .split('\n')
      .filter((f) => f.endsWith('SKILL.md'));
    expect(skills.length).toBeGreaterThan(2);
    // Both hosts, not just the raw one. The same skills hand-type the issue
    // tracker and the repository home, and the worked `issues/new?template=…`
    // URL an agent copies at run time is one of them: `contribute-form.ts`
    // checks that line's query parameters and never its host, so on a transfer
    // every installed contributor's suggestion would still be composed against
    // the old owner's tracker. Round 3.
    const rawRe = /raw\.githubusercontent\.com\/([^/\s)'"`]+\/[^/\s)'"`]+)\/([^/\s)'"`]+)\//g;
    const homeRe = /https:\/\/github\.com\/([^/\s)'"`]+\/[^/\s)'"`]+)/g;
    const bad: string[] = [];
    let seen = 0;
    for (const f of skills) {
      const text = readFileSync(join(REPO_DIR, f), 'utf-8');
      for (const m of text.matchAll(rawRe)) {
        seen++;
        if (m[1] !== REPO_SLUG) bad.push(`${f}: raw mirror names ${m[1]}`);
        if (m[2] !== REPO_BRANCH) bad.push(`${f}: raw mirror on branch ${m[2]}`);
      }
      for (const m of text.matchAll(homeRe)) {
        seen++;
        if (m[1] !== REPO_SLUG) bad.push(`${f}: links ${m[1]}`);
      }
    }
    // Snapshot of 2026-12-17: 21 raw-mirror URLs and 3 under github.com, across
    // the three skills git lists. The floor only has to catch a listing that
    // found none.
    expect(seen).toBeGreaterThan(15);
    expect(bad, bad.join('\n')).toEqual([]);
  });

  it('matches every static copy that cannot import it', () => {
    // A corpus-dated file with no corpus-date line throws in handTyped, failing this test.
    const stale = PINNED.filter(([file, want]) => !handTyped(file).includes(want));
    expect(stale.map(([f, want]) => `${f} should contain ${want}`)).toEqual([]);
  });

  it('leaves no retired origin anywhere in the repository', () => {
    // PINNED covers the files that must carry the new value; this covers every
    // other copy, the committed API JSON and the catalog NDJSON it is built from
    // included. A retired host also counts without its scheme, as prose writes it,
    // except straight after a slash: there it is a repository name inside a GitHub
    // path, and the org site's repository is named after its old host.
    const KEEP: Record<string, string> = {
      'site/src/content/site-config.ts': 'the list of retired origins itself',
      'site/HANDOFF-M2.md': 'a record of the M2 launch, true of the site it describes',
    };
    const retiredRe = new RegExp(
      RETIRED_ORIGINS.map((o) => `${escapeRe(o)}|(?<![\\w/.-])${escapeRe(new URL(o).host)}(?![\\w.-])`).join('|'),
    );
    const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
      cwd: REPO_DIR,
      encoding: 'utf-8',
    })
      .split('\n')
      .filter((f) => f !== '' && !(f in KEEP));
    // An empty list would pass vacuously. 509 files on 2026-09-30 (git ls-files); the
    // floor only has to catch a listing that silently returned nothing.
    expect(files.length).toBeGreaterThan(400);
    const left: string[] = [];
    for (const f of files) {
      let text: string;
      try {
        text = readFileSync(join(REPO_DIR, f), 'utf-8');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue; // deleted in a dirty tree
        throw e;
      }
      if (text.includes('\0')) continue; // binary
      const m = text.match(retiredRe);
      if (m) left.push(`${f}: ${m[0]}`);
    }
    expect(left, left.join('\n')).toEqual([]);
  });

  it('leaves no retired value in a static copy', () => {
    // Containing the new value is not enough: a file with two URLs can gain the
    // new one and keep the old, and at a domain root the base-derived pins are
    // short enough ("/") to be contained by almost anything.
    const retiredOriginRe = anyOf(RETIRED_ORIGINS);
    const retiredBaseRe = firstSegmentRe(RETIRED_BASES);
    const left = PINNED.flatMap(([file]) =>
      pinnedText(file)
        .split('\n')
        .flatMap((line, i) =>
          retiredOriginRe.test(line) || retiredBaseRe.test(line) ? [`${file}:${i + 1}: ${line.trim()}`] : [],
        ),
    );
    expect(left, left.join('\n')).toEqual([]);
  });
});
