/**
 * generate-data.ts — build-time CLI entrypoint (`pnpm parse`).
 *
 * Composes buildPapersModel + computeCounts, validates the outputs, and
 * writes papers.json and counts.json to site/src/content/data/.
 *
 * DESIGN: the testable core (generateData) is a pure-ish function that
 * returns data and throws on failure — it never writes to the real output
 * directory unless explicitly passed that path, and it never calls
 * process.exit. CLI side-effects (file writes to the canonical dir,
 * console output, exit code) are guarded behind the isMain check so that
 * importing this module in tests is side-effect-free.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildPapersModel } from './papers.js';
import { buildTaxonomyModel } from './taxonomy.js';
import { buildApiTaxonomy } from './search-terms.js';
import { buildCorrectionForm } from './correction-form.js';
import { verifyContributeForms } from './contribute-form.js';
import { computeCounts } from './counts.js';
import { buildCatalogModel } from './catalog.js';
import { buildTalksModel, talkItemCount } from './talks.js';
import { buildPrimersModel } from './primers.js';
import { buildAwesomeListsModel } from './awesome-lists.js';
import { buildGraphModel } from './graph.js';
import { CitationCacheSchema, type CitationCache } from './citations.js';
import { loadAuthorCache, uncachedDois, unnamedDois } from './authors.js';
import { buildMetricsModel } from './metrics.js';
import { buildRecentModel } from './recent.js';
import { buildTopicsModel, unresolvedTopicItems, catalogJoinKey } from './topics.js';
import { buildDatasetsModel } from './datasets-entries.js';
import { buildReportsModel } from './reports.js';
import { buildDatasetInventory } from './dataset-inventory.js';
import { loadSpeciesVocabulary } from './species.js';
import { buildOnRequestStudies, onRequestDrift, readOnRequestRows } from './datasets-on-request.js';
import { readPagesOnRequest } from '../db/extract.js';
import { REPO_ROOT } from '../db/lib.js';
import { runsAsMain } from '../db/main-guard.js';
import { PUBLIC_DIR, writeLlmsFull } from './llms-full.js';
import { stampLlmsTxt, writeStampedLlmsTxt } from './llms-corpus-date.js';
import { readStampedSchemaVersion } from './schema-stamp.js';
import { buildAgentApi, writeAgentApi, publishSkillDoc, readCorpusDate } from './agent-api.js';
import { describeFrozenApi, verifyFrozenApi, type FrozenApiResult } from './frozen-api.js';
import { ID_MAP_PATH, readIdMap } from '../db/id-map.js';
import {
  PapersDataSchema,
  CountsSchema,
  CatalogSchema,
  TalksSchema,
  PrimersSchema,
  AwesomeListsSchema,
  GraphSchema,
  MetricsSchema,
  RecentSchema,
  TaxonomyDataSchema,
  CorrectionFormSchema,
  TopicsDataSchema,
  DatasetsDataSchema,
  ReportsDataSchema,
  type Counts,
} from './types.js';

// ---------------------------------------------------------------------------
// Default output directory
// ---------------------------------------------------------------------------

/**
 * Absolute path to site/src/content/data/, resolved from this module's
 * location. The two `..` ascend parser/ → scripts/ → site/, then descend
 * into src/content/data/.
 */
export const DEFAULT_OUT_DIR: string = fileURLToPath(
  new URL('../../src/content/data/', import.meta.url),
);

/**
 * Where the agent-facing static API is emitted. Under `public/`, so Astro copies it
 * verbatim into the deploy and every endpoint is live at the same moment the site is.
 *
 * Generated, but COMMITTED, unlike graph.json: every file parse writes under
 * `site/public/api/` is tracked, and none is gitignored. So a corpus change has to be parsed
 * and the result committed with it. `lint-papers.yml`'s "Agent API ↔ corpus sync guard"
 * re-runs `parse` and fails on any diff, which is what keeps the committed endpoints and
 * their committed `openapi.json` schema describing the same thing.
 *
 * The one directory under it that parse does not write is `v1/`, the frozen copy of the
 * previous API version, which parse checks against its manifest and never touches
 * (frozen-api.ts).
 */
export const DEFAULT_API_DIR: string = fileURLToPath(
  new URL('../../public/api/', import.meta.url),
);

