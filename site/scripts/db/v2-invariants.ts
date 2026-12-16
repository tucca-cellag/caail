/**
 * v2-invariants.ts: the invariants CAAIL v2's one subject axis must hold, written before the v2
 * tables exist. Nothing runs them yet except v2-invariants.test.ts. The change that builds the v2
 * tables and moves the data adds `checkOneSubjectAxis`, `checkV2AreaDefinitions` and
 * `checkRetiredSubjectIds` to `runChecks` in check.ts unchanged, and swaps the specs inventoried
 * below for the spec-replacing functions at the end of this file. `checkV1DefinitionsRetired` is
 * wired by the change that retires v1's data, since until then Taxonomy.md and ResearchAreas/ keep
 * v1's sections and pages beside v2's.
 *
 * ## What changes at v2
 *
 * v1 classifies an item two ways: by matrix research area (`areas`, `matrix_cells`) and, apart
 * from that, by topic, a backbone of themes with fine tags under them (`topics`, `item_topics`,
 * `aliases`), the two joined by `topics.area_key`. v2 keeps one subject axis: the research areas,
 * each with sub-areas, and an item's areas are one unordered list. Themes, fine tags and aliases
 * retire. Every v2 area and sub-area is defined in Taxonomy.md under its own heading, and each v2
 * area has one page in ResearchAreas/.
 *
 * v2's definitions sit in a section of their own, `## Research areas`, beside v1's two
 * (`## Research areas (columns)` and `## Subject themes (topic tags)`). They coexist until v1's
 * data retires, because main's db:check reads v1's sections until then. `checkV2AreaDefinitions`
 * reads v2's section alone, so it passes on a tree holding both; `checkV1DefinitionsRetired` is
 * the rule that v1's sections are gone, and runs only once v1's data has retired.
 *
 * Precondition: taxonomy.ts must know the `Research areas` section before Taxonomy.md carries it.
 * Its buildTaxonomyModel, which `pnpm parse` and db:check run, throws on a `##` section of
 * definitions it does not map ("is not a known axis"), and mapping this one onto v1's area axis
 * throws on any label both sections define ("defined twice"), as an area v2 keeps from v1 is.
 * Teaching taxonomy.ts the section is the job of the change that adds v2's definitions, not of
 * this module, and nothing here checks it: `checkV2AreaDefinitions` reads Taxonomy.md with its
 * own reader, so passing it says nothing about whether the site's parser accepts the file.
 *
 * ## What each function needs from the later change
 *
 * Every function returns `CheckResult[]`, check.ts's shape, and takes what it compares as input,
 * so none reads a table or a file whose name v2 has not settled.
 *
 *   - `checkOneSubjectAxis(db, v2AxisTables)`: the names of the v2 axis tables. It reads the
 *     retired tables (`RETIRED_SUBJECT_TABLES`) and the item registry itself.
 *   - `checkV2AreaDefinitions(areas, repoRoot)`: the v2 area list (`V2Area`: key, label, page,
 *     and sub-areas, each a key and a label), built from the DB's v2 area rows, and the root
 *     holding Taxonomy.md and ResearchAreas/. That the list is the DB's is the wiring change's to
 *     assert; nothing here compares the two.
 *     How a v2 heading is written is `V2_DEFINITION_RULE`, the one place that says it.
 *   - `checkV1DefinitionsRetired(areas, repoRoot)`: the v2 area list, as above, and the root
 *     holding Taxonomy.md and ResearchAreas/. It refuses each of `V1_DEFINITION_SECTIONS` still in
 *     Taxonomy.md, and each published-markdown ResearchAreas/ file no v2 area claims, so it is wired only
 *     with the change that retires v1.
 *   - `checkRetiredSubjectIds({ v1, carried, retired, renamed })`: for each family in
 *     `V1_UNCHECKED_FAMILIES` (frozen-v1-ids.ts), the ids v1 served, the ids v2 carries, the ids
 *     the retirement map retires, and the ids it renames, each to its successor. The id map
 *     (id-map.ts) has no row shape for a subject id yet, so these are plain sets and maps;
 *     whatever records them supplies them.
 *   - the spec replacements (`checkAreaKeys` and after): the v2 area list, and what the spec read.
 *
 * ## The specs that hold v1's subject counts and names
 *
 * Snapshot taken 2026-12-14, of this checkout's specs; every count below (v1's 8 areas and 8
 * themes, a page total of 60) is as of that date. Each entry names a spec file under site/ and
 * the title of a test in it (an `it`, `test` or `describe` string as the runner shows it, so `%s`
 * and `${...}` stay), then what it asserts against the real corpus or the built site, then the
 * function that makes its v2 assertion. The specs are left as they are while v1's data is live.
 * The titles are a dated snapshot that nothing checks against the spec files: a spec renamed or
 * removed since leaves its entry here unchanged. In an entry, backticks mark test titles and
 * nothing else; any other name is in single quotes. The candidates were found with this, run from
 * the repo root, and sorted by hand; rerun it to re-derive them:
 *
 *   grep -rnE --include='*.test.ts' --include='*.spec.ts' \
 *     -e "THEME_SLUGS|FINE_TAGS|\bAREAS\b|areaKeyForLabel|researchAreas|research areas|'themes'" \
 *     -e "toHaveLength\(8\)|toHaveCount\(8\)|toBe\(8\)|\b8 (areas|themes)|subject themes|eight top-level" \
 *     -e "topics\.themes|perTheme|research-areas/|\?t=|topic:" \
 *     -e "'(media|cell|bioprocess|scaffolding|sensory|metabolic|foodsafety|tooling)'" \
 *     -e "Media Optimization|Cellular Engineering|Bioprocess & Scale-Up|Sensory Prediction" \
 *     -e "Metabolic Modeling|Food Safety Prediction|AI Tooling|AI Evaluation" \
 *     -e "media-growth-factors|cell-lines-engineering|bioprocess-scale-up|scaffolding-biomaterials" \
 *     -e "sensory-flavor|metabolism-modeling|food-safety|ai-methods-tooling" \
 *     site/scripts site/src site/e2e
 *
 * Unit specs:
 *   - scripts/parser/areas.test.ts, `has exactly 8 entries`: AREAS has 8 entries ->
 *     checkAreaKeys.
 *   - scripts/parser/areas.test.ts, `entries are in matrix column order with correct keys and
 *     labels`: AREAS equals v1's 8 key and label pairs -> checkAreaRegistry.
 *   - scripts/parser/areas.test.ts, `keys exactly match the --caail-area-* CSS token names`: AREAS
 *     keys equal v1's 8 keys in order -> checkAreaKeys with 'ordered'.
 *   - scripts/parser/areas.test.ts, `resolves each verbatim label to its key`: areaKeyForLabel
 *     resolves six of v1's labels -> checkLabelLookup.
 *   - scripts/parser/areas.test.ts, `returns null for the retired AI Evaluation & Benchmarking
 *     column`: a retired column's label resolves to null -> kept as written; no function here
 *     replaces it. Any v1 label v2 retires can join it as a further null probe.
 *   - scripts/parser/areas.test.ts, `trims surrounding whitespace before matching` and `returns
 *     null for wrong case (no case-folding)`: the trim rule and the no-case-folding rule, each
 *     probed with a v1 label -> kept: each keeps its trim or case assertion, and only its probe
 *     label moves from a v1 label to a v2 one, which checkPinnedAreas by area label holds to the list.
 *   - scripts/parser/areas.test.ts, `returns null for completely unknown labels` and `never throws
 *     on unknown input`: unknown labels resolve to null without a throw, probed with no v1 label
 *     -> kept as written.
 *   - scripts/parser/papers.test.ts, `has 8 areas with the exact keys in column order`: the real
 *     Papers.md has v1's 8 keys in column order -> checkAreaKeys with 'ordered'.
 *   - scripts/parser/papers.test.ts, `spot-checks the Deep Learning × cell cell`: pins the area
 *     'cell' -> checkPinnedAreas by area key.
 *   - scripts/parser/topics.test.ts, `builds 8 themes with counts and child tags`: 8 themes; pins
 *     'metabolism-modeling' and its area 'metabolic' -> checkAreaKeys over the v2 subject model,
 *     and checkPinnedAreas by area key for any area it goes on pinning.
 *   - scripts/parser/generate-data.test.ts, `writes topics.json with 8 themes (reaching here ==
 *     topic-join guard passed)`: topics.json has 8 themes -> checkAreaKeys.
 *   - scripts/db/seed.test.ts, `seeds exactly 8 themes and every fine tag has a valid theme
 *     (disjoint slugs)`: the seed makes v1's 8 theme slugs -> checkAreaKeys over the seeded v2
 *     area table.
 *   - scripts/db/seed.test.ts, `a theme links to its matrix area and tags papers in that area`:
 *     pins 'media-growth-factors' -> checkPinnedAreas by area key.
 *   - scripts/db/mutate.test.ts, `refuses to remove a topic theme with child fine-tags, leaving
 *     no partial state (C3-4)`: pins 'ai-methods-tooling' as a theme with fine tags ->
 *     checkPinnedAreas by area key, for the v2 area with sub-areas it pins instead.
 *   - scripts/parser/counts.test.ts, `computeCounts returns the verified ground-truth counts`:
 *     'researchAreas: 8', the number computeCounts gives for the ResearchAreas/ pages ->
 *     checkStatedAreaTotal([counts.researchAreas], areas, ...), since it holds a number, not the
 *     page names checkAreaPageSet takes.
 *   - scripts/parser/homepage-data.test.ts, `area "%s" has at least one populated matrix cell`
 *     and `scaffolding still has an empty cell to contrast against`: pins 'scaffolding',
 *     'bioprocess' and 'media' -> checkPinnedAreas by area key.
 *   - scripts/parser/taxonomy.test.ts, `resolves Bioprocess & Scale-Up to the column scope, and
 *     no theme claims that label`: pins that column's definition -> checkPinnedAreas by area label;
 *     the definition itself is checkV2AreaDefinitions.
 *   - scripts/parser/taxonomy.test.ts, `shares no label between the research-area and
 *     subject-theme axes`: no label on both axes -> none: v2 has one axis (checkOneSubjectAxis)
 *     and v1's sections go (checkV1DefinitionsRetired). The spec retires.
 *   - scripts/parser/curation-page.test.ts, `topic-lead coverage matches curatorCoverage()`: the
 *     page states the theme total three times -> checkStatedAreaTotal over the numbers it states,
 *     if leads move to areas.
 *   - src/lib/topic-types.test.ts, `${copy.file}: ${copy.what} names every content type on the
 *     topic axis`: one copy anchors on GLOSSARY.md's "One of the eight top-level browse subjects"
 *     -> the anchor moves with GLOSSARY.md; checkStatedAreaTotal if the v2 sentence states a count.
 *   - src/content/caail-pages.test.ts, `returns title + sidebar metadata by id`: the route
 *     'research-areas/bioprocess' is titled 'Bioprocess & Scale-Up' -> checkPinnedAreas by route
 *     and by area label.
 *   - src/content/caail-pages.test.ts, `all() returns {id,...meta} objects`: the page total 60
 *     counts v1's 8 area pages -> checkAreaPageSet with form 'route' over the registry's area
 *     ids; the total stays a hand-updated literal.
 *   - scripts/db/check.test.ts, `flags a theme count that does not match the DB backbone`: a
 *     taxonomy fixture built from THEME_SLUGS -> checkV2AreaDefinitions, and
 *     checkV1DefinitionsRetired for the theme section.
 *   - scripts/db/check.test.ts, `checkTopicTiers`: its rule holds exactly v1's 8 themes, and a
 *     test pins 'sensory-flavor' -> checkOneSubjectAxis.
 *   - scripts/db/check.test.ts, `checkAxisBijection`: pins the themes 'food-safety' and
 *     'bioprocess-scale-up' and the areas 'sensory' and 'bioprocess'. Its nine guards and their
 *     v2 forms: every theme names an area, each area is named by one theme, and the seed's THEMES
 *     match the committed themes -> retire, no theme being left (checkOneSubjectAxis); the page
 *     map covers exactly the DB's areas -> the list is built from the DB's v2 area rows, which
 *     the wiring change asserts; no two areas share a page, and each has its page on disk ->
 *     checkV2AreaDefinitions; the parser's AREAS registry equals the DB's areas in key, label and
 *     order -> checkAreaRegistry; axis-links' RESEARCH_AREA_SLUG covers exactly the DB's area
 *     keys -> checkAreaKeys; and each of its slug values is its area's page name lowercased, so a
 *     By the Numbers bar cannot link to a 404 -> checkAreaPageSet with form 'route' over
 *     'research-areas/<slug>' for each value. The wiring change runs the last three against the
 *     DB's v2 area rows.
 *   - scripts/db/check.test.ts, `passes every guard, the corpus stamp included`: every db:check
 *     rule passes, among them "exactly the 8 expected themes" -> follows 'runChecks' once it
 *     carries the functions here.
 *
 * End-to-end specs:
 *   - e2e/topics.spec.ts, `topic hub index lists the 8 themes`: 8 theme cards -> checkAreaKeys
 *     over the keys the hub's cards link to.
 *   - e2e/topics.spec.ts, `a theme view shows grouped items and sub-tag nav`: pins
 *     '?t=metabolism-modeling' -> checkPinnedAreas by area key.
 *   - e2e/topics.spec.ts, `a theme view with a named lead has no axe violations` and `the lead
 *     credit reads as separate words, not one run-together string`: pin '?t=ai-methods-tooling',
 *     a theme with a lead -> checkPinnedAreas by area key.
 *   - e2e/explorer.spec.ts, `explorer cell click opens the reference side panel`: pins 'cell' and
 *     'Cellular Engineering' -> checkPinnedAreas by area key and by area label.
 *   - e2e/explorer.spec.ts, `explorer ranks method rows by frequency when an area is selected`:
 *     pins 'Media Optimization' -> checkPinnedAreas by area label.
 *   - e2e/explorer.spec.ts, `research area prose page renders with its mapped title`: the route
 *     ./research-areas/bioprocess/ is titled 'Bioprocess & Scale-Up' -> checkPinnedAreas by route
 *     and by area label.
 *   - e2e/explorer.spec.ts, `pagefind indexes prose content`: searching "bioprocess" finds
 *     /research-areas/bioprocess -> checkPinnedAreas by route.
 *   - e2e/privacy.spec.ts, `a search records its term and result count, once per term`: the same
 *     search probe -> checkPinnedAreas by route.
 *   - e2e/chat-widget-stacking.spec.ts, `the chat button is reachable, not just visible, on
 *     ${route}`: one route is ./research-areas/bioprocess/ -> checkPinnedAreas by route.
 *   - e2e/report.spec.ts, `an Explorer reference links with its paper: id, from the cell panel`:
 *     pins the cell 'Deep Learning × Cellular Engineering' -> checkPinnedAreas by area label.
 *
 * Specs that read the theme axis without counting or naming a theme. They retire or change with
 * the axis, and have no v2 count or name to swap in:
 *   - scripts/parser/metrics.test.ts, `topics roll up the topic model without recounting it` and
 *     `both subject grids share one shape and cover every theme with its tags`: retire.
 *   - scripts/parser/topics.test.ts, `a theme count is the deduped union, so >= any of its
 *     child-tag counts`, `every fine tag points at a real theme` and `maps content items to
 *     deduped topic refs (theme carried on each)`: retire.
 *   - scripts/parser/catalog.test.ts, `folds topics onto entries via the (type,url) join, keyed
 *     per listing`: retires.
 *   - scripts/parser/openapi.test.ts, `names the topic keys that were guessed wrong, and rules out
 *     the guess`: retires.
 *   - scripts/parser/agent-api.test.ts, `reaches the report record, reports.json, the theme and
 *     tag counts, and topics.json` (a fixture theme) and `names every open map in the served
 *     shape, so a new one cannot leave versionNote short`: retire.
 *   - scripts/parser/taxonomy.test.ts, `defines every matrix area column under the areas axis`:
 *     its v2 counterpart is checkV2AreaDefinitions.
 *   - src/lib/hub-lists.test.ts, `each tier count equals its view, under %s`, `each band count
 *     equals its view, under %s`, `follows the topic and band filters`, `fails the agreement check
 *     on counts that ignore the active filters`, `/topics/ theme and sub-tag counts` and `lists an
 *     entry that carries no topics under no topic, rather than failing the view`: retire.
 *   - src/lib/theme-colors.test.ts, `themeColor`: retires.
 *   - src/lib/topic-curators.test.ts, `topic curators are consistent with CITATION.cff` and
 *     `curatorCoverage`: retire.
 *   - e2e/topics-band.spec.ts, `the band renders one card per theme, each deep-linking to its own
 *     topic view`, `each card reports the parser's per-type counts, and only those types`, `a
 *     theme with an empty content type shows the zero rather than omitting it`, `no card presents
 *     a total, which would read as a completeness claim`, `each card's count pairs fill every row,
 *     and no label or value wraps`, `every card carries a lead slot, in exactly one of two states`
 *     and `the recruitment banner agrees with the cards about how many themes are open`: retire.
 *   - e2e/network-metrics.spec.ts, `by-the-numbers renders the topic, license and citation
 *     panels` and `citation x theme grid cells open a matching filtered view`: retire.
 *   - e2e/filter-counts.spec.ts, `a topic sub-tag count follows the active tier filter, and its
 *     link opens that many items`: retires.
 *   - e2e/datasets.spec.ts, `curated dataset entries render as tagged cards on /datasets/chicken/`
 *     and `dataset-card chips are not offset by Starlight prose-flow margins (#67 trap)`: read a
 *     card's topic chips and their hub links; retire.
 *   - e2e/field-reports.spec.ts, `the cards render one topic chip per topic the served
 *     api/reports.json gives a report`, `each report topic chip leads to a /topics/ view that
 *     lists that report`, `a current report edition the /topics/ hub lists carries no
 *     earlier-edition note` and `a superseded report edition the /topics/ hub lists says so and
 *     links to the current one`: read the reports' topic chips, api/topics.json's report index
 *     and the /topics/ hub; retire.
 *   - src/lib/report.test.ts, `rejects topic ids, which are not reportable entries`: requires at
 *     least one topic: id in the live registry, which v2 leaves none of; retires.
 *
 * Specs that name v1 fine tags rather than themes, which retire with the theme axis:
 *   - scripts/parser/homepage-data.test.ts, `topic "%s" is present in topics.json`: retires.
 *   - scripts/db/seed.test.ts, `the metabolic-modeling fine tag spans >=3 content types (the
 *     cross-content hub)`: retires.
 *   - scripts/db/check.test.ts, `checkRowTagParity`, `passes on the committed corpus (seed.ts
 *     FINE_TAGS == committed topics)`, `bites when a seeded fine tag label drifts from seed.ts in
 *     the committed DB` and `bites when a seeded fine tag is missing from the committed DB`: retire.
 *
 * Specs whose area count is read from the live area list rather than held, which need no swap:
 *   - scripts/parser/agent-api.test.ts, `enumerates the COMPLETE grid, not just the populated
 *     cells`: none needed.
 *   - e2e/filter-counts.spec.ts, `each Papers Explorer area option shows how many papers it
 *     holds`: none needed.
 *   - e2e/report.spec.ts, `a matrix placement is composed from the live matrix axes, with no
 *     typing`: none needed.
 *   - scripts/parser/plugin-counts.test.ts, `match the agent manifest`: none needed.
 *
 * Not inventoried: specs that name a v1 area or theme only inside a fixture they build themselves
 * (lint.test.ts, lint-papers.test.ts, the fixture half of papers.test.ts, types.test.ts,
 * report-compose.test.ts, bootstrap.test.ts, the fixture half of catalog.test.ts, primers.test.ts,
 * structured-data.test.ts, rewrite-caail-links.test.ts, hub-filters.test.ts, topic-chips.test.ts,
 * dataset-cards.test.ts and canonical-files.test.ts). Nor the files the grep reaches that hold no
 * v1 subject fact: apa.test.ts (a paper's title), lib.test.ts (a catalog group's name),
 * dataset-inventory.test.ts and citation-counts.test.ts (an 8 that counts something else),
 * site-config.test.ts (a query string), analytics.test.ts and papers-filter.test.ts (search
 * words), check-new-items.test.ts, item-ids.test.ts, frozen-v1-ids.test.ts, id-map.test.ts and
 * id-map-api.test.ts (made-up topic: ids testing an id's shape), homepage-agent.spec.ts (comments
 * only), beta-notice.spec.ts (the beta notice's own words) and v2-invariants.test.ts (this
 * module's tests).
 *
 * Reads only: the DB it is given, and Taxonomy.md and ResearchAreas/ under the root it is given.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Heading, Root, RootContent } from 'mdast';
import { toString as mdToString } from 'mdast-util-to-string';

import type { CheckResult } from './check.js';
import type { Db } from './lib.js';
import { V1_UNCHECKED_FAMILIES } from './frozen-v1-ids.js';
import { parseMarkdown, sectionsAfter } from '../parser/markdown.js';
import { CAAIL_PAGES } from '../../src/content/caail-pages.js';
import { isPublishedMarkdown } from '../../src/lib/canonical-files.js';

const ok = (label: string, cond: boolean, detail = ''): CheckResult => ({ label, ok: cond, detail });

/** The first `max` of `items`, joined, then how many more there are. */
function named(items: readonly string[], max = 10): string {
  const rest = items.length - max;
  return `${items.slice(0, max).join(', ')}${rest > 0 ? `, and ${rest} more` : ''}`;
}

