/** @jsxImportSource preact */
import './catalog-browser.css';
import { useMemo, useState } from 'preact/hooks';
import catalog from '../content/data/catalog.json';
import { groupSlug } from '../lib/catalog-groups';
import TopicChips from './TopicChips';
import LicenseBadge from './LicenseBadge';
import CitationBadge from './CitationBadge';
import ReportLink from './ReportLink';
import type { TopicRef } from '../lib/topic-chips';
import { LICENSE_TIERS, TIER_META, type LicenseTier } from '../lib/licenses';
import { catalogAreas, catalogOptionCounts, filterCatalog, type CatalogFilters } from '../lib/catalog-filter';
import { withCount } from '../lib/filter-counts';

type Entry = {
  slug: string;
  /** Frozen `sw:`/`db:` id, folded in by the parser — what a correction report carries. */
  itemId: string | null;
  name: string;
  url: string;
  group: string;
  summary: string;
  summaryHtml: string;
  topics: TopicRef[];
  license: string | null;
  licenseSource: 'auto' | 'manual' | null;
  tier: LicenseTier;
  doi: string | null;
  doiSource: 'auto' | 'manual' | null;
  citationCount: number | null;
};
type Kind = 'software' | 'databases';

interface Props {
  /** Which catalog slice to render. */
  kind: Kind;
}

/** A toggle's count after its label, in the same "(n)" form as the area options, so the
 *  button's name reads "Restricted (30)". The leading space separates the two in a
 *  button that is not a flex container; one that is drops it and spaces them itself. */
function OptionCount({ n }: { n: number }) {
  return (
    <>
      {' '}
      <span class="cb-n">({n})</span>
    </>
  );
}

/**
 * CatalogBrowser — one island for both Software.md and Databases.md.
 *
 * Data is the build-time catalog.json (entries in document order). Entries are
 * shown grouped by their H2 section; a search box (name + summary + group) and
 * a group <select> narrow the view. The initial render (empty query, all
 * groups) lists every entry, so the SSR output is the full catalog and the
 * page is usable with JavaScript disabled — JS only adds filtering.
 *
 * Every option carries the number of entries it holds, from `catalogOptionCounts`
 * (lib/catalog-filter.ts), which counts with the same `filterCatalog` the grid renders.
 */
