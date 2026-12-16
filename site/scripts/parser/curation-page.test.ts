/**
 * curation-page.test.ts — keeps `/curation/`'s hand-written numbers honest.
 *
 * WHY THIS FILE EXISTS, AND WHY THE PAGE IS NOT JUST INTERPOLATED INSTEAD.
 *
 * `site/src/content/docs/curation.mdx` publishes counts that several other things in this
 * repo already know: the corpus totals live in `papers.json`, the topic-lead coverage lives
 * in `curatorCoverage()`, and the agent-API scope caveat lives in `SCOPE_NOTE`. That is
 * CLAUDE.md's named costliest defect — a hand-typed fact beside a machine-derived one — and
 * its stated remedy is one of two things: derive the value, or add a check that fails when
 * the two disagree.
 *
 * Deriving it was tried first and was WRONG HERE, for a reason specific to this page.
 * `scripts/parser/llms-full.ts` inlines each source file's RAW BYTES into `llms-full.txt`;
 * it does not render them. So `{corpus.all}` rendered as `345` on the website and shipped
 * to agents, verbatim, as the four characters `{cor` … — the figures the page exists to
 * publish reached the audience most likely to act on them as unevaluated source code. The
 * site looked perfect the whole time. Round 2 of the review caught it; round 1 introduced
 * it while fixing the drift this file now guards.
 *
 * So the page holds literal numbers, and this is the check. Adding a paper fails
 * `corpus totals`, which is intended: the page's coverage claim genuinely goes stale when
 * the corpus moves, and a failure naming that is the only thing that will make anyone
 * re-run the extraction.
 *
 * THE SNAPSHOT FIGURES ARE DELIBERATELY NOT CHECKED AGAINST A LIVE SOURCE. `docling-corpus/`
 * is gitignored and local, so nothing in CI can recompute 226 / 204 / 22. They are checked
 * for internal consistency (the parts sum to the denominator) and against the second copy
 * of the same run in the extraction skill's README, which is the only other place they
 * appear. That is the contradiction the README paragraph warns about, now enforced.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, it, expect } from 'vitest';

import { CONTACT_EMAIL } from '../../src/lib/report.js';
import { curatorCoverage, LEAD_ASK, LEAD_CV_ASK, LEAD_GUARANTEE } from '../../src/lib/topic-curators.js';
import { SITE_URL } from '../../src/content/site-config.ts';
import { MATRIX_SECTION, PLACEMENT_NOTE, SCOPE_NOTE } from './agent-api.js';
import { buildLlmsFullText, splitFrontmatter } from './llms-full.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const PAGE_REL = 'site/src/content/docs/curation.mdx';
const README_REL = '.claude/skills/matrix-classification-audit/README.md';
const EXTRACTOR_REL = '.claude/skills/matrix-classification-audit/extract_matrix_corpus.py';
// The files the ref-51 and window-size guards read, each pinned in test.yml's two path filters.
// Not every file this suite reads: the comment guard also reads audit_sections.py, which no
// workflow's path filter names.
const SOURCES = [
  PAGE_REL,
  README_REL,
  '.claude/skills/matrix-classification-audit/docling_sections.py',
  '.claude/skills/matrix-classification-audit/docling_sections.test.py',
  EXTRACTOR_REL,
];

const page = readFileSync(join(REPO_ROOT, PAGE_REL), 'utf-8');
const skillReadme = readFileSync(join(REPO_ROOT, README_REL), 'utf-8');
// Built ONCE. Each call re-reads ~45 files and runs four readdirSync passes; this file used
// it in two places and llms-full.test.ts in a third, so one suite run concatenated the whole
// 1 MB corpus three times.
// A fixed corpus date: nothing here reads the header, and a fixed value keeps git out of it.
const llmsFull = buildLlmsFullText(REPO_ROOT, '2026-01-02');
const papers = JSON.parse(
  readFileSync(join(REPO_ROOT, 'site/src/content/data/papers.json'), 'utf-8'),
) as { references: { section: string }[] };

/**
 * First capture group of `re` against `source`, or a failure naming what went missing.
 *
 * `exec`, not `String.prototype.match`, and the `g` guard is not pedantry. Handed a GLOBAL
 * regex, `match` returns the list of whole matches instead of capture groups, so `m[1]` would
 * silently become the second whole match: a wrong value, not an error. `num()` survives that
 * by luck (the isFinite assertion fires on the NaN), `grab()` does not — it would compare a
 * whole match against an expected value and fail describing the wrong thing, or pass while
 * comparing something else entirely. This file uses `matchAll` for its deliberately-global
 * patterns, so the two idioms sit side by side; this refuses the mix rather than documenting it.
 */