/** The values `items` holds more than once, each named once. */
const repeatsIn = (items: readonly string[]): string[] => [...new Set(items.filter((v, i) => items.indexOf(v) !== i))];

/** A v2 sub-area: its key (unique across all sub-areas) and its label. */
export interface V2SubArea { key: string; label: string }

/**
 * A v2 area: its key, its label, its page (the file name in ResearchAreas/ without `.md`, as
 * check.ts's RESEARCH_AREA_PAGES holds a v1 one, since a page name is not derivable from a key),
 * and its sub-areas.
 */
export interface V2Area { key: string; label: string; page: string; subAreas: readonly V2SubArea[] }

/**
 * An area's sub-areas, read as none when `subAreas` is not a list (missing, null, anything else),
 * so a malformed entry never throws out of a check. The list rule `subAreaList` reports it.
 */
function subAreasOf(area: V2Area): readonly V2SubArea[] {
  return Array.isArray(area.subAreas) ? area.subAreas : [];
}

// ---------------------------------------------------------------------------
// 1. One subject axis
// ---------------------------------------------------------------------------

/** v1's second subject axis: the topic vocabulary, its links to items, and the category aliases. */
export const RETIRED_SUBJECT_TABLES = ['topics', 'item_topics', 'aliases'] as const;

export const ONE_SUBJECT_AXIS_LABELS = {
  tables: 'one subject axis: every v2 area axis table named is in the DB, and none of them is a retired subject table',
  themes: 'one subject axis: no subject theme is left (topics, tier theme)',
  tags: 'one subject axis: no fine tag is left (topics, tier tag)',
  otherTopics: 'one subject axis: no other row is left in topics (a tier neither theme nor tag, or none)',
  links: 'one subject axis: no item carries a topic (item_topics)',
  aliases: 'one subject axis: no alias maps a category to a topic (aliases)',
  registry: 'one subject axis: no topic id is left in the item registry (items, type topic or an id starting topic:)',
} as const;

