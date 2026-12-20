/**
 * axis-links.test.ts: the Taxonomy anchors `taxonomyHref` mints land on a
 * heading of the axis they name.
 *
 * `ghSlug` and `taxonomyHref` turn a matrix row or column label into
 * `/taxonomy/#<slug>`, and both the Papers Explorer's axis labels and the By
 * the Numbers dashboard's method bars are links built that way. Until this
 * file, nothing in the suite referenced either function, and the failure they
 * can produce is silent: the anchor is well formed, the page loads, and the
 * reader is simply shown somebody else's definition.
 *
 * The hazard is ordering, not spelling. A rendered page gives the first heading
 * with a given slug the bare slug and each later twin a numeric suffix, and
 * `## Research areas` sits above `## Methods (rows)` in the file. So a `####`
 * sub-area whose label matches a method row's label would take that row's
 * anchor, and the row's Explorer popup link and its dashboard bar would point
 * at an area definition instead. No other check would notice.
 *
 * The theme axis is asserted too, with one collision recorded as accepted.
 * `#### Sensory & flavor` under `## Research areas` and `### Sensory & Flavor`
 * under `## Subject themes (topic tags)` slug identically, and the sub-area is
 * the earlier heading, so it holds the bare `sensory--flavor` and the theme's
 * own anchor has moved to `sensory--flavor-1`. That was accepted rather than
 * fixed, so `ACCEPTED_THEME_COLLISION` below records it where the assertion can
 * see it. The live check expects exactly that one problem and nothing else,
 * which is what makes the record load-bearing: it passes today, a SECOND theme
 * collision fails, and the collision going away fails too rather than leaving a
 * stale note behind.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

import { ghSlug } from './gh-slug';
import { taxonomyHref } from './axis-links';
import { buildPapersModel } from '../../scripts/parser/papers';
import { buildTopicsModel } from '../../scripts/parser/topics';
import { TAXONOMY_MD_PATH } from '../../scripts/parser/taxonomy';

/** The `##` headings each axis is defined under, verbatim. */
const METHODS_SECTION = 'Methods (rows)';
const COLUMNS_SECTION = 'Research areas (columns)';
/** The other research-area section, whose name is a prefix of the one above. */
const AREAS_SECTION = 'Research areas';
const THEMES_SECTION = 'Subject themes (topic tags)';

/**
 * The one anchor collision that was accepted rather than fixed.
 *
 * A sub-area and a subject theme slug identically, the sub-area is the earlier
 * heading, so it holds the bare slug and the theme's own anchor carries the
 * `-1` suffix. The maintainer took that over renaming either heading and over
 * widening the prose convention, on the grounds that recording it here is the
 * only option a check can see.
 *
 * ONE ENTRY, and it is an accepted fact rather than a list meant to grow. The
 * theme assertion below expects exactly this and nothing else, so a second
 * collision reaches whoever can decide about it as a red suite rather than as
 * another line here.
 */
const ACCEPTED_THEME_COLLISION = {
  /** The subject theme whose anchor moved to the suffixed slug. */
  theme: 'Sensory & Flavor',
  /** The `####` heading that holds the bare slug instead. */
  takenBy: 'Sensory & flavor',
  /** The `##` section that heading sits under. */
  owner: AREAS_SECTION,
} as const;

/** A heading read out of the file: its depth, its text, and the `##` above it. */
interface SourceHeading {
  depth: number;
  text: string;
  section: string;
}

/**
 * Every ATX heading in document order, fenced code skipped. A `#` inside a fence
 * is sample text, and reading one as a heading would hand its slug to nothing.
 */
