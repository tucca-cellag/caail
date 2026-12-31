/**
 * hub-lists.test.ts: the topic, license and citation hubs' option counts, held to what
 * each option's view lists.
 *
 * Runs over the generated JSON (written by `pnpm parse`) through the same builders and
 * list functions the hub islands render. The index cards are checked against their views
 * and against the parser's own tallies (metrics.json, topics.json; the theme cards print
 * topics.json's), and the topic view's sub-tag counts against their views under each tier
 * and band filter.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import catalog from '../content/data/catalog.json';
import datasets from '../content/data/datasets.json';
import metrics from '../content/data/metrics.json';
import papers from '../content/data/papers.json';
import reports from '../content/data/reports.json';
import topicsData from '../content/data/topics.json';
import { CITATION_BANDS } from './citation-bands';
import { countMismatches } from './filter-counts';
import { matchesBand, matchesTier, type Secondary } from './hub-filters';
import {
  bandCounts,
  bandList,
  citationItems,
  licenseItems,
  licensePapers,
  NO_SECONDARY,
  tierCounts,
  tierList,
  topicCounts,
  topicInventoryRows,
  topicItems,
  topicList,
  topicViewHref,
  type TopicNode,
} from './hub-lists';
import { LICENSE_TIERS } from './licenses';
import { reportHubItems, type ReportRecord } from './report-groups';
import { TOPIC_CONTENT_TYPES } from './topic-types';

const BASE = '/';
const themes = topicsData.themes as TopicNode[];
const tags = topicsData.tags as TopicNode[];
const bySlug = new Map([...themes, ...tags].map((n) => [n.slug, n]));

// The content types whose items a topic view lists in full. Datasets are the exception: the
// parser also counts their inventory rows, which the view gives as one line, not a list.
const LISTED_KINDS = TOPIC_CONTENT_TYPES.map((t) => t.type).filter((type) => type !== 'dataset');

// A topic every item kind can carry, so the secondary filters below have something to narrow.
const busiestTheme = [...themes].sort((a, b) => b.counts.total - a.counts.total)[0];

/** The secondary filters a single view can carry, alone and together. */
const SECONDARIES: [string, Secondary][] = [
  ['no filter', NO_SECONDARY],
  ['a topic', { ...NO_SECONDARY, t: busiestTheme.slug }],
  ['a tier', { ...NO_SECONDARY, tier: 'permissive' }],
  ['a band', { ...NO_SECONDARY, band: '100to999' }],
  ['a topic, a tier and a band', { t: busiestTheme.slug, tier: 'unknown', band: '10to99' }],
];

describe('/licenses/ tier counts', () => {
  const items = licenseItems(catalog, datasets, BASE);

  it('reads a real catalog', () => {
    expect(items.length).toBeGreaterThan(200);
  });

  it.each(SECONDARIES)('each tier count equals its view, under %s', (_label, sec) => {
    const counts = tierCounts(items, sec);
    expect([...counts.keys()]).toEqual([...LICENSE_TIERS]);
    expect(countMismatches(counts, (tier) => tierList(items, tier, sec))).toEqual([]);
  });

  it('shows on the index what the dashboard counts', () => {
    const counts = tierCounts(items, NO_SECONDARY);
    for (const t of metrics.licenses.tiers) expect(counts.get(t.tier as never), t.tier).toBe(t.count);
  });

  it('follows the topic and band filters', () => {
    const all = tierCounts(items, NO_SECONDARY);
    const narrowed = tierCounts(items, { ...NO_SECONDARY, t: busiestTheme.slug });
    expect([...narrowed.values()].reduce((a, b) => a + b, 0)).toBeLessThan(
      [...all.values()].reduce((a, b) => a + b, 0),
    );
  });

  it('fails the agreement check on a wrong count', () => {
    const counts = tierCounts(items, NO_SECONDARY);
    const off = new Map(counts).set('copyleft', counts.get('copyleft')! - 1);
    expect(countMismatches(off, (tier) => tierList(items, tier, NO_SECONDARY))).toEqual([
      `copyleft: counted ${counts.get('copyleft')! - 1}, lists ${counts.get('copyleft')}`,
    ]);
  });
});