/** A table the DB holds: its schema, and its name as written there. */
interface TableRef { schema: string; name: string }

/**
 * Every table the DB holds under `name`, in every schema SQLite resolves an unqualified name into:
 * main, temp, and each ATTACHed database. Names are matched ignoring case, as SQLite matches
 * them. A TEMP or attached table is not in main's sqlite_master, so a lookup there misses it. A
 * view counts, and a virtual table (only shadow tables, a virtual table's own storage, do not):
 * the v2 axis may be built as either, and a retired table recreated as one still serves its rows
 * to anything that reads it.
 */
function tableRefs(db: Db, name: string): TableRef[] {
  return db.prepare(
    "SELECT schema, name FROM pragma_table_list WHERE type <> 'shadow' AND lower(name) = lower(?) ORDER BY schema",
  ).all(name) as unknown as TableRef[];
}

/** `ref` as SQL can name it, its schema explicit, so a temp table never shadows a main one. */
const sqlName = (ref: TableRef): string => [ref.schema, ref.name].map((p) => `"${p.replace(/"/g, '""')}"`).join('.');

/** `ref` as a problem names it: bare in main, qualified with its schema elsewhere. */
const shownName = (ref: TableRef): string => (ref.schema === 'main' ? ref.name : `${ref.schema}.${ref.name}`);

/** What one read found: its rows, each said as a string, or why SQLite refused the read. */
type Found = { items: string[] } | { error: string };

/**
 * The rows `query` reads from every table the DB holds under `table` (`tableRefs`), each said by
 * `say`; none when there is no such table, unless it is `required`, when its absence is the error.
 * `query` is given the table's SQL name. A read SQLite refuses (a table of another shape, say, with
 * no column the query names) is returned as an error naming the table, never thrown: one throw
 * here would abort every rule db:check runs.
 */
function readRows<T>(
  db: Db, table: string, query: (from: string) => string, say: (row: T) => string, required?: string,
): Found {
  let refs: TableRef[];
  try {
    refs = tableRefs(db, table);
  } catch (err) {
    return { error: `cannot look up ${table}: ${(err as Error).message}` };
  }
  if (refs.length === 0 && required !== undefined) return { error: `no ${table} table found: ${required}` };
  const items: string[] = [];
  for (const ref of refs) {
    try {
      items.push(...(db.prepare(query(sqlName(ref))).all() as T[]).map(say));
    } catch (err) {
      return { error: `cannot read ${shownName(ref)}: ${(err as Error).message}` };
    }
  }
  return { items };
}

/** A rule over one read: failed with SQLite's refusal, or passed only when the read found nothing. */
function noneFound(label: string, found: Found, said: (items: string[]) => string): CheckResult {
  return 'error' in found ? ok(label, false, found.error) : ok(label, found.items.length === 0, said(found.items));
}