function headingsOf(src: string): SourceHeading[] {
  const out: SourceHeading[] = [];
  let section = '';
  let inFence = false;

  for (const line of src.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const m = /^(#{2,6})\s+(.*\S)\s*$/.exec(line);
    if (!m) continue;

    const depth = m[1].length;
    const text = m[2].trim();
    if (depth === 2) section = text;
    out.push({ depth, text, section });
  }
  return out;
}

/**
 * slug -> the `##` section of the heading that claims it, assigned the way the
 * rendered page assigns them: the first heading with a base slug takes it bare,
 * and each later twin takes the next numeric suffix.
 */
function slugOwners(src: string): Map<string, string> {
  const seen = new Map<string, number>();
  const owners = new Map<string, string>();

  for (const h of headingsOf(src)) {
    const base = ghSlug(h.text);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    const slug = n === 0 ? base : `${base}-${n}`;
    if (!owners.has(slug)) owners.set(slug, h.section);
  }
  return owners;
}

/** One misdirected label: the owner is carried beside the message, not only inside it. */
interface Misdirection {
  label: string;
  slug: string;
  /** The `##` section that actually claims the slug, or null when no heading does. */
  owner: string | null;
  message: string;
}

/**
 * The labels whose minted anchor does not land under `section`. A label with no
 * heading at all is reported too: its link is a fragment the page cannot resolve.
 *
 * The `owner` field is the point, and it replaced a substring match on the
 * message that could not make this file's one distinction. `"## Research areas
 * (columns)" `CONTAINS` "## Research areas"`, so an assertion reading
 * `toContain('## Research areas')` passed for a collision in either section:
 * the collision was moved into the columns section and all eight cases stayed
 * green. Compare the owner, exactly.
 */
function misdirected(src: string, labels: readonly string[], section: string): Misdirection[] {
  const owners = slugOwners(src);
  const problems: Misdirection[] = [];

  for (const label of labels) {
    const slug = ghSlug(label);
    const owner = owners.get(slug) ?? null;
    if (owner === null) {
      problems.push({
        label,
        slug,
        owner,
        message: `"${label}" mints #${slug}, which no heading in the file claims`,
      });
    } else if (owner !== section) {
      problems.push({
        label,
        slug,
        owner,
        message: `"${label}" mints #${slug}, which is claimed under "## ${owner}" rather than "## ${section}"`,
      });
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// The slug rule itself
// ---------------------------------------------------------------------------

describe('ghSlug', () => {
  it('collapses a dropped character between two spaces to a double hyphen', () => {
    // The two live labels that exercise it, and the reason the map above cannot
    // be a plain lowercase-and-hyphenate.
    expect(ghSlug('AI Tooling / Methodology')).toBe('ai-tooling--methodology');
    expect(ghSlug('Bioprocess & Scale-Up')).toBe('bioprocess--scale-up');
  });

  it('is what taxonomyHref puts in the fragment', () => {
    expect(taxonomyHref('Bioprocess & Scale-Up')).toContain('/taxonomy/#bioprocess--scale-up');
  });
});

// ---------------------------------------------------------------------------
// Over the canonical file
// ---------------------------------------------------------------------------

describe('taxonomyHref over the canonical Taxonomy.md', () => {
  const src = readFileSync(TAXONOMY_MD_PATH, 'utf-8');
  const model = buildPapersModel();
  // The theme labels come from the committed topic NDJSON rather than from the
  // headings under test, so this compares two sources rather than one with
  // itself. `db:check` asserts the file documents exactly those themes.
  const themeLabels = buildTopicsModel().themes.map((t) => t.label);

  it('sends every matrix method row to a definition under the methods section', () => {
    expect(misdirected(src, model.methods, METHODS_SECTION)).toEqual([]);
  });

  it('sends every matrix column to a definition under the columns section', () => {
    expect(misdirected(src, model.areas.map((a) => a.label), COLUMNS_SECTION)).toEqual([]);
  });

  it('sends every subject theme to the themes section, bar the accepted collision', () => {
    const problems = misdirected(src, themeLabels, THEMES_SECTION);

    // Asserted as the WHOLE list rather than with the accepted one filtered out.
    // Filtering would let the exception cover a second collision silently; an
    // exact list fails both ways, on an extra problem and on this one going
    // away, and names whichever it is.
    expect(problems.map((pr) => ({ label: pr.label, owner: pr.owner }))).toEqual([
      { label: ACCEPTED_THEME_COLLISION.theme, owner: ACCEPTED_THEME_COLLISION.owner },
    ]);
  });

  it('records that collision accurately, so the exception cannot go stale unnoticed', () => {
    // The record's own two labels, compared with each other rather than with the
    // file: this one catches the record being mis-edited against itself, and is
    // invariant to anything in Taxonomy.md.
    expect(ghSlug(ACCEPTED_THEME_COLLISION.theme)).toBe(ghSlug(ACCEPTED_THEME_COLLISION.takenBy));

    // Then the facts read back out of the file. If the sub-area is renamed the
    // collision disappears and the assertion above fails, which is the intended
    // direction; this case says which half moved.
    expect(slugOwners(src).get(ghSlug(ACCEPTED_THEME_COLLISION.theme))).toBe(AREAS_SECTION);
    expect(src.split(`#### ${ACCEPTED_THEME_COLLISION.takenBy}\n`).length - 1).toBe(1);
    expect(themeLabels).toContain(ACCEPTED_THEME_COLLISION.theme);

    // And where the theme's own anchor went, which the header above and the
    // record both state as `-1` and nothing held. A THIRD heading slugging the
    // same way moves it to `-2`: measured by injecting one on disk, where every
    // other case here stayed green and `db:check` passed, so both written copies
    // of the `-1` went quietly wrong. This is the assertion that fails instead.
    expect(slugOwners(src).get(`${ghSlug(ACCEPTED_THEME_COLLISION.theme)}-1`)).toBe(THEMES_SECTION);
  });

  it('catches a second theme collision, which the exception does not excuse', () => {
    // The record is one accepted fact, so a new collision has to fail. Rename a
    // sub-area to another theme's label in memory and the live assertion reports
    // two problems where it expects one. Nothing on disk is touched.
    const anchor = '#### Cell-line engineering';
    // Fail loudly rather than silently become a no-op if that heading is renamed.
    expect(src.split(anchor).length - 1).toBe(1);
    const theme = themeLabels.find((l) => l !== ACCEPTED_THEME_COLLISION.theme)!;

    const problems = misdirected(
      src.replace(anchor, `#### ${theme}`),
      themeLabels,
      THEMES_SECTION,
    );

    expect(problems.map((pr) => pr.label).sort()).toEqual(
      [ACCEPTED_THEME_COLLISION.theme, theme].sort(),
    );
    expect(problems.find((pr) => pr.label === theme)?.owner).toBe(AREAS_SECTION);
  });

  it('rejects the live file with one sub-area renamed to a method row label', () => {
    // The fixtures below show the rule on a small file. This shows it on the
    // real one, whose section ordering is what makes the collision possible at
    // all. The source is mutated in memory; nothing on disk is touched.
    const anchor = '#### Cell-line engineering';
    // Fail loudly rather than silently become a no-op if that heading is renamed.
    expect(src.split(anchor).length - 1).toBe(1);

    const row = model.methods[0];
    const problems = misdirected(src.replace(anchor, `#### ${row}`), model.methods, METHODS_SECTION);

    expect(problems).toHaveLength(1);
    expect(problems[0].label).toBe(row);
    expect(problems[0].owner).toBe(AREAS_SECTION);
  });
});

// ---------------------------------------------------------------------------
// Over fixtures: the half that shows the assertion discriminating
// ---------------------------------------------------------------------------

describe('a sub-area that shadows a method row', () => {
  const METHODS = ['Deep Learning', 'GNN'];

  /** The shape of the real file: columns, then areas with sub-areas, then rows. */
  const clean = [
    '# Matrix taxonomy',
    '',
    '## Research areas (columns)',
    '',
    '### Media Optimization',
    'Designing the culture medium.',
    '',
    '## Research areas',
    '',
    '### Cell lines',
    'Establishing and engineering animal cells.',
    '',
    '#### Cell-line engineering',
    'How a production line is engineered.',
    '',
    '## Methods (rows)',
    '',
    '### Deep Learning',
    'Neural networks.',
    '',
    '### GNN',
    'Graph neural networks.',
    '',
  ].join('\n');

  it('passes a file where no sub-area carries a row label', () => {
    expect(misdirected(clean, METHODS, METHODS_SECTION)).toEqual([]);
  });

  it('names the row whose anchor a sub-area took', () => {
    const shadowed = clean.replace('#### Cell-line engineering', '#### Deep Learning');
    const problems = misdirected(shadowed, METHODS, METHODS_SECTION);

    expect(problems).toHaveLength(1);
    expect(problems[0].label).toBe('Deep Learning');
    expect(problems[0].slug).toBe('deep-learning');
    expect(problems[0].owner).toBe(AREAS_SECTION);
  });

  it('tells the two research-area sections apart, which a substring match cannot', () => {
    // The case that holds the exact comparison in place. `"## Research areas
    // (columns)"` contains `"## Research areas"`, so the assertion this
    // replaced was satisfied by a collision in either section: with the
    // collision moved here, into the columns section, all eight cases stayed
    // green while the one distinction this file exists to make went unmade.
    const inColumns = clean.replace('### Media Optimization', '### Deep Learning');
    const problems = misdirected(inColumns, METHODS, METHODS_SECTION);

    expect(problems).toHaveLength(1);
    expect(problems[0].owner).toBe(COLUMNS_SECTION);
    expect(problems[0].owner).not.toBe(AREAS_SECTION);
    // The message is the reader's half and names the section in full.
    expect(problems[0].message).toContain(`"## ${COLUMNS_SECTION}"`);
  });

  it('reports a label the file defines nowhere, whose link resolves to nothing', () => {
    expect(misdirected(clean, ['Bayesian Optimization'], METHODS_SECTION)).toEqual([
      {
        label: 'Bayesian Optimization',
        slug: 'bayesian-optimization',
        owner: null,
        message:
          '"Bayesian Optimization" mints #bayesian-optimization, which no heading in the file claims',
      },
    ]);
  });
});