function grab(source: string, re: RegExp, what: string): string {
  expect(re.global, `${what}: pattern is global, so capture groups would be silently dropped`).toBe(
    false,
  );
  const m = re.exec(source);
  expect(m, `${what}: no match for ${re} — the sentence was reworded, so this guard is now blind`).toBeTruthy();
  return m![1];
}

/**
 * `grab` a figure and parse it as a number, thousands separators included.
 *
 * NOT `Number(grab(...))`, which is what this was and which is a guard that disables itself
 * at exactly the size where it starts to matter. `Number('1,226')` is `NaN`, `toBe` is
 * `Object.is`, and `Object.is(NaN, NaN)` is TRUE — so once any figure here crosses a
 * thousand and is written with the comma the `[\d,]+` class exists to permit, every
 * `expect(a + b).toBe(c)` below would pass by comparing NaN to NaN while the table no
 * longer added up. The `isFinite` assertion is the part that cannot silently rot.
 *
 * Deliberately NOT a `typeof` check, which is the obvious-looking version and is useless:
 * `typeof NaN` is `'number'`, so it passes on precisely the value it would be there to
 * reject.
 */
function num(source: string, re: RegExp, what: string): number {
  const parsed = Number(grab(source, re, what).replace(/,/g, ''));
  expect(
    Number.isFinite(parsed),
    `${what}: parsed to ${parsed}, so every comparison against it would pass vacuously`,
  ).toBe(true);
  return parsed;
}