describe('/licenses/ papers, counted apart from the resources', () => {
  const items = licensePapers(papers, BASE);

  it('lists every reference once', () => {
    expect(items).toHaveLength(papers.references.length);
  });

  it.each(SECONDARIES)('each tier count equals its view, under %s', (_label, sec) => {
    const counts = tierCounts(items, sec);
    expect(countMismatches(counts, (tier) => tierList(items, tier, sec))).toEqual([]);
  });

  it('shows on the index what the dashboard counts', () => {
    const tier = tierCounts(items, NO_SECONDARY);
    const access = Object.fromEntries(metrics.paperAccess.groups.map((g) => [g.access, g.count]));
    expect(tier.get('permissive')! + tier.get('copyleft')!).toBe(access.reusable);
    expect(tier.get('restricted')).toBe(access.limited);
    expect(tier.get('unknown')).toBe(access.unclear + access.closed + access.unrecorded);
  });

  it('are listed by the view a license grid cell opens, which the cell does not count and its text says', () => {
    const resources = licenseItems(catalog, datasets, BASE);
    let more = 0;
    for (const row of metrics.licenses.bySubject) {
      for (const cell of row.cells) {
        const sec = { ...NO_SECONDARY, t: row.slug };
        const tier = cell.key as (typeof LICENSE_TIERS)[number];
        expect(tierList(resources, tier, sec).length, `${row.slug} ${tier}`).toBe(cell.count);
        if (tierList(items, tier, sec).length > 0) more++;
      }
    }
    expect(more).toBeGreaterThan(0);
    const page = readFileSync(new URL('../components/MetricsDashboard.astro', import.meta.url), 'utf-8').replace(/\s+/g, ' ');
    const text = page.slice(page.indexOf('Licensing by subject'), page.indexOf('rows={licenses.bySubject}'));
    expect(text).toMatch(/Any cell opens[^.]*papers/);
  });

  it('says why a paper is at Unknown, and names the license of every other', () => {
    const why = ['No clear license', 'Not free to read', 'No OpenAlex record'];
    for (const it of items) {
      if (it.tier === 'unknown') expect(why, it.label).toContain(it.license);
      else expect(it.license, it.label).toMatch(/^cc-|^cc0|^public-domain|^mit$/);
    }
  });

  it('lists the same papers for a tier and a topic whichever hub the link opens', () => {
    const sec: Secondary = { ...NO_SECONDARY, t: busiestTheme.slug };
    const topic = topicItems(papers, catalog, datasets, [], BASE);
    for (const tier of LICENSE_TIERS) {
      const onLicenses = tierList(items, tier, sec).map((it) => it.url);
      const onTopics = topicList(topic, busiestTheme, { ...NO_SECONDARY, tier })
        .filter((it) => it.kind === 'paper')
        .map((it) => it.url);
      expect(onTopics.sort(), tier).toEqual(onLicenses.sort());
    }
  });
});

describe('/citations/ band counts', () => {
  const items = citationItems(papers, catalog, datasets, BASE);

  it.each(SECONDARIES)('each band count equals its view, under %s', (_label, sec) => {
    const counts = bandCounts(items, sec);
    expect([...counts.keys()]).toEqual([...CITATION_BANDS]);
    expect(countMismatches(counts, (band) => bandList(items, band, sec))).toEqual([]);
  });

  it('shows on the index what the dashboard counts', () => {
    const counts = bandCounts(items, NO_SECONDARY);
    for (const b of metrics.citations.bands) expect(counts.get(b.band as never), b.band).toBe(b.count);
    expect([...counts.values()].reduce((a, b) => a + b, 0)).toBe(metrics.citations.withCount);
  });

  it('fails the agreement check on counts that ignore the active filters', () => {
    const sec: Secondary = { ...NO_SECONDARY, t: busiestTheme.slug };
    const stale = bandCounts(items, NO_SECONDARY);
    expect(countMismatches(stale, (band) => bandList(items, band, sec)).length).toBeGreaterThan(0);
  });
});

