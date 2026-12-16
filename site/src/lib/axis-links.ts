/**
 * axis-links.ts — where each dashboard/matrix axis label points.
 *
 * Every "By the Numbers" bar label is a link, and each axis has a different natural
 * destination: a research area has a deep-dive page, a method has a Taxonomy
 * definition, a theme/tier/band has a filtered hub view, a species has its class's dataset page.
 * Centralised here so the dashboard, the Papers Explorer, and the hubs can't drift
 * apart on a route or a query-param name.
 *
 * Under a subpath base BASE_URL has no trailing slash inside islands ("/docs"), so it
 * is normalised once here — a bare template join would otherwise yield "/docstaxonomy/".
 */

import { SPECIES_PARAM } from './species-filter';

const BASE = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');

/**
 * GitHub's heading slug, which is also what Starlight generates for the rendered
 * Taxonomy.md page: lowercase, drop everything that isn't word/space/hyphen, then
 * spaces to hyphens. Dropping a character between two spaces collapses to a double
 * hyphen, which is why "AI Tooling / Methodology" becomes `ai-tooling--methodology`
 * and "Bioprocess & Scale-Up" becomes `bioprocess--scale-up`.
 */
export const ghSlug = (s: string): string =>
  s.toLowerCase().replace(/[^\w\s-]/g, '').replace(/ /g, '-');

/** An AI/ML method row or research-area column → its Taxonomy.md definition. */
export const taxonomyHref = (label: string): string => `${BASE}/taxonomy/#${ghSlug(label)}`;

/**
 * Matrix area key → its ResearchAreas deep-dive route. Keys are the `areas.ts`
 * registry keys; values are the page ids in `caail-pages.ts`.
 *
 * Every matrix column now has a page and therefore a key here: giving Metabolic Modeling
 * and Food Safety Prediction their columns closed the last two gaps, so the Taxonomy
 * fallback below is no longer reached for any
 * live column and exists only so an unknown key degrades instead of throwing. It was
 * previously reached in normal operation, by Metabolic Modeling, which had a deep
 * dive without being a column. **A missing key here is silent at runtime** — the bar
 * simply links to a definition instead of a deep dive — so `db:check` asserts this map's
 * key set against the DB areas, alongside the parallel `RESEARCH_AREA_PAGES` map in
 * `scripts/db/check.ts`. It does that by reading this file's source rather than importing
 * it, because `BASE` above evaluates `import.meta.env` at module scope and that is
 * undefined under tsx. Keep the object literal shape (`key: 'value',` one per line) or
 * that guard stops matching.
 *
 * `eval` is gone entirely: tucca-cellag/caail-planning#132 retired the column, and its deep dive turned out
 * to describe the Benchmarks & Evaluation Frameworks *row*, so it moved to `Methods/`
 * and is no longer a research area's page to point at.
 */
export const RESEARCH_AREA_SLUG: Record<string, string> = {
  media: 'mediaoptimization',
  cell: 'cellengineering',
  bioprocess: 'bioprocess',
  scaffolding: 'scaffolding',
  sensory: 'sensoryprediction',
  metabolic: 'metabolicmodeling',
  foodsafety: 'foodsafetyprediction',
  tooling: 'aitooling',
};

/**
 * A research area's deep-dive page, falling back to its Taxonomy definition for any
 * area without one. The deep-dive pages are AI-assisted and explicitly NOT the
 * trusted definition source (see CLAUDE.md), so this is a "read more" link, not a
 * definition link — the Papers Explorer still points its axis labels at Taxonomy.
 */
export const researchAreaHref = (key: string, label: string): string => {
  const slug = RESEARCH_AREA_SLUG[key];
  return slug ? `${BASE}/research-areas/${slug}/` : taxonomyHref(label);
};

/**
 * A species' datasets: its class page, filtered to it (cow → /datasets/mammals/?species=cow). A
 * group is the whole of its page (fish → /datasets/fish/), so it needs no filter, and so is a stub's
 * link: a species with no row has no filter option, and the page would ignore the filter and show
 * every row as though they were its.
 */
export const speciesHref = (s: { species: string; page: string; group: boolean; isStub?: boolean }): string =>
  `${BASE}/datasets/${s.page.toLowerCase()}/${s.group || s.isStub ? '' : `?${new URLSearchParams({ [SPECIES_PARAM]: s.species })}`}`;

/** Filtered hub views. Param names must match the hubs' own readers. */
export const topicHref = (slug: string): string => `${BASE}/topics/?t=${slug}`;
export const licenseTierHref = (tier: string): string => `${BASE}/licenses/?tier=${tier}`;
export const citationBandHref = (band: string): string => `${BASE}/citations/?band=${band}`;