describe('curation page: numbers that another source already knows', () => {
  it('corpus totals match papers.json', () => {
    const all = papers.references.length;
    const matrix = papers.references.filter((r) => r.section === MATRIX_SECTION).length;

    expect(num(page, /holds ([\d,]+) references/, 'total references')).toBe(all);
    expect(num(page, /([\d,]+) are primary research/, 'matrix references')).toBe(matrix);
    expect(num(page, /The other ([\d,]+) are reviews/, 'non-matrix references')).toBe(all - matrix);
  });

  it('topic-lead coverage matches curatorCoverage()', () => {
    const { held, open, total } = curatorCoverage();

    // Stage table + section 3 + roadmap: THREE places state the theme total. Asserted as an
    // exact count, not `>= 2`, which is what this was: at `>= 2` the roadmap's copy could be
    // deleted or reworded and the loop below would still pass over the survivors, so the page
    // would quietly stop committing to a number in one of the three places it is claimed.
    const totals = [...page.matchAll(/all (\d+) subject themes/g)].map((m) => Number(m[1]));
    expect(totals, 'a copy of the theme total was removed or reworded').toHaveLength(3);
    for (const t of totals) expect(t).toBe(total);

    expect(num(page, /Two people covering (\d+) themes/, 'section 3 lede')).toBe(total);
    expect(grab(page, /(\d+ of the \d+) themes has a lead/, 'held count')).toBe(
      `${held} of the ${total}`,
    );
    expect(grab(page, /(\d+) of the \d+ have no lead/, 'tip aside open count')).toBe(String(open));
    expect(grab(page, /(\d+) of the \d+ subject themes have no lead/, 'section 7 ask')).toBe(
      String(open),
    );
  });

  it('does not contradict PLACEMENT_NOTE about who makes a placement', () => {
    // THE ONE THING THIS PAGE COULD GET WRONG THAT NOTHING ELSE WOULD CATCH. Both this page
    // (via llms-full.txt) and `api/matrix.json` are served to agents, and until this branch
    // PLACEMENT_NOTE said placements are "curator-assigned" while the page says a language
    // model proposes them. Two CAAIL surfaces, same reader, opposite answers about the single
    // fact the page exists to disclose. SCOPE_NOTE is checked against the page for the same reason;
    // this is the note whose subject matter the page actually is.
    //
    // Matched on substance rather than verbatim, because the two are written for different
    // readers and should not be forced into one sentence.
    expect(PLACEMENT_NOTE, 'the API still implies a human classifies').not.toMatch(
      /curator-assigned/i,
    );
    expect(PLACEMENT_NOTE).toMatch(/language-model agent/i);
    expect(PLACEMENT_NOTE).toMatch(/human maintainer/i);
    expect(page).toMatch(/language-model agent/i);
    // Neither may promise the evaluator grading that section 6 lists as unbuilt.
    expect(PLACEMENT_NOTE, 'the API promises grading the roadmap says is not built').not.toMatch(
      /graded by evaluators/i,
    );
    // And the API points a reader at the full description rather than restating it.
    expect(PLACEMENT_NOTE).toContain(`${SITE_URL}curation/`);
  });

  it('agrees with SCOPE_NOTE on what an empty cell means', () => {
    // The page used to quote SCOPE_NOTE verbatim, which this test pinned. It now states the
    // point in its own words, so the check is on substance: both surfaces say an empty cell
    // is not evidence that no such work exists. If the page ever quotes the agent API again,
    // the quotation must still be verbatim.
    expect(SCOPE_NOTE).toMatch(/not evidence that no such work exists/i);
    expect(page).toMatch(/not evidence that no such work exists/i);
    // Any quotation of the note, under any lead-in and from any of its sentences, must match
    // that sentence exactly (case included: INDEXED is the note's own emphasis).
    for (const sentence of SCOPE_NOTE.split(/(?<=\.)\s+/)) {
      const head = sentence.slice(0, 30).toLowerCase();
      if (page.toLowerCase().includes(head)) {
        expect(page, `the page quotes part of SCOPE_NOTE inexactly: "${sentence}"`).toContain(sentence);
      }
    }
    // A quotation attributed to the API, however it opens, must appear in one of its notes:
    // every quotation within 120 characters after the word "API" is checked. Attribute values
    // (a quote right after `=`) and spans containing markup are not quotations.
    for (const m of page.matchAll(/(?<!=)["\u201c]([^"\u201d\n<>]{20,})["\u201d]/g)) {
      if (!/API/.test(page.slice(Math.max(0, m.index - 120), m.index))) continue;
      expect(
        [SCOPE_NOTE, PLACEMENT_NOTE].some((note) => note.includes(m[1])),
        `the page attributes to the API a quotation it does not carry: "${m[1]}"`,
      ).toBe(true);
    }
    // CAAIL is not a model, so the page never uses the old note's evaluation phrases, quoted or
    // not. Domain terms such as "precision fermentation" stay allowed.
    // This also catches a reintroduced quotation of the old note, which the check above
    // cannot see because it starts differently (tucca-cellag/caail-planning#402).
    expect(page).not.toMatch(/curated subset|not a census|own recall|tightens precision|precision, not inclusion/i);
  });
});

describe('curation page: the topic-lead wording the homepage and Topics hub share', () => {
  it('carries LEAD_GUARANTEE verbatim and agrees with LEAD_ASK', () => {
    // topic-curators.ts holds the one wording both other surfaces render. This page cannot
    // interpolate it (see the header: llms-full.txt ships raw source), so it restates it and
    // the restatement is checked here.
    expect(page).toContain(LEAD_GUARANTEE);
    const ask = 'still being worked out with the people who might take it on';
    expect(LEAD_ASK).toContain(ask);
    expect(page).toContain(ask);
  });

  it('asks for a CV in the words the Topic leads panels use', () => {
    // Section 3 restates LEAD_CV_ASK mid-sentence ("If you work in one of them, send your CV, ..."), so its first
    // letter is lowered; the address that follows it is held by report.test.ts.
    expect(page).toContain(`${LEAD_CV_ASK.charAt(0).toLowerCase()}${LEAD_CV_ASK.slice(1)} [${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL})`);
  });

  it('asks for the same CV, theme and address in section 7', () => {
    // Section 7 words the ask its own way, beside the Slack route, so it is held to what the ask asks for (a CV, the
    // theme, the contact address) rather than to LEAD_CV_ASK's words.
    const bullet = grab(page, /^- \*\*Becoming a topic lead\.\*\*(.*)$/m, 'section 7 topic-lead bullet');
    expect(bullet).toContain('your CV');
    expect(bullet).toContain('the theme you work in');
    expect(bullet).toContain(`[${CONTACT_EMAIL}](mailto:${CONTACT_EMAIL})`);
  });
});

describe('curation page: the local-corpus snapshot', () => {
  const usable = () => num(page, /Read a located methods section \| ([\d,]+)/, 'usable');
  const explicit = () =>
    num(page, /located from an explicit methods heading \| ([\d,]+)/, 'explicit');
  const positional = () =>
    num(page, /between the introduction and the first results heading \| ([\d,]+)/, 'positional');
  const noSection = () =>
    num(page, /holds it in a supplement we do not have \| (\d+)/, 'no methods section');
  const noPdf = () => num(page, /PDF not held \| (\d+)/, 'no PDF');

  it('the published percentage matches the count printed beside it', () => {
    // `| Read a located methods section | 226 (99%) |`: the 226 is checked against the
    // README and the denominator; the `(99%)` was checked by nothing, because the capture
    // stops at the digits. A re-ingest that moves the count and leaves the percentage passes
    // every other guard in this file and publishes a figure contradicting its own numerator.
    const denominator = num(page, /Of the ([\d,]+) matrix references held at that date/, 'denominator');
    const pct = num(page, /Read a located methods section \| [\d,]+ \((\d+)%\)/, 'usable pct');
    expect(
      pct,
      `page says ${pct}% but ${usable()} of ${denominator} is ` +
        `${Math.round((usable() / denominator) * 100)}%`,
    ).toBe(Math.round((usable() / denominator) * 100));
  });

  it('the table sums to its own stated denominator', () => {
    // The denominator is frozen and dated ("Of those N matrix references, as at that date"),
    // NOT derived. A derived denominator over typed rows is the same defect inverted: add one
    // paper and the page reads "Of those 230" above rows summing to 229, with 226 becoming a
    // percentage of the wrong base.
    const denominator = num(page, /Of the ([\d,]+) matrix references held at that date/, 'denominator');
    // NOTE THE TWO POPULATIONS, because a failure here reads like a transcription slip and may
    // not be one. `explicit` and `positional` are strategy counts over every located section;
    // `usable` is the count at or above 400 characters. They are equal today only because no
    // section is located-but-short. The first one that is makes this fail legitimately, and the
    // fix is to reword the table rather than to "correct" a number.
    expect(
      explicit() + positional(),
      'strategy counts no longer sum to the usable count: a section is located but under 400 ' +
        'characters, so the table needs rewording rather than a corrected figure',
    ).toBe(usable());
    expect(usable() + noSection() + noPdf()).toBe(denominator);
  });

  it('agrees with the same run as transcribed in the extraction skill README', () => {
    // The one place these figures appear twice. The README paragraph beside them says a figure
    // edited in one place and not the other is a contradiction CAAIL ships in both directions;
    // this is what makes that statement true rather than aspirational.
    const r = (re: RegExp, what: string) => num(skillReadme, re, `README ${what}`);

    expect(r(/(\d+) located from an explicit methods/, 'explicit')).toBe(explicit());
    expect(r(/and (\d+) from the introduction-to-results span/, 'positional')).toBe(positional());
    expect(r(/(\d+) usable at 400 characters/, 'usable')).toBe(usable());
    expect(r(/\*\*Unresolved, matrix-participating: (\d+)\*\*/, 'unresolved')).toBe(noSection());

    // Captured and compared numerically, NOT `toContain`. A substring test passes on a
    // digit-prefixed divergence — '113,206'.includes('13,206') is true — so a refresh that
    // wrote 113,206 into the page while the README kept 13,206 would satisfy both sides and
    // ship contradictory medians, which is the exact contradiction this block exists to stop.
    // Comparing the two parsed values also removes the literals as a fourth typed copy.
    expect(num(page, /Median located section ([\d,]+) characters/, 'page median')).toBe(
      num(skillReadme, /median ([\d,]+) and maximum/, 'README median'),
    );
    expect(num(page, /maximum ([\d,]+)\./, 'page maximum')).toBe(
      num(skillReadme, /and maximum ([\d,]+),/, 'README maximum'),
    );

    // The README states two figures the page does not, so nothing else can check them.
    // `228 sections` is the one that reads as a transcription error on its face — 204 + 22
    // is 226, and the gap is the 2 unresolved, stated a paragraph later — so it is exactly
    // the number someone would "correct". Pinned to the arithmetic that makes it right.
    const sections = num(skillReadme, /At that date: ([\d,]+) sections/, 'README sections');
    expect(
      sections,
      'README `N sections` no longer equals located + unresolved; one of the three moved',
    ).toBe(explicit() + positional() + noSection());
    // `124 exceed the old window` is checked only for presence and internal plausibility:
    // nothing in the repo can recompute it, but it cannot exceed the usable count.
    const over = num(skillReadme, /of which ([\d,]+) exceed the old/, 'README over-window');
    expect(over).toBeGreaterThan(0);
    expect(over, 'more sections exceed the old window than are usable at all').toBeLessThanOrEqual(usable());

    const date = grab(page, /\*\*Measured (\d{4}-\d{2}-\d{2})\.\*\*/, 'page snapshot date');
    expect(skillReadme, 'the two snapshots claim different dates').toContain(
      `snapshot dated ${date}`,
    );
  });
});

describe('curation page: the fallback window size', () => {
  /** Every window size the text states, as numbers. */
  const statedSizes = (text: string) =>
    [...text.matchAll(/([\d,]+)-character window/g)].map((m) => Number(m[1].replace(/,/g, '')));

  /** The stated sizes that are not `window`. */
  const staleSizes = (text: string, window: number) => statedSizes(text).filter((n) => n !== window);

  /**
   * Lines of `text` that type the window's size, as digits with or without the comma, and are
   * not accounted for: the constant's own definition, a statement on the page (held by the
   * page test below), or a listed record of a dated measurement. It matches the number rather
   * than a phrasing, so it cannot see a size spelled out, written "12k", or already stale.
   */
  const unlisted = (rel: string, text: string, window: number) => {
    const grouped = String(window).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const size = new RegExp(`(?<![\\d,])(?:${window}|${grouped})(?!,?\\d)`);
    return text.split('\n').filter((line) => {
      if (rel === EXTRACTOR_REL && /^METHODS_WINDOW = /.test(line)) return false;
      if ((RECORDS[rel] ?? []).some((fragment) => line.includes(fragment))) return false;
      return size.test(rel === PAGE_REL ? line.replace(/[\d,]+-character window/g, '') : line);
    });
  };

  // Lines that record a measurement taken at the size of the day, under a dated heading. Each
  // is named by words from its line that carry no figure.
  const RECORDS: Record<string, string[]> = {
    [README_REL]: ['-char window** |', 'land at *exactly*', 'exceed the old'],
  };

  const methodsWindow = () =>
    num(
      readFileSync(join(REPO_ROOT, EXTRACTOR_REL), 'utf-8'),
      /^METHODS_WINDOW = (\d+)/m,
      'METHODS_WINDOW',
    );

  it('flags the size in any wording, and not a longer number or a listed record', () => {
    const flagged = [
      'the old fixed 12,000-character window',
      'stops at the 12,000th character',
      'if len(text) > 12000:',
      'a cap of 12,000, then more',
    ];
    for (const line of flagged) expect(unlisted('x.py', line, 12000), line).toEqual([line]);
    expect(unlisted('x.py', '112,000 rows, 12,000,000 bytes, 120000', 12000)).toEqual([]);
    expect(unlisted(README_REL, 'of which 9 exceed the old 12,000-character window.', 12000)).toEqual([]);
  });

  it('lists only records that are each on exactly one line', () => {
    for (const [rel, fragments] of Object.entries(RECORDS)) {
      const text = readFileSync(join(REPO_ROOT, rel), 'utf-8');
      for (const f of fragments) expect(text.split(f), `${rel}: "${f}"`).toHaveLength(2);
    }
  });

  it('finds no unlisted copy of the size in the files this suite reads figures from', () => {
    const window = methodsWindow();
    const found = SOURCES.flatMap((rel) =>
      unlisted(rel, readFileSync(join(REPO_ROOT, rel), 'utf-8'), window).map((l) => `${rel}: ${l}`),
    );
    expect(found, `name METHODS_WINDOW instead of typing ${window}, or list a dated record`).toEqual([]);
  });

  it('rejects a size that differs from the constant', () => {
    expect(staleSizes('a 12,000-character window, then a 13,000-character window', 12000)).toEqual([
      13000,
    ]);
  });

  it("gives the value of METHODS_WINDOW wherever the page states the window's size", () => {
    const window = methodsWindow();
    // An exact count, so a reworded sentence cannot drop out of the comparison unnoticed.
    expect(statedSizes(page), 'a statement of the window size was removed or reworded').toHaveLength(2);
    expect(
      staleSizes(page, window),
      `curation.mdx states a window size that is not METHODS_WINDOW (${window})`,
    ).toEqual([]);
  });
});

describe('ref 51: the page-count figure that exists in five places', () => {
  // The figure is stated on the public page and in four files in the extraction skill, and
  // until this check nothing compared them. It was 34 in all five for weeks, silently, which
  // is the drift this repo names as its costliest defect — five copies is simply five chances
  // to fix one and miss four.
  //
  // WHY THE COMMITTED FIXTURE APPEARS TO SAY 34, which is presumably where the wrong value
  // came from and is the trap for whoever checks this next: testdata/headings.json holds
  // HEADINGS, not pages. Ref 51's last heading (`References`) sits well before the end of the
  // document, so reading a total off the fixture gives a number that is too small. The fixture
  // has no `n_pages` field and cannot have one, because the page count lives in the gitignored
  // converted corpus. So it is not evidence for this figure in either direction — measure it
  // with docling_ingest.py, do not infer it here.
  //
  // NO FIGURES IN THESE COMMENTS, DELIBERATELY. This file is not in its own SOURCES list, so a
  // number written here is a sixth copy that the guard below cannot see — which is precisely
  // the failure the guard is named for, committed inside the guard.
  it('every source it reads is reachable from CI', () => {
    // The list above is duplicated into test.yml's two `paths:` blocks, and until this the
    // only thing keeping them equal was a comment saying to keep them equal — in a repo whose
    // stated remedy for a fact typed twice is to derive it or check it. It has already been
    // wrong in both directions in this branch alone: first the whole subtree (a full site
    // build per Python edit), then README.md only, which left three of these unreachable while
    // commit 84ef88d touched exactly those three. Add a sixth SOURCES entry without touching
    // test.yml and this fails instead of the guard going quietly unreachable.
    // PER BLOCK, not over the whole file. test.yml carries two `paths:` filters —
    // on.pull_request and on.push — and the first version of this check grepped every
    // single-token list item in the file and compared against the union. A source added to
    // pull_request only would have passed while a push to main touching it ran no test:
    // precisely the one-directional gap the comment above recounts having made twice already,
    // reproduced inside the guard written to stop it.
    const workflow = readFileSync(join(REPO_ROOT, '.github/workflows/test.yml'), 'utf-8');
    const blocks = [...workflow.matchAll(/^(\s*)paths:\s*$\n((?:\1\s+[-#].*\n|\s*\n)*)/gm)].map(
      (m) => [...m[2].matchAll(/^\s*-\s+(\S+)\s*$/gm)].map((e) => e[1]),
    );
    expect(blocks, 'test.yml no longer has the two paths blocks this reads').toHaveLength(2);

    for (const [i, filters] of blocks.entries()) {
      for (const src of SOURCES) {
        if (src === PAGE_REL) continue; // covered by the blanket `site/**`
        expect(
          filters,
          `${src} is read by this test but matches no path filter in test.yml paths block ` +
            `${i + 1} of 2, so the guard cannot run on the edit most likely to break it`,
        ).toContain(src);
      }
    }
  });

  it('keeps the extraction script free of transcribed counts', () => {
    // audit_sections.py PRINTS these figures, and for twelve days its own comment also stated
    // one, stale. That copy was removed and replaced with a note saying not to write figures
    // here — which is the mitigation CLAUDE.md explicitly says is not one ("a comment saying
    // keep these in sync documents the risk; it does not mitigate it"). This is the check.
    // It is deliberately narrow: the script may print counts at runtime and may discuss the
    // size of the fallback window, but must not transcribe a corpus count into a comment.
    const script = readFileSync(
      join(REPO_ROOT, '.claude/skills/matrix-classification-audit/audit_sections.py'),
      'utf-8',
    );
    const comments = script
      .split('\n')
      .filter((l) => /^\s*#/.test(l))
      .join('\n');
    expect(
      comments.match(/\b\d+\s+unresolved\b|\bunresolved[^.\n]{0,20}\b\d+\b/gi) ?? [],
      'a corpus count was transcribed into a comment in audit_sections.py, which is where ' +
        'the stale "5" lived for twelve days and which no other guard reads',
    ).toEqual([]);
  });

  it('states the same page and total everywhere it appears', () => {
    // matchAll, not exec. The guard's own rationale is that five copies is five chances to fix
    // one and miss four; WITHIN a file the same arithmetic applies, and extract_matrix_corpus.py
    // is 21 KB of docstrings that could easily gain a second statement of the figure.
    const seen = SOURCES.flatMap((rel) => {
      const text = readFileSync(join(REPO_ROOT, rel), 'utf-8').replace(/\s+/g, ' ');
      const hits = [...text.matchAll(/page 22 of\s+(\d+)/g)];
      expect(
        hits.length,
        `${rel} no longer states ref 51's page range, so this guard is blind to it`,
      ).toBeGreaterThanOrEqual(1);
      return hits.map((m) => ({ rel, total: Number(m[1]) }));
    });
    const totals = [...new Set(seen.map((x) => x.total))];
    expect(
      totals,
      `ref 51's page total disagrees across copies: ${seen.map((x) => `${x.rel}=${x.total}`).join(', ')}`,
    ).toHaveLength(1);
  });
});

describe('curation page: what reaches an agent', () => {
  it('contributes no brace to llms-full.txt, so no expression can reach an agent unevaluated', () => {
    // THE REGRESSION THIS WHOLE FILE IS NAMED FOR. `llms-full.ts` concatenates raw bytes, so
    // ANY JSX expression in this page ships to agents unevaluated. Asserted on the built
    // artifact rather than on the source, because the source is only half the contract.
    //
    // NO BRACE AT ALL, rather than a pattern for what an interpolation looks like. The first
    // version matched `{ident.field}` and `{ident}`, which are the shapes the defect happened
    // to take — and missed `{curatorCoverage().open}`, which is the shape the NEXT one would
    // take, since the theme counts are exactly what a later edit would derive. A guard that
    // enumerates spellings loses to the spelling nobody enumerated. This page needs no brace
    // for any purpose, so the categorical rule is both stronger and simpler to keep true.
    // If a future edit genuinely needs one, it needs a Markdown source for this list instead.
    // Computed, NOT read from site/public/llms-full.txt. Reading the artifact validates
    // whatever the last `pnpm parse` happened to write: add an expression to the page, run
    // the suite without re-parsing, and this passes on the exact regression it is named for.
    // It also ENOENTs in a checkout that has never run the parser, since that path is
    // gitignored — the fresh-worktree gotcha, dressed as a broken test. llms-full.test.ts
    // already calls the builder for the same reason.
    const marker = `# ===== ${PAGE_REL} =====`;
    const start = llmsFull.indexOf(marker);
    expect(start, `${PAGE_REL} is not in llms-full.txt at all`).toBeGreaterThan(-1);

    const nextSection = llmsFull.indexOf('\n# ===== ', start + marker.length);
    const section = llmsFull.slice(start, nextSection === -1 ? undefined : nextSection);

    const braces = section.match(/[{}]/g) ?? [];
    expect(
      braces,
      'a brace reached llms-full.txt from curation.mdx — JSX and MDX comments are inlined ' +
        'raw, so agents would get source code where prose should be',
    ).toEqual([]);

    // The OTHER unrendered spelling, and the one five review rounds kept raising while the
    // brace rule was called categorical. `:::caution[...]` is markup only Starlight renders;
    // flattenDirectives turns it into `**...**` before it is inlined. Asserted on the built
    // artifact for the same reason the brace rule is: the contract belongs to the file.
    expect(
      section.match(/^:::/gm) ?? [],
      'a Starlight directive fence reached llms-full.txt — flattenDirectives should have ' +
        'turned it into plain Markdown before inlining',
    ).toEqual([]);
    // …and the disclosure survived the flattening as emphasised prose, so the rule above
    // cannot be satisfied by deleting the aside instead of converting it.
    expect(section).toContain('**Entries are drafted by AI agents**');

    // And the figures are actually present as digits, so an empty match above cannot be
    // achieved by deleting the sentences instead of rendering them.
    expect(section).toMatch(/holds [\d,]+ references/);
    expect(section).toMatch(/[\d,]+ are primary research/);

    // The page's YAML frontmatter is stripped rather than concatenated in as body prose.
    // This is the only source in the list that has any, and an agent reading the file has
    // no way to tell `title:` from a sentence.
    expect(section).not.toContain('title: Curation Methodology');
    expect(section, 'frontmatter fence reached the agent artifact').not.toMatch(
      /^# ===== .+ =====\n\n---\n/,
    );
  });
});

describe('llms-full frontmatter splitting', () => {
  // `---` is also `<hr>` in Markdown and this runs over ~45 canonical files, so the cases that
  // must NOT strip matter more than the one that must. The third of them is the one that
  // caught a real defect: an earlier version anchored to the start and required a closing
  // fence, which passed the first two and silently deleted the intro paragraph from the third.
  // The test that shipped with that version pinned only the no-second-rule case, so it was
  // green and the docstring's claim was false. Do not remove a case here without adding one.
  const CONTENT = 'site/src/content/docs/x.mdx';
  const CANONICAL = 'Papers.md';

  it('takes a real frontmatter block from a content page, title included', () => {
    expect(splitFrontmatter('---\ntitle: X\n---\n\nBody here.', CONTENT)).toEqual({
      title: 'X',
      body: 'Body here.',
    });
    expect(
      splitFrontmatter('---\ntitle: "Quoted: with a colon"\nfoo: 1\n---\n\nB.', CONTENT).title,
    ).toBe('Quoted: with a colon');
    // A block sequence at column 0 is real Starlight frontmatter (`head:` takes one). The
    // previous YAML-shape heuristic REJECTED this, so the whole block shipped to agents.
    expect(splitFrontmatter('---\ntitle: Y\nhead:\n- tag: meta\n---\n\nB.', CONTENT)).toEqual({
      title: 'Y',
      body: 'B.',
    });
  });

  it('never touches a canonical repo-root source, whatever it contains', () => {
    // THE CASES THAT MATTER MORE THAN THE ONE ABOVE. `---` is `<hr>`, and two earlier versions
    // of this function silently deleted body text from documents shaped like these. The path
    // test makes them unreachable rather than defended-against, so they are pinned here to stop
    // anyone reintroducing a content sniff.
    for (const doc of [
      '# Heading\n\nText.\n\n---\n\nMore text.',
      '---\n\nA doc that opens with a rule.',
      '---\n\nIntro paragraph that must survive.\n\n---\n\nMore text.',
      // Survived version 1, DELETED by version 2: `Note:` reads as a YAML key.
      '---\n\nNote: this is important.\n\n---\n\nBody survives?',
      '---\n\nSummary: the point.\n\n---\n\nMore.',
      // Even a genuine-looking frontmatter block is left alone in a canonical file, because
      // canonical files do not have frontmatter and a match there means something else.
      '---\ntitle: Not frontmatter here\n---\n\nBody.',
    ]) {
      expect(splitFrontmatter(doc, CANONICAL), doc).toEqual({ title: null, body: doc });
    }
  });

  it('re-emits the title so a frontmatter page is not identified only by its path', () => {
    const at = llmsFull.indexOf(`# ===== ${PAGE_REL} =====`);
    expect(at).toBeGreaterThan(-1);
    expect(llmsFull.slice(at)).toMatch(/^# ===== [^\n]+ =====\n\n# Curation Methodology\n/);
  });
});