/**
 * No item carries a subject classification outside the one area axis. One result per rule in
 * `ONE_SUBJECT_AXIS_LABELS`:
 *
 *   - `tables`: `v2AxisTables` names at least one table, each is in the DB, and none is one of
 *     the retired topic tables (`RETIRED_SUBJECT_TABLES`). That is all it asks of them: it does
 *     not refuse v1's `areas` or `matrix_cells`, which the v2 tables may reuse;
 *   - `themes`, `tags`, `otherTopics`, `links`, `aliases`: the retired tables hold no row, each
 *     naming what it found. `otherTopics` takes every `topics` row that is neither a theme nor a
 *     tag, naming its tier, NULL included, since a topics table of another shape need not hold
 *     v1's tier check. A retired table that is gone altogether holds nothing, so either a dropped
 *     table or an empty one passes;
 *   - `registry`: no topic is left in `items`, by its type or by its `topic:` id, whichever type
 *     it is stored under. A theme or tag is an item there, so emptying `topics` without it would
 *     leave subject ids behind that nothing defines. Unlike the retired tables, `items` is never
 *     dropped, so a DB with no `items` table fails this rule rather than passing it.
 *
 * Tables are found as SQLite finds them (`tableRefs`): ignoring case, in main, temp and every
 * attached database, as tables, views or virtual tables, and the retired names are compared
 * ignoring case too. It never throws. A read SQLite refuses fails the rule it serves, naming the table and
 * SQLite's message, and the other rules still run.
 *
 * What a retired subject id becomes (carried on the area axis, or retired or renamed in the
 * retirement map) is `checkRetiredSubjectIds`'s question; this asks only that none is left here.
 */
export function checkOneSubjectAxis(db: Db, v2AxisTables: readonly string[]): CheckResult[] {
  const L = ONE_SUBJECT_AXIS_LABELS;
  const retired: readonly string[] = RETIRED_SUBJECT_TABLES;

  const tableProblems: string[] = [];
  if (v2AxisTables.length === 0) tableProblems.push('no v2 axis table was named, so nothing says which tables hold the one axis');
  const isRetired = (t: string): boolean => retired.includes(t.toLowerCase());
  const namedRetired = v2AxisTables.filter(isRetired);
  if (namedRetired.length) tableProblems.push(`named as v2 axis tables, but retired: ${namedRetired.join(', ')}`);
  const absent: string[] = [];
  for (const t of v2AxisTables.filter((name) => !isRetired(name))) {
    try {
      if (tableRefs(db, t).length === 0) absent.push(t);
    } catch (err) {
      tableProblems.push(`cannot look up ${t}: ${(err as Error).message}`);
    }
  }
  if (absent.length) tableProblems.push(`not in the DB: ${absent.join(', ')}`);

  const slug = (r: { slug: string }): string => r.slug;
  const themes = readRows(db, 'topics', (t) => `SELECT slug FROM ${t} WHERE tier='theme' ORDER BY slug`, slug);
  const tags = readRows(db, 'topics', (t) => `SELECT slug FROM ${t} WHERE tier='tag' ORDER BY slug`, slug);
  const otherTopics = readRows(db, 'topics',
    (t) => `SELECT slug, tier FROM ${t} WHERE tier IS NULL OR tier NOT IN ('theme','tag') ORDER BY slug`,
    (r: { slug: string; tier: unknown }) => `${r.slug} (tier ${r.tier === null ? 'NULL' : JSON.stringify(r.tier)})`);
  const links = readRows(db, 'item_topics', (t) => `SELECT item_id, topic_id FROM ${t} ORDER BY item_id, topic_id`,
    (r: { item_id: string; topic_id: string }) => `${r.item_id} -> ${r.topic_id}`);
  const aliases = readRows(db, 'aliases', (t) => `SELECT alias, topic_id FROM ${t} ORDER BY alias`,
    (r: { alias: string; topic_id: string }) => `"${r.alias}" -> ${r.topic_id}`);
  const topicIds = readRows(db, 'items', (t) => `SELECT id, type FROM ${t} WHERE type='topic' OR id LIKE 'topic:%' ORDER BY id`,
    (r: { id: string; type: unknown }) => `${r.id} (type ${r.type === null ? 'NULL' : JSON.stringify(r.type)})`,
    'the item registry is never dropped, so its absence means the registry was not read');

  return [
    ok(L.tables, tableProblems.length === 0, tableProblems.join('; ')),
    noneFound(L.themes, themes, (xs) => `topics still holds ${xs.length} theme(s): ${named(xs)}`),
    noneFound(L.tags, tags, (xs) => `topics still holds ${xs.length} fine tag(s): ${named(xs)}`),
    noneFound(L.otherTopics, otherTopics, (xs) => `topics still holds ${xs.length} other row(s): ${named(xs)}`),
    noneFound(L.links, links, (xs) => `item_topics still holds ${xs.length} link(s): ${named(xs)}`),
    noneFound(L.aliases, aliases, (xs) => `aliases still holds ${xs.length} alias(es): ${named(xs)}`),
    noneFound(L.registry, topicIds, (xs) => `items still holds ${xs.length} topic id(s): ${named(xs)}`),
  ];
}

// ---------------------------------------------------------------------------
// 2. Every area has a definition and a page
// ---------------------------------------------------------------------------

/**
 * How Taxonomy.md writes a v2 definition. How a v2 heading is written is not settled, so this is
 * the one place that says it, and `readV2Definitions` is the one reader of it; a change to the
 * rule is a change here.
 *
 * The rule chosen reuses how taxonomy.ts finds a v1 definition, where that fits:
 *
 *   - An area is a `###` heading under `## Research areas`, its text the area's label, as a v1
 *     research area is written under `## Research areas (columns)` today. A heading of that text
 *     anywhere else does not count, as a v1 definition counts only under its own axis's `##`.
 *   - v2's section stands beside v1's until v1's data retires: main's db:check reads v1's
 *     definitions (`checkTaxonomyAxes`), so Taxonomy.md keeps `## Research areas (columns)` and
 *     `## Subject themes (topic tags)` until then. Nothing here reads either v1 section, so a
 *     label defined in both (an area kept from v1) is defined once for this rule. That the v1
 *     sections are gone is `checkV1DefinitionsRetired`'s rule, run once v1's data retires.
 *   - Precondition: taxonomy.ts must know the `Research areas` section before Taxonomy.md carries
 *     it, or its buildTaxonomyModel throws on the file (the module header says how, and whose
 *     change teaches it). This rule is this module's reading only, not the site parser's.
 *   - A sub-area is a `####` heading inside its own area's `###` section, its text the
 *     sub-area's label. The same heading under another area does not define it.
 *   - A heading defines only when it carries prose: one or more paragraphs, read as taxonomy.ts
 *     reads them (paragraphs only, whitespace collapsed, non-empty). Where this differs from v1:
 *     a definition ends at the next `####` or shallower heading, so an area whose only prose sits
 *     under its sub-areas is not defined, while a paragraph under a `#####` or deeper heading
 *     still belongs to the definition above it. taxonomy.ts's reader takes every paragraph
 *     in an area's section, sub-headings included, which is why this does not call it.
 *   - A heading written twice at one level (two `###` of one text, or two `####` of one text
 *     under one area) is refused, as taxonomy.ts refuses a label defined twice within one axis.
 *   - The reading runs both ways, within v2's section only: every `###` and `####` there is a
 *     listed area or one of that area's own sub-areas, so a heading with no entry fails by name
 *     rather than standing as an undeclared definition. Deeper headings are prose.
 *
 * The labels are matched exactly, as v1 matches them. If v2 heads its definitions some other way
 * (by key, say), `heading` is what changes.
 */
export const V2_DEFINITION_RULE = {
  /** The `##` section v2's areas are defined under, beside v1's `Research areas (columns)` until it retires. */
  section: 'Research areas',
  /** An area's heading depth: `###`, as a v1 research area is written. */
  areaDepth: 3,
  /** A sub-area's heading depth: `####`, inside its own area's section. */
  subAreaDepth: 4,
  /** The heading text an area or sub-area is defined under. */
  heading: (entry: { key: string; label: string }): string => entry.label,
} as const;

/**
 * The `##` sections v1's Taxonomy.md defines its two subject axes under, as taxonomy.ts files
 * them: its research areas and its subject themes. They stay while v1's data is live and go when
 * it retires, which `checkV1DefinitionsRetired` asserts. The one place that names the headings.
 */
export const V1_DEFINITION_SECTIONS = ['Research areas (columns)', 'Subject themes (topic tags)'] as const;

/** What `readV2Definitions` found, by `V2_DEFINITION_RULE`. */
export interface V2Definitions {
  /** Each area heading's text, to its own prose and to each of its sub-area headings' prose. */
  areas: Map<string, { prose: string; subAreas: Map<string, string> }>;
  /** Each heading written more than once at its level, once each, as it is written in Taxonomy.md. */
  repeated: string[];
  /** Each sub-area heading in v2's section that sits before any area heading, as written. */
  strays: string[];
}

