/**
 * The search-query redaction rule.
 *
 * Until tucca-cellag/caail-planning#157 these cases were split in two: the
 * behaviour below lived beside the client in analytics.test.ts, and a second
 * corpus in workers/events/src/index.test.ts ran the site's copy and the events
 * Worker's copy over one input at a time and failed when they disagreed. There
 * is one implementation now, so that corpus is here as what the rule does,
 * rather than as a comparison. It still pins each constant at its boundary
 * (80/81 characters, 6/7 bare digits), which is the drift most likely to go
 * unnoticed, and it is still the corpus to EXTEND rather than reason about by
 * eye: the collector applies this to text a visitor typed, from a caller that
 * need not be the site.
 */
import { describe, it, expect } from 'vitest';
import { MAX_QUERY_LEN, MIN_BARE_ID_DIGITS, normalizeQuery } from './search-query';

describe('normalizeQuery', () => {
  it('trims, collapses whitespace and lowercases', () => {
    expect(normalizeQuery('  Serum-Free   Media ')).toBe('serum-free media');
  });

  it('rejects queries shorter than two characters', () => {
    expect(normalizeQuery('a')).toBeNull();
    expect(normalizeQuery('   ')).toBeNull();
  });

  it('rejects anything holding an @, so a pasted address is never recorded', () => {
    expect(normalizeQuery('someone@example.com')).toBeNull();
  });

  it('rejects pasted prose beyond the length cap', () => {
    expect(normalizeQuery('x'.repeat(81))).toBeNull();
    expect(normalizeQuery('x'.repeat(80))).toBe('x'.repeat(80));
  });

  it('rejects letterless digit strings that look like a phone number or SSN', () => {
    expect(normalizeQuery('6176270000')).toBeNull();
    expect(normalizeQuery('123-45-6789')).toBeNull();
  });

  it('keeps accessions and DOIs, which are exactly what this corpus is searched for', () => {
    expect(normalizeQuery('GSE123456')).toBe('gse123456');
    expect(normalizeQuery('10.1038/s41586-024-1')).toBe('10.1038/s41586-024-1');
    expect(normalizeQuery('CHO cell line K1')).toBe('cho cell line k1');
  });

  it('keeps a short letterless number, which carries no identifying value', () => {
    expect(normalizeQuery('10.1038')).toBe('10.1038');
  });
});

/**
 * The corpus the Worker's differential test carried, now read as what the rule
 * does to each input. Every case is stated as its own expectation rather than
 * as a loop, so a change to the rule names the input it changed.
 */
describe('normalizeQuery over the redaction corpus', () => {
  it.each<[string, string | null]>([
    // Ordinary queries, kept.
    ['scaffolding', 'scaffolding'],
    ['MEDIA optimization', 'media optimization'],
    ['  spaced   out  ', 'spaced out'],
    ['gse123456', 'gse123456'],
    ['10.1038/s41586', '10.1038/s41586'],
    ['\u03c3-factor', '\u03c3-factor'],
    // Redacted: too short, too long, an address, a bare identifier.
    ['', null],
    ['a', null],
    ['x'.repeat(81), null],
    ['x'.repeat(80), 'x'.repeat(80)],
    ['someone@example.com', null],
    ['5551234567', null],
    ['555-123-4567', null],
    ['123456', '123456'],
    ['1234567', null],
    ['12 34 56 7', null],
    // Boundary cases where a rewrite of the rule could plausibly diverge.
    ['  ', null],
    ['ab', 'ab'],
    ['\t\nab\r ', 'ab'],
    ['A1', 'a1'],
    ['0000000a', '0000000a'],
  ])('reads %j as %j', (input, expected) => {
    expect(normalizeQuery(input)).toBe(expected);
  });

  // The two constants, at the boundary, through the rule rather than by reading
  // the literals back: a corpus case above would still pass if a constant and
  // its cases moved together.
  it('admits a query of exactly MAX_QUERY_LEN characters and refuses one longer', () => {
    expect(normalizeQuery('x'.repeat(MAX_QUERY_LEN))).toBe('x'.repeat(MAX_QUERY_LEN));
    expect(normalizeQuery('x'.repeat(MAX_QUERY_LEN + 1))).toBeNull();
  });

  it('admits one digit fewer than MIN_BARE_ID_DIGITS and refuses that many', () => {
    expect(normalizeQuery('1'.repeat(MIN_BARE_ID_DIGITS - 1))).toBe('1'.repeat(MIN_BARE_ID_DIGITS - 1));
    expect(normalizeQuery('1'.repeat(MIN_BARE_ID_DIGITS))).toBeNull();
  });
});
