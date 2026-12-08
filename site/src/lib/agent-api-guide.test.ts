import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import agentIndex from '../../public/api/index.json';
import { RATE_LIMIT_SENTENCE, codeSegments, firstSentence, guideEndpoints, proseList, rawApiBase } from './agent-api-guide';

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
  const text = (file: string) => readFileSync(file, 'utf-8').replace(/\s+/g, ' ');

  it('states the same access terms as the install guide', () => {
    for (const [name, file] of [
      ['install guide', INSTALL_SKILL],
      ['page', PAGE],
    ] as const) {
      for (const term of ['no account', 'no authentication']) {
        expect(text(file).toLowerCase(), `the ${name} no longer says "${term}"`).toContain(term);
      }
    }
  });

  // The rate-limit term is one sentence, which the page renders from the module and the
  // install guide carries word for word. Any other "no rate limit" in either file is a
  // second wording of the same term, free to drift from the first, so there is none.
  it('words the rate-limit term as the one sentence the page and the install guide share', () => {
    expect(text(PAGE).includes('{RATE_LIMIT_SENTENCE}'), 'the page no longer renders RATE_LIMIT_SENTENCE').toBe(true);
    expect(
      text(INSTALL_SKILL).includes(RATE_LIMIT_SENTENCE),
      'the install guide no longer carries RATE_LIMIT_SENTENCE word for word',
    ).toBe(true);
    for (const [name, file] of [
      ['install guide', INSTALL_SKILL],
      ['page', PAGE],
    ] as const) {
      const outside = text(file).split(RATE_LIMIT_SENTENCE).join(' ').toLowerCase().split('no rate limit').length - 1;
      expect(outside, `the ${name} says "no rate limit" outside RATE_LIMIT_SENTENCE`).toBe(0);
    }
  });

  // The check above ties both files to one sentence and says nothing about what it says,
  // so a flat "CAAIL sets no rate limit." in both would pass it. This reads the sentence:
  // the limit CAAIL disclaims is its own, and GitHub, which serves both copies of the
  // files, still applies its limits.
  it("says CAAIL sets no rate limit of its own and that GitHub's own limits apply", () => {
    expect(RATE_LIMIT_SENTENCE, 'RATE_LIMIT_SENTENCE does not say CAAIL sets no rate limit of its own').toContain(
      'CAAIL sets no rate limit of its own',
    );
    expect(RATE_LIMIT_SENTENCE, "RATE_LIMIT_SENTENCE does not say GitHub's own limits apply").toContain(
      "GitHub's own limits apply",
    );
  });

  // The page names one address in the manifest as GitHub's rather than CAAIL's, and says
  // GitHub rate-limits it, so the no-rate-limit term is not read as covering it.
  it('calls rate-limited a GitHub API address the manifest itself says GitHub rate-limits', () => {
    expect(new URL(agentIndex.repositoryActivity.url).host).toBe('api.github.com');
    expect(agentIndex.repositoryActivity.use).toContain('GitHub rate-limits unauthenticated requests');
  });

  // The license item quotes the manifest's own sentence and adds nothing to it but the
  // pointer to the LICENSE file: CAAIL takes no position on what anyone may do with the
  // works it indexes (CLAUDE.md, "Licenses"). The item is compared whole, from its marker
  // to the blank line or next item that ends it, so an added clause or a continuation line
  // fails as surely as a reworded one. `{agentIndex.license}` renders the manifest's
  // sentence, so this is the page's source for exactly that sentence and the pointer.
  const LICENSE_ITEM =
    '- **Licenses.** The manifest states: "{agentIndex.license}" The full license text is in the repository\'s ' +
    '<a href={`${agentIndex.canonical}/blob/main/LICENSE`}>LICENSE file</a>.';

  it("states the license in the manifest's words and the LICENSE pointer alone", () => {
    const source = readFileSync(PAGE, 'utf-8');
    const lines = source.split('\n');
    const start = lines.findIndex((line) => line.startsWith('- **Licenses.**'));
    expect(start, 'the page has no "- **Licenses.**" item').toBeGreaterThanOrEqual(0);
    let end = start + 1;
    while (end < lines.length && lines[end].trim() !== '' && !lines[end].startsWith('- ')) end++;
    expect(lines.slice(start, end).join('\n'), "the license item is not the manifest's sentence and the LICENSE pointer alone").toBe(
      LICENSE_ITEM,
    );
    expect(source.split('{agentIndex.license}').length - 1, "the page quotes the manifest's license sentence again").toBe(1);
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