const hashes = (depth: number): string => '#'.repeat(depth);

/**
 * The prose of the paragraphs in `nodes` before its first heading of depth at most `####`, as
 * taxonomy.ts flattens it. A deeper heading is prose, so a paragraph under it still counts.
 */
function ownProse(nodes: readonly RootContent[]): string {
  const end = nodes.findIndex((n) => n.type === 'heading' && n.depth <= V2_DEFINITION_RULE.subAreaDepth);
  return (end === -1 ? nodes : nodes.slice(0, end))
    .filter((n) => n.type === 'paragraph')
    .map((n) => mdToString(n).replace(/\s+/g, ' ').trim())
    .filter((t) => t.length > 0)
    .join(' ');
}

/** Every area and sub-area definition in Taxonomy.md's text `src`, read by `V2_DEFINITION_RULE`. */
export function readV2Definitions(src: string): V2Definitions {
  const R = V2_DEFINITION_RULE;
  const asRoot = (children: RootContent[]): Root => ({ type: 'root', children });
  const areas: V2Definitions['areas'] = new Map();
  const repeated: string[] = [];
  // A heading written three times is one repeat, reported once.
  const noteRepeat = (heading: string): void => { if (!repeated.includes(heading)) repeated.push(heading); };
  const strays: string[] = [];
  const isHeading = (n: RootContent, depth: number): n is Heading => n.type === 'heading' && n.depth === depth;
  for (const group of sectionsAfter(parseMarkdown(src), 2)) {
    if (group.heading !== R.section) continue;
    // sectionsAfter drops what comes before the first area heading, so a sub-area heading there
    // is read here, or it would be claimed by nothing and refused by nothing.
    const firstArea = group.nodes.findIndex((n) => isHeading(n, R.areaDepth));
    for (const n of firstArea === -1 ? group.nodes : group.nodes.slice(0, firstArea)) {
      if (isHeading(n, R.subAreaDepth)) strays.push(`${hashes(R.subAreaDepth)} ${mdToString(n)}`);
    }
    for (const area of sectionsAfter(asRoot(group.nodes), R.areaDepth)) {
      const areaHeading = `${hashes(R.areaDepth)} ${area.heading}`;
      // A heading written again merges into the first rather than replacing it, so the repeat is
      // reported once, as `once`, and every definition and sub-heading under either copy is still
      // read: replacing would fail a sub-area the first copy defines, and hide an unclaimed
      // sub-heading under the second. Where both copies define one thing, the first wins.
      const entry = areas.get(area.heading) ?? { prose: '', subAreas: new Map<string, string>() };
      if (areas.has(area.heading)) noteRepeat(areaHeading);
      if (!entry.prose) entry.prose = ownProse(area.nodes);
      const seen = new Set<string>();
      for (const sub of sectionsAfter(asRoot(area.nodes), R.subAreaDepth)) {
        const again = seen.has(sub.heading) || entry.subAreas.has(sub.heading);
        seen.add(sub.heading);
        if (again) noteRepeat(`${hashes(R.subAreaDepth)} ${sub.heading} (under ${areaHeading})`);
        if (!entry.subAreas.get(sub.heading)) entry.subAreas.set(sub.heading, ownProse(sub.nodes));
      }
      areas.set(area.heading, entry);
    }
  }
  return { areas, repeated, strays };
}

export const V2_AREA_LABELS = {
  listed: 'v2 areas: the area list given is not empty',
  blank: 'v2 areas: no area or sub-area has an empty or blank key or label',
  subAreaList: 'v2 areas: every area gives its sub-areas as a list, an empty one when it has none',
  pageName: 'v2 areas: every area\'s page is a bare file name: a string, not blank, with no path separator, and not . or ..',
  keysOnce: 'v2 areas: no area key is listed twice',
  labelsOnce: 'v2 areas: no area label is listed twice',
  subKeysOnce: 'v2 areas: no sub-area key is listed twice, across all the areas',
  subKeyNotArea: 'v2 areas: no sub-area key is also an area key',
  subLabelsOnce: 'v2 areas: no sub-area label is listed twice, across all the areas',
  subLabelNotArea: 'v2 areas: no sub-area label is also an area label',
  areaDefined: 'v2 areas: every area has its definition in Taxonomy.md',
  subAreaDefined: 'v2 areas: every sub-area has its definition in Taxonomy.md, under its own area',
  once: 'v2 areas: no area or sub-area heading is written twice in Taxonomy.md',
  claimed: `v2 areas: every ### and #### under "## ${V2_DEFINITION_RULE.section}" is a listed area or one of its own sub-areas`,
  page: 'v2 areas: every area has its ResearchAreas page on disk',
  pageShared: 'v2 areas: no two areas share a ResearchAreas page',
} as const;

type V2AreaRule = keyof typeof V2_AREA_LABELS;

/** The rules that read the area list alone. */
export type AreaListRule =
  'listed' | 'blank' | 'subAreaList' | 'pageName' | 'keysOnce' | 'labelsOnce' | 'subKeysOnce' | 'subKeyNotArea' | 'subLabelsOnce' | 'subLabelNotArea' | 'pageShared';

/**
 * What is wrong with a v2 area list itself, before anything is compared with it: one list of
 * problems per rule, each naming what it found. Every check here that takes an area list fails on
 * these, since each would otherwise pass or mislead on one:
 *
 *   - `listed`: an empty list, on which every comparison passes while checking nothing;
 *   - `pageName`: an area whose page is not a bare file name (`pageNameProblem`), which no file in
 *     ResearchAreas/ can be and no page pin should take;
 *   - `subAreaList`: an area whose `subAreas` is not a list (missing or null, say), read as none
 *     everywhere else (`subAreasOf`) so that no check throws on it;
 *   - `blank`: an area or sub-area whose key or label is empty or only whitespace, which no pin can
 *     name and whose definition would sit under an empty heading;
 *   - `keysOnce`, `subKeysOnce`, `subKeyNotArea`: a key listed twice, or a sub-area key that is
 *     also an area key, makes two entries one id, so a spec holding only one of them passes;
 *   - `labelsOnce`, `subLabelsOnce`: definitions are found by label (`V2_DEFINITION_RULE.heading`),
 *     so two areas of one label, or two sub-areas of one label under one area, share one
 *     definition and each reads as defined; and a pin by label looks across every area, so a
 *     sub-area label used under two areas names two sub-areas. A sub-area label is refused
 *     wherever it repeats, as `subKeysOnce` refuses a key;
 *   - `subLabelNotArea`: a sub-area labelled as an area is, as `subKeyNotArea` refuses for keys,
 *     makes a pin by label ambiguous and names one subject twice on the axis;
 *   - `pageShared`: two areas whose pages reach one site route (`areaRoute`), which a page check
 *     passes while both deep-link to one page. Pages are compared by route, not by name, since
 *     the route lowercases the name: `AreaA` and `areaa` are one page.
 */
export function areaListProblems(areas: readonly V2Area[]): Record<AreaListRule, string[]> {
  const keys = areas.map((a) => a.key);
  const subKeys = areas.flatMap((a) => subAreasOf(a).map((s) => s.key));
  return {
    listed: areas.length === 0 ? ['no area was given, so every rule would pass while checking nothing'] : [],
    subAreaList: areas.flatMap((a, i) => (Array.isArray(a.subAreas) ? []
      : [`${typeof a.key === 'string' && a.key.trim() !== '' ? a.key : `area ${i + 1}`}'s sub-areas are ${a.subAreas === null ? 'null' : typeof a.subAreas}, not a list`])),
    pageName: areas
      .filter((a) => pageNameProblem(a.page) !== null)
      .map((a) => `${a.key}'s page ${JSON.stringify(a.page) ?? 'undefined'} ${pageNameProblem(a.page)}`),
    blank: areas.flatMap((a, i) => {
      const blank = (v: unknown): boolean => typeof v !== 'string' || v.trim() === '';
      const area = blank(a.key) ? `area ${i + 1}` : a.key;
      return [
        ...(['key', 'label'] as const).filter((f) => blank(a[f])).map((f) => `${area} has a blank ${f}`),
        ...subAreasOf(a).flatMap((sub, j) => (['key', 'label'] as const).filter((f) => blank(sub[f]))
          .map((f) => `sub-area ${j + 1} of ${area} has a blank ${f}`)),
      ];
    }),
    keysOnce: repeatsIn(keys).map((k) => `area key ${k} is listed more than once`),
    labelsOnce: repeatsIn(areas.map((a) => a.label)).map((l) => `area label "${l}" is listed more than once`),
    subKeysOnce: repeatsIn(subKeys).map((k) => `sub-area key ${k} is listed more than once`),
    subKeyNotArea: [...new Set(subKeys.filter((k) => keys.includes(k)))].map((k) => `${k} is both an area key and a sub-area key`),
    subLabelsOnce: repeatsIn(areas.flatMap((a) => subAreasOf(a).map((s) => s.label)))
      .map((l) => `sub-area label "${l}" is listed more than once, under ${areas.filter((a) => subAreasOf(a).some((s) => s.label === l)).map((a) => a.key).join(', ')}`),
    subLabelNotArea: areas.flatMap((a) => subAreasOf(a)
      .filter((s) => areas.some((x) => x.label === s.label))
      .map((s) => `"${s.label}" is both an area label and the label of sub-area ${s.key}`)),
    pageShared: repeatsIn(areas.map(areaRoute)).map((route) =>
      `${areas.filter((a) => areaRoute(a) === route).map((a) => `${a.key} (page ${a.page})`).join(', ')} share the route ${route}`),
  };
}

