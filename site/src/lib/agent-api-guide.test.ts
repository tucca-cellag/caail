import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import agentIndex from '../../public/api/index.json';
import { codeSegments, firstSentence, guideEndpoints, proseList, rawApiBase } from './agent-api-guide';

const QUERY_SKILL = fileURLToPath(new URL('../../../plugin/skills/caail/SKILL.md', import.meta.url));
/** The install guide, which `pnpm parse` republishes as `public/setup.md`. */
const INSTALL_SKILL = fileURLToPath(new URL('../../../skills/caail-install/SKILL.md', import.meta.url));
const PAGE = fileURLToPath(new URL('../content/docs/agent-api.mdx', import.meta.url));

describe('firstSentence', () => {
  it('stops at the first sentence end', () => {
    expect(firstSentence('Full records. Large file.')).toBe('Full records.');
    expect(firstSentence('Is it here? Yes.')).toBe('Is it here?');
  });

  it('does not stop inside parentheses, code spans or a number', () => {
    expect(firstSentence('Filter by page (e.g. "Cow"). Then more.')).toBe('Filter by page (e.g. "Cow").');
    expect(firstSentence('Read `a. b` first. Then more.')).toBe('Read `a. b` first.');
    expect(firstSentence('OpenAPI 3.1 description. Then more.')).toBe('OpenAPI 3.1 description.');
  });

  it('returns text with no sentence end whole', () => {
    expect(firstSentence('  no full stop here  ')).toBe('no full stop here');
  });
});

describe('guideEndpoints', () => {
  it('lifts a START HERE lead out of the summary', () => {
    const [e] = guideEndpoints([{ path: 'x.json', use: 'START HERE for papers. Every reference, one row. More.' }]);
    expect(e).toEqual({
      path: 'x.json',
      startHere: 'papers',
      summary: 'Every reference, one row.',
      use: 'START HERE for papers. Every reference, one row. More.',
    });
  });

  it('marks nothing as a start point when the note has no lead', () => {
    const [e] = guideEndpoints([{ path: 'y.json', use: 'Full records. Large.' }]);
    expect(e.startHere).toBeNull();
    expect(e.summary).toBe('Full records.');
  });

  // The page renders these from the committed manifest, so its wording is what has to
  // read well. A summary that ends mid-parenthesis or mid-code-span is the shape a
  // misread boundary takes.
  const endpoints = guideEndpoints(agentIndex.endpoints);

  it.each(endpoints.map((e) => [e.path, e] as const))('reads a whole sentence from %s', (_path, e) => {
    expect(e.summary.length).toBeGreaterThan(20);
    expect(e.summary).toMatch(/[.!?]$/);
    expect(e.summary).not.toMatch(/^START HERE/);
    expect(e.summary.split('`').length % 2, 'unbalanced code span').toBe(1);
    expect((e.summary.match(/\(/g) ?? []).length).toBe((e.summary.match(/\)/g) ?? []).length);
  });

  it('keeps every manifest endpoint, in order, and finds at least one start point', () => {
    expect(endpoints.map((e) => e.path)).toEqual(agentIndex.endpoints.map((e) => e.path));
    expect(endpoints.filter((e) => e.startHere !== null).length).toBeGreaterThan(0);
  });
});

describe('codeSegments', () => {
  it('splits backtick spans into code', () => {
    expect(codeSegments('read `versionNote` first')).toEqual([
      { code: false, text: 'read ' },
      { code: true, text: 'versionNote' },
      { code: false, text: ' first' },
    ]);
  });

  it('leaves text with an unmatched backtick as prose', () => {
    expect(codeSegments('a ` b')).toEqual([{ code: false, text: 'a ` b' }]);
  });
});

describe('proseList', () => {
  it('joins without a serial comma', () => {
    expect(proseList([])).toBe('');
    expect(proseList(['a'])).toBe('a');
    expect(proseList(['a', 'b'])).toBe('a and b');
    expect(proseList(['a', 'b', 'c'])).toBe('a, b and c');
  });
});

describe('the /agent-api/ page prose', () => {
  // The page reads its facts from the manifest, but its prose names a few files where it
  // explains how they are used. Those names are typed by hand, so each must still be an
  // endpoint the manifest lists: a renamed file fails here rather than leaving the page
  // pointing an agent's reader at a file that no longer exists.
  const listed = new Set(agentIndex.endpoints.map((e) => e.path));
  // A name in a code span, or the target of a link into the API directory.
  const namedFiles = (text: string) =>
    [...text.matchAll(/`([\w.-]+\.json)`|\(\/api\/([\w.-]+\.json)\)/g)].map((m) => m[1] ?? m[2]);
  const unlisted = (text: string) => namedFiles(text).filter((f) => !listed.has(f));

  it('names only files the manifest lists', () => {
    const text = readFileSync(PAGE, 'utf-8');
    expect(namedFiles(text).length, 'the page names no file, so this check would be vacuous').toBeGreaterThan(0);
    expect(unlisted(text)).toEqual([]);
  });

  it('would catch a file the manifest does not list', () => {
    expect(unlisted('read `index.json`, then `no-such-file.json`')).toEqual(['no-such-file.json']);
    expect(unlisted('[the shapes](/api/openapi.json), [gone](/api/gone.json)')).toEqual(['gone.json']);
  });
});

