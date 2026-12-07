/**
 * catalog-filter.ts: the Software and Databases browsers' filter, and the count beside
 * each of its options.
 *
 * CatalogBrowser renders `filterCatalog`'s result and labels its options with
 * `catalogOptionCounts`, which counts by calling `filterCatalog` itself (see
 * filter-counts.ts for the rule), so the two cannot disagree about what an option holds.
 */
import { LICENSE_TIERS, type LicenseTier } from './licenses';
import { countOptions } from './filter-counts';
import { catalogGroups, type CatalogKind } from './catalog-groups';

/** The fields of a catalog entry the filter reads. */
export interface FilterableEntry {
  name: string;
  summary: string;
  group: string;
  license: string | null;
  tier: LicenseTier;
  citationCount: number | null;
}

export interface CatalogFilters {
  /** search box text, matched against name, summary, area and license */
  q: string;
  /** one application area, or '' for all */
  group: string;
  /** license tiers to keep; empty keeps every tier */
  tiers: ReadonlySet<LicenseTier>;
  /** keep only entries with a citation count, most cited first */
  citedOnly: boolean;
}

export const NO_CATALOG_FILTERS: CatalogFilters = { q: '', group: '', tiers: new Set(), citedOnly: false };

// Each entry's lower-cased search text, built once per entry rather than on every filter
// pass: the option counts run the filter once per option on every keystroke.
const searchTexts = new WeakMap<FilterableEntry, string>();
function searchText(e: FilterableEntry): string {
  let text = searchTexts.get(e);
  if (text === undefined) {
    text = `${e.name} ${e.summary} ${e.group} ${e.license ?? ''}`.toLowerCase();
    searchTexts.set(e, text);
  }
  return text;
}

/** The entries the browser shows for `f`, in the order it shows them. */
export function filterCatalog<E extends FilterableEntry>(entries: readonly E[], f: CatalogFilters): E[] {
  const ql = f.q.trim().toLowerCase();
  const list = entries.filter((e) => {
    if (f.group && e.group !== f.group) return false;
    if (f.tiers.size && !f.tiers.has(e.tier)) return false;
    if (f.citedOnly && e.citationCount == null) return false;
    if (!ql) return true;
    return searchText(e).includes(ql);
  });
  if (f.citedOnly) list.sort((a, b) => (b.citationCount ?? 0) - (a.citationCount ?? 0));
  return list;
}

/** The area menu's options: the catalog's groups (catalog-groups.ts), in document order. */
export const catalogAreas = (kind: CatalogKind): string[] => catalogGroups(kind).map((g) => g.label);

export interface CatalogOptionCounts {
  /** per area option, '' being "All areas" */
  area: Map<string, number>;
  /** per license tier toggle: the entries at that tier alone, as the toggles add together */
  tier: Map<LicenseTier, number>;
  /** the "Most cited" toggle */
  cited: number;
}

export function catalogOptionCounts(
  entries: readonly FilterableEntry[],
  areas: readonly string[],
  f: CatalogFilters,
): CatalogOptionCounts {
  return {
    area: countOptions(['', ...areas], (group) => filterCatalog(entries, { ...f, group })),
    tier: countOptions(LICENSE_TIERS, (t) => filterCatalog(entries, { ...f, tiers: new Set([t]) })),
    cited: filterCatalog(entries, { ...f, citedOnly: true }).length,
  };
}
