/**
 * hub-lists.ts: what the topic, license and citation hubs list, and the count on each of
 * their filter options.
 *
 * Each hub builds its items here and renders one option's view with the matching list
 * function (`tierList`, `bandList`, `topicList`). The license and citation index cards and
 * the topic view's sub-tag links count with `countOptions` over those same functions (see
 * filter-counts.ts for the rule), so a card cannot promise a number its view does not show.
 * The theme cards print the parser's tally beside its per-type pills; the test holds that
 * tally equal to `topicTotal`, what each theme's view lists.
 *
 * A hub's index applies none of the secondary filters (`?t=`, `?tier=`, `?band=`): they are
 * read only on a single tier, band or topic view. So an index card counts its whole view,
 * and on a view the sub-tag counts follow the active tier and band filters.
 *
 * The builders take the generated data as arguments instead of importing it (and the
 * topic hub's report items ready-built), so each hub's island still bundles only the data
 * files it already read.
 */
import { openAlexWorksUrl } from './citation-format';
import { CITATION_BANDS, citationBand, type CitationBand } from './citation-bands';
import { countOptions } from './filter-counts';
import { hubUrl, matchesBand, matchesTier, matchesTopic, type Secondary, type TopicRef } from './hub-filters';
import { LICENSE_TIERS, licenseTier, type LicenseTier } from './licenses';
import { PAPER_ACCESS_META, paperAccess } from './paper-access';
import type { ReportHubItem } from './report-groups';
import { TOPIC_CONTENT_TYPES, type TopicCounts, type TopicType } from './topic-types';

/** Generated JSON, read as loosely as the hubs always have. */
type Data = Record<string, any>;

/** No secondary filter: what a hub's index applies. */
export const NO_SECONDARY: Secondary = { t: null, tier: null, band: null };

// Every site link this module builds joins the base the same way, trailing slash or not:
// '/' and '/sub/' give '/papers/...' and '/sub/papers/...', and so does '/sub'. The topic
// hub's field-report links are not built here: they come from `reportHubItems` in
// report-groups.ts.
const trim = (base: string) => base.replace(/\/$/, '');
const datasetPageUrl = (base: string, e: any) => `${trim(base)}/datasets/${String(e.page).toLowerCase()}/#${e.anchor}`;
const explorerUrl = (base: string) => `${trim(base)}/papers/explorer/`;
/** A paper's own page: its DOI, or the explorer when it has none. */
const paperUrl = (r: any, base: string): string => (r.doi ? `https://doi.org/${r.doi}` : explorerUrl(base));
const paperLabel = (r: any): string => (r.title as string | null) ?? (r.authorsText as string);

// ---------------------------------------------------------------------------------------
// /licenses/
// ---------------------------------------------------------------------------------------

export type LicenseItem = {
  kind: 'paper' | 'software' | 'database' | 'dataset';
  label: string;
  url: string;
  tier: LicenseTier;
  /** The recorded license. For a paper at Unknown, what is known about reading it. */
  license: string | null;
  topics: TopicRef[];
  citationCount: number | null;
};

/**
 * Every Software, Databases and Dataset entry: the hub's resources, and the population the
 * dashboard's license bars count. Papers are listed by `licensePapers` and counted apart,
 * because Unknown means different things. For a tool, nobody has recorded its license yet;
 * for a paper, OpenAlex gives no clear license, or knows of no open copy.
 */
export function licenseItems(catalog: Data, datasets: Data, base: string): LicenseItem[] {
  return [
    ...(catalog.software as any[]).map((e) => ({ kind: 'software' as const, label: e.name, url: e.url, tier: e.tier as LicenseTier, license: e.license, topics: (e.topics ?? []) as TopicRef[], citationCount: e.citationCount ?? null })),
    ...(catalog.databases as any[]).map((e) => ({ kind: 'database' as const, label: e.name, url: e.url, tier: e.tier as LicenseTier, license: e.license, topics: (e.topics ?? []) as TopicRef[], citationCount: e.citationCount ?? null })),
    ...(datasets.entries as any[]).map((e) => ({
      kind: 'dataset' as const,
      label: e.name,
      url: e.url ?? datasetPageUrl(base, e),
      tier: e.tier as LicenseTier,
      license: e.license,
      topics: (e.topics ?? []) as TopicRef[],
      citationCount: e.citationCount ?? null,
    })),
  ];
}

/** Every reference, at the tier of its license. One at Unknown says why in the license's place. */
export function licensePapers(papers: Data, base: string): LicenseItem[] {
  return (papers.references as any[]).map((r) => {
    const tier = licenseTier(r.license);
    return {
      kind: 'paper' as const,
      label: paperLabel(r),
      url: paperUrl(r, base),
      tier,
      license: tier === 'unknown' ? PAPER_ACCESS_META[paperAccess(r)].label : r.license,
      topics: (r.topics ?? []) as TopicRef[],
      citationCount: (r.citedByOpenAlex as number | null) ?? null,
    };
  });
}