describe('the /agent-api/ page terms', () => {
  // The page's Terms section is prose, so each of its claims is tied here to the file it
  // restates. If the install guide stops saying one of these, or the page does, this fails
  // and names which, rather than the two drifting apart in silence.
  // Whitespace collapsed first: both files are hand-wrapped Markdown, and the guide breaks
  // its lines inside these terms.
  const words = (file: string) => readFileSync(file, 'utf-8').replace(/\s+/g, ' ').toLowerCase();

  // CAAIL sets no rate limit, but GitHub Pages and raw.githubusercontent.com serve the files
  // and set their own. A bare "no rate limit" reads as a promise no host makes, so every
  // one must say whose limit it is, and the hosts' limits must be named as applying.
  const flatNoRateLimits = (text: string) => text.match(/\bno rate[ -]?limits?\b(?! of (?:its|caail's) own\b)/g) ?? [];
  const saysOwnNoRateLimit = (text: string) => /\bno rate[ -]?limits? of (?:its|caail's) own\b/.test(text);
  const saysHostLimitsApply = (text: string) => /\bhosts?\b[^.]*\blimits?\b[^.]*\bappl(?:y|ies)\b/.test(text);

  it('states the same access terms as the install guide', () => {
    const files = [
      ['install guide', words(INSTALL_SKILL)],
      ['page', words(PAGE)],
    ] as const;
    for (const [name, text] of files) {
      for (const term of ['no account', 'no authentication']) {
        expect(text, `the ${name} no longer says "${term}"`).toContain(term);
      }
      expect(saysOwnNoRateLimit(text), `the ${name} no longer says CAAIL sets no rate limit of its own`).toBe(true);
      expect(flatNoRateLimits(text), `the ${name} says "no rate limit" without saying it is CAAIL's own`).toEqual([]);
      expect(saysHostLimitsApply(text), `the ${name} no longer says the hosts' own limits apply`).toBe(true);
    }
  });

  it('would catch a bare "no rate limit" or a missing word on the hosts', () => {
    expect(flatNoRateLimits('no account, no rate limit and no server')).toEqual(['no rate limit']);
    expect(flatNoRateLimits("caail sets no rate limit of its own; no rate limit of caail's own")).toEqual([]);
    expect(saysHostLimitsApply("caail sets no rate limit of its own (the hosts' own limits apply)")).toBe(true);
    expect(saysHostLimitsApply('caail sets no rate limit of its own.')).toBe(false);
  });

  // The page names one address in the manifest as GitHub's rather than CAAIL's, and says
  // GitHub rate-limits it, so the no-rate-limit term is not read as covering it.
  it('calls rate-limited a GitHub API address the manifest itself says GitHub rate-limits', () => {
    expect(new URL(agentIndex.repositoryActivity.url).host).toBe('api.github.com');
    expect(agentIndex.repositoryActivity.use).toContain('GitHub rate-limits unauthenticated requests');
  });

  // The license item quotes the manifest's own sentence and adds nothing to it. CAAIL takes
  // no position on what anyone may do with the works it indexes (CLAUDE.md, "Licenses"),
  // so wording of the page's own about what a license covers, whose it is or what it
  // permits is a claim the manifest does not make. Read from the page source, where the
  // quote is the `{agentIndex.license}` expression and the LICENSE link is a bare pointer.
  const OWN_LICENSE_CLAIM =
    /\b(?:govern\w*|may|must|can|cannot|permit\w*|allow\w*|grant\w*|entitle\w*|use[sd]?|using|released|keeps?|own|belongs?|appl(?:y|ies)|covers?|curation|classif\w*|summar\w*|named)\b/gi;
  const ownLicenseClaims = (item: string) =>
    (item.replace('{agentIndex.license}', '').replace(/<a\b[^>]*>|<\/a>/g, '').match(OWN_LICENSE_CLAIM) ?? []).map((w) =>
      w.toLowerCase(),
    );

  it("states the license in the manifest's words alone", () => {
    const items = readFileSync(PAGE, 'utf-8')
      .split('\n')
      .filter((line) => line.includes('{agentIndex.license}'));
    expect(items, "the page no longer quotes the manifest's license sentence, or quotes it twice").toHaveLength(1);
    expect(ownLicenseClaims(items[0]), "the license item adds its own claim to the manifest's sentence").toEqual([]);
  });

  it('would catch a license claim the page adds', () => {
    expect(
      ownLicenseClaims('- **Licenses.** "{agentIndex.license}" Each keeps its own license, which governs how you may use it.'),
    ).toEqual(['keeps', 'own', 'governs', 'may', 'use']);
    expect(ownLicenseClaims('- **Licenses.** "{agentIndex.license}" See the <a href={`${x}/LICENSE`}>LICENSE file</a>.')).toEqual(
      [],
    );
  });
});

describe('rawApiBase', () => {
  it('is the GitHub address the query skill sends agents to', () => {
    const base = rawApiBase(agentIndex.canonical);
    expect(readFileSync(QUERY_SKILL, 'utf-8')).toContain(`${base}index.json`);
  });

  it('refuses a canonical URL that is not a GitHub repository', () => {
    expect(() => rawApiBase('https://example.org/tucca-cellag/caail')).toThrow();
    expect(() => rawApiBase('https://github.com/tucca-cellag')).toThrow();
  });
});