/**
 * The INSTALL skill, republished at `public/setup.md` so the install prompt has a short
 * site URL. Single source of truth: the copy in `public/` is generated.
 *
 * Deliberately the installer and not the `caail` query skill, which is what this pointed
 * at until the two were told apart. They have opposite lifecycles: the installer is
 * fetched once by an agent that does not have CAAIL yet and is then thrown away, while
 * the query skill is loaded into context on every session forever. Publishing the wrong
 * one meant the short URL named in the hero could not be the URL the hero used, so the
 * hero fetched a raw GitHub path instead and `setup.md` was generated, CI-guarded, and
 * referenced by nothing.
 *
 * The query skill needs no copy here: Claude Code installs it from the plugin, and other
 * clients are handed its raw GitHub URL by the installer.
 */
export const SKILL_DOC_PATH: string = fileURLToPath(
  new URL('../../../skills/caail-install/SKILL.md', import.meta.url),
);

/**
 * Absolute path to the committed OpenAlex citation cache (parser input, not a
 * generated artifact). Refreshed by hand via `pnpm fetch:citations`.
 */
export const CITATION_CACHE_PATH: string = fileURLToPath(
  new URL('./citation-cache.json', import.meta.url),
);

/**
 * Read + validate the citation cache if it exists, else return null so the
 * graph is built with no citation edges. Keeps the parse step network-free.
 */
export function loadCitationCache(
  path: string = CITATION_CACHE_PATH,
): CitationCache | null {
  if (!existsSync(path)) return null;
  return CitationCacheSchema.parse(JSON.parse(readFileSync(path, 'utf-8')));
}

// ---------------------------------------------------------------------------
// Testable core
// ---------------------------------------------------------------------------

/**
 * Generate papers.json and counts.json in `outDir`.
 *
 * - Calls buildPapersModel() and computeCounts() (each validates internally).
 * - Re-validates with PapersDataSchema and CountsSchema before writing
 *   (belt-and-suspenders: the schemas are cheap and catch any drift).
 * - Creates outDir if it doesn't exist.
 * - Writes pretty-printed (2-space) JSON for both artifacts.
 * - Returns { counts, papersRefs } — does NOT write to the canonical
 *   src/content/data/ unless outDir defaults to DEFAULT_OUT_DIR.
 * - Throws on any error (schema violation, FS error); never calls process.exit.
 *
 * @param corpusDate  The date stamped onto the agent API. Required, so every caller names it:
 *   the CLI reads it once and hands the same value to llms-full.txt and llms.txt, so one parse
 *   cannot write two dates, and no caller falls through to a second read in `buildAgentApi`.
 * @param outDir  Directory to write into. Defaults to DEFAULT_OUT_DIR.
 * @param schemaVersion  The agent API's schema version (tucca-cellag/caail-planning#153). The CLI
 *   reads it before writing anything, so a stale schema stamp refuses the parse before any output
 *   changes; left out, `buildAgentApi` reads it, after the site data is written.
 * @param idMapPath  The id map served as the agent API's id-map.json. Defaults to this checkout's
 *   `site/db/id-map.json`. The served file carries `corpusDate`, and the corpus stamp behind that
 *   date hashes this checkout's map, so a caller passing another map must pass a date stamped over
 *   it, and only tests do.
 */
