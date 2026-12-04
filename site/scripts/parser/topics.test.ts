/**
 * topics.test.ts — the topic model folded from committed NDJSON.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, it, expect } from 'vitest';
import { NDJSON_DIR } from '../db/lib.js';
import { TOPIC_CONTENT_TYPES, type TopicType } from '../../src/lib/topic-types.ts';
import {
  buildTopicsModel, topicsByItemId, catalogNameKey, catalogJoinKey, unresolvedTopicItems, topicAssignmentStats,
} from './topics.js';
import { FX, removeTopicAxisFixtures, writeTopicAxisFixture } from './topic-axis-fixture.js';

afterEach(removeTopicAxisFixtures);

describe('the topic-axis fixture', () => {
  it('removes every directory it wrote, so a run leaves nothing in the temporary directory', () => {
    const dirs = [writeTopicAxisFixture(), writeTopicAxisFixture()];
    for (const d of dirs) expect(existsSync(d), d).toBe(true);
    removeTopicAxisFixtures();
    for (const d of dirs) expect(existsSync(d), `${d} is still there after removeTopicAxisFixtures`).toBe(false);
  });
});

describe('field reports on the topic axis (fixture corpus)', () => {
  const none = { paperIds: new Set([FX.paper]), catalogKeys: new Set<string>(), datasetEntryIds: new Set<string>() };

  it('the orphan guard flags a tag on a report the site does not hold, and passes the ones it does', () => {
    // A `report:` tag used to fall through every branch of the guard: neither resolved nor
    // flagged, so a tag on a renamed or removed report shipped silently.
    const dir = writeTopicAxisFixture({
      extraItemTopics: [{ item_id: 'report:fx-survey-2099', topic_id: `topic:${FX.theme}` }],
    });
    const reportIds = new Set([FX.superseded, FX.current]);
    expect(unresolvedTopicItems({ ...none, reportIds }, dir)).toEqual(['report:fx-survey-2099']);
    // The other direction: with every tagged report held, nothing is flagged.
    expect(unresolvedTopicItems({ ...none, reportIds }, writeTopicAxisFixture())).toEqual([]);
    // And a held report that drops out of the site is flagged, not skipped.
    expect(unresolvedTopicItems({ ...none, reportIds: new Set([FX.superseded]) }, writeTopicAxisFixture()))
      .toEqual([FX.current]);
  });

  it('the orphan guard flags a tag whose id names no content type, rather than skipping it', () => {
    const dir = writeTopicAxisFixture({
      extraItemTopics: [{ item_id: 'talk:some-lecture', topic_id: `topic:${FX.theme}` }],
    });
    const reportIds = new Set([FX.superseded, FX.current]);
    expect(unresolvedTopicItems({ ...none, reportIds }, dir)).toEqual(['talk:some-lecture']);
  });

  it('refuses a corpus holding an item type the topic axis does not name', () => {
    // The guard that would have caught field reports when they landed: their items were in
    // items.ndjson, tagged, and counted by nothing.
    const dir = writeTopicAxisFixture({ extraItems: [{ id: 'talk:some-lecture', type: 'talk', slug: 'some-lecture' }] });
    expect(() => buildTopicsModel(dir)).toThrow(/talk/);
  });

  it('counts the By the Numbers coverage over one population: the items of the axis\'s types', () => {
    // The fixture holds one paper and two reports, all tagged, and one untagged report;
    // a fifth tag row names an item the corpus does not hold. That row is not a tag on any
    // counted item, so it must not swell the tag count beside "X of Y items".
    const dir = writeTopicAxisFixture({
      extraItems: [{ id: 'report:fx-untagged-2026', type: 'report', slug: 'fx-untagged-2026' }],
      extraItemTopics: [{ item_id: 'report:fx-not-held', topic_id: `topic:${FX.theme}` }],
    });
    expect(topicAssignmentStats(dir)).toEqual({ assignments: 3, taggedItems: 3, taggableItems: 4 });
  });

  it('refuses an item whose id does not carry its type\'s prefix', () => {
    const dir = writeTopicAxisFixture({ extraItems: [{ id: 'rep:odd-one', type: 'report', slug: 'odd-one' }] });
    expect(() => buildTopicsModel(dir)).toThrow(/rep:odd-one/);
  });
});

describe('the By the Numbers subject-coverage population (committed corpus)', () => {
  it('is every row of each on-axis type\'s DB table, as the dashboard copy says', () => {
    // MetricsDashboard.astro says the coverage figure counts "papers in every section and
    // datasets' inventory rows as well as their curated entries". That is hand-typed, so it
    // is held here to the figure: taggableItems must equal the rows of each on-axis type's
    // own DB table(s), read without items.ndjson, which is what topicAssignmentStats reads.
    const read = (name: string): Record<string, unknown>[] => {
      const text = readFileSync(join(NDJSON_DIR, `${name}.ndjson`), 'utf-8').trim();
      return text ? text.split('\n').map((l) => JSON.parse(l)) : [];
    };
    const papers = read('papers');
    const catalog = read('catalog');
    const datasetRows = read('dataset_rows');
    const datasetEntries = read('dataset_entries');
    const perType: Record<TopicType, number> = {
      paper: papers.length, // every section, not only the matrix-eligible References
      software: catalog.filter((r) => String(r.item_id).startsWith('sw:')).length,
      database: catalog.filter((r) => String(r.item_id).startsWith('db:')).length,
      dataset: datasetRows.length + datasetEntries.length, // inventory rows and curated entries
      report: read('reports').length,
    };
    // A type added to the axis needs its table named here, which is the moment to re-read
    // the dashboard copy.
    for (const t of TOPIC_CONTENT_TYPES) expect(perType[t.type], `no DB table counted for ${t.type}`).toBeTypeOf('number');
    // The two clauses of the copy are only tested if the corpus exercises them.
    expect(papers.some((p) => p.section !== 'References'), 'no paper outside References').toBe(true);
    expect(datasetRows.length > 0 && datasetEntries.length > 0, 'no inventory row or no curated entry').toBe(true);

    const sum = TOPIC_CONTENT_TYPES.reduce((n, t) => n + perType[t.type], 0);
    expect(topicAssignmentStats().taggableItems, JSON.stringify(perType)).toBe(sum);

    // And the copy still says so. Changing the population means changing this test, and
    // the sentence it pins.
    const dashboard = readFileSync(
      fileURLToPath(new URL('../../src/components/MetricsDashboard.astro', import.meta.url)),
      'utf-8',
    ).replace(/\s+/g, ' ');
    for (const claim of ['papers in every section', "datasets' inventory rows as well as their curated entries"]) {
      expect(dashboard.split(claim).length - 1, `MetricsDashboard.astro no longer says "${claim}" once`).toBe(1);
    }
  });
});

describe('catalogJoinKey collision (what the generate-data uniqueness guard catches)', () => {
  it('two names differing only in a leading block-marker collapse to the SAME key', () => {
    // catalogNameKey re-parses the name as markdown, so `1. Foo` parses as a list item and
    // flattens to `Foo` — colliding with a plain `Foo` at the same (type,url). The build
    // guard asserts join-key uniqueness so this fails loudly instead of stealing topics.
    const a = catalogJoinKey('software', 'https://x', '1. Foo');
    const b = catalogJoinKey('software', 'https://x', 'Foo');
    expect(a).toBe(b); // collision — the guard rejects a catalog where both exist
  });
  it('distinct plain names at the same url do NOT collide', () => {
    expect(catalogJoinKey('database', 'https://x', 'PISCES')).not.toBe(catalogJoinKey('database', 'https://x', 'ATLAS'));
  });
});

describe('catalogNameKey (parser mdastToString ↔ NDJSON inlineMd name normalization)', () => {
  it('collapses every inline-markdown construct inlineMd emits to the same plain text', () => {
    // NDJSON side (inlineMd, markdown-preserving) vs parser side (mdastToString, plain)
    expect(catalogNameKey('`FooDB`')).toBe(catalogNameKey('FooDB'));     // inline code
    expect(catalogNameKey('*Foo*')).toBe(catalogNameKey('Foo'));         // emphasis
    expect(catalogNameKey('**Foo**')).toBe(catalogNameKey('Foo'));       // strong
    expect(catalogNameKey('~~Foo~~')).toBe(catalogNameKey('Foo'));       // strikethrough
    expect(catalogNameKey('![Build](badge.svg)')).toBe(catalogNameKey('Build')); // image-as-text → alt
  });
  it('leaves a literal (intraword) underscore intact', () => {
    expect(catalogNameKey('cell_2_sentence')).toBe('cell_2_sentence');
  });
  it('is a no-op for a plain name', () => {
    expect(catalogNameKey('AlphaFold')).toBe('AlphaFold');
  });
});

describe('buildTopicsModel', () => {
  const m = buildTopicsModel();

  it('builds 8 themes with counts and child tags', () => {
    expect(m.themes).toHaveLength(8);
    const meta = m.themes.find((t) => t.slug === 'metabolism-modeling')!;
    expect(meta.counts.total).toBeGreaterThan(0);
    expect(meta.tags.length).toBeGreaterThan(0);
    // Every theme now names exactly one matrix research area; `db:check`'s
    // bijection guard asserts no theme carries a null areaKey.
    expect(meta.areaKey).toBe('metabolic');
    expect(m.themes.every((t) => t.areaKey !== null)).toBe(true);
  });

  it('a theme count is the deduped union, so >= any of its child-tag counts', () => {
    for (const theme of m.themes) {
      const childTotals = theme.tags.map((s) => m.tags.find((t) => t.slug === s)!.counts.total);
      expect(theme.counts.total).toBeGreaterThanOrEqual(Math.max(0, ...childTotals));
    }
  });

  it('every fine tag points at a real theme', () => {
    const themeSlugs = new Set(m.themes.map((t) => t.slug));
    for (const tag of m.tags) expect(themeSlugs.has(tag.theme!)).toBe(true);
  });
});

describe('topicsByItemId', () => {
  const byId = topicsByItemId();
  it('maps content items to deduped topic refs (theme carried on each)', () => {
    expect(byId.size).toBeGreaterThan(0);
    for (const refs of byId.values()) {
      const slugs = refs.map((r) => r.slug);
      expect(new Set(slugs).size).toBe(slugs.length); // deduped
      for (const r of refs) expect(typeof r.theme).toBe('string');
    }
  });
  it('both GNPS listings carry topics (distinct item ids)', () => {
    expect((byId.get('sw:gnps') ?? []).length).toBeGreaterThan(0);
    expect((byId.get('db:gnps') ?? []).length).toBeGreaterThan(0);
  });
});
