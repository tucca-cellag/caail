import { describe, it, expect } from 'vitest';
import {
  assertOldestFirst, assertUniqueAnchors, reportGroups, reportSections, seriesAnchor, supersedingEdition,
  type ReportRecord,
} from './report-groups';

describe('seriesAnchor', () => {
  it('namespaces a recurring series by its slug', () => {
    expect(seriesAnchor({ id: 'report:gfi-soti-cm-2026', seriesSlug: 'gfi-soti-cultivated-meat' }))
      .toBe('series-gfi-soti-cultivated-meat');
  });

  it('keeps the live one-off anchor format (bookmarks depend on it)', () => {
    expect(seriesAnchor({ id: 'report:rethink-priorities-ai-and-cultivated-meat-2026', seriesSlug: null }))
      .toBe('series-report-rethink-priorities-ai-and-cultivated-meat-2026');
  });

  it('rejects a series slug in the one-off namespace instead of colliding', () => {
    // Without the guard this would equal the one-off anchor for report:x.
    expect(() => seriesAnchor({ id: 'report:a', seriesSlug: 'report-x' })).toThrow(/report-/);
    expect(() => seriesAnchor({ id: 'report:a', seriesSlug: 'Report_X' })).toThrow(/report-/);
  });

  it('rejects a series slug that slugifies to nothing, which would give "series-"', () => {
    expect(() => seriesAnchor({ id: 'report:a', seriesSlug: '--' })).toThrow(/slugifies to nothing/);
  });

  it('rejects an empty series slug, which would merge unrelated reports', () => {
    expect(() => seriesAnchor({ id: 'report:a', seriesSlug: '' })).toThrow(/empty seriesSlug/);
  });
});

describe('assertOldestFirst', () => {
  it('accepts oldest-first editions ending in the current one', () => {
    expect(() => assertOldestFirst({ id: 'report:b', seriesEditions: ['report:a', 'report:b'] })).not.toThrow();
    expect(() => assertOldestFirst({ id: 'report:a', seriesEditions: ['report:a'] })).not.toThrow();
  });
  it('throws if the parser ever emits newest-first, which would silently flip the page', () => {
    expect(() => assertOldestFirst({ id: 'report:b', seriesEditions: ['report:b', 'report:a'] })).toThrow(
      /not oldest-first/,
    );
  });
});

describe('assertUniqueAnchors', () => {
  it('throws when two series fold to one anchor', () => {
    expect(() => assertUniqueAnchors([{ slug: 'series-a-b' }, { slug: 'series-a-b' }])).toThrow(/duplicate/);
  });
  it('passes distinct anchors', () => {
    expect(() => assertUniqueAnchors([{ slug: 'series-a' }, { slug: 'series-b' }])).not.toThrow();
  });
});

describe('reportGroups over the committed data', () => {
  it('builds without tripping either guard', () => {
    expect(reportSections().length).toBeGreaterThan(0);
  });

  it('strips the edition label from every series name', () => {
    for (const g of reportGroups()) {
      expect(g.label.endsWith(` ${g.current.editionLabel}`), g.current.title).toBe(false);
      expect(g.label.length).toBeGreaterThan(0);
    }
  });
});

describe('supersedingEdition', () => {
  const rec = (id: string, current: boolean, supersededBy: string | null): ReportRecord => ({
    id, title: id, url: null, seriesSlug: 's', editionLabel: id.slice(-4), current, supersededBy,
    seriesEditions: ['report:s-2024', 'report:s-2026'], topics: [],
  });
  const newer = rec('report:s-2026', true, null);
  const older = rec('report:s-2024', false, 'report:s-2026');

  it('names the current edition for a superseded one, from its supersededBy', () => {
    expect(supersedingEdition(older, [older, newer])).toBe(newer);
  });

  it('is null for a current edition', () => {
    expect(supersedingEdition(newer, [older, newer])).toBeNull();
  });

  it('throws rather than dropping the note when supersededBy names an edition not held', () => {
    expect(() => supersedingEdition(older, [older])).toThrow(/report:s-2026/);
  });

  it('throws when current and supersededBy disagree', () => {
    expect(() => supersedingEdition(rec('report:s-2024', true, 'report:s-2026'), [newer])).toThrow(/current/);
    expect(() => supersedingEdition(rec('report:s-2024', false, null), [newer])).toThrow(/current/);
  });

  it('resolves every superseded edition in the committed data to a current one', () => {
    for (const g of reportGroups()) {
      for (const r of g.editions) {
        const next = supersedingEdition(r);
        if (r.current) expect(next, r.id).toBeNull();
        else expect(next?.current, `${r.id} → ${r.supersededBy}`).toBe(true);
      }
    }
  });
});