/** A tier's view: the items at that tier, narrowed by the active topic and band filters. */
export const tierList = (items: readonly LicenseItem[], tier: LicenseTier, sec: Secondary): LicenseItem[] =>
  items.filter((it) => it.tier === tier && matchesTopic(it.topics, sec.t) && matchesBand(it.citationCount, sec.band));

/** Each tier's count, as its index card shows it. */
export const tierCounts = (items: readonly LicenseItem[], sec: Secondary): Map<LicenseTier, number> =>
  countOptions(LICENSE_TIERS, (tier) => tierList(items, tier, sec));

// ---------------------------------------------------------------------------------------
// /citations/
// ---------------------------------------------------------------------------------------

export type CitationItem = {
  kind: 'paper' | 'software' | 'database' | 'dataset';
  label: string;
  url: string;
  count: number;
  sources: number;
  topics: TopicRef[];
  tier: string | null;
};

/** Link to all the DOIs whose counts were summed (falls back to the primary), so an
 *  aggregated resource opens all its release papers, not just the current one (#102). */
const worksUrl = (e: any, fallback: string) => {
  const dois: string[] = e.citationDois?.length ? e.citationDois : e.doi ? [e.doi] : [];
  return openAlexWorksUrl(dois) || fallback;
};

/**
 * Every Paper, Software, Database and Dataset entry with a citation count. Items with no
 * count (no DOI, or a DOI OpenAlex doesn't index) are omitted: a missing count is "not
 * indexed", not a citation level.
 */
export function citationItems(papers: Data, catalog: Data, datasets: Data, base: string): CitationItem[] {
  return [
    ...(papers.references as any[])
      .filter((r) => r.citedByOpenAlex != null)
      .map((r) => ({
        kind: 'paper' as const,
        label: paperLabel(r),
        url: paperUrl(r, base),
        count: r.citedByOpenAlex as number,
        sources: 1,
        topics: (r.topics ?? []) as TopicRef[],
        tier: licenseTier(r.license),
      })),
    ...(catalog.software as any[])
      .filter((e) => e.citationCount != null)
      .map((e) => ({ kind: 'software' as const, label: e.name, url: worksUrl(e, e.url), count: e.citationCount as number, sources: (e.citationSources as number) ?? 1, topics: (e.topics ?? []) as TopicRef[], tier: (e.tier as string) ?? null })),
    ...(catalog.databases as any[])
      .filter((e) => e.citationCount != null)
      .map((e) => ({ kind: 'database' as const, label: e.name, url: worksUrl(e, e.url), count: e.citationCount as number, sources: (e.citationSources as number) ?? 1, topics: (e.topics ?? []) as TopicRef[], tier: (e.tier as string) ?? null })),
    ...(datasets.entries as any[])
      .filter((e) => e.citationCount != null)
      .map((e) => ({
        kind: 'dataset' as const,
        label: e.name,
        url: worksUrl(e, e.url ?? datasetPageUrl(base, e)),
        count: e.citationCount as number,
        sources: (e.citationSources as number) ?? 1,
        topics: (e.topics ?? []) as TopicRef[],
        tier: (e.tier as string) ?? null,
      })),
  ];
}

/** A band's view, most cited first, narrowed by the active topic and tier filters. */
export const bandList = (items: readonly CitationItem[], band: CitationBand, sec: Secondary): CitationItem[] =>
  items
    .filter((it) => citationBand(it.count) === band && matchesTopic(it.topics, sec.t) && matchesTier(it.tier, sec.tier))
    .sort((a, b) => b.count - a.count);

/** Each band's count, as its index card shows it. */
export const bandCounts = (items: readonly CitationItem[], sec: Secondary): Map<CitationBand, number> =>
  countOptions(CITATION_BANDS, (band) => bandList(items, band, sec));

// ---------------------------------------------------------------------------------------
// /topics/
// ---------------------------------------------------------------------------------------

export type TopicNode = {
  slug: string; label: string; tier: 'theme' | 'tag';
  theme: string | null; areaKey: string | null; counts: TopicCounts; tags: string[];
};

// Unified, clickable content items. Curated dataset ENTRIES (atlases/GEMs/reference)
// are linkable — an external home if it has one, else its in-page card anchor on the
// class or reference page. Dataset INVENTORY rows have no site JSON and stay count-only (below).
// Field reports always link to their own card on /field-reports/, never straight to the
// publisher: the card badges the edition current or superseded and links forward to the
// current one, and recommending a superseded edition is the mistake that page exists to
// prevent. The ask Worker links a report the same way (workers/ask/src/corpus.ts).
// A tag says nothing about recency, so a superseded edition also says so here, in the
// list itself, with a link to the current edition's card (`EditionNote`). The report
// items, note included, come from `reportHubItems` (lib/report-groups.ts), which reads
// each record's own flags rather than a year in its title, and is unit-tested there;
// the caller builds them and passes them in.
export type TopicItem = {
  kind: TopicType;
  label: string;
  url: string;
  topics: TopicRef[];
  /** null for field reports, which carry no license */
  tier: string | null;
  citationCount: number | null;
  /** a superseded field-report edition: the current edition that replaces it */
  supersededBy?: { label: string; url: string };
};
type Listed = Omit<TopicItem, 'kind'>;

