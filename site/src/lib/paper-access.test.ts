/**
 * paper-access.test.ts: reading a paper and reusing its text are different rights.
 */
import { describe, it, expect } from 'vitest';
import papers from '../content/data/papers.json';
import { licenseTier } from './licenses';
import { PAPER_ACCESS, PAPER_ACCESS_META, paperAccess } from './paper-access';

describe('paperAccess', () => {
  it.each([
    // [license, isOa, group]
    ['cc-by', true, 'reusable'],
    ['cc-by-sa', true, 'reusable'],
    ['cc-by-nc', true, 'limited'],
    ['cc-by-nd', true, 'limited'],
    ['cc-by-nc-nd', true, 'limited'],
    // Free to read is not a grant: no license, or one the classifier cannot place.
    [null, true, 'unclear'],
    ['other-oa', true, 'unclear'],
    [null, false, 'closed'],
    // No OpenAlex record is not evidence that a paper is closed.
    [null, null, 'unrecorded'],
  ] as const)('puts license %j with isOa %j in %s', (license, isOa, group) => {
    expect(paperAccess({ license, isOa })).toBe(group);
  });

  it('marks exactly the free-to-read groups as free', () => {
    expect(PAPER_ACCESS.filter((a) => PAPER_ACCESS_META[a].freeToRead)).toEqual(['reusable', 'limited', 'unclear']);
  });

  it('agrees with the license tier on every paper, so the hub and the dashboard cannot disagree', () => {
    const refs = papers.references as { id: number; license: string | null; isOa: boolean | null }[];
    expect(refs.length).toBeGreaterThan(300);
    for (const r of refs) {
      const access = paperAccess(r);
      const tier = licenseTier(r.license);
      const reusable = tier === 'permissive' || tier === 'copyleft';
      expect(access === 'reusable', `ref ${r.id}`).toBe(reusable);
      expect(access === 'limited', `ref ${r.id}`).toBe(tier === 'restricted');
    }
  });
});