describe('/topics/ theme and sub-tag counts', () => {
  const items = topicItems(
    papers,
    catalog,
    datasets,
    reportHubItems(reports.reports as unknown as ReportRecord[], BASE),
    BASE,
  );
  /** What a topic's view shows: its list, plus the inventory-row line when unfiltered. */
  const viewSize = (node: TopicNode, sec: Secondary) =>
    topicList(items, node, sec).length + topicInventoryRows(items, node, sec);

  it('reads the real topic axis, the same themes and tags the dashboard counts', () => {
    // A floor, and a check that the hub reads the axis the parser tallied rather than a typed size.
    expect(themes.length).toBeGreaterThan(0);
    expect(tags.length).toBeGreaterThan(0);
    expect(themes.length).toBe(metrics.topics.themes);
    expect(tags.length).toBe(metrics.topics.tags);
    expect(themes.map((t) => t.slug).sort()).toEqual(metrics.topics.perTheme.map((t) => t.slug).sort());
  });

  it('each theme card prints the parser\'s tally, which is what its view shows', () => {
    // The card shows topics.json's counts.total beside its per-type pills. The hub's own
    // count of the theme's view must agree with it, or the card promises a different list.
    const counts = topicCounts(items, themes, NO_SECONDARY);
    expect([...counts.keys()]).toEqual(themes.map((t) => t.slug));
    expect(countMismatches(counts, (slug) => viewSize(bySlug.get(slug)!, NO_SECONDARY))).toEqual([]);
    for (const t of themes) {
      expect(counts.get(t.slug), t.slug).toBe(t.counts.total);
      // The card's per-type pills come from the parser; the listed kinds must agree with them.
      const listed = topicList(items, t, NO_SECONDARY);
      for (const kind of LISTED_KINDS) {
        expect(listed.filter((it) => it.kind === kind).length, `${t.slug} ${kind}`).toBe(t.counts[kind]);
      }
      expect(topicInventoryRows(items, t, NO_SECONDARY), `${t.slug} inventory rows`).toBeGreaterThanOrEqual(0);
    }
  });

  it('each sub-tag, with no tier or band on, counts what the parser counted for it', () => {
    // Unfiltered, a sub-tag's count is its listed items plus its inventory-row line, and
    // that has to come to the parser's tally for the tag.
    const counts = topicCounts(items, tags, NO_SECONDARY);
    expect([...counts.keys()]).toEqual(tags.map((t) => t.slug));
    for (const tag of tags) {
      expect(counts.get(tag.slug), tag.slug).toBe(tag.counts.total);
      expect(topicInventoryRows(items, tag, NO_SECONDARY), `${tag.slug} inventory rows`).toBeGreaterThanOrEqual(0);
    }
  });

  it.each(SECONDARIES.filter(([, sec]) => sec.t === null))(
    'each sub-tag counts what its view shows, under %s',
    (_label, sec) => {
      for (const theme of themes) {
        const subtags = theme.tags.map((s) => bySlug.get(s)!);
        const counts = topicCounts(items, subtags, sec);
        expect([...counts.keys()]).toEqual(theme.tags);
        expect(countMismatches(counts, (slug) => viewSize(bySlug.get(slug)!, sec))).toEqual([]);
      }
    },
  );

  it('narrows the sub-tag counts by the active tier and band, to the listed items alone', () => {
    // Inventory rows carry no tier or band, so a narrowed count is the matching listed items.
    const sec: Secondary = { ...NO_SECONDARY, tier: 'permissive', band: '10to99' };
    let narrowedSomething = false;
    for (const tag of tags) {
      const n = topicCounts(items, [tag], sec).get(tag.slug)!;
      const matching = items.filter(
        (it) => it.topics.some((r) => r.slug === tag.slug) && matchesTier(it.tier, sec.tier) && matchesBand(it.citationCount, sec.band),
      ).length;
      expect(n, tag.slug).toBe(matching);
      if (n < tag.counts.total) narrowedSomething = true;
    }
    expect(narrowedSomething).toBe(true);
  });

  it('keeps a sub-tag that holds nothing under the filters, at 0', () => {
    const sec: Secondary = { ...NO_SECONDARY, tier: 'copyleft', band: '1000plus' };
    const counts = topicCounts(items, tags, sec);
    expect(counts.size).toBe(tags.length);
    expect([...counts.values()]).toContain(0);
  });

  it('links a sub-tag to a view that keeps the tier and band its count follows', () => {
    expect(topicViewHref('/', 'serum-free-media', { t: 'media-growth-factors', tier: 'permissive', band: '10to99' })).toBe(
      '/topics/?t=serum-free-media&tier=permissive&band=10to99',
    );
    expect(topicViewHref('/', 'serum-free-media', NO_SECONDARY)).toBe('/topics/?t=serum-free-media');
  });

  it('fails the agreement check on a sub-tag count that ignores the filters', () => {
    const sec: Secondary = { ...NO_SECONDARY, tier: 'permissive' };
    const stale = topicCounts(items, tags, NO_SECONDARY);
    expect(countMismatches(stale, (slug) => viewSize(bySlug.get(slug)!, sec)).length).toBeGreaterThan(0);
  });
});