/**
 * Every item on the topic axis, in TOPIC_CONTENT_TYPES order.
 *
 * One builder per content type on the topic axis. This walks that list and calls each
 * type's builder, so a type added there with no builder here fails the build at that call
 * (TypeError: not a function) rather than being counted on the theme card and missing from
 * the list beneath it. A type the DB holds and the list lacks is refused earlier, by parse
 * (assertItemsOnAxis in scripts/parser/topics.ts).
 */
export function topicItems(
  papers: Data,
  catalog: Data,
  datasets: Data,
  reportItems: readonly ReportHubItem[],
  base: string,
): TopicItem[] {
  const listed: Record<TopicType, () => Listed[]> = {
    paper: () => (papers.references as any[]).filter((r) => r.topics?.length).map((r) => ({
      label: `${r.authorsText}${r.year != null ? ` (${r.year})` : ''}${r.title ? `. ${r.title}` : ''}`,
      url: paperUrl(r, base),
      topics: r.topics as TopicRef[],
      tier: licenseTier(r.license),
      citationCount: (r.citedByOpenAlex as number | null) ?? null,
    })),
    software: () => (catalog.software as any[]).map((e) => ({ label: e.name, url: e.url, topics: (e.topics ?? []) as TopicRef[], tier: (e.tier as string) ?? null, citationCount: e.citationCount ?? null })),
    database: () => (catalog.databases as any[]).map((e) => ({ label: e.name, url: e.url, topics: (e.topics ?? []) as TopicRef[], tier: (e.tier as string) ?? null, citationCount: e.citationCount ?? null })),
    dataset: () => (datasets.entries as any[]).map((e) => ({
      label: e.name,
      url: e.url ?? datasetPageUrl(base, e),
      topics: (e.topics ?? []) as TopicRef[],
      tier: (e.tier as string) ?? null,
      citationCount: e.citationCount ?? null,
    })),
    report: () => reportItems.map((it) => ({ ...it, tier: null, citationCount: null })),
  };
  return TOPIC_CONTENT_TYPES.flatMap((t) => listed[t.type]().map((it) => ({ kind: t.type, ...it })));
}

/** Membership: a theme collects items whose ref.theme === slug; a tag, ref.slug === slug. */
const inTopic = (node: TopicNode, it: TopicItem) =>
  node.tier === 'theme' ? it.topics.some((r) => r.theme === node.slug) : it.topics.some((r) => r.slug === node.slug);

/** Whether a tier or band filter narrows the topic view. */
export const topicNarrowed = (sec: Secondary): boolean => sec.tier !== null || sec.band !== null;

/** A topic's listed items, narrowed by the active tier and band filters. */
export const topicList = (items: readonly TopicItem[], node: TopicNode, sec: Secondary): TopicItem[] =>
  items.filter((it) => inTopic(node, it) && matchesTier(it.tier, sec.tier) && matchesBand(it.citationCount, sec.band));

/**
 * Inventory rows = the tagged datasets NOT shown as linkable curated entries. This
 * subtraction is only valid against the UNFILTERED scope: with a secondary filter on, the
 * list is smaller for reasons unrelated to linkability, which would overstate the
 * remainder. Inventory rows carry no tier or citation count of their own, so there is no
 * honest filtered figure; the view suppresses the line instead of showing a wrong one.
 */
export function topicInventoryRows(items: readonly TopicItem[], node: TopicNode, sec: Secondary): number {
  if (topicNarrowed(sec)) return 0;
  return node.counts.dataset - topicList(items, node, sec).filter((it) => it.kind === 'dataset').length;
}

/** Everything a topic's view shows: its listed items plus the inventory-row line. */
export const topicTotal = (items: readonly TopicItem[], node: TopicNode, sec: Secondary): number =>
  topicList(items, node, sec).length + topicInventoryRows(items, node, sec);

/** Each node's count by slug, as a sub-tag link shows it. */
export const topicCounts = (
  items: readonly TopicItem[],
  nodes: readonly TopicNode[],
  sec: Secondary,
): Map<string, number> => {
  const bySlug = new Map(nodes.map((n) => [n.slug, n]));
  return countOptions(nodes.map((n) => n.slug), (slug) => topicTotal(items, bySlug.get(slug)!, sec));
};

/** A topic view's URL that keeps the active tier and band filters, which its count follows. */
export const topicViewHref = (base: string, slug: string, sec: Secondary): string =>
  hubUrl(base, 'topics', { t: slug, tier: sec.tier, band: sec.band }, '');