export function generateData(
  corpusDate: string,
  outDir: string = DEFAULT_OUT_DIR,
  apiDir: string = DEFAULT_API_DIR,
  schemaVersion?: number,
  idMapPath: string = ID_MAP_PATH,
): {
  counts: Counts;
  papersRefs: number;
  catalogEntries: number;
  talks: number;
  primers: number;
  graphNodes: number;
  graphEdges: number;
  /** DOIs of papers that have a DOI but no author record, whose shared-author joins use names only. */
  papersWithoutAuthorRecord: string[];
  /** DOIs whose record names no one (no registry holds it, or only organizations are listed). */
  papersWithoutNamedAuthors: string[];
  recentEntries: number;
  taxonomyDefs: number;
  correctionReasons: number;
  awesomeLists: number;
  apiFiles: number;
  contributeTemplates: number;
  contributeParams: number;
  /** The frozen copy of the v1 API under `apiDir/v1/`: absent, or checked against its manifest. */
  frozenApi: FrozenApiResult;
} {
  // Before any write, so a stale schema stamp refuses with every output untouched, whoever calls
  // this (tucca-cellag/caail-planning#153); the CLI reads it earlier still and passes it in.
  const apiSchemaVersion = schemaVersion ?? readStampedSchemaVersion();
  // The frozen copy of the v1 API, served from apiDir/v1/ beside the API this writes. Checked
  // read-only against its FROZEN.json before anything is written, so a changed, missing or
  // unlisted file fails parse naming it, with every output untouched. Absent passes silently.
  // Nothing below writes into v1/: writeAgentApi refuses any name that is not a bare file name.
  const frozenApi = verifyFrozenApi(apiDir);
  // The id map, served as id-map.json. Read before any write, like the frozen copy above: readIdMap
  // throws, naming the file and every problem, on a map it cannot use whole, so a bad map fails
  // parse with every output untouched and no part of it is published. Absent is no entries.
  const idMap = readIdMap(idMapPath);
  // Reconcile the caail-contribute skill against the issue forms it composes URLs for. Emits
  // nothing: the skill ships as Markdown and the templates ship as YAML, so there is no artifact
  // to write, only an agreement to enforce. Checked at build time rather than only in the test
  // suite because the failure is invisible at runtime (GitHub ignores a query parameter that
  // matches no field) and lands on a contributor's screen, not ours.
  //
  // FIRST, before anything is written. It depends on no generated output, so running it last
  // meant a drift failure aborted `pnpm parse` only after src/content/data and the TRACKED
  // site/public/api had already been rewritten, leaving a dirty tree behind a non-zero exit.
  const contributeClaims = verifyContributeForms();

  // Build and validate the papers model.
  const model = buildPapersModel();

  // Compute and validate the aggregate counts.
  const counts = computeCounts(model);

  // Build and validate the catalog (Software + Databases) and talks models.
  const catalog = buildCatalogModel();
  const talks = buildTalksModel();
  const primers = buildPrimersModel();

  // Build the Awesome Lists model (AwesomeLists.md + the committed GitHub-metrics
  // cache, folded in offline; absent cache ⇒ no metrics).
  const awesome = buildAwesomeListsModel();

  // Build and validate the paper network (shared-author + citation edges). The
  // citation cache is an optional committed input; absent ⇒ no citation edges. The
  // author cache splits a shared-author key between different people; a paper with a DOI
  // but no record joins by name only, so those papers are reported, not fatal.
  const authorCache = loadAuthorCache();
  const graph = buildGraphModel(model, loadCitationCache(), authorCache);
  const papersWithoutAuthorRecord = uncachedDois(authorCache, model.references);
  const papersWithoutNamedAuthors = unnamedDois(authorCache, model.references);

  // Home page "Recently added" list, derived from git history. Empty (not an
  // error) when history is unavailable — see buildRecentModel.
  const recent = buildRecentModel();

  // Taxonomy.md row/column definitions for the explorer's hover/click popups.
  const taxonomy = buildTaxonomyModel();

  // The agent API's taxonomy: the definitions plus the curated search vocabulary
  // (taxonomy.json → searchTerms). Throws when the vocabulary's keys and the live axes
  // above differ in either direction, so a renamed row cannot strand its terms under a key
  // nothing reads.
  const apiTaxonomy = buildApiTaxonomy(taxonomy);

  // The correction issue form's reason vocabulary, for the /report/ composer. Throws when
  // the template's options and the composer's follow-up declarations stop being in
  // bijection, or when a prefilled field id has been renamed away.
  const correctionForm = buildCorrectionForm();

  // Topic tree (theme→tag) folded from the committed topic NDJSON — drives the hub,
  // card chips, and filters. (Catalog/paper entries already carry their topic refs.)
  const topics = buildTopicsModel();

  // Curated dataset entries (featured atlases / GEMs / reference entries) folded from
  // the committed dataset_entries NDJSON — drives the dataset cards + chips and their
  // appearance as linkable items in the /topics/ hub.
  const datasets = buildDatasetsModel();

  // Field-report records (GFI State of the Industry, the RP landscape report) folded from
  // the committed reports NDJSON, with series/recency already derived in reports.ts
  // (current / supersededBy / seriesEditions). Re-exported to the agent API as reports.json
  // by buildAgentApi below.
  const reports = buildReportsModel();

  // The `## Complete data inventory` rows — the per-study deposits. Built for the agent
  // API only, NOT folded into `datasets` above: three Preact islands import the site's
  // datasets.json, so these would be shipped to the browser for nothing.
  const inventory = buildDatasetInventory();

  // Studies whose data are shared only on request (tucca-cellag/caail-planning#750), read from
  // the DB NDJSON for the API. Not datasets: kept out of `datasets`, the inventory and every
  // count above, and checked against the rows the pages' `## Data on request` tables hold.
  const onRequestRows = readOnRequestRows();
  const onRequest = buildOnRequestStudies(onRequestRows);
  const onRequestWritten = readPagesOnRequest(REPO_ROOT);
  const onRequestDrifted = onRequestDrift(onRequestRows, onRequestWritten);
  if (onRequestDrifted) throw new Error(`Data on request: the DB and the pages disagree: ${onRequestDrifted}`);

  // Metrics runs LAST of the model builders: its topic / license / citation panels are
  // rolled up from the catalog, topic and dataset-entry models above, so that a
  // dashboard figure and the hub it links to are literally the same object.
  const speciesVocabulary = loadSpeciesVocabulary();
  const metrics = buildMetricsModel({ papers: model, catalog, topics, datasets, inventory, species: speciesVocabulary });

  // Belt-and-suspenders: re-validate all before writing.
  PapersDataSchema.parse(model);
  CountsSchema.parse(counts);
  CatalogSchema.parse(catalog);
  TalksSchema.parse(talks);
  PrimersSchema.parse(primers);
  AwesomeListsSchema.parse(awesome);
  GraphSchema.parse(graph);
  MetricsSchema.parse(metrics);
  RecentSchema.parse(recent);
  TaxonomyDataSchema.parse(taxonomy);
  CorrectionFormSchema.parse(correctionForm);
  TopicsDataSchema.parse(topics);
  DatasetsDataSchema.parse(datasets);
  ReportsDataSchema.parse(reports);

  // No-drift guard: the homepage counts and the catalog/talks/graph/metrics
  // artifacts derive from the same canonical files, so their tallies must agree
  // exactly. A mismatch means a parser bug — fail the build loudly rather than
  // ship a stat that disagrees with the page it links to.
  assertCountsMatch('software', catalog.software.length, counts.software);
  assertCountsMatch('databases', catalog.databases.length, counts.databases);
  assertCountsMatch('talks', talkItemCount(talks), counts.talks);
  assertCountsMatch('graph nodes', graph.nodes.length, counts.papers);
  assertCountsMatch('metrics.library.papers', metrics.library.papers, counts.papers);
  assertCountsMatch('metrics.library.datasets', metrics.library.datasets, counts.datasets);
  assertCountsMatch('metrics.datasets.total', metrics.datasets.total, counts.datasets);
  assertCountsMatch(
    'datasets breakdown sum',
    metrics.datasets.speciesRows +
      metrics.datasets.curatedEntries +
      metrics.datasets.referenceEntries +
      metrics.datasets.benchmarkEntries,
    metrics.datasets.total,
  );
  // The library total and what the agent API serves must now be the SAME population, so
  // the manifest no longer has to warn a consumer that adding its two numbers yields a
  // figure about nothing (#156). Curated entries + inventory rows == the headline count.
  assertCountsMatch(
    'datasets served == datasets counted',
    datasets.entries.length + inventory.inventory.length,
    counts.datasets,
  );
  // The inventory rows the API serves are read from the DB NDJSON; `speciesRows` counts
  // the same rows straight out of the Markdown tables. They must agree exactly — a
  // mismatch means the DB and the canonical pages diverged, and shipping the endpoint
  // anyway would repeat #151 in the other direction (an agent under-reading the corpus).
  assertCountsMatch(
    'dataset inventory rows',
    inventory.inventory.length,
    metrics.datasets.speciesRows,
  );

  // The three cross-cutting axes must agree with the hubs they summarize. Each is
  // checked WITHIN its own universe — licenses cover catalog + dataset entries, and
  // paperAccess the papers; citations include papers; and counts.datasets (inventory rows
  // included) is NOT datasets.entries.length (curated entries only). Cross-asserting
  // any of those would be wrong, not stricter.
  assertCountsMatch('metrics.topics.themes', metrics.topics.themes, topics.themes.length);
  assertCountsMatch('metrics.topics.tags', metrics.topics.tags, topics.tags.length);
  assertCountsMatch(
    'metrics.topics.perTheme',
    metrics.topics.perTheme.length,
    topics.themes.length,
  );
  assertCountsMatch(
    'metrics.licenses.total',
    metrics.licenses.total,
    catalog.software.length + catalog.databases.length + datasets.entries.length,
  );
  assertCountsMatch(
    'license tier sum',
    metrics.licenses.tiers.reduce((n, t) => n + t.count, 0),
    metrics.licenses.total,
  );
  assertCountsMatch('metrics.paperAccess.total', metrics.paperAccess.total, metrics.library.papers);
  assertCountsMatch(
    'paper access sum',
    metrics.paperAccess.groups.reduce((n, g) => n + g.count, 0),
    metrics.paperAccess.total,
  );
  assertCountsMatch(
    'citation band sum',
    metrics.citations.bands.reduce((n, b) => n + b.count, 0),
    metrics.citations.withCount,
  );
  assertCountsMatch(
    'citation withCount split',
    metrics.citations.papersWithCount + metrics.citations.catalogWithCount,
    metrics.citations.withCount,
  );

  // Coverage guard: every matrix row (method) and column (area) must resolve to
  // a non-empty Taxonomy.md definition *under its own axis*. A miss means a
  // row/column label drifted from its `### Heading` — fail the build rather
  // than ship an empty definition.
  //
  // Checking the axis, not just non-emptiness, is the point. Taxonomy.md's
  // three H2 groups are separate vocabularies that may share a label, so
  // "this label has some definition somewhere in the file" was satisfiable by
  // a subject theme standing in for a matrix column — which is exactly how the
  // Bioprocess & Scale-Up column lost its in-scope/out-of-scope criteria while
  // every check stayed green.
  const missingDefs: Array<[label: string, axis: 'area' | 'method']> = [
    ...model.methods.map((label) => [label, 'method' as const] as [string, 'method']),
    ...model.areas.map((a) => [a.label, 'area' as const] as [string, 'area']),
  ].filter(([label, axis]) => !taxonomy.axes[axis][label]?.trim());
  if (missingDefs.length > 0) {
    throw new Error(
      `generate-data: ${missingDefs.length} matrix label(s) have no Taxonomy.md ` +
        `definition under their own axis: ` +
        `${missingDefs.map(([l, a]) => `"${l}" (${a})`).join(', ')}. Add a ` +
        `"### <label>" heading under "## Research areas (columns)" for a column, ` +
        `or "## Methods (rows)" for a row; the heading text must match the ` +
        `matrix label exactly. A heading with the same text under a different H2 ` +
        `does not satisfy this — it belongs to a different vocabulary.`,
    );
  }

  // Topic-join guard: every catalog/paper/dataset-entry/field-report item tagged in
  // item_topics must resolve to a parsed site entry (dataset INVENTORY rows exempt — no
  // site JSON), and a tag on an id of no known content type fails too. Catalog
  // resolution uses the FULL join key (type, url, normalized-name) — the same key
  // catalogTopicLookup uses — so a name that diverges between the parser and the NDJSON
  // fails the build here instead of silently losing that entry's topics.
  const paperIds = new Set(model.references.map((r) => `paper:${r.id}`));
  const catalogKeyList = [
    ...catalog.software.map((e) => catalogJoinKey('software', e.url, e.name)),
    ...catalog.databases.map((e) => catalogJoinKey('database', e.url, e.name)),
  ];
  const catalogKeys = new Set(catalogKeyList);
  // The topic join is by (type, url, normalized-name); if two entries collapse to the same
  // key (e.g. names differing only in a leading block-marker the name-normalizer strips),
  // one would silently steal the other's topics. Fail loud on any collision.
  if (catalogKeys.size !== catalogKeyList.length) {
    throw new Error(
      `generate-data: ${catalogKeyList.length - catalogKeys.size} catalog entr(ies) share a ` +
        `(type, url, name) topic-join key — two entries normalize identically. Disambiguate their names.`,
    );
  }
  // Frozen-id guard, the forward direction of the join above: every parsed catalog entry
  // must resolve to an `sw:`/`db:` id. Software.md and Databases.md are GENERATED from the
  // catalog NDJSON, so an entry without a row means the two have drifted. Reader corrections
  // travel by that id, and an entry missing one silently loses its report link rather than
  // rendering visibly wrong, so this has to fail the build rather than degrade.
  const idless = [...catalog.software, ...catalog.databases].filter((e) => !e.itemId);
  if (idless.length > 0) {
    throw new Error(
      `generate-data: ${idless.length} catalog entr(ies) resolve to no frozen item id: ` +
        `${idless.slice(0, 8).map((e) => `"${e.name}"`).join(', ')}. The parsed entry's ` +
        `(type, url, name) is absent from site/db/ndjson/catalog.ndjson — re-run ` +
        `\`pnpm db:emit\` so the Markdown matches the DB, or fix the diverging name/url.`,
    );
  }

  const datasetEntryIds = new Set(datasets.entries.map((e) => e.id));
  const reportIds = new Set(reports.reports.map((r) => r.id));
  const orphanTopics = unresolvedTopicItems({ paperIds, catalogKeys, datasetEntryIds, reportIds });
  if (orphanTopics.length > 0) {
    throw new Error(
      `generate-data: ${orphanTopics.length} topic tag(s) point at items absent from the site ` +
        `JSON: ${orphanTopics.slice(0, 8).join(', ')}. Re-run \`pnpm db:bootstrap\` or fix the tag.`,
    );
  }

  // Ensure the output directory exists.
  mkdirSync(outDir, { recursive: true });

  // Write papers.json.
  writeFileSync(
    join(outDir, 'papers.json'),
    JSON.stringify(model, null, 2) + '\n',
    'utf-8',
  );

  // Write counts.json.
  writeFileSync(
    join(outDir, 'counts.json'),
    JSON.stringify(counts, null, 2) + '\n',
    'utf-8',
  );

  // Write catalog.json.
  writeFileSync(
    join(outDir, 'catalog.json'),
    JSON.stringify(catalog, null, 2) + '\n',
    'utf-8',
  );

  // Write talks.json.
  writeFileSync(
    join(outDir, 'talks.json'),
    JSON.stringify(talks, null, 2) + '\n',
    'utf-8',
  );

  // Write primers.json.
  writeFileSync(
    join(outDir, 'primers.json'),
    JSON.stringify(primers, null, 2) + '\n',
    'utf-8',
  );

  // Write awesome-lists.json.
  writeFileSync(
    join(outDir, 'awesome-lists.json'),
    JSON.stringify(awesome, null, 2) + '\n',
    'utf-8',
  );

  // Write graph.json.
  writeFileSync(
    join(outDir, 'graph.json'),
    JSON.stringify(graph, null, 2) + '\n',
    'utf-8',
  );

  // Write metrics.json.
  writeFileSync(
    join(outDir, 'metrics.json'),
    JSON.stringify(metrics, null, 2) + '\n',
    'utf-8',
  );

  // Write recent.json.
  writeFileSync(
    join(outDir, 'recent.json'),
    JSON.stringify(recent, null, 2) + '\n',
    'utf-8',
  );

  // Write taxonomy.json — the site copy carries `definitions` ONLY.
  //
  // PapersExplorer imports this file and mounts client:load, so every byte here
  // ships in the explorer's JS bundle. It reads `taxonomy.definitions` and
  // nothing else, and `definitions` is by construction `axes.area ∪ axes.method`
  // — so emitting `axes` too would ship a verbatim second copy of every area and
  // method definition plus the theme blurbs the component never reads, roughly doubling
  // the file. The axis split is for consumers that must disambiguate an axis;
  // the only one that does is the agent API, which gets the full model below.
  writeFileSync(
    join(outDir, 'taxonomy.json'),
    JSON.stringify({ definitions: taxonomy.definitions }, null, 2) + '\n',
    'utf-8',
  );

  // Write topics.json (theme→tag tree + counts).
  writeFileSync(
    join(outDir, 'topics.json'),
    JSON.stringify(topics, null, 2) + '\n',
    'utf-8',
  );

  // Write datasets.json (curated dataset entries + topic refs).
  writeFileSync(
    join(outDir, 'datasets.json'),
    JSON.stringify(datasets, null, 2) + '\n',
    'utf-8',
  );

  // Write reports.json (field-report records + topic refs) — tucca-cellag/caail-planning#331.
  writeFileSync(
    join(outDir, 'reports.json'),
    JSON.stringify(reports, null, 2) + '\n',
    'utf-8',
  );

  // Write correction-form.json — the /report/ composer's reason vocabulary, read from the
  // GitHub issue template it prefills. Emitted rather than imported directly by the
  // component so it goes through the same validate-then-write path as every other model,
  // and so a drift between the template and the composer is a BUILD failure.
  writeFileSync(
    join(outDir, 'correction-form.json'),
    JSON.stringify(correctionForm, null, 2) + '\n',
    'utf-8',
  );

  // Emit the agent-facing static API under public/, from the same validated models the
  // site renders, so the two can't disagree about the corpus.
  const apiFiles = buildAgentApi({
    // The object written as graph.json above, so network.json serves the page's own edges.
    graph,
    papers: model,
    catalog,
    datasets,
    inventory,
    onRequest,
    species: speciesVocabulary,
    topics,
    taxonomy: apiTaxonomy,
    reports,
    idMap,
    corpusDate,
    schemaVersion: apiSchemaVersion,
  });
  writeAgentApi(apiFiles, apiDir);
  publishSkillDoc(SKILL_DOC_PATH, join(apiDir, '..'));

  return {
    counts,
    papersRefs: model.references.length,
    catalogEntries: catalog.software.length + catalog.databases.length,
    talks: talkItemCount(talks),
    primers: primers.primers.length,
    graphNodes: graph.nodes.length,
    graphEdges: graph.edges.length,
    papersWithoutAuthorRecord,
    papersWithoutNamedAuthors,
    recentEntries: recent.length,
    apiFiles: apiFiles.length,
    contributeTemplates: contributeClaims.length,
    contributeParams: contributeClaims.reduce((n, c) => n + c.prefill.length, 0),
    frozenApi,
    // Count across all three axes, so this equals the number of `###` headings
    // in Taxonomy.md and can be checked against the file by eye. Counting
    // `definitions` instead would silently omit the themes.
    taxonomyDefs:
      Object.keys(taxonomy.axes.area).length +
      Object.keys(taxonomy.axes.method).length +
      Object.keys(taxonomy.axes.theme).length,
    awesomeLists: awesome.groups.reduce((n, g) => n + g.items.length, 0),
    correctionReasons: correctionForm.reasons.length,
  };
}