describe('hub item links and entries with no topics', () => {
  // Small fixtures, so the links are checked whatever the generated data happens to hold:
  // a paper with no DOI (it links to the explorer) and a dataset entry with no home of its
  // own (it links to its card on its species page).
  const ref = { slug: 'serum-free-media', label: 'Serum-free media', theme: 'media-growth-factors' };
  const fixturePapers = { references: [{ authorsText: 'Doe, J.', year: 2024, title: 'A paper', doi: null, topics: [ref], citedByOpenAlex: 5 }] };
  const fixtureDatasets = {
    entries: [{ name: 'An atlas', url: null, page: 'Cow', anchor: 'an-atlas', topics: [ref], tier: 'permissive', license: 'CC-BY', citationCount: 3 }],
  };
  const noCatalog = { software: [], databases: [] };

  it.each([
    ['/', ''],
    ['/sub', '/sub'],
    ['/sub/', '/sub'],
  ])('joins the base %j to a path with exactly one slash', (base, prefix) => {
    const explorer = `${prefix}/papers/explorer/`;
    const card = `${prefix}/datasets/cow/#an-atlas`;
    const topic = topicItems(fixturePapers, noCatalog, fixtureDatasets, [], base);
    expect(topic.find((it) => it.kind === 'paper')?.url).toBe(explorer);
    expect(topic.find((it) => it.kind === 'dataset')?.url).toBe(card);
    expect(licenseItems(noCatalog, fixtureDatasets, base)[0].url).toBe(card);
    const cited = citationItems(fixturePapers, noCatalog, fixtureDatasets, base);
    expect(cited.find((it) => it.kind === 'paper')?.url).toBe(explorer);
    expect(cited.find((it) => it.kind === 'dataset')?.url).toBe(card);
  });

  it('lists an entry that carries no topics under no topic, rather than failing the view', () => {
    const bare = { name: 'Untagged', url: 'https://example.org/', tier: 'unknown', license: null, citationCount: null };
    const items = topicItems({ references: [] }, { software: [bare], databases: [bare] }, { entries: [{ ...bare, page: 'Cow', anchor: 'untagged' }] }, [], BASE);
    expect(items).toHaveLength(3);
    for (const node of [...themes, ...tags]) expect(topicList(items, node, NO_SECONDARY)).toEqual([]);
  });
});