/** The area list's own problems (`areaListProblems`), one line each, for a check that takes the list to fail on first. */
function listProblemLines(areas: readonly V2Area[]): string[] {
  return Object.values(areaListProblems(areas)).flat().map((p) => `the v2 area list: ${p}`);
}

/**
 * Why `page` is not a bare file name, or null when it is. It must be a string, not empty or only
 * whitespace, hold no path separator, and not be `.` or `..` whole, so it names one file directly
 * in ResearchAreas/; a dot run inside a name (`Media..Old`) is a file name like any other.
 */
function pageNameProblem(page: unknown): string | null {
  if (typeof page !== 'string') return 'is not a string';
  if (page.trim() === '') return 'is empty or blank';
  if (/[/\\]/.test(page)) return 'holds a path separator';
  if (page === '.' || page === '..') return 'names a directory, not a file';
  return null;
}

/**
 * Taxonomy.md's text under `repoRoot`, or why it cannot be had: not found, or there but unreadable
 * (a directory, say, or no permission). Never throws, as `researchAreaFiles` does not, so every
 * rule that reads the file can fail naming the reason rather than abort db:check.
 */
function readTaxonomy(repoRoot: string): { text: string } | { problem: string } {
  try {
    return { text: readFileSync(join(repoRoot, 'Taxonomy.md'), 'utf-8') };
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT'
      ? { problem: `Taxonomy.md not found at ${repoRoot}` }
      : { problem: `cannot read Taxonomy.md under ${repoRoot}: ${(err as Error).message}` };
  }
}

/**
 * The regular files directly in `ResearchAreas/` under `repoRoot`, split by whether each name is
 * published markdown as the site's own corpus rule reads it (`isPublishedMarkdown`,
 * src/lib/canonical-files.ts), not a copy of that rule: CLAUDE.md and a `.local.md` companion
 * are not. Only a regular file is listed, as only one is built: the load step of
 * `caailDocsLoader` (src/content/loaders/caail-docs-loader.ts) keeps a directory entry only when
 * `isFile()` holds, which it does not for a symbolic link, even to a regular file, so a page that
 * is a link would never be built and its links would 404; a directory is no page either.
 *
 * Those two are all it checks of a page. The site also builds a page only when it has an entry in
 * its page registry (`CAAIL_PAGES.byId`); that is not checked here, since the registry is the
 * running checkout's module rather than a file read under `repoRoot`, and caail-pages.test.ts
 * holds every published-markdown file in ResearchAreas/ to an entry. Or why the directory cannot
 * be listed.
 */