/** Where `writeParseOutputs` writes. The CLI passes the real directories; a test passes temp ones. */
export interface ParseOutputDirs {
  /** The site data dir (`DEFAULT_OUT_DIR`). */
  outDir: string;
  /** The agent API dir (`DEFAULT_API_DIR`); `setup.md` goes to its parent. */
  apiDir: string;
  /** Where `llms.txt` and `llms-full.txt` are served from (`PUBLIC_DIR`). */
  publicDir: string;
}

/**
 * Everything `pnpm parse` writes, dated `corpusDate`: the site data, the agent API and
 * `setup.md` (`generateData`), `llms-full.txt`, and the committed `llms.txt`'s corpus-date line
 * (tucca-cellag/caail-planning#289), which `lint-papers.yml`'s sync guard diffs.
 *
 * `llms.txt` is stamped in memory first. A file with no corpus-date line, or two, throws there,
 * before anything is written, rather than after every other output has been regenerated around
 * it. The stamped text is written last.
 */
export function writeParseOutputs(corpusDate: string, dirs: ParseOutputDirs, schemaVersion?: number) {
  const llmsTxt = stampLlmsTxt(dirs.publicDir, corpusDate);
  const data = generateData(corpusDate, dirs.outDir, dirs.apiDir, schemaVersion);
  // Full-text agent index, generated alongside the JSON but written to public/ rather than the
  // data dir, so it is written here rather than in generateData().
  const llmsBytes = writeLlmsFull(corpusDate, dirs.publicDir);
  if (llmsBytes <= 0) throw new Error('parse: llms-full.txt is empty');
  const llmsTxtRewritten = writeStampedLlmsTxt(llmsTxt);
  return { ...data, llmsBytes, llmsTxtRewritten };
}

