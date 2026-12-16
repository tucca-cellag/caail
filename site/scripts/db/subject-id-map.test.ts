/**
 * subject-id-map.test.ts: generating the subject half of the id map, and the committed map.
 *
 * The committed map is held to the DB and the pinned dry run as they are committed, every count
 * and mapping read from them. The generator's refusals, and the list kind today's dry run has no
 * row of, are shown on fixtures with made-up keys.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { importNdjson, REPO_ROOT } from './lib';
import {
  generateSubjectIdMap,
  populationOf,
  readDbSubjectPopulation,
  serializeSubjectIdMap,
  subjectIdMapPathOf,
  type V1SubjectPopulation,
} from './subject-id-map';
import { loadV1DryRun, type V1DryRun } from '../parser/placement-spec';
import type { SubjectEntry } from '../parser/subject-id-map-api';

const sorted = (p: V1SubjectPopulation): V1SubjectPopulation => ({
  areas: [...p.areas].sort(),
  topics: [...p.topics].sort(),
  aliases: [...p.aliases].sort((a, b) => (a.alias < b.alias ? -1 : 1)),
});

describe('the committed map', () => {
  const db = importNdjson();
  const population = readDbSubjectPopulation(db);
  const dryRun = loadV1DryRun();
  const text = readFileSync(subjectIdMapPathOf(REPO_ROOT), 'utf-8');
  const entries = (JSON.parse(text) as { entries: SubjectEntry[] }).entries;

  it('is what the generator writes from the DB and the pinned dry run, byte for byte', () => {
    const generated = generateSubjectIdMap(dryRun, population);
    expect(generated.problems).toEqual([]);
    expect(text).toBe(serializeSubjectIdMap(generated.entries));
  });
  it('holds one entry for every v1 area key, topic and alias the DB holds, and no other', () => {
    expect(sorted(populationOf(entries))).toEqual(sorted(population));
    expect(entries).toHaveLength(population.areas.length + population.topics.length + population.aliases.length);
  });
  it('maps each area and topic as its dry-run row says', () => {
    for (const e of entries.filter((x) => x.family !== 'alias')) {
      const row = (e.family === 'area' ? dryRun.areas : dryRun.topics)[e.v1Id]!;
      if (e.kind === 'split') {
        expect(row.split, e.v1Id).toBe(true);
        expect([e.v2Keys, e.otherTargets], e.v1Id).toEqual([row.v2_keys, row.other_targets]);
      } else {
        expect(row.split, e.v1Id).toBe(false);
        expect(e.kind === 'id' ? [e.v2Key] : e.v2Keys, e.v1Id).toEqual(row.v2_keys);
      }
    }
  });
  it('maps each alias as the topic it follows', () => {
    const strip = ({ family: _f, v1Id: _v, ...rest }: SubjectEntry) => {
      const { topic: _t, ...mapping } = rest as typeof rest & { topic?: string };
      return mapping;
    };
    const topics = new Map(entries.filter((e) => e.family === 'topic').map((e) => [e.v1Id, strip(e)]));
    for (const e of entries) {
      if (e.family === 'alias') expect(strip(e), e.v1Id).toEqual(topics.get(e.topic));
    }
  });
});

describe('reading the v1 ids from the DB', () => {
  it('gives each alias the slug of the topic it follows, not its item id', () => {
    const db = importNdjson();
    const raw = db.prepare('SELECT alias, topic_id FROM aliases').all() as { alias: string; topic_id: string }[];
    const read = new Map(readDbSubjectPopulation(db).aliases.map((a) => [a.alias, a.topic]));
    for (const r of raw) expect(`topic:${read.get(r.alias)}`).toBe(r.topic_id);
  });
});

describe('generating from a fixture', () => {
  const row = (v2_keys: string[], other_targets: string[], split: boolean) => ({ v2_keys, other_targets, split }) as V1DryRun['areas'][string];
  const DRY = {
    areas: { 'area-one': row(['key-a'], [], false), 'area-two': row(['key-a', 'key-b'], [], false) },
    topics: {
      'theme-one': row(['key-b', 'sub-c'], ['own-areas', 'method-rows'], true),
      'tag-one': row([], ['method-side'], true),
    },
  };
  const POP: V1SubjectPopulation = {
    areas: ['area-two', 'area-one'],
    topics: ['theme-one', 'tag-one'],
    aliases: [{ alias: 'Group Two', topic: 'theme-one' }, { alias: 'Group One', topic: 'tag-one' }],
  };

  it('makes an id, a list and a split entry from the rows that say so, and maps an alias as its topic', () => {
    const { entries, problems } = generateSubjectIdMap(DRY, POP);
    expect(problems).toEqual([]);
    expect(entries).toEqual([
      { family: 'area', v1Id: 'area-one', kind: 'id', v2Key: 'key-a' },
      { family: 'area', v1Id: 'area-two', kind: 'list', v2Keys: ['key-a', 'key-b'] },
      { family: 'topic', v1Id: 'tag-one', kind: 'split', v2Keys: [], otherTargets: ['method-side'] },
      { family: 'topic', v1Id: 'theme-one', kind: 'split', v2Keys: ['key-b', 'sub-c'], otherTargets: ['own-areas', 'method-rows'] },
      { family: 'alias', v1Id: 'Group One', topic: 'tag-one', kind: 'split', v2Keys: [], otherTargets: ['method-side'] },
      { family: 'alias', v1Id: 'Group Two', topic: 'theme-one', kind: 'split', v2Keys: ['key-b', 'sub-c'], otherTargets: ['own-areas', 'method-rows'] },
    ]);
  });
  it('gives the same file whatever order the v1 ids come in, and reads them back out of it', () => {
    const reversed = { areas: [...POP.areas].reverse(), topics: [...POP.topics].reverse(), aliases: [...POP.aliases].reverse() };
    const a = generateSubjectIdMap(DRY, POP).entries;
    expect(serializeSubjectIdMap(generateSubjectIdMap(DRY, reversed).entries)).toBe(serializeSubjectIdMap(a));
    expect(sorted(populationOf(a))).toEqual(sorted(POP));
  });
  it('leaves the dry run\'s lists as they were when it copies them', () => {
    const dry = structuredClone(DRY);
    const { entries } = generateSubjectIdMap(dry, POP);
    for (const e of entries) if (e.kind !== 'id') e.v2Keys.push('changed');
    expect(dry).toEqual(DRY);
  });

  it.each([
    ['a v1 area with no row', { ...POP, areas: [...POP.areas, 'area-three'] }, DRY, 'the v1 area "area-three" has no row in the dry run'],
    ['a v1 topic with no row', { ...POP, topics: [...POP.topics, 'tag-two'] }, DRY, 'the v1 topic "tag-two" has no row in the dry run'],
    ['a row for an area that is no v1 area', { ...POP, areas: ['area-one'] }, DRY, 'the dry run maps the area "area-two", which is no v1 area'],
    ['a row for a topic that is no v1 topic', { ...POP, topics: ['theme-one'], aliases: [POP.aliases[0]!] }, DRY,
      'the dry run maps the topic "tag-one", which is no v1 topic'],
    ['an alias following a topic that is no v1 topic', { ...POP, aliases: [...POP.aliases, { alias: 'Group Three', topic: 'tag-two' }] }, DRY,
      'the alias "Group Three" follows "tag-two", which is no v1 topic'],
    ['an area listed twice', { ...POP, areas: [...POP.areas, 'area-one'] }, DRY, 'the v1 area "area-one" is listed twice'],
    ['an alias listed twice', { ...POP, aliases: [...POP.aliases, POP.aliases[0]!] }, DRY, 'the alias "Group Two" is listed twice'],
    ['an alias that is not one line', { ...POP, aliases: [...POP.aliases, { alias: 'Group\nThree', topic: 'tag-one' }] }, DRY,
      'the v1 alias "Group\\nThree" makes no valid entry'],
  ])('refuses %s, naming it', (_what, population, dry, message) => {
    const { problems } = generateSubjectIdMap(dry, population);
    expect(problems.join('\n')).toContain(message);
  });
});