function researchAreaFiles(repoRoot: string): { published: ReadonlySet<string>; unpublished: ReadonlySet<string> } | { error: string } {
  try {
    const files = readdirSync(join(repoRoot, 'ResearchAreas'), { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => e.name);
    return { published: new Set(files.filter((f) => isPublishedMarkdown(f))), unpublished: new Set(files.filter((f) => !isPublishedMarkdown(f))) };
  } catch (err) {
    return { error: `cannot list ResearchAreas/ under ${repoRoot}: ${(err as Error).message}` };
  }
}

/**
 * Every v2 area and sub-area has its definition in Taxonomy.md, and every area its page, under
 * `repoRoot`. The v2 form of `checkTaxonomyAxes`'s area rule and of the page half of part 3 of
 * `checkAxisBijection` in check.ts.
 *
 * The caller builds `areas` from the DB's v2 area rows, which do not exist yet. Part 3 also holds
 * its page map to exactly the DB's areas; nothing here compares the list with the DB, so that
 * agreement is the wiring change's to assert, beside the call. A list built any other way checks
 * only itself.
 *
 * One result per rule in `V2_AREA_LABELS`, in that order:
 *
 *   - the area list's own rules (`areaListProblems`);
 *   - `areaDefined`, `subAreaDefined`, `once`, `claimed`: by `V2_DEFINITION_RULE`, reading v2's
 *     section alone, so v1's sections beside it are never read here. A Taxonomy.md that is
 *     missing or cannot be read fails all four, naming why, and the page rules still run;
 *   - `page`: for every area whose page is a bare file name (the list rule `pageName` reports one
 *     that is not), `<page>.md` is, byte for byte, the name of a regular file `ResearchAreas/`
 *     lists whose name is published markdown (`researchAreaFiles`), so CLAUDE.md or a `.local.md`
 *     companion is no page. The page's entry in the site's page registry is caail-pages.test.ts's
 *     to hold. It is not asked of the filesystem by path, which on a case-insensitive one would
 *     take `areab` for `AreaB.md`, and would follow `../Papers` out of the directory. Pages are
 *     checked this way only: v1's pages stay beside v2's until v1's data retires, so that every
 *     published-markdown file there is a v2 area's page is `checkV1DefinitionsRetired`'s rule;
 *   - `pageShared`: no two areas reach one page, compared by route (one of `areaListProblems`).
 */
export function checkV2AreaDefinitions(areas: readonly V2Area[], repoRoot: string): CheckResult[] {
  const R = V2_DEFINITION_RULE;
  const found: Record<V2AreaRule, string[]> = {
    ...areaListProblems(areas), areaDefined: [], subAreaDefined: [], once: [], claimed: [], page: [],
  };

  const taxonomy = readTaxonomy(repoRoot);
  if ('problem' in taxonomy) {
    // Every rule that reads Taxonomy.md fails when it cannot be read, absent or otherwise: one
    // that passed would report a file it never read as sound.
    for (const rule of ['areaDefined', 'subAreaDefined', 'once', 'claimed'] as const) found[rule].push(taxonomy.problem);
  } else {
    const defs = readV2Definitions(taxonomy.text);
    const areaHeading = (a: V2Area): string => `"${hashes(R.areaDepth)} ${R.heading(a)}"`;
    found.areaDefined = areas
      .filter((a) => !defs.areas.get(R.heading(a))?.prose)
      .map((a) => `${a.key} has no ${areaHeading(a)} with prose of its own under "## ${R.section}"`);
    found.subAreaDefined = areas.flatMap((a) => subAreasOf(a)
      .filter((s) => !defs.areas.get(R.heading(a))?.subAreas.get(R.heading(s)))
      .map((s) => `${s.key} has no "${hashes(R.subAreaDepth)} ${R.heading(s)}" with prose under ${areaHeading(a)}`));
    found.once = defs.repeated.map((h) => `${h} is written more than once`);

    // The other way: each heading in v2's section is claimed by an entry of the list.
    // Keyed by heading, and so by label: two areas of one label (which labelsOnce reports) claim
    // the union of their sub-area headings, so neither's correctly placed sub-heading reads unlisted.
    const listed = new Map<string, Set<string>>();
    for (const a of areas) {
      const subs = listed.get(R.heading(a)) ?? new Set<string>();
      for (const sub of subAreasOf(a)) subs.add(R.heading(sub));
      listed.set(R.heading(a), subs);
    }
    for (const [h, def] of defs.areas) {
      const subs = listed.get(h);
      if (subs === undefined) found.claimed.push(`"${hashes(R.areaDepth)} ${h}" is no listed area`);
      for (const sub of def.subAreas.keys()) {
        if (!subs?.has(sub)) {
          found.claimed.push(`"${hashes(R.subAreaDepth)} ${sub}" under "${hashes(R.areaDepth)} ${h}" is no sub-area listed for it`);
        }
      }
    }
    for (const stray of defs.strays) found.claimed.push(`"${stray}" sits under no area heading`);
  }

  const files = researchAreaFiles(repoRoot);
  // A page that is not a bare file name is the list rule pageName's to report, not this one's.
  const bare = areas.filter((a) => pageNameProblem(a.page) === null);
  if ('error' in files) {
    if (bare.length) found.page.push(files.error);
  } else {
    for (const a of bare.filter((x) => !files.published.has(`${x.page}.md`))) {
      found.page.push(files.unpublished.has(`${a.page}.md`)
        ? `${a.key}'s page ResearchAreas/${a.page}.md is a file the site does not publish as a page`
        : `${a.key} needs ResearchAreas/${a.page}.md`);
    }
  }

  return (Object.keys(V2_AREA_LABELS) as V2AreaRule[]).map((rule) =>
    ok(V2_AREA_LABELS[rule], found[rule].length === 0, named(found[rule])));
}

export const V1_DEFINITIONS_RETIRED_LABEL =
  `v1 definitions retired: Taxonomy.md holds neither ${V1_DEFINITION_SECTIONS.map((h) => `"## ${h}"`).join(' nor ')}`;

export const V1_PAGES_RETIRED_LABEL = 'v1 definitions retired: every published-markdown file in ResearchAreas/ is a v2 area\'s page';

/**
 * What of v1's definitions remains under `repoRoot`, once v1's data has retired. Two results:
 *
 *   - `V1_DEFINITIONS_RETIRED_LABEL`: v1's definition sections (`V1_DEFINITION_SECTIONS`) are
 *     gone from Taxonomy.md. The themes' definitions belong to the second subject axis, and v1's
 *     area section to the column axis v2's section replaces. It names each section still there;
 *   - `V1_PAGES_RETIRED_LABEL`: every regular file in ResearchAreas/ whose name is published
 *     markdown (`researchAreaFiles`) is the page of an area in `areas`, the v2 list `checkV2AreaDefinitions`
 *     takes. It names each page no v2 area claims: a v1 column's page left behind.
 *
 * A Taxonomy.md or ResearchAreas/ that is missing or cannot be read fails the rule that reads it,
 * naming why, since a rule passing on a file it never read would report it as sound. Both rules
 * fail first on the area list's own problems (`areaListProblems`), as every spec-replacing check
 * does, so an empty or repeating list never passes here.
 *
 * Nothing runs it yet, and nothing may until v1's data retires: main's db:check reads v1's
 * sections, and v1's pages stay beside v2's, until then. The change that retires v1's data adds
 * it to `runChecks`.
 */
export function checkV1DefinitionsRetired(areas: readonly V2Area[], repoRoot: string): CheckResult[] {
  const taxonomy = readTaxonomy(repoRoot);
  let sections: CheckResult;
  if ('problem' in taxonomy) {
    sections = ok(V1_DEFINITIONS_RETIRED_LABEL, false, taxonomy.problem);
  } else {
    const headings = sectionsAfter(parseMarkdown(taxonomy.text), 2).map((g) => g.heading);
    const left = V1_DEFINITION_SECTIONS.filter((h) => headings.includes(h)).map((h) => `Taxonomy.md still has "## ${h}"`);
    sections = ok(V1_DEFINITIONS_RETIRED_LABEL, left.length === 0, left.join('; '));
  }
  const files = researchAreaFiles(repoRoot);
  const claimed = new Set(areas.map((a) => `${a.page}.md`));
  const unclaimed = 'error' in files ? [] : [...files.published].filter((f) => !claimed.has(f)).sort();
  const pages = 'error' in files
    ? ok(V1_PAGES_RETIRED_LABEL, false, files.error)
    : ok(V1_PAGES_RETIRED_LABEL, unclaimed.length === 0, named(unclaimed.map((f) => `ResearchAreas/${f} is no v2 area's page`)));
  const list = listProblemLines(areas);
  return [sections, pages].map((r) => (list.length === 0 ? r
    : ok(r.label, false, [...list, ...(r.ok ? [] : [r.detail])].join('; '))));
}

// ---------------------------------------------------------------------------
// 3. Every retired subject id is in the retirement map
// ---------------------------------------------------------------------------

/** A family of subject ids v1 serves, which `checkFrozenV1Ids` does not check (frozen-v1-ids.ts). */
export type V1SubjectFamily = (typeof V1_UNCHECKED_FAMILIES)[number];

/** A set of ids for each subject family. */
export type SubjectIdsByFamily = Readonly<Record<V1SubjectFamily, ReadonlySet<string>>>;

/** A rename's successor: the family it is an id of, which need not be the old id's, and the id. */
export interface SubjectSuccessor { family: V1SubjectFamily; id: string }

/** For each subject family, each id the retirement map renames, to its successor. */
export type SubjectRenamesByFamily = Readonly<Record<V1SubjectFamily, ReadonlyMap<string, SubjectSuccessor>>>;

export const retiredSubjectIdsLabel = (family: V1SubjectFamily): string =>
  `retired subject ids: every v1 ${family} is carried by v2, retired, or renamed to a successor v2 carries in the family the rename names, and none is carried and mapped at once`;

/**
 * The subject half of `checkFrozenV1Ids`: every subject id v1 served is carried by v2, retired by
 * the retirement map, or renamed by it to a successor v2 carries. A rename names its successor's
 * family, which may differ from the old id's: a v1 theme slug may be renamed to the area key of
 * the area it named. This module takes no position on which moves the map records, retirements or
 * renames, within a family or across families; it asks only that each id is accounted for once,
 * and that a rename sends a reader to an id v2 serves. One result per family in
 * `V1_UNCHECKED_FAMILIES` (topic slugs, area keys, aliases, method labels), so a family the later
 * change forgets fails by name. A family fails when:
 *
 *   - one of the four inputs has no entry for it, read as empty, so a record the later change
 *     builds short fails by name rather than throwing;
 *   - it was given no v1 id, since it would pass while checking nothing;
 *   - a v1 id is neither carried, retired nor renamed;
 *   - the map retires or renames an id v1 never served, which is a mistyped id or one that
 *     belongs to another family;
 *   - an id is carried and also retired or renamed, since a reader told it has left or moved
 *     would find it still served;
 *   - an id is both retired and renamed, which tells a reader two things about it;
 *   - a rename's successor is not carried in the family the rename names (or names no family),
 *     so it sends a reader to an id v2 does not serve. A successor that is itself renamed is
 *     carried and mapped at once in its own family, and fails there, so a rename never chains.
 *
 * `v1` is what v1 served in each family; `carried`, the ids v2 serves; `retired`, the ids the map
 * retires; `renamed`, each id the map renames, to its successor's family and id. Ids are compared
 * exactly, within their family only: an area key and a topic slug spelled alike are different ids.
 */
export function checkRetiredSubjectIds(ids: {
  v1: SubjectIdsByFamily;
  carried: SubjectIdsByFamily;
  retired: SubjectIdsByFamily;
  renamed: SubjectRenamesByFamily;
}): CheckResult[] {
  return V1_UNCHECKED_FAMILIES.map((family) => {
    const problems: string[] = [];
    // Each input is read for this family alone; one with no entry for it is read as empty and named.
    const entry = <T>(input: keyof typeof ids, empty: T): T => {
      const record = ids[input] as unknown as Readonly<Record<string, T>> | undefined;
      if (record != null && Object.hasOwn(record, family) && record[family] != null) return record[family]!;
      problems.push(`the ${input} input has no ${family} entry`);
      return empty;
    };
    const v1 = entry<ReadonlySet<string>>('v1', new Set());
    const carried = entry<ReadonlySet<string>>('carried', new Set());
    const retired = entry<ReadonlySet<string>>('retired', new Set());
    const renamed = entry<ReadonlyMap<string, SubjectSuccessor>>('renamed', new Map());
    const mapped = (id: string): boolean => retired.has(id) || renamed.has(id);
    if (v1.size === 0) problems.push(`no v1 ${family} id was given, so this would pass while checking nothing`);
    const neither = [...v1].filter((id) => !carried.has(id) && !mapped(id)).sort();
    if (neither.length) problems.push(`neither carried by v2 nor retired nor renamed: ${named(neither)}`);
    const both = [...new Set([...retired, ...renamed.keys()])].filter((id) => carried.has(id)).sort();
    if (both.length) problems.push(`carried by v2 and also retired or renamed by the map: ${named(both)}`);
    const twice = [...renamed.keys()].filter((id) => retired.has(id)).sort();
    if (twice.length) problems.push(`both retired and renamed by the map: ${named(twice)}`);
    // A successor is looked up in the family it names, which this family's entry does not cover.
    const carriedIn = (f: unknown): ReadonlySet<string> | undefined => {
      const record = ids.carried as Readonly<Record<string, ReadonlySet<string>>> | undefined;
      return typeof f === 'string' && (V1_UNCHECKED_FAMILIES as readonly string[]).includes(f) && record != null && Object.hasOwn(record, f)
        ? record[f] ?? undefined : undefined;
    };
    const nowhere = [...renamed].filter(([, to]) => !(to != null && carriedIn(to.family)?.has(to.id)))
      .map(([from, to]) => `${from} -> ${to?.family ?? 'no family'} ${to?.id ?? 'no id'}`).sort();
    if (nowhere.length) problems.push(`renamed to a successor v2 does not carry: ${named(nowhere)}`);
    const unserved = [...new Set([...retired, ...renamed.keys()])].filter((id) => !v1.has(id)).sort();
    if (unserved.length) problems.push(`retired or renamed by the map, but never served by v1: ${named(unserved)}`);
    return ok(retiredSubjectIdsLabel(family), problems.length === 0, problems.join('; '));
  });
}

// ---------------------------------------------------------------------------
// 4. The v2 assertions that replace the specs holding v1's subject counts and names
// ---------------------------------------------------------------------------
//
// Each returns one result, labelled with `what` (the spec's own name for what it read), so a
// spec swapped onto it reads `expect(r.ok, r.detail).toBe(true)`. Each fails first on the area
// list's own problems (`areaListProblems`), so none passes on an empty or repeating list. The
// inventory in this file's header says which spec each replaces.

/** One spec-replacing result: it passes only when the area list and the spec's own reading are sound. */
function specResult(label: string, areas: readonly V2Area[], problems: readonly string[]): CheckResult[] {
  const all = [...listProblemLines(areas), ...problems];
  return [ok(label, all.length === 0, all.join('; '))];
}

/**
 * `found` holds exactly the v2 area keys, each once (sub-area keys are not area keys); with
 * `ordered`, also in the v2 list's order. Replaces a count of 8, or v1's list of keys.
 */
export function checkAreaKeys(found: readonly string[], areas: readonly V2Area[], opts: { what: string; ordered?: boolean }): CheckResult[] {
  const want = areas.map((a) => a.key);
  const problems: string[] = [];
  const missing = want.filter((k) => !found.includes(k));
  if (missing.length) problems.push(`v2 areas missing: ${named(missing)}`);
  const extra = [...new Set(found.filter((k) => !want.includes(k)))];
  if (extra.length) problems.push(`not v2 area keys: ${named(extra)}`);
  const twice = repeatsIn(found);
  if (twice.length) problems.push(`listed more than once: ${named(twice)}`);
  if (opts.ordered && problems.length === 0 && found.join('\n') !== want.join('\n')) {
    problems.push(`in the order ${found.join(', ')}, where the v2 list is ${want.join(', ')}`);
  }
  return specResult(`${opts.what}: holds exactly the v2 area keys${opts.ordered ? ', in the v2 order' : ''}`, areas, problems);
}

/**
 * `found` is the v2 area list in key, label and order. Replaces v1's 8 key and label pairs. Key
 * and label are compared apart, never joined into one string, which a `=` in either would make
 * ambiguous, and each is shown quoted.
 */
export function checkAreaRegistry(found: ReadonlyArray<{ key: string; label: string }>, areas: readonly V2Area[], what: string): CheckResult[] {
  const shown = (x: { key: string; label: string } | undefined): string =>
    (x === undefined ? 'nothing' : `key ${JSON.stringify(x.key)} label ${JSON.stringify(x.label)}`);
  const at = Array.from({ length: Math.max(found.length, areas.length) }, (_, i) => i)
    .find((i) => found[i]?.key !== areas[i]?.key || found[i]?.label !== areas[i]?.label);
  return specResult(`${what}: holds the v2 areas in key, label and order`, areas, at === undefined ? [] : [
    `entry ${at + 1} is ${shown(found[at])}, where the v2 list has ${shown(areas[at])}`,
  ]);
}

/** `lookup` resolves every v2 area's label to that area's key. Replaces v1's label-to-key probes. */
export function checkLabelLookup(lookup: (label: string) => string | null, areas: readonly V2Area[], what: string): CheckResult[] {
  const wrong = areas
    .map((a) => ({ a, got: lookup(a.label) }))
    .filter(({ a, got }) => got !== a.key)
    .map(({ a, got }) => `"${a.label}" resolves to ${got ?? 'nothing'}, not ${a.key}`);
  return specResult(`${what}: resolves every v2 area label to its own key`, areas, wrong.length ? [named(wrong)] : []);
}

/**
 * The site route an area's page is served at, through the site's own mapping from a source path
 * to a route id (`CAAIL_PAGES.idForSourcePath`, src/content/caail-pages.ts) rather than a rule
 * restated here: page `Bioprocess`, the file ResearchAreas/Bioprocess.md, is `research-areas/bioprocess`.
 */
export function areaRoute(area: Pick<V2Area, 'page'>): string {
  return CAAIL_PAGES.idForSourcePath(`ResearchAreas/${area.page}`);
}

/**
 * A route as a spec writes it, read as a route id. A `#fragment` and a `?query` are dropped, then
 * any run of leading `./` or `/`, every trailing `/`, a trailing `index.html`, and the `/`s
 * before it, so
 * `./research-areas/bioprocess/`, `/research-areas/bioprocess#scope` and
 * `research-areas/bioprocess/index.html` are all `research-areas/bioprocess`. A site base is
 * not dropped; give the route below it.
 */
export function routeId(route: string): string {
  return route.replace(/[?#].*$/s, '').replace(/^(?:\.?\/)+/, '').replace(/\/+$/, '').replace(/(^|\/)index\.html$/, '$1').replace(/\/+$/, '');
}

/**
 * Every value a spec pins names a v2 area. By 'key' or 'label', an area or a sub-area will do; by
 * 'area key' or 'area label', only an area, which is what a spec pinning a matrix column, an area
 * page or an area's hub view needs, since a v1 key or label that v2 keeps as a sub-area is no
 * longer either; by 'page' (the file name in ResearchAreas/) or 'route' (the site route it is
 * served at, `areaRoute`, read as `routeId` reads it), an area. Replaces a spec's hardcoded v1
 * key, slug, label, page or route, so a stale pin fails here by name rather than as a timeout on
 * a page with no such element. Nothing pinned fails.
 */
export function checkPinnedAreas(
  pinned: readonly string[], areas: readonly V2Area[],
  by: 'key' | 'label' | 'area key' | 'area label' | 'page' | 'route', what: string,
): CheckResult[] {
  const entries = by === 'key' || by === 'label' ? areas.flatMap((a) => [a, ...subAreasOf(a)]) : areas;
  const held = new Set(by === 'page' ? areas.map((a) => a.page)
    : by === 'route' ? areas.map(areaRoute)
      : entries.map((x) => (by === 'key' || by === 'area key' ? x.key : x.label)));
  const stale = pinned.filter((p) => !held.has(by === 'route' ? routeId(p) : p));
  const orSub = by === 'key' || by === 'label';
  return specResult(`${what}: every ${by} it pins names a v2 area${orSub ? ' or sub-area' : ''}`, areas,
    pinned.length === 0 ? ['nothing is pinned, so this would pass while checking nothing']
      : stale.length ? [`pinned, and not in the v2 list: ${named(stale)}`] : []);
}

/**
 * `pages` are exactly the v2 areas' pages, each once: none without an area, no area without its
 * page, and none listed twice, which a comparison of sets would miss.
 * With `form` 'page' (the default) each is a file name in ResearchAreas/ without `.md`, as a count
 * of that directory reads them; with 'route', each is a site route, read as `routeId` reads it and
 * compared with `areaRoute`, as the site's page registry holds them. Replaces the ResearchAreas/
 * count and the area share of the site's page total.
 */
export function checkAreaPageSet(
  pages: readonly string[], areas: readonly V2Area[], what: string, form: 'page' | 'route' = 'page',
): CheckResult[] {
  const pageOf = (a: V2Area): string => (form === 'route' ? areaRoute(a) : a.page);
  const want = new Set(areas.map(pageOf));
  const read = form === 'route' ? pages.map(routeId) : [...pages];
  const got = new Set(read);
  const problems: string[] = [];
  const twice = repeatsIn(read);
  if (twice.length) problems.push(`${form}s listed more than once: ${named(twice)}`);
  const orphan = [...got].filter((p) => !want.has(p)).sort();
  if (orphan.length) problems.push(`${form}s no v2 area has: ${named(orphan)}`);
  const absent = areas.filter((a) => !got.has(pageOf(a))).map((a) => `${pageOf(a)} (${a.key})`);
  if (absent.length) problems.push(`v2 areas whose page is not among them: ${named(absent)}`);
  return specResult(`${what}: the ResearchAreas ${form}s are exactly the v2 areas' ${form}s`, areas, problems);
}

/**
 * Every total a page states for the subject areas is the v2 area count. Replaces prose held to
 * v1's theme total. A page that states none fails, since the reading may have stopped matching.
 */
export function checkStatedAreaTotal(stated: readonly number[], areas: readonly V2Area[], what: string): CheckResult[] {
  const off = stated.filter((n) => n !== areas.length).map(String);
  return specResult(`${what}: every total it states is the v2 area count`, areas,
    stated.length === 0 ? [`${what} states no total, so this would pass while checking nothing`]
      : off.length ? [`states ${named(off)}, where v2 has ${areas.length} area(s)`] : []);
}