/** Throw a descriptive error when a catalog/talks tally disagrees with counts.json. */
function assertCountsMatch(label: string, derived: number, expected: number): void {
  if (derived !== expected) {
    throw new Error(
      `generate-data: ${label} count drift — catalog/talks parser found ${derived} ` +
        `but counts.json reports ${expected}. These must agree (same source files).`,
    );
  }
}

// ---------------------------------------------------------------------------
// CLI entrypoint — guarded so tests never trigger side effects
// ---------------------------------------------------------------------------

const isMain = runsAsMain(import.meta.url);

if (isMain) {
  try {
    // Read once and passed to every file that carries it, so the agent API, llms-full.txt and
    // llms.txt cannot disagree within one parse (a re-stamp landing mid-parse would otherwise give
    // them different dates).
    const corpusDate = readCorpusDate(REPO_ROOT);
    // Read before any write, so a stale schema stamp refuses the parse with every output
    // untouched rather than after the site data has been rewritten (tucca-cellag/caail-planning#153).
    const schemaVersion = readStampedSchemaVersion();
    const {
      counts,
      papersRefs,
      catalogEntries,
      talks,
      primers,
      graphNodes,
      graphEdges,
      papersWithoutAuthorRecord,
      papersWithoutNamedAuthors,
      recentEntries,
      taxonomyDefs,
      awesomeLists,
      correctionReasons,
      contributeTemplates,
      contributeParams,
      llmsBytes,
      llmsTxtRewritten,
      frozenApi,
    } = writeParseOutputs(corpusDate, {
      outDir: DEFAULT_OUT_DIR,
      apiDir: DEFAULT_API_DIR,
      publicDir: PUBLIC_DIR,
    }, schemaVersion);
    // eslint-disable-next-line no-console
    console.log(
      `parse: wrote papers.json (${papersRefs} references), counts.json, ` +
        `catalog.json (${catalogEntries} entries), talks.json (${talks} talks), ` +
        `primers.json (${primers} primers), ` +
        `awesome-lists.json (${awesomeLists} lists), ` +
        `graph.json (${graphNodes} nodes / ${graphEdges} edges), metrics.json, ` +
        `recent.json (${recentEntries} entries), ` +
        `taxonomy.json (${taxonomyDefs} definitions across 3 axes), ` +
        `correction-form.json (${correctionReasons} reasons), ` +
        `llms-full.txt (${llmsBytes} bytes), and llms.txt (corpus date ${corpusDate}, ` +
        `${llmsTxtRewritten ? 'rewritten' : 'unchanged'}); verified caail-contribute prefills ` +
        `${contributeParams} parameters across ${contributeTemplates} issue templates`,
    );
    // eslint-disable-next-line no-console
    console.log('counts:', counts);
    // Silent when there is no frozen v1 copy, which is every parse until v2 launches.
    const frozenNote = describeFrozenApi(frozenApi);
    // eslint-disable-next-line no-console
    if (frozenNote) console.log(frozenNote);
    if (papersWithoutAuthorRecord.length) {
      // eslint-disable-next-line no-console
      console.log(
        `parse: ${papersWithoutAuthorRecord.length} paper(s) with a DOI have no record in author-cache.json, so ` +
          'their shared-author joins use names only. Run `pnpm --dir site fetch:authors` to add them: ' +
          papersWithoutAuthorRecord.join(' '),
      );
    }
    if (papersWithoutNamedAuthors.length) {
      // eslint-disable-next-line no-console
      console.log(
        `parse: ${papersWithoutNamedAuthors.length} paper(s) have an author record that names no one (no registry ` +
          'holds the DOI, or it lists only organizations), so their joins use names only. Check each DOI: ' +
          papersWithoutNamedAuthors.join(' '),
      );
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(
      'parse: FAILED —',
      err instanceof Error ? err.message : String(err),
    );
    process.exitCode = 1;
  }
}
