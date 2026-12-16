/**
 * subject-id-map-api.test.ts: the subject half's entry schema, its note, and the served form
 * `buildSubjectMapApi` gives. Fixtures only: the committed map is held to the dry run and the DB
 * by db/subject-id-map.test.ts.
 */

import { describe, expect, it } from 'vitest';

import {
  ApiSubjectMapSchema,
  buildSubjectMapApi,
  OTHER_TARGET_TOKENS,
  OTHER_TARGETS,
  SUBJECT_FAMILIES,
  SUBJECT_KINDS,
  SubjectEntrySchema,
  SUBJECTS_NOTE,
  SubjectEntrySchema,
  type SubjectEntry,
} from './subject-id-map-api';

const ENTRIES: SubjectEntry[] = [
  { family: 'topic', v1Id: 'fixture-topic', kind: 'split', v2Keys: [], otherTargets: ['method-side'] },
  { family: 'alias', v1Id: 'Fixture Group & Tools', topic: 'fixture-theme', kind: 'list', v2Keys: ['area-a', 'sub-b'] },
  { family: 'area', v1Id: 'zeta', kind: 'id', v2Key: 'area-a' },
  { family: 'area', v1Id: 'alpha', kind: 'split', v2Keys: ['area-a', 'sub-b'], otherTargets: ['own-areas', 'method-rows'] },
  { family: 'alias', v1Id: 'Another Group', topic: 'fixture-theme', kind: 'id', v2Key: 'sub-b' },
  { family: 'topic', v1Id: 'fixture-theme', kind: 'list', v2Keys: ['area-a', 'sub-b'] },
];

describe('an entry', () => {
  it.each(ENTRIES.map((e) => [`${e.family} ${e.kind}`, e] as const))('accepts a well-formed %s', (_what, entry) => {
    expect(SubjectEntrySchema.safeParse(entry).success).toBe(true);
  });

  const base = { family: 'topic', v1Id: 'fixture-topic' };
  it.each([
    ['an id entry naming other targets', { ...base, kind: 'id', v2Key: 'area-a', otherTargets: ['own-areas'] }],
    ['an id entry with a list of keys', { ...base, kind: 'id', v2Keys: ['area-a'] }],
    ['a list of one key, which is an id entry', { ...base, kind: 'list', v2Keys: ['area-a'] }],
    ['a list naming other targets', { ...base, kind: 'list', v2Keys: ['area-a', 'sub-b'], otherTargets: ['own-areas'] }],
    ['a split entry with no target', { ...base, kind: 'split', v2Keys: [], otherTargets: [] }],
    ['a split entry with no otherTargets field', { ...base, kind: 'split', v2Keys: ['area-a'] }],
    ['a retired entry', { ...base, kind: 'retired', reason: 'gone' }],
    ['an other target the catalog cannot explain', { ...base, kind: 'split', v2Keys: [], otherTargets: ['elsewhere'] }],
    ['a v2 key not in key form', { ...base, kind: 'id', v2Key: 'Area A' }],
    ['a topic slug not in key form', { ...base, v1Id: 'Fixture Topic', kind: 'id', v2Key: 'area-a' }],
    ['an area entry naming a topic', { ...base, family: 'area', topic: 'fixture-theme', kind: 'id', v2Key: 'area-a' }],
    ['an alias naming no topic', { family: 'alias', v1Id: 'A Group', kind: 'id', v2Key: 'area-a' }],
    ['an alias on two lines', { family: 'alias', v1Id: 'A Group\nmore', topic: 'fixture-theme', kind: 'id', v2Key: 'area-a' }],
    ['an alias with a space at its end', { family: 'alias', v1Id: 'A Group ', topic: 'fixture-theme', kind: 'id', v2Key: 'area-a' }],
    ['a family version 1 did not serve', { ...base, family: 'method', kind: 'id', v2Key: 'area-a' }],
    ['a field no entry holds', { ...base, kind: 'id', v2Key: 'area-a', note: 'prose' }],
  ])('refuses %s', (_what, entry) => {
    expect(SubjectEntrySchema.safeParse(entry).success).toBe(false);
  });
});

describe('the served subject half', () => {
  const served = buildSubjectMapApi(ENTRIES);

  it('carries every entry and the note, in the shape the schema holds', () => {
    expect(ApiSubjectMapSchema.parse(served)).toEqual(served);
    expect(served.subjectsNote).toBe(SUBJECTS_NOTE);
    expect(served.subjects).toHaveLength(ENTRIES.length);
    expect(new Set(served.subjects)).toEqual(new Set(ENTRIES));
  });
  it('is sorted by family as SUBJECT_FAMILIES lists them, then by v1Id in character-code order', () => {
    const keys = served.subjects.map((e) => [SUBJECT_FAMILIES.indexOf(e.family), e.v1Id] as const);
    const sorted = [...keys].sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
    expect(keys).toEqual(sorted);
    // Code-unit order puts a capital before a small letter, where a locale order would not.
    expect(served.subjects.filter((e) => e.family === 'alias').map((e) => e.v1Id)).toEqual(['Another Group', 'Fixture Group & Tools']);
  });
  it('does not depend on the order it is given the entries in', () => {
    expect(buildSubjectMapApi([...ENTRIES].reverse())).toEqual(served);
  });
  it('leaves the entries it was given as they were', () => {
    const given = structuredClone(ENTRIES);
    buildSubjectMapApi(given);
    expect(given).toEqual(ENTRIES);
  });
});

describe('SUBJECT_KINDS', () => {
  it('names exactly the kinds the entry schema accepts, both directions', () => {
    // Read back out of the union rather than typed again here. zod 4 exposes every member
    // through `.options` and each member's discriminant through `.shape.kind.value`, the three
    // wrapped by `.refine(...)` included, so all six are readable.
    const fromSchema = SubjectEntrySchema.options.map((o) => o.shape.kind.value);
    // Fail closed: were zod's shape to move, `fromSchema` would read empty and an equality
    // assertion alone would pass vacuously against an empty list.
    expect(fromSchema.length).toBe(6);
    expect([...new Set(fromSchema)].sort()).toEqual([...SUBJECT_KINDS].sort());
  });
});

describe('the note', () => {
  it('explains every other target, in the words OTHER_TARGETS gives it', () => {
    for (const t of OTHER_TARGET_TOKENS) expect(SUBJECTS_NOTE).toContain(`\`${t}\`, ${OTHER_TARGETS[t]}`);
  });
  it('names every family and every kind', () => {
    for (const f of SUBJECT_FAMILIES) expect(SUBJECTS_NOTE).toContain(`\`${f}\``);
    for (const k of SUBJECT_KINDS) expect(SUBJECTS_NOTE).toContain(`\`${k}\``);
  });
  it('names only fields an entry holds, its families, kinds and other targets, and the catalog field an alias is', () => {
    const fields = new Set(ENTRIES.flatMap((e) => Object.keys(e)));
    const allowed = new Set([...fields, ...SUBJECT_FAMILIES, ...SUBJECT_KINDS, ...OTHER_TARGET_TOKENS, 'group']);
    const named = [...SUBJECTS_NOTE.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
    expect(named.filter((w) => !allowed.has(w))).toEqual([]);
    for (const f of fields) expect(named).toContain(f);
  });
  it('is one line', () => {
    expect(SUBJECTS_NOTE).not.toMatch(/\n/);
  });
});
