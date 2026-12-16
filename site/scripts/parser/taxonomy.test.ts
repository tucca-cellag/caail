/**
 * taxonomy.test.ts — tests for the Taxonomy.md definition extractor.
 *
 * Four suites:
 *   (A) a synthetic fixture exercising the H3-splitting / paragraph-flattening
 *       / whitespace-collapse behavior, and the axis separation that keeps a
 *       subject theme from answering for a matrix column;
 *   (B) the failure modes — a label defined twice within one axis, and
 *       definitions under an H2 nobody has assigned an axis to;
 *   (B2) the one section read but not served yet: it parses, it serves
 *       nothing, and only its exact name is let through;
 *   (C) the real repo-root Taxonomy.md ⨯ Papers.md invariant that every matrix
 *       row and column label has a non-empty definition *under its own axis*
 *       (the same guard the build enforces, pinned here so a drift is caught by
 *       `pnpm test` too).
 */

import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { RESEARCH_AREAS_SECTION, TAXONOMY_MD_PATH, buildTaxonomyModel, headingsUnder } from './taxonomy';
import { buildPapersModel } from './papers';
import { PLACEMENT_SPEC_DIR, VOCABULARY_FILE } from './placement-spec';

const FIXTURE = fileURLToPath(new URL('./taxonomy.fixture.md', import.meta.url));
const UNSERVED_FIXTURE = fileURLToPath(new URL('./taxonomy.unserved.fixture.md', import.meta.url));
const COLLISION_FIXTURE = fileURLToPath(
  new URL('./taxonomy.collision.fixture.md', import.meta.url),
);
const UNKNOWN_AXIS_FIXTURE = fileURLToPath(
  new URL('./taxonomy.unknown-axis.fixture.md', import.meta.url),
);

describe('buildTaxonomyModel (fixture)', () => {
  const { definitions, axes } = buildTaxonomyModel(FIXTURE);

  it('files each H3 under the axis of its enclosing H2', () => {
    expect(Object.keys(axes.area).sort()).toEqual(['Alpha', 'Beta']);
    expect(Object.keys(axes.method).sort()).toEqual(['Gamma / Delta']);
    expect(Object.keys(axes.theme).sort()).toEqual(['Alpha', 'Epsilon']);
  });

  it('collapses source line-wrapping to single spaces', () => {
    expect(axes.area['Alpha']).toBe('First paragraph of Alpha wrapped across two source lines.');
  });

  it('joins multiple paragraphs under one heading with a space', () => {
    expect(axes.area['Beta']).toBe('Beta paragraph one. Beta paragraph two.');
  });

  it('flattens markdown emphasis to plain text', () => {
    expect(axes.method['Gamma / Delta']).toBe(
      'Gamma definition with emphasis dropped and a cross-ref (→ Alpha).',
    );
  });

  it('ignores an unmapped H2 that carries no definitions', () => {
    expect(Object.keys(axes.area)).not.toContain('Notes (an H2 carrying no definitions)');
  });

  // The regression guard for tucca-cellag/caail#133 / tucca-cellag/caail-planning#208. `Alpha` is both a research
  // area and a subject theme in the fixture, mirroring `Bioprocess & Scale-Up`
  // in the real file. Under the previous whole-file flatten the theme (parsed
  // later) overwrote the column, and the only surviving check — "the label has
  // a non-empty definition" — still passed.
  describe('a label shared across axes (tucca-cellag/caail#133)', () => {
    it('keeps both definitions rather than letting the later one win', () => {
      expect(axes.area['Alpha']).not.toBe(axes.theme['Alpha']);
      expect(axes.theme['Alpha']).toContain('deliberately shares its label');
    });

    it('resolves the flat matrix lookup to the column, never the theme', () => {
      expect(definitions['Alpha']).toBe(axes.area['Alpha']);
    });

    it('keeps themes out of the flat matrix lookup entirely', () => {
      expect(definitions['Epsilon']).toBeUndefined();
      expect(Object.keys(definitions).sort()).toEqual(['Alpha', 'Beta', 'Gamma / Delta']);
    });
  });

  it('every value is non-empty', () => {
    for (const [axis, map] of Object.entries(axes)) {
      for (const [label, text] of Object.entries(map)) {
        expect(text.trim().length, `definition for ${axis}/${label}`).toBeGreaterThan(0);
      }
    }
  });
});