export default function CatalogBrowser({ kind }: Props) {
  const entries = (catalog[kind] ?? []) as Entry[];
  // Distinct group labels in first-appearance (document) order.
  const groups = useMemo(() => catalogAreas(entries), [entries]);

  const [q, setQ] = useState('');
  const [group, setGroup] = useState('');
  // License-tier facet: empty set = all tiers (no filter).
  const [tiers, setTiers] = useState<Set<LicenseTier>>(new Set());
  const toggleTier = (t: LicenseTier) =>
    setTiers((prev) => {
      const next = new Set(prev);
      next.has(t) ? next.delete(t) : next.add(t);
      return next;
    });
  // "Most cited" facet: filter to entries with an OpenAlex count, ordered by count desc
  // (within each group, since the display stays grouped by area).
  const [citedOnly, setCitedOnly] = useState(false);
  const anyCited = useMemo(() => entries.some((e) => e.citationCount != null), [entries]);

  const filters: CatalogFilters = { q, group, tiers, citedOnly };
  const filtered = useMemo(() => filterCatalog(entries, filters), [q, group, tiers, citedOnly, entries]);
  const counts = useMemo(
    () => catalogOptionCounts(entries, groups, filters),
    [q, group, tiers, citedOnly, entries, groups],
  );

  const noun = kind === 'software' ? 'tool' : 'database';

  // One card. Shared by the grouped-by-area view and the flat "Most cited" ranking.
  const renderCard = (e: Entry) => (
    // Container, NOT a wrapping anchor: the summary carries its own hyperlinks
    // (nesting <a> in <a> is invalid). The title links to the canonical home;
    // `id` lets the canonical markdown's intra-page "see X below" anchors land.
    <article class="cb-card" id={e.slug}>
      <LicenseBadge license={e.license} licenseSource={e.licenseSource} tier={e.tier} />
      <h3 class="cb-name">
        <a class="cb-name-link" href={e.url} target="_blank" rel="noopener noreferrer">
          {e.name}
          <span class="cb-ext" aria-hidden="true">↗</span>
        </a>
      </h3>
      <div
        class="cb-sum"
        // First-party content from our own canonical Markdown, rendered to HTML at
        // build time (mdast→hast→html escapes any raw HTML), not a user-input sink.
        dangerouslySetInnerHTML={{ __html: e.summaryHtml }}
      />
      <TopicChips topics={e.topics} />
      <p class="cb-meta">
        {e.citationCount != null && (
          <CitationBadge doi={e.doi} citationCount={e.citationCount} citationSources={e.citationSources} citationDois={e.citationDois} />
        )}
        <ReportLink itemId={e.itemId ?? null} label={e.name} />
      </p>
    </article>
  );

  return (
    <div class="cb">
      <div class="cb-controls">
        <input
          class="cb-search"
          type="search"
          placeholder={`Search ${noun}s by name or description…`}
          aria-label={`Search ${noun}s`}
          value={q}
          onInput={(e) => setQ((e.target as HTMLInputElement).value)}
        />
        <select
          class="cb-select"
          aria-label="Filter by area"
          value={group}
          onChange={(e) => setGroup((e.target as HTMLSelectElement).value)}
        >
          <option value="">{withCount('All areas', counts.area.get('') ?? 0)}</option>
          {groups.map((g) => (
            <option value={g}>{withCount(g, counts.area.get(g) ?? 0)}</option>
          ))}
        </select>
      </div>

      <div class="cb-facet not-content" role="group" aria-label="Filter by license tier">
        <span class="cb-facet-label">License:</span>
        {LICENSE_TIERS.map((t) => (
          <button
            type="button"
            class={`cb-tier lic-badge lic-badge--${t}${tiers.has(t) ? ' cb-tier--on' : ''}`}
            aria-pressed={tiers.has(t)}
            title={TIER_META[t].blurb}
            onClick={() => toggleTier(t)}
          >
            {TIER_META[t].label}
            <OptionCount n={counts.tier.get(t) ?? 0} />
          </button>
        ))}
        {anyCited && (
          <button
            type="button"
            class={`cb-cited${citedOnly ? ' cb-cited--on' : ''}`}
            aria-pressed={citedOnly}
            title="Show only resources with an associated publication, most-cited first (OpenAlex)"
            onClick={() => setCitedOnly((v) => !v)}
          >
            Most cited
            <OptionCount n={counts.cited} />
          </button>
        )}
      </div>

      <p class="cb-count" role="status">
        {filtered.length} {noun}
        {filtered.length === 1 ? '' : 's'}
        {q || group ? ` of ${entries.length}` : ` across ${groups.length} areas`}
      </p>

      {filtered.length === 0 ? (
        <p class="cb-empty">No {noun}s match your search.</p>
      ) : citedOnly ? (
        // "Most cited": one global ranking (filtered is pre-sorted by count desc), so a
        // 5,500-citation tool can't sit below a 439 one just because its area sorts later.
        <section class="cb-grp">
          <h2 class="cb-grp-h caail-display">Most cited</h2>
          <div class="cb-grid">{filtered.map(renderCard)}</div>
        </section>
      ) : (
        groups
          .map((g) => ({ g, items: filtered.filter((e) => e.group === g) }))
          .filter(({ items }) => items.length > 0)
          .map(({ g, items }) => (
            <section class="cb-grp">
              <h2 class="cb-grp-h caail-display" id={groupSlug(g)}>{g}</h2>
              <div class="cb-grid">{items.map(renderCard)}</div>
            </section>
          ))
      )}
    </div>
  );
}