describe('buildTaxonomyModel (failure modes)', () => {
  it('throws when one label is defined twice within a single axis', () => {
    expect(() => buildTaxonomyModel(COLLISION_FIXTURE)).toThrow(
      /"### Alpha" is defined twice under "## Research areas \(columns\)"/,
    );
  });

  it('throws when definitions sit under an H2 that maps to no axis', () => {
    expect(() => buildTaxonomyModel(UNKNOWN_AXIS_FIXTURE)).toThrow(
      /"## Organism axis \(rows\)" carries 1 "###" definition\(s\) but is not a known axis/,
    );
  });
});

// `## Research areas` holds the definitions of the research areas that are to
// replace the matrix columns. It sits beside `## Research areas (columns)` until
// they do, so the parser has to accept it, and must serve none of it: what this
// model holds is what taxonomy.json serves.
describe('buildTaxonomyModel (a section read but not served yet)', () => {
  it('parses a Taxonomy.md that carries the section', () => {
    expect(() => buildTaxonomyModel(UNSERVED_FIXTURE)).not.toThrow();
  });

  it('serves none of its definitions, on any axis or in the flat lookup', () => {
    const model = buildTaxonomyModel(UNSERVED_FIXTURE);
    // Alpha is defined in both sections; the served one is the column's, once.
    expect(model.axes.area).toEqual({ Alpha: 'The served research-area definition of Alpha.' });
    expect(model.axes.method).toEqual({ Gamma: 'A method definition.' });
    expect(model.axes.theme).toEqual({});
    expect(Object.keys(model.definitions).sort()).toEqual(['Alpha', 'Gamma']);
    // Nothing of the section's text reaches the model, sub-areas included.
    expect(JSON.stringify(model)).not.toMatch(/Zeta|not served yet|Shares its label|introduction/);
  });

  it('still refuses a section whose name only resembles it', () => {
    // Only the exact heading is let through. A near miss carrying definitions is
    // an unmapped vocabulary like any other, and has to fail the same way.
    const dir = mkdtempSync(join(tmpdir(), 'caail-taxonomy-'));
    const path = join(dir, 'Taxonomy.md');
    writeFileSync(
      path,
      '# Near miss\n\n## Research areas (draft)\n\n### Zeta\nA definition under a section nobody named.\n',
    );
    expect(() => buildTaxonomyModel(path)).toThrow(
      /"## Research areas \(draft\)" carries 1 "###" definition\(s\) but is not a known axis/,
    );
  });
});

describe('Taxonomy.md ⨯ Papers.md (real files)', () => {
  const { definitions, axes } = buildTaxonomyModel();
  const papers = buildPapersModel();

  it('defines every matrix method row under the methods axis', () => {
    for (const method of papers.methods) {
      expect(axes.method[method]?.trim(), `definition for method "${method}"`).toBeTruthy();
    }
  });

  it('defines every matrix area column under the areas axis', () => {
    for (const area of papers.areas) {
      expect(axes.area[area.label]?.trim(), `definition for area "${area.label}"`).toBeTruthy();
    }
  });

  it('exposes every matrix label through the flat lookup too', () => {
    for (const label of [...papers.methods, ...papers.areas.map((a) => a.label)]) {
      expect(definitions[label]?.trim(), `flat definition for "${label}"`).toBeTruthy();
    }
  });

  // `Bioprocess & Scale-Up` was once BOTH a column and a theme, and the flatten bug
  // let the theme's blurb overwrite the column's scope. Splitting the axes removed the
  // clash at source by renaming the theme to `Bioprocess & Manufacturing`, so this now
  // asserts the convention rather than the collision: the column resolves to a real
  // scope definition, and the theme axis no longer claims that label.
  //
  // The axis-keying that fixed the original bug is still exercised — by the fixture
  // test above ("keeps both definitions rather than letting the later one win"), which
  // constructs a shared label deliberately. That is where it belongs: this file should
  // not depend on the real corpus continuing to contain a collision it just removed.
  it('resolves Bioprocess & Scale-Up to the column scope, and no theme claims that label', () => {
    const label = 'Bioprocess & Scale-Up';
    expect(axes.area[label]).toBeTruthy();
    expect(axes.theme[label]).toBeUndefined();
    expect(definitions[label]).toBe(axes.area[label]);
    // The column definition is the one that states what is out of scope.
    expect(definitions[label]).toMatch(/out of scope/i);
  });

  // The naming convention Taxonomy.md now states, made checkable: a column reads as a
  // problem, a theme as an &-joined subject, and no label appears on both axes. This is
  // what lets `db:check`'s bijection guard join on `area_key` and forbid label equality
  // — a label comparison would fail on every correct repo once this holds.
  it('shares no label between the research-area and subject-theme axes', () => {
    const shared = Object.keys(axes.area).filter((l) => axes.theme[l] !== undefined);
    expect(shared, `labels on both axes: ${shared.join(', ')}`).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// (D) `## Research areas` against the placement spec's vocabulary
// ---------------------------------------------------------------------------

describe('Taxonomy.md and the placement spec agree on how many areas there are', () => {
  /**
   * `## Research areas` restates the placement spec's vocabulary by hand, and
   * nothing else checks that the two agree.
   *
   * COUNTS ONLY, and the limit is not a detail. The spec stores KEYS
   * (`bioprocess`, `tea-lca`, `growth-factors-medium-proteins`) while the
   * headings are LABELS (`Bioprocess design`, `Techno-economics & life-cycle
   * assessment`), and the key-to-label map that would relate them does not
   * exist in this tree. Slugging a heading does not produce the spec's key: an
   * equality assertion over slugs would fail on five areas and four sub-areas
   * today, so it would be a worse check than none.
   *
   * So be plain about what this does NOT catch. It does not catch a rename on
   * either side. It does not catch a heading and a key that have drifted apart
   * in meaning while both still exist. It does not catch one area gaining a
   * sub-area while another loses one, because the sub-area figure is a total
   * across the section rather than per area. What it catches is an addition or
   * a removal on one side that the other did not make. The assertion that
   * compares the words arrives with the DB tables that carry both the key and
   * the label.
   *
   * The vocabulary is read out of the pinned copy rather than typed here. The
   * copy's sha256 pin is checked by `loadPlacementSpecVocabulary`, exercised in
   * `placement-spec.test.ts` and by `parse`, so this reads the file plainly.
   */
  const vocabulary = JSON.parse(
    readFileSync(join(PLACEMENT_SPEC_DIR, VOCABULARY_FILE), 'utf-8'),
  ) as { areas: string[]; sub_areas: string[] };
  const areas = headingsUnder(RESEARCH_AREAS_SECTION);

  it('carries one "###" heading per area the spec names', () => {
    expect(areas.map((a) => a.heading)).toHaveLength(vocabulary.areas.length);
  });

  it('carries one "####" heading per sub-area the spec names', () => {
    expect(areas.flatMap((a) => a.subHeadings)).toHaveLength(vocabulary.sub_areas.length);
  });

  it('counts one short when an area heading goes missing', () => {
    // Both figures above are read rather than typed, so neither can be nudged
    // into agreement, but an equality that has never been seen to fail is not
    // yet a check. This shows it failing: a COPY of the real file with one
    // `###` dropped counts one short of the spec. The real file is untouched.
    const src = readFileSync(TAXONOMY_MD_PATH, 'utf-8');
    const dropped = `### ${areas[0].heading}\n`;
    // Fail loudly rather than silently delete nothing, or delete two headings.
    expect(src.split(dropped).length - 1).toBe(1);

    const path = join(mkdtempSync(join(tmpdir(), 'taxonomy-areas-')), 'Taxonomy.md');
    writeFileSync(path, src.replace(dropped, ''));

    expect(headingsUnder(RESEARCH_AREAS_SECTION, path)).toHaveLength(
      vocabulary.areas.length - 1,
    );
  });
});
