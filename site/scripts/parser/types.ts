/**
 * types.ts — single source of truth for the parser's output shape.
 *
 * Exports Zod schemas and their inferred TypeScript types for the two
 * build-time JSON artifacts: papers.json and counts.json.
 *
 * This is a pure schema/types module — no file I/O, no parsing logic.
 */

import { z } from 'zod';

import { CORPUS_DATE_FORMAT } from './corpus-date-format.js';
import { DOI_SHAPE } from './doi-shape.js';
import { MOVED_KINDS, ONE_LINE } from '../db/id-map-kinds.js';
import { SUCCESSOR_PREFIXES, V1_ID } from '../db/item-ids.js';
import {
  TOPIC_CONTENT_TYPES,
  TOPIC_TYPE_KEYS,
  type TopicIndexKey,
  type TopicType,
} from '../../src/lib/topic-types.ts';

/**
 * The `Papers.md` section whose entries are primary research and participate in the matrix.
 *
 * DEFINED HERE, IN A ZOD-ONLY LEAF, so every consumer can reach it without a cycle. It was
 * briefly exported from `agent-api.ts` with a docstring saying that re-typing the literal
 * "would make a rename silently count zero" — while five places went on re-typing it, four of
 * them production: the matrix-reachability lint, `isPrimary` in the papers parser, the DB
 * integrity check, and the homepage's primary-paper count. Rename the section with those
 * hardcoded and the lint stops finding unreachable refs, every paper classifies as
 * non-primary, and the homepage count silently drops to zero, all without a failure that
 * names the cause. The rationale was sound and was applied to the one consumer where it
 * mattered least.
 */
export const MATRIX_SECTION = 'References';

// ---------------------------------------------------------------------------
// Sub-schemas (exported for reuse in downstream parser modules)
// ---------------------------------------------------------------------------

export const AreaSchema = z.object({
  /** Short machine-readable key, e.g. "media" */
  key: z.string(),
  /** Human-readable column label, e.g. "Media Optimization" */
  label: z.string(),
});

export const CellSchema = z.object({
  /** Method-row label, e.g. "Bayesian Optimization" */
  method: z.string(),
  /** Area key (not label), e.g. "media" */
  area: z.string(),
  /** Reference IDs cited in this cell */
  refIds: z.array(z.number().int().positive()),
  /** Human link labels, e.g. ["Cosenza et al. 2022"] */
  labels: z.array(z.string()),
});

/** A topic tag attached to an item: the fine tag (or theme) + its parent theme slug. */
export const TopicRefSchema = z.object({
  slug: z.string(),
  label: z.string(),
  theme: z.string(), // parent theme slug (a theme-level tag points at itself)
});
export type TopicRef = z.infer<typeof TopicRefSchema>;

/** Coarse license/access tier — the unified 4-tier axis (see src/lib/licenses.ts). */
export const LicenseTierSchema = z.enum(['permissive', 'copyleft', 'restricted', 'unknown']);

/** Whether a DOI names the item itself (`own`) or a paper or other document about it (`publication`). */
export const DoiRelationSchema = z.enum(['own', 'publication']);
export type DoiRelation = z.infer<typeof DoiRelationSchema>;
/** The license fields folded onto every card: raw token, provenance, derived tier. */
export const LicenseFieldsSchema = z.object({
  /** SPDX-ish token or manual string; null = unknown/not detected */
  license: z.string().nullable().default(null),
  /** provenance: 'auto' = GitHub SPDX, 'manual' = hand-verified; null = none */
  licenseSource: z.enum(['auto', 'manual']).nullable().default(null),
  /** coarse tier derived from `license` via licenseTier() */
  tier: LicenseTierSchema.default('unknown'),
});
export type LicenseTier = z.infer<typeof LicenseTierSchema>;

/**
 * The post-publication notices that leave a paper standing, served in a reference's
 * `notices` (tucca-cellag/caail-planning#656). Each is the publisher's own word, which is
 * the claim the label makes (`CLAUDE.md`, the `Papers.md` schema). A retraction is not one
 * of these: whether a retracted paper keeps its cells is a curator decision, so a
 * `Retraction` label fails the parse like any other unknown label. Defined here, not in
 * `papers.ts`, so the schema below and the published OpenAPI contract type a notice's label
 * by the same closed list the parser enforces.
 */
export const NOTICE_LABELS = [
  'Correction', 'Erratum', 'Expression of concern', 'Corrigendum',
  'Author Correction', 'Publisher Correction', 'Addendum',
] as const;
export type NoticeLabel = (typeof NOTICE_LABELS)[number];

export const ReferenceSchema = z.object({
  /** Stable numeric ID — never renumbered after assignment */
  id: z.number().int().positive(),
  /** The `##` heading the anchor lives under, e.g. "References", "Reviews & Perspectives" */
  section: z.string(),
  /** Full citation paragraph text (always preserved) */
  raw: z.string(),
  /** Parsed author list; null if APA parse failed */
  authors: z.array(z.string()).nullable(),
  /**
   * Count of unpairable author-run tokens dropped from `authors` (an
   * internal-comma org suffix, a mononym, or a malformed personal author).
   * 0 when clean; > 0 flags silent information loss even when `authors` is
   * non-null. Surfaced by the lint's unparsed-fields warning.
   */
  authorsDropped: z.number().int().nonnegative(),
  /** Raw author run text — ALWAYS present (never null) */
  authorsText: z.string(),
  /** Publication year; null if not parsed */
  year: z.number().int().nullable(),
  /** Paper title; null if not parsed */
  title: z.string().nullable(),
  /** Journal / venue name; null if not parsed */
  journal: z.string().nullable(),
  /** Bare DOI, e.g. "10.1234/abc" (not the https://doi.org/... URL); null if absent */
  doi: z.string().nullable(),
  /** URL from `> **Code**:` blockquote; null if absent */
  codeUrl: z.string().url().nullable(),
  /** URL from `> **Data**:` blockquote; null if absent */
  dataUrl: z.string().url().nullable(),
  /** URLs from a `> **Models**:` blockquote (model weights), in order; [] if absent */
  modelUrls: z.array(z.string().url()).default([]),
  /**
   * Post-publication notices that leave the paper standing (a correction, an erratum, an
   * expression of concern…), each its canonical label from `NOTICE_LABELS` (the publisher's
   * own word, whatever case the blockquote used) and its URL, in order; [] if none. A
   * retraction is never one of these.
   */
  notices: z.array(z.object({ label: z.enum(NOTICE_LABELS), url: z.string().url() })).default([]),
  /** True if section === "References" AND ≥1 matrix cell cites this ref */
  isPrimary: z.boolean(),
  /** Method labels whose cells cite this reference */
  methods: z.array(z.string()),
  /** Area keys whose cells cite this reference */
  areas: z.array(z.string()),
  /** codeUrl !== null */
  hasCode: z.boolean(),
  /** dataUrl !== null */
  hasData: z.boolean(),
  /** First-author-surname + year, with a/b disambiguation, e.g. "cosenza-2022" */
  slug: z.string(),
  /** Two-tier subject tags (#78 topic axis), folded in from the committed topic NDJSON */
  topics: z.array(TopicRefSchema).default([]),
  /** OpenAlex global cited_by_count for this DOI, folded from the citation cache; null when
   *  the DOI is absent from the cache (not yet re-fetched) or the paper has no DOI */
  citedByOpenAlex: z.number().int().nonnegative().nullable().default(null),
  /**
   * OpenAlex best-OA-location license string ("cc-by", "cc-by-nc-nd", …), folded from the
   * citation cache; null when the paper is closed, when the OA location states no license
   * (all bronze and much green), or when the DOI predates the license re-fetch. Raw here,
   * like catalog's `license` — the coarse tier is derived by src/lib/licenses.ts so there
   * is one definition of a tier across every content type.
   */
  license: z.string().nullable().default(null),
  /**
   * Provenance of `license`, mirroring catalog's `licenseSource`. Always 'auto' for papers
   * today (derived from OpenAlex); 'manual' is reserved for curator overrides.
   */
  licenseSource: z.enum(['auto', 'manual']).nullable().default(null),
  /**
   * OpenAlex `open_access.is_oa` — free to READ, folded from the citation cache. Null when
   * the DOI is absent from the cache or the paper has no DOI, which is why it is nullable
   * rather than defaulting to false: "no record" and "not open" are different facts, and
   * anything quoting a denominator over these has to tell them apart.
   *
   * NOT a redistribution grant, and not interchangeable with `license` — many works here
   * are free to read under no license at all. Anything that STORES text must filter on the
   * derived license tier, never on this field.
   */
  isOa: z.boolean().nullable().default(null),
});

export const CatalogEntrySchema = z.object({
  /** Slugified name with a/b disambiguation, e.g. "biometa", "biometa-b" */
  slug: z.string(),
  /**
   * Frozen `sw:`/`db:` id, folded in from the committed catalog NDJSON on the same
   * `(type, url, name)` triple as topics. NOT derivable from `slug` — a dual-listed
   * entry shares its URL across two namespaces. Null only if the entry has no DB row,
   * which `generate-data.ts` fails the build on.
   */
  itemId: z.string().nullable().default(null),
  /** Display name (the H3 link text), e.g. "BioMeta" */
  name: z.string(),
  /** Canonical home URL (the H3 link target) */
  url: z.string().url(),
  /** The H2 section label the entry lives under (application area / category) */
  group: z.string(),
  /** Plain-text description — the FULL entry body (every paragraph after the H3
   *  up to the next heading), flattened to text. Software.md's leading `Summary:`
   *  label is stripped. Used for the search index and the JS-disabled fallback.
   *  May be empty if no body follows the heading. */
  summary: z.string(),
  /** The same full entry body rendered to HTML, with all hyperlinks preserved
   *  and repo-relative `.md` links rewritten to site routes (via
   *  rewriteCaailLinks — `./Papers.md#N` → GitHub blob, `./Datasets/Mammals.md` →
   *  `/datasets/mammals/`). Rendered into the card so every reference in the
   *  canonical Markdown is surfaced and clickable. Empty when summary is empty. */
  summaryHtml: z.string(),
  /** Two-tier subject tags (#78 topic axis), folded in from the committed topic NDJSON */
  topics: z.array(TopicRefSchema).default([]),
  /** DB-owned license/access fields, folded in from the committed catalog NDJSON */
  license: z.string().nullable().default(null),
  licenseSource: z.enum(['auto', 'manual']).nullable().default(null),
  tier: LicenseTierSchema.default('unknown'),
  /** DB-owned DOI + provenance, folded from the catalog NDJSON: usually the associated
   *  publication's, sometimes the item's own (see `doiRelation`) */
  doi: z.string().nullable().default(null),
  doiSource: z.enum(['auto', 'manual']).nullable().default(null),
  /** `own` when `doi` is a data repository's (the item itself), `publication` when it is the
   *  describing paper's or another document about the item, null with no DOI. Derived in doi-relation.ts by registrant
   *  (tucca-cellag/caail-planning#367), and for a Zenodo DOI by its record's resource type (tucca-cellag/caail-planning#760). */
  doiRelation: DoiRelationSchema.nullable().default(null),
  /** OpenAlex cited_by_count summed over `doi` + its sibling version DOIs; null when unknown */
  citationCount: z.number().int().nonnegative().nullable().default(null),
  /** number of papers the count aggregates (1 = single paper; >1 = versioned resource, #102) */
  citationSources: z.number().int().nonnegative().default(0),
  /** the DOIs whose counts were summed — the works the badge/hub link opens (#102) */
  citationDois: z.array(z.string()).default([]),
});

/**
 * One curated dataset entry (a featured atlas / GEM / reference entry — the `### …`
 * headings on the Datasets/ pages), surfaced as a tagged, linkable item. Built from
 * the committed dataset_entries NDJSON offline (like topics), joined to its topic refs.
 */
export const DatasetEntrySchema = z.object({
  /** frozen ds: id, e.g. "ds:chickengtex-portal" */
  id: z.string(),
  /** display name — the H3 link text, or the heading text when unlinked */
  name: z.string(),
  /** external home URL (the H3 link target); null for unlinked GEM/reference headings */
  url: z.string().nullable(),
  /** dataset page basename, e.g. "Birds" — lowercased to the route slug by consumers */
  page: z.string(),
  /** enclosing H2 section label, e.g. "Featured atlases" */
  section: z.string(),
  /** soft classification driving the card badge */
  kind: z.enum(['atlas', 'gem', 'other']),
  /** in-page anchor slug for the card element id + the hub's #link (unique per page) */
  anchor: z.string(),
  /** two-tier subject tags, folded in from the committed topic NDJSON */
  topics: z.array(TopicRefSchema).default([]),
  /** DB-owned license/access fields (data-use terms), folded in from dataset_entries NDJSON */
  license: z.string().nullable().default(null),
  licenseSource: z.enum(['auto', 'manual']).nullable().default(null),
  tier: LicenseTierSchema.default('unknown'),
  /** DB-owned DOI + provenance, folded from dataset_entries NDJSON: usually the associated
   *  publication's, sometimes the item's own (see `doiRelation`) */
  doi: z.string().nullable().default(null),
  doiSource: z.enum(['auto', 'manual']).nullable().default(null),
  /** `own` when `doi` is a data repository's (the item itself), `publication` when it is the
   *  describing paper's or another document about the item, null with no DOI. Derived in doi-relation.ts by registrant
   *  (tucca-cellag/caail-planning#367), and for a Zenodo DOI by its record's resource type (tucca-cellag/caail-planning#760). */
  doiRelation: DoiRelationSchema.nullable().default(null),
  /** OpenAlex cited_by_count summed over `doi` + its sibling version DOIs; null when unknown */
  citationCount: z.number().int().nonnegative().nullable().default(null),
  /** number of papers the count aggregates (1 = single paper; >1 = versioned resource, #102) */
  citationSources: z.number().int().nonnegative().default(0),
  /** the DOIs whose counts were summed — the works the badge/hub link opens (#102) */
  citationDois: z.array(z.string()).default([]),
  /** the entry's own repository deposits as bare accessions (`PRJEB27455`, `GSE158430`), primary
   *  first; `[]` when none is recorded. Curated in `scripts/db/dataset-accessions.json`
   *  (tucca-cellag/caail-planning#752). Reused third-party data is not listed. */
  accessions: z.array(z.string()).default([]),
  /** links to the entry's own deposits that its `accessions` do not name (a Zenodo record, a code
   *  repository holding the data, an archive outside the accession families), primary first, a deposit DOI as its `https://doi.org/` link;
   *  `[]` when none is recorded. Curated in `scripts/db/dataset-data-links.json`
   *  (tucca-cellag/caail-planning#752). Never the entry's paper, never data it reuses. */
  dataLinks: z.array(z.string()).default([]),
  /** the species the entry concerns (`["fish", "atlantic salmon"]`), group first where a group is recorded, each a key of the
   *  `species` block where it has an entry, which a value may not have yet; `[]` when none is recorded (tucca-cellag/caail-planning#907) */
  species: z.array(z.string()).default([]),
});

/** Schema for datasets.json — the curated dataset entries across the Datasets/ pages. */
export const DatasetsDataSchema = z.object({
  entries: z.array(DatasetEntrySchema),
});
export type DatasetEntry = z.infer<typeof DatasetEntrySchema>;
export type DatasetsData = z.infer<typeof DatasetsDataSchema>;

/**
 * A field report — a recurring institutional state-of-field survey (GFI State of the
 * Industry, the Rethink Priorities landscape report), folded from the committed `reports`
 * NDJSON. Content + series/recency (tucca-cellag/caail-planning#331 skeleton + tucca-cellag/caail-planning#332 series model).
 *
 * `seriesSlug`/`editionLabel` are stored content; `current`/`supersededBy`/`seriesEditions`
 * are DERIVED at parse from max(edition_sort) per series, so adding next year's edition
 * self-demotes this year's with no stored-flag edit. A one-off (`seriesSlug === null`) is
 * its own latest (`current: true`, `supersededBy: null`, `seriesEditions: [self]`).
 */
export const ReportSchema = z.object({
  /** frozen report: id, e.g. "report:gfi-state-of-the-industry-cultivated-meat-2026" */
  id: z.string(),
  /** display name — the H3 link text, or the heading text when unlinked */
  title: z.string(),
  /** canonical report home (the H3 link target); null for an unlinked heading */
  url: z.string().nullable(),
  /** slug grouping the editions of one recurring line; null for a one-off */
  seriesSlug: z.string().nullable().default(null),
  /** human edition label, e.g. "2026" */
  editionLabel: z.string(),
  /** derived: this is the latest edition of its series (or a one-off, which is its own latest) */
  current: z.boolean(),
  /** derived: the id of the current edition when this one is superseded; null when current */
  supersededBy: z.string().nullable().default(null),
  /** derived: every edition id of the series, sorted oldest-to-newest (one-off = [self]) */
  seriesEditions: z.array(z.string()).default([]),
  /** two-tier subject tags, folded in from the committed topic NDJSON */
  topics: z.array(TopicRefSchema).default([]),
});

/** Schema for reports.json — the field-report records folded from the reports NDJSON. */
export const ReportsDataSchema = z.object({
  reports: z.array(ReportSchema),
});
export type Report = z.infer<typeof ReportSchema>;
export type ReportsData = z.infer<typeof ReportsDataSchema>;

/**
 * One `## Complete data inventory` row — a per-study deposit (accession, tissue, assay,
 * size), as opposed to the curated `### …` entries above.
 *
 * Kept OUT of `DatasetsDataSchema` on purpose: three Preact islands import the site's
 * datasets.json (CitationHub, LicenseHub, TopicHub), so folding 164 rows in there would
 * ship them to the browser for no gain. They belong to the agent API, which is fetched
 * deliberately and whose manifest already advertises them.
 *
 * `columns` is keyed by the page's own header labels, which `db:emit` keeps from each page's
 * Markdown (`extractInventory`). The class pages share one header today, but `db:check` holds
 * a page only to having a Species column (`checkSpeciesPlace`), so one may add a column of its
 * own. A positional array would be unreadable without fetching the Markdown, which is the cost
 * this removes.
 * Values are the markdown cell, so nothing is lost; `links` is the convenience
 * extraction of the URLs inside them. The agent API makes each cell's link targets
 * absolute before serving it (`absolutizeCellLinks` in agent-api.ts), since a
 * page-relative `../Papers.md` resolves nowhere off-site.
 */
export const DatasetInventoryRowSchema = z.object({
  /** frozen ds: id, shared with the curated entries' namespace */
  id: z.string(),
  /** discriminator against DatasetEntrySchema's atlas/gem/other */
  kind: z.literal('inventory'),
  /** dataset page basename, e.g. "Mammals" */
  page: z.string(),
  /** plain text of the first column — the study/resource name */
  name: z.string(),
  /** the page's header labels → that row's markdown cell, in table order (the agent API serves its relative links made absolute) */
  columns: z.record(z.string(), z.string()),
  /**
   * the http(s) URLs the row writes out in full, in document order, deduped. Its relative
   * links to CAAIL's own pages (`../Papers.md#193`), which `columns` serves made absolute,
   * are not deposits and are not listed.
   */
  links: z.array(z.string()),
  /** bare lowercase DOI of the row's paper or preprint, from its Paper cell; null when none is named */
  paperDoi: z.string().nullable().default(null),
  /** what the row's Data cell says about its data; null when it states none
   *  (tucca-cellag/caail-planning#367) */
  dataStatus: z.enum(['deposit', 'supplementary', 'unavailable']).nullable().default(null),
  /** the identifier the Data cell's badge names, served as written and never read from the id:
   *  usually an archive accession (GSE…, PRJNA…, SRA…, versioned where the badge is), sometimes
   *  a repository's own id (OpenML-505) or name; null with no badge */
  accession: z.string().nullable().default(null),
  /** the deposit's link; null when there is no deposit */
  dataUrl: z.string().nullable().default(null),
  /** the deposit's DOI where its link states one (a doi.org link or `doi:` parameter); null otherwise */
  dataDoi: z.string().nullable().default(null),
  /** the row's species (`["fish", "atlantic salmon"]`), group first where a group is recorded, each a key of the `species`
   *  block where it has an entry, which a value may not have yet; `[]` when none is recorded (tucca-cellag/caail-planning#907) */
  species: z.array(z.string()).default([]),
  /** two-tier subject tags, folded in from the committed topic NDJSON */
  topics: z.array(TopicRefSchema).default([]),
  /**
   * Member accessions when this row's deposit is a SuperSeries (tucca-cellag/caail-planning#226); `[]` otherwise.
   *
   * A SuperSeries accession resolves to no analysable data — it is a container — so a row
   * that names only the parent hides every member from anyone querying this endpoint.
   * `id` is RESOLVED against the inventory rather than recorded: non-null when the member
   * is catalogued in its own right, null when it is reachable only from here.
   */
  subseries: z.array(z.object({
    /** bare uppercase member accession, e.g. "GSE173198" */
    accession: z.string(),
    /** frozen ds: id of the member's own inventory row, or null if it has none */
    id: z.string().nullable(),
  })).default([]),
});

/** Schema for the inventory model — the rows across every inventory page. */
export const DatasetInventorySchema = z.object({
  inventory: z.array(DatasetInventoryRowSchema),
});
export type DatasetInventoryRow = z.infer<typeof DatasetInventoryRowSchema>;
export type DatasetInventory = z.infer<typeof DatasetInventorySchema>;

export const TalkItemSchema = z.object({
  /** List-item link text, e.g. "Multus Biotechnology: AI-driven media optimization" */
  title: z.string(),
  /** Destination URL (YouTube watch/playlist, or other) */
  url: z.string().url(),
  /** 'video' = embeddable single video; 'playlist' = YouTube playlist; 'link' = other */
  kind: z.enum(['video', 'playlist', 'link']),
  /** 11-character YouTube video id for kind === 'video'; null otherwise */
  videoId: z.string().nullable(),
  /** Trailing descriptive text after the link (venue/year/blurb); '' if none */
  note: z.string(),
});

export const TalkSectionSchema = z.object({
  /** H2 section heading, e.g. "Applied AI/ML for Cellular Agriculture" */
  heading: z.string(),
  /** Section intro paragraph; '' if none */
  intro: z.string(),
  items: z.array(TalkItemSchema),
});

// ---------------------------------------------------------------------------
// Top-level schemas
// ---------------------------------------------------------------------------

/**
 * Schema for papers.json — the main output of the Papers.md parser.
 */
export const PapersDataSchema = z.object({
  areas: z.array(AreaSchema),
  methods: z.array(z.string()),
  cells: z.array(CellSchema),
  references: z.array(ReferenceSchema),
});

/**
 * Schema for catalog.json — Software.md and Databases.md entries, each grouped
 * by its H2 section, in document order.
 */
export const CatalogSchema = z.object({
  software: z.array(CatalogEntrySchema),
  databases: z.array(CatalogEntrySchema),
});

/**
 * Schema for talks.json — Talks.md sections of curated videos/playlists, grouped.
 */
export const TalksSchema = z.object({
  sections: z.array(TalkSectionSchema),
});

// ---------------------------------------------------------------------------
// primers.json — the Primers/*.md curated onboarding hubs (cell-ag ⇄ AI)
// ---------------------------------------------------------------------------

/**
 * One primer item — a TalkItem plus an `internal` flag. Internal items are
 * cross-links into the rest of the site (e.g. /papers/explorer/) whose
 * repo-relative `.md` URL has been rewritten to a site route by primers.ts;
 * they render as same-tab nav cards rather than new-tab external links.
 */
export const PrimerItemSchema = TalkItemSchema.extend({
  /** Destination URL — an absolute external URL, OR a site-relative route
   *  (e.g. "/papers/explorer/") for rewritten internal cross-links, so
   *  this relaxes TalkItem's absolute-URL constraint. */
  url: z.string(),
  /** true when `url` is a rewritten same-site route (CAAIL navigation target) */
  internal: z.boolean(),
});

export const PrimerSectionSchema = z.object({
  /** H2 section heading, e.g. "Field foundations" */
  heading: z.string(),
  /** Section intro paragraph; '' if none */
  intro: z.string(),
  items: z.array(PrimerItemSchema),
});

export const PrimerSchema = z.object({
  /** Route slug, e.g. "cell-ag" → /primers/cell-ag/ */
  slug: z.string(),
  /** H1 title of the primer file */
  title: z.string(),
  /** Lede paragraph (plain text) shown above the sections; '' if none */
  lead: z.string(),
  sections: z.array(PrimerSectionSchema),
});

/**
 * Schema for primers.json — the canonical Primers/*.md onboarding hubs, parsed
 * the same way as Talks.md but with internal cross-links rewritten to site
 * routes and YouTube links classified for inline embedding.
 */
export const PrimersSchema = z.object({
  primers: z.array(PrimerSchema),
});

// ---------------------------------------------------------------------------
// awesome-lists.json — the AwesomeLists.md curated-bibliography card page
// ---------------------------------------------------------------------------

/**
 * One curated "awesome list" — a GitHub repo plus its (optional) live metrics.
 * `stars` / `pushedAt` / `archived` come from the committed GitHub cache folded
 * in at parse time; all three are null when the cache lacks the repo (or there
 * is no cache), so the card renders without metrics. `repo` is the `owner/repo`
 * key used to look the metrics up; null for a non-GitHub URL.
 */
export const AwesomeListItemSchema = z.object({
  /** Display name — the bullet's link text, e.g. "seandavi/awesome-single-cell" */
  name: z.string(),
  /** Canonical home URL (the bullet's link target) */
  url: z.string().url(),
  /** GitHub `owner/repo` slug parsed from the URL; null for non-GitHub links */
  repo: z.string().nullable(),
  /** Plain-text description (after the link), for the search index */
  summary: z.string(),
  /** The same description rendered to HTML, with repo-relative `.md` links
   *  rewritten to site routes (via rewriteCaailLinks) */
  summaryHtml: z.string(),
  /** GitHub stargazer count from the cache; null when unknown */
  stars: z.number().int().nonnegative().nullable(),
  /** ISO timestamp of the repo's last push from the cache; null when unknown */
  pushedAt: z.string().nullable(),
  /** Whether GitHub marks the repo archived; null when unknown */
  archived: z.boolean().nullable(),
});

export const AwesomeListGroupSchema = z.object({
  /** H2 group label, e.g. "General bioinformatics". The anchor slug is derived
   *  at render time from this label via awesome-groups.groupSlug (single source
   *  of truth, mirroring how the catalog derives group slugs). */
  label: z.string(),
  items: z.array(AwesomeListItemSchema),
});

/**
 * Schema for awesome-lists.json — the AwesomeLists.md curated-bibliography page,
 * grouped by H2 section, with optional GitHub metrics folded in from the cache.
 */
export const AwesomeListsSchema = z.object({
  /** H1 title of AwesomeLists.md */
  title: z.string(),
  /** Lede paragraph (plain text) above the groups; '' if none */
  lead: z.string(),
  groups: z.array(AwesomeListGroupSchema),
  /** ISO timestamp of the metrics cache fold-in; null when no cache was present */
  generatedAt: z.string().nullable(),
});

/**
 * Schema for counts.json — aggregate stats across all canonical content files.
 */
export const CountsSchema = z.object({
  papers: z.number().int().nonnegative(),
  software: z.number().int().nonnegative(),
  databases: z.number().int().nonnegative(),
  /** number of dataset *pages* in Datasets/ (per-class + reference + topical) */
  species: z.number().int().nonnegative(),
  /** number of catalogued *datasets* across all Datasets/ pages */
  datasets: z.number().int().nonnegative(),
  researchAreas: z.number().int().nonnegative(),
  talks: z.number().int().nonnegative(),
});

// ---------------------------------------------------------------------------
// graph.json — paper network with two toggleable edge modes (M5 / M7)
//   - shared-author co-authorship edges (undirected)
//   - citation edges (directed, derived from OpenAlex referenced_works)
// ---------------------------------------------------------------------------

export const GraphNodeSchema = z.object({
  /** reference.id */
  id: z.number().int().positive(),
  /** reference.slug — human-readable node label, e.g. "cosenza-2022" */
  label: z.string(),
  title: z.string().nullable(),
  /** raw author run, for the node tooltip/panel */
  authorsText: z.string(),
  year: z.number().int().nullable(),
  isPrimary: z.boolean(),
  methods: z.array(z.string()),
  areas: z.array(z.string()),
  doi: z.string().nullable(),
  journal: z.string().nullable(),
  hasCode: z.boolean(),
  hasData: z.boolean(),
  /** number of shared-author edges incident to this node (0 = isolated) */
  degree: z.number().int().nonnegative(),
  /** out-degree in the citation graph: in-corpus papers this node cites */
  citesCount: z.number().int().nonnegative(),
  /** in-degree in the citation graph: in-corpus papers that cite this node */
  citedByCount: z.number().int().nonnegative(),
});

export const GraphEdgeSchema = z.object({
  /** lower reference.id of the pair */
  source: z.number().int().positive(),
  /** higher reference.id of the pair */
  target: z.number().int().positive(),
  /** display names of the author(s) shared by source & target */
  sharedAuthors: z.array(z.string()).min(1),
});

/** Directed citation edge: `source` cites `target` (both in-corpus reference ids). */
export const CitationEdgeSchema = z.object({
  source: z.number().int().positive(),
  target: z.number().int().positive(),
});

/** Connectivity stats for one edge mode (shared-author or citation). */
export const GraphModeStatsSchema = z.object({
  /** edge count in this mode */
  edges: z.number().int().nonnegative(),
  /** nodes with ≥1 incident edge in this mode */
  connectedNodes: z.number().int().nonnegative(),
  /** nodes with 0 incident edges in this mode */
  isolatedNodes: z.number().int().nonnegative(),
  /** size of the largest connected component (undirected projection) */
  largestComponent: z.number().int().nonnegative(),
});

export const GraphMetadataSchema = z.object({
  /** total node count (shared by both modes) */
  nodes: z.number().int().nonnegative(),
  /** shared-author (co-authorship) connectivity */
  sharedAuthor: GraphModeStatsSchema,
  /** citation connectivity (zeroed when no citation cache is present) */
  citation: GraphModeStatsSchema,
});

/** Schema for graph.json — the paper network with both edge modes. */
export const GraphSchema = z.object({
  metadata: GraphMetadataSchema,
  nodes: z.array(GraphNodeSchema),
  /** shared-author edges (undirected) */
  edges: z.array(GraphEdgeSchema),
  /** citation edges (directed: source cites target) */
  citationEdges: z.array(CitationEdgeSchema),
});

// ---------------------------------------------------------------------------
// metrics.json — "By the Numbers" dashboard (M6)
// ---------------------------------------------------------------------------

export const MetricsAreaSchema = z.object({
  key: z.string(),
  label: z.string(),
  papers: z.number().int().nonnegative(),
});

export const MetricsMethodSchema = z.object({
  method: z.string(),
  papers: z.number().int().nonnegative(),
});

export const MetricsSpeciesSchema = z.object({
  /** the species vocabulary's key ("cow", "fish") */
  species: z.string(),
  /** what the bar says ("Cow", "Fish") */
  label: z.string(),
  /** the class page its datasets are on ("Mammals") */
  page: z.string(),
  /** true when the value is a whole page's group, so the bar links to the page unfiltered */
  group: z.boolean(),
  /** inventory rows whose `species` names it; 0 for stubs */
  inventoryRows: z.number().int().nonnegative(),
  /** true when no inventory row names it */
  isStub: z.boolean(),
});

/** Breakdown of the catalogued-dataset total by source-page shape. */
export const MetricsDatasetsSchema = z.object({
  /** == counts.datasets; the sum of the four parts below */
  total: z.number().int().nonnegative(),
  /** `## Complete data inventory` rows over the inventory pages (`INVENTORY_PAGES`) */
  speciesRows: z.number().int().nonnegative(),
  /** curated `###` entries (featured atlases, GEMs) ON the inventory pages (`INVENTORY_PAGES`) */
  curatedEntries: z.number().int().nonnegative(),
  /** `###` dataset entries over the reference pages */
  referenceEntries: z.number().int().nonnegative(),
  /** `##` dataset entries on the benchmarks page */
  benchmarkEntries: z.number().int().nonnegative(),
});

/** Build-time git snapshot; null when git history is unavailable (shallow clone). */
export const MetricsMomentumSchema = z
  .object({
    papersLastModified: z.string().nullable(),
    datasetsLastModified: z.string().nullable(),
    papersCommits30d: z.number().int().nonnegative(),
    datasetsCommits30d: z.number().int().nonnegative(),
  })
  .nullable();

/**
 * Subject-axis coverage (the /topics/ hub, rolled up).
 *
 * `assignments` counts item↔topic rows, `taggedItems` counts DISTINCT items, and
 * `taggableItems` is the denominator — they are three different numbers and the
 * dashboard must not present one as another.
 */
export const MetricsTopicsSchema = z.object({
  themes: z.number().int().nonnegative(),
  tags: z.number().int().nonnegative(),
  assignments: z.number().int().nonnegative(),
  taggedItems: z.number().int().nonnegative(),
  taggableItems: z.number().int().nonnegative(),
  perTheme: z.array(
    z.object({
      slug: z.string(),
      label: z.string(),
      /** matrix area this theme maps onto, when it maps onto one */
      areaKey: z.string().nullable(),
      tags: z.number().int().nonnegative(),
      items: z.number().int().nonnegative(),
      /**
       * The theme's fine tags with their own item counts. These do NOT sum to `items`:
       * a theme also holds items tagged at theme level only, and an item carrying two
       * of its tags is counted once by the theme but once per tag here.
       */
      tagList: z.array(
        z.object({
          slug: z.string(),
          label: z.string(),
          items: z.number().int().nonnegative(),
        }),
      ),
    }),
  ),
});

/**
 * A subject grid: theme rows each followed by their fine-tag rows, split across some
 * categorical axis (license tiers or citation bands). Shared by both axes so the two
 * grids can't drift in shape.
 *
 * Rows OVERLAP by construction: an item tagged with several themes is counted under
 * each, and a theme row also holds items tagged only at theme level, so its tag rows
 * never sum to it. Never present a column of these as a partition.
 */
export const MetricsSubjectGridSchema = z.array(
  z.object({
    slug: z.string(),
    label: z.string(),
    kind: z.enum(['theme', 'tag']),
    /** parent theme slug for a tag row; null for a theme row */
    theme: z.string().nullable(),
    total: z.number().int().nonnegative(),
    cells: z.array(
      z.object({ key: z.string(), count: z.number().int().nonnegative() }),
    ),
  }),
);

/**
 * License-tier triage over the catalog + curated dataset entries.
 *
 * NOTE the universe: software + databases + dataset entries. Papers are counted apart, in
 * `paperAccess`, so they are NOT in `total` — do not cross-assert this against a
 * paper-inclusive tally.
 */
export const MetricsLicensesSchema = z.object({
  total: z.number().int().nonnegative(),
  tiers: z.array(
    z.object({
      tier: LicenseTierSchema,
      count: z.number().int().nonnegative(),
      /** share of `total`, one decimal */
      pct: z.number(),
    }),
  ),
  /** tier × subject, over the same paper-free population as `total` */
  bySubject: MetricsSubjectGridSchema,
});

/** Every reference by whether its text is free to read and free to reuse (src/lib/paper-access.ts). */
export const MetricsPaperAccessSchema = z.object({
  /** every reference, all sections: the denominator for `pct` */
  total: z.number().int().nonnegative(),
  /** references OpenAlex has a record of; the rest are unknown, not closed */
  withRecord: z.number().int().nonnegative(),
  freeToRead: z.number().int().nonnegative(),
  groups: z.array(
    z.object({
      access: z.enum(['reusable', 'limited', 'unclear', 'closed', 'unrecorded']),
      count: z.number().int().nonnegative(),
      /** share of `total`, one decimal */
      pct: z.number(),
    }),
  ),
});

/**
 * OpenAlex citation-count bands.
 *
 * NOTE the universe differs from licenses: papers ARE included here. Items with no
 * count are excluded entirely (unbanded ≠ zero citations), so `withCount` is the
 * denominator for `pct`, not the library total.
 */
export const MetricsCitationsSchema = z.object({
  withCount: z.number().int().nonnegative(),
  papersWithCount: z.number().int().nonnegative(),
  papersTotal: z.number().int().nonnegative(),
  catalogWithCount: z.number().int().nonnegative(),
  catalogTotal: z.number().int().nonnegative(),
  /** entries whose count sums sibling-version DOIs (the `∑` marker, #102) */
  aggregated: z.number().int().nonnegative(),
  bands: z.array(
    z.object({
      band: z.string(),
      label: z.string(),
      count: z.number().int().nonnegative(),
      /** share of `withCount`, one decimal */
      pct: z.number(),
    }),
  ),
  /**
   * Band × subject, over every counted item INCLUDING papers — the same population
   * `/citations/?band=&t=` lists, since each grid cell links there.
   */
  bySubject: MetricsSubjectGridSchema,
});

/** Schema for metrics.json — breadth, matrix coverage, per-species gaps, momentum. */
export const MetricsSchema = z.object({
  /** library-wide counts (identical to counts.json) */
  library: CountsSchema,
  matrix: z.object({
    totalCells: z.number().int().nonnegative(),
    filledCells: z.number().int().nonnegative(),
    coveragePct: z.number(),
    perArea: z.array(MetricsAreaSchema),
    perMethod: z.array(MetricsMethodSchema),
  }),
  species: z.array(MetricsSpeciesSchema),
  /** catalogued-dataset total + breakdown by source-page shape */
  datasets: MetricsDatasetsSchema,
  /** subject-axis coverage — the /topics/ hub rolled up */
  topics: MetricsTopicsSchema,
  /** license-tier triage over catalog + dataset entries (no papers) */
  licenses: MetricsLicensesSchema,
  /** every reference, by whether it is free to read and free to reuse */
  paperAccess: MetricsPaperAccessSchema,
  /** OpenAlex citation bands over papers + catalog + dataset entries */
  citations: MetricsCitationsSchema,
  momentum: MetricsMomentumSchema,
  /** ISO build timestamp */
  generatedAt: z.string(),
});

// ---------------------------------------------------------------------------
// recent.json — home page "Recently added" list, derived from git history
// ---------------------------------------------------------------------------

/** One entry in the home page "Recently added" panel (RecentlyAdded.astro). */
export const RecentEntrySchema = z.object({
  /** commit date, YYYY-MM-DD */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** entry type, rendered as an uppercase label */
  kind: z.enum(['Paper', 'Software', 'Dataset', 'Database', 'Resource']),
  /** short title: the commit subject with prefix, lead verb, and issue ref stripped */
  title: z.string().min(1),
});

/** recent.json is a flat array of entries, newest first. */
export const RecentSchema = z.array(RecentEntrySchema);

// ---------------------------------------------------------------------------
// taxonomy.json — Taxonomy.md definitions, per axis plus a flat matrix lookup
// ---------------------------------------------------------------------------

/** One vocabulary: `heading text → flattened definition prose`. */
export const TaxonomyAxisMapSchema = z.record(z.string(), z.string());

/**
 * Schema for taxonomy.json — the plain-text definition of every matrix
 * row/column and subject theme, extracted from each `### Heading` in
 * Taxonomy.md. Values are the flattened definition prose (markdown emphasis
 * dropped).
 *
 * Two views of the same content, and the distinction matters:
 *
 * - `axes` is the source of truth, split by the vocabulary each heading
 *   belongs to. A label may appear in more than one axis — `Bioprocess &
 *   Scale-Up` is both a matrix column and a subject theme, with different
 *   text — so only an axis-qualified lookup is unambiguous.
 * - `definitions` is the flat matrix lookup (areas + methods, never themes),
 *   keyed by the exact heading text so the explorer can resolve a Papers.md
 *   label directly.
 *
 * Reading a column's scope out of `definitions` is safe. Reading it out of a
 * whole-file flatten is not, which is what this shape exists to prevent.
 */
export const TaxonomyDataSchema = z.object({
  definitions: z.record(z.string(), z.string()),
  axes: z.object({
    area: TaxonomyAxisMapSchema,
    method: TaxonomyAxisMapSchema,
    theme: TaxonomyAxisMapSchema,
  }),
});

/**
 * The stored form of a term: lowercase ASCII words joined by single spaces or hyphens. An
 * allow-list, because the contract tells a consumer to normalize the text it searches (NFKC,
 * default-ignorables removed, dashes folded), and a stored term carrying anything that step
 * removes or rewrites is compared against normalized text and silently matches nothing.
 */
export const SEARCH_TERM_FORM = /^[a-z0-9]+(?:[ -][a-z0-9]+)*$/;

/**
 * search-terms.json as it is READ: any strings in the lists. Loose on purpose, so the loader
 * (search-terms.ts) can report every malformed term together with every coverage and
 * duplicate problem in one pass, rather than one class of error per build.
 */
export const SearchTermsFileSchema = z
  .object({
    contract: z.string().min(1),
    areas: z.record(z.string(), z.array(z.string())),
    methods: z.record(z.string(), z.array(z.string()).min(1)),
    methodGeneric: z.array(z.string()).min(1),
    fieldCore: z.array(z.string()).min(1),
    labelOnly: z.array(z.string()),
  })
  .strict();

/** A served term list: every term in SEARCH_TERM_FORM, published as the OpenAPI `pattern`. */
const ServedTermListSchema = z.array(z.string().regex(SEARCH_TERM_FORM));

/** A placement-spec sub-area or whitespace record's words and its parent spec area. */
const SpecRecordWordsSchema = z
  .object({ terms: ServedTermListSchema.min(1), parent: z.string().min(1) })
  .strict();

/**
 * Schema for search-terms.json as SERVED: the curated search vocabulary per matrix area and
 * method (see search-terms.ts). Shipped in the agent API as `taxonomy.json` → `searchTerms`.
 * Key coverage against the live axes is asserted by buildSearchTerms, not here, because a
 * schema cannot see Taxonomy.md.
 *
 * - `contract` states how a consumer must match the terms (case, dashes, plurals).
 * - `areas` / `methods` are keyed by the same labels as `axes.area` / `axes.method`.
 *   A term may appear under several areas or methods: the foundation-model and agent rows share
 *   vocabulary that abstract text cannot tell apart.
 * - `methodGeneric` marks work as applying SOME AI method ("machine learning"), which is how
 *   most classical-ML abstracts are written. A generic term that is also in a method's list
 *   labels that method too; the rest label no row.
 * - `fieldCore` holds the terms that name cellular agriculture itself ("cultivated meat"). The
 *   contract says how it composes with the axes.
 * - `labelOnly` names the methods, by their `methods` keys, whose lists only label a passage; the
 *   contract says what that means for the other lists.
 * - `subAreas` / `whitespace` are the placement spec's own words for its sub-areas and whitespace
 *   records, keyed by the spec's bare key, each with the spec research area it belongs to. They
 *   come from the pinned copy (placement-spec.ts), never from search-terms.json, and are always
 *   served together and complete.
 * - `sha256` identifies the vocabulary, derived by buildSearchTerms from every other member, so
 *   a consumer can record which vocabulary produced each collection run. It is never stored in
 *   the file, which is why SearchTermsFileSchema has no such key.
 */
export const SearchTermsSchema = z
  .object({
    contract: z.string().min(1),
    areas: z.record(z.string(), ServedTermListSchema),
    methods: z.record(z.string(), ServedTermListSchema.min(1)),
    methodGeneric: ServedTermListSchema.min(1),
    fieldCore: ServedTermListSchema.min(1),
    labelOnly: z.array(z.string().min(1)),
    subAreas: z.record(z.string(), SpecRecordWordsSchema),
    whitespace: z.record(z.string(), SpecRecordWordsSchema),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
export type SearchTerms = z.infer<typeof SearchTermsSchema>;

/**
 * A topic node's per-type counts: one per content type on the topic axis, plus their
 * `total`. Built from TOPIC_CONTENT_TYPES (src/lib/topic-types.ts) rather than typed out,
 * so a type added there is counted, served and described with no edit here.
 */
const TopicCountsSchema = z.object(
  Object.fromEntries([...TOPIC_TYPE_KEYS, 'total'].map((k) => [k, z.number()])) as Record<
    TopicType | 'total',
    z.ZodNumber
  >,
);

/** One node in the topic tree (a theme or a fine tag) with cross-content counts. */
export const TopicNodeSchema = z.object({
  slug: z.string(),
  label: z.string(),
  tier: z.enum(['theme', 'tag']),
  theme: z.string().nullable(), // parent theme slug (null on themes)
  areaKey: z.string().nullable(), // matrix-area link (themes only)
  counts: TopicCountsSchema,
  tags: z.array(z.string()), // child fine-tag slugs (themes only; [] for tags)
});
export const TopicsDataSchema = z.object({
  themes: z.array(TopicNodeSchema),
  tags: z.array(TopicNodeSchema),
});
export type TopicNode = z.infer<typeof TopicNodeSchema>;
export type TopicsData = z.infer<typeof TopicsDataSchema>;

// ---------------------------------------------------------------------------
// correction-form.json — the /report/ composer's reason vocabulary
// ---------------------------------------------------------------------------

/**
 * One error class listed by the correction template's `reason` field, resolved to the
 * follow-up question the composer asks after it.
 *
 * `value` is the template's line verbatim, and it is what the composer PREFILLS the field
 * with, so it has to match the template character for character. `label` and `hint` are
 * that same string split at its em dash for display: `label` names the error class on the
 * radio and in the composed body, where the trailing explanation would only be noise.
 * Neither carries identity — that is the `head`, matched by resolveReasons in
 * src/lib/report-compose.ts.
 */
export const CorrectionReasonSchema = z.object({
  value: z.string().min(1),
  head: z.string().min(1),
  label: z.string().min(1),
  hint: z.string(),
  kind: z.enum(['matrix', 'licence', 'topics', 'doi', 'note', 'none']),
  noteLabel: z.string().min(1).optional(),
});

/**
 * Schema for correction-form.json — read from `.github/ISSUE_TEMPLATE/entry-correction.yml`
 * at build time so the composer's reason list cannot drift from the form it prefills.
 *
 * `fieldIds` is emitted alongside the reasons because it is what the prefill actually keys
 * on: GitHub matches a query parameter to a field's `id`, and a renamed field arrives blank
 * rather than erroring. Carrying the real list lets the build assert the parameters the page
 * sets still land somewhere.
 */
export const CorrectionFormSchema = z.object({
  reasons: z.array(CorrectionReasonSchema).min(1),
  fieldIds: z.array(z.string().min(1)).min(1),
  /** How many confirmation checkboxes the form requires. Zero is legitimate. */
  requiredConfirmations: z.number().int().min(0),
});
export type CorrectionReason = z.infer<typeof CorrectionReasonSchema>;
export type CorrectionFormData = z.infer<typeof CorrectionFormSchema>;

// ---------------------------------------------------------------------------
// The agent API's response bodies (site/public/api/*.json)
// ---------------------------------------------------------------------------

/**
 * These describe what `agent-api.ts` WRITES, as opposed to the models above, which
 * describe what the parser builds. Mostly the two coincide — a response is its model
 * plus `corpusDate` — but `index.json` and `matrix.json` are derived and had no schema
 * at all, which is how the API came to be both emitted unvalidated and consumed by
 * guesswork.
 *
 * They are `strictObject` at the top level so zod's own `.parse` rejects a stray key
 * rather than silently stripping it. Note what this does NOT do: `.strict()` does not
 * cascade into nested schemas, so it never protected an unknown key inside an array item.
 * Nor does it change the emitted JSON Schema — `z.toJSONSchema` writes
 * `additionalProperties: false` for a plain `z.object` just the same. Enforcement at
 * depth comes from validating against the emitted document with ajv; see `assertValid`
 * in openapi.ts, which explains why that is the check that counts.
 *
 * Everything here is GET of a static file: no request bodies, no parameters, no auth.
 */

/**
 * Stamped onto every response so staleness is visible without a HEAD request. The form is
 * `CORPUS_DATE_FORMAT`'s, imported rather than typed again.
 */
const CorpusDateSchema = z.string().regex(CORPUS_DATE_FORMAT);

/** One method×area cell, including the empty ones papers.json cannot express. */
export const ApiMatrixCellSchema = z.object({
  method: z.string(),
  area: z.string(),
  areaLabel: z.string(),
  refIds: z.array(z.number().int().positive()),
  /** true when no INDEXED paper occupies this cell (not: no such work exists) */
  emptyInCorpus: z.boolean(),
  /** present only on empty cells, so the scope caveat travels with the result */
  scope: z.string().optional(),
  /** present only on populated cells: what this placement does and does not assert */
  placement: z.string().optional(),
});

export const ApiMatrixSchema = z.strictObject({
  corpusDate: CorpusDateSchema,
  /** see ApiManifestSchema.status: pinned so a drift from agent-api's STATUS fails loudly */
  status: z.literal('beta'),
  /** the cell counts are firm; the classification over them is still being verified */
  placementsUnderReview: z.boolean(),
  methods: z.array(z.string()),
  areas: z.array(AreaSchema),
  totalCells: z.number().int().nonnegative(),
  populatedCells: z.number().int().nonnegative(),
  emptyCells: z.number().int().nonnegative(),
  scopeNote: z.string(),
  /** what a POPULATED cell asserts, as scopeNote bounds what an empty one asserts */
  placementNote: z.string(),
  cells: z.array(ApiMatrixCellSchema),
});

export const ApiManifestSchema = z.strictObject({
  name: z.string(),
  corpusDate: CorpusDateSchema,
  /** The API's major version (openapi.ts's API_VERSION): changes only at a redesign of the whole API. */
  apiVersion: z.number().int().positive(),
  /** The schema version (schema-stamp.ts): counts changes to the API's shape; any difference means it changed. */
  schemaVersion: z.number().int().positive(),
  /** What corpusDate, apiVersion and schemaVersion each date, in the consumer's words. */
  versionNote: z.string(),
  /**
   * Maturity, stated to the consumer rather than assumed. Pinned to the literal on
   * purpose: agent-api's STATUS is the value, and a literal here fails the parse loudly
   * if the two ever drift, rather than letting a silent change ship.
   */
  status: z.literal('beta'),
  /** the inventory counts are firm; the classification over them is still being verified */
  placementsUnderReview: z.boolean(),
  canonical: z.string(),
  site: z.string(),
  license: z.string(),
  scopeNote: z.string(),
  /** relative path to the OpenAPI description of every endpoint below */
  openapi: z.string(),
  /** what a POPULATED cell asserts, as SCOPE_NOTE bounds what an empty one asserts */
  placementNote: z.string(),
  /** Each key names the POPULATION it counted — see buildManifest. */
  counts: z.strictObject({
    papersAllSections: z.number().int().nonnegative(),
    papersBySection: z.record(z.string(), z.number().int().nonnegative()),
    papersMatrixEligible: z.number().int().nonnegative(),
    matrixTotalCells: z.number().int().nonnegative(),
    matrixPopulatedCells: z.number().int().nonnegative(),
    matrixEmptyCells: z.number().int().nonnegative(),
    software: z.number().int().nonnegative(),
    databases: z.number().int().nonnegative(),
    catalogTotal: z.number().int().nonnegative(),
    datasetsCurated: z.number().int().nonnegative(),
    datasetsInventoryRows: z.number().int().nonnegative(),
    /** the two above, which are disjoint and exhaustive — == the library total */
    datasetsTotal: z.number().int().nonnegative(),
    /** studies whose data are shared only on request: listed, never part of datasetsTotal */
    datasetsOnRequest: z.number().int().nonnegative(),
    /** field-report editions across all series (one record per edition, current + superseded) */
    fieldReportEditions: z.number().int().nonnegative(),
    /** network.json's undirected shared-author edges, so a truncated read of it can be told */
    networkSharedAuthorEdges: z.number().int().nonnegative(),
    /** network.json's directed citation edges, likewise */
    networkCitationEdges: z.number().int().nonnegative(),
  }),
  endpoints: z.array(z.strictObject({ path: z.string(), use: z.string() })),
  /**
   * Where the By the Numbers page's momentum figures come from for an agent. They are git
   * history read when the site is deployed, so no committed file can carry them without
   * going stale the next day (tucca-cellag/caail-planning#882): this points at GitHub's own
   * JSON for that history instead.
   */
  repositoryActivity: z.strictObject({ url: z.string(), use: z.string() }),
});

/**
 * network.json: the Citation Network page's two edge sets, built from the same graph model
 * the page draws (tucca-cellag/caail-planning#882). Edge endpoints are reference ids, as in
 * papers-index.json; the stats are graph.json's per-mode metadata.
 */
export const ApiNetworkSchema = z.strictObject({
  corpusDate: CorpusDateSchema,
  /** how many nodes (every reference is one, so this equals papersAllSections in index.json);
   *  the node records themselves are papers-index.json's rows, by the same id */
  nodeCount: z.number().int().nonnegative(),
  sharedAuthor: GraphModeStatsSchema,
  citation: GraphModeStatsSchema,
  /** what an edge means in each mode, stated before the edges so a truncation keeps it */
  edgesNote: z.string(),
  /** what the edges do not establish */
  limitsNote: z.string(),
  truncationNote: z.string(),
  /** undirected: `source` is the lower id, `target` the higher */
  sharedAuthorEdges: z.array(GraphEdgeSchema),
  /** directed: `source` cites `target` */
  citationEdges: z.array(CitationEdgeSchema),
});

export const ApiPapersSchema = PapersDataSchema.extend({
  scopeNote: z.string(),
  corpusDate: CorpusDateSchema,
}).strict();

export const ApiCatalogSchema = CatalogSchema.extend({
  corpusDate: CorpusDateSchema,
}).strict();

/* ---------------------------------------------------------------------------
   The compact indexes.

   `papers.json` and `catalog.json` are over 500 KB each as served. Both are correct and
   complete, and both are past what a fetch tool that converts a page to text and
   summarises it will carry — which is the common shape of an agent's only HTTP tool.
   The failure is not an error. Two agents given nothing but the published skill were
   measured reporting "No matches found" for terms that are in the corpus, "Total
   database entries: 0" against 150, and a named section as absent when it exists.
   A confident false negative from a complete endpoint is worse than a 404.

   So each large endpoint gains a small sibling carrying one row per item: enough to
   answer "what is indexed, how is it filed, and which full record do I now want",
   and nothing whose absence changes an answer. `agent-api.test.ts` holds each to a small
   fraction of its parent, and `index.json` states today's sizes.

   What is deliberately NOT here, because each is what made the parent large (sizes as
   measured when the indexes were added, 2026-08):
   `raw` (102 KB of formatted citations), `authors`/`authorsText` (72 KB — the index
   carries `firstAuthor`, which is what a citation label needs), `topics` (44 KB, and
   already inverted in topics.json, which is the endpoint for subject questions), and
   the catalog's `summary`/`summaryHtml` (329 KB, the same prose twice).

   These are additive. The full endpoints are unchanged, and an agent that can read
   them should still prefer them. */

/** One reference, reduced to what selects it. */
export const ApiPaperIndexRowSchema = z.strictObject({
  id: z.number().int(),
  title: z.string(),
  year: z.number().int().nullable(),
  /** Enough for an author-year label; the full list is in papers.json. */
  firstAuthor: z.string().nullable(),
  section: z.string(),
  /** True only for the matrix-eligible population. See the note on the endpoint. */
  isPrimary: z.boolean(),
  methods: z.array(z.string()),
  areas: z.array(z.string()),
  doi: z.string().nullable(),
  hasCode: z.boolean(),
  hasData: z.boolean(),
  /** True when the paper carries a post-publication notice (a correction, an expression of concern…); papers.json has them. */
  hasNotice: z.boolean(),
});

export const ApiPapersIndexSchema = z.strictObject({
  corpusDate: CorpusDateSchema,
  /** Stated before the rows so it survives a truncation that eats the tail. */
  count: z.number().int(),
  scopeNote: z.string(),
  truncationNote: z.string(),
  /** States the trap this endpoint exists to make visible. Prose, so it reaches an agent. */
  matrixNote: z.string(),
  references: z.array(ApiPaperIndexRowSchema),
});

/** One catalogue item, reduced to what selects it. */
export const ApiCatalogIndexRowSchema = z.strictObject({
  slug: z.string(),
  name: z.string(),
  kind: z.enum(['software', 'database']),
  group: z.string(),
  url: z.string().nullable(),
  doi: z.string().nullable(),
  /** whether `doi` is the item's own (a data repository's) or a paper or document about it, as doi-relation.ts's
   *  `itemDoiRelation` reads it (tucca-cellag/caail-planning#367, #760) */
  doiRelation: DoiRelationSchema.nullable(),
  tier: z.string().nullable(),
});

export const ApiCatalogIndexSchema = z.strictObject({
  corpusDate: CorpusDateSchema,
  count: z.number().int(),
  truncationNote: z.string(),
  entries: z.array(ApiCatalogIndexRowSchema),
});

/**
 * A study whose data are shared only on request (tucca-cellag/caail-planning#750). It has no
 * public deposit or supplementary results table, so it is not a dataset and carries no id:
 * it is listed so the work stays findable, never counted in `datasetsTotal`.
 */
export const OnRequestStudySchema = z.strictObject({
  /** the dataset page that lists it ('Mammals', 'CHOReference'): a class of animal or a reference page, since a study
   *  records no species (tucca-cellag/caail-planning#907, review round 2) */
  page: z.string(),
  /** the study as the page names it, as plain text: title, then authors and year */
  study: z.string(),
  /** bare lowercase DOI of the paper */
  paperDoi: z.string(),
  /** a short line in CAAIL's own words saying what the paper's data availability statement says */
  statement: z.string(),
  /** always "on-request": the data are available only by asking the authors */
  dataStatus: z.literal('on-request'),
});
export type OnRequestStudy = z.infer<typeof OnRequestStudySchema>;

/** One species: the taxa that hold it (a group may have several), and the names a search uses for it. */
export const SpeciesEntrySchema = z.strictObject({
  /** the dataset page the species belongs to, e.g. "Mammals" */
  page: z.string().min(1),
  /** NCBI Taxonomy taxa; a group that is no single taxon has several */
  taxa: z.array(z.strictObject({ id: z.number().int().positive(), name: z.string().min(1) })).min(1),
  /** scientific names in use, current and older, in the matching contract's form */
  scientific: ServedTermListSchema,
  /** common names in use, in the matching contract's form */
  common: ServedTermListSchema,
});
export const SpeciesVocabularySchema = z.record(z.string(), SpeciesEntrySchema);
export type SpeciesEntry = z.infer<typeof SpeciesEntrySchema>;
export type SpeciesVocabulary = z.infer<typeof SpeciesVocabularySchema>;

export const ApiDatasetsSchema = DatasetsDataSchema.extend({
  inventory: z.array(DatasetInventoryRowSchema),
  /** studies whose data are shared only on request; not datasets, and not in `datasetsTotal` */
  onRequest: z.array(OnRequestStudySchema),
  /** the species vocabulary (species.ts): an entry, its page, taxa and names, for each species or group CAAIL has one
   *  for, whether or not a dataset carries it yet (`insect` has none); a value a dataset carries may have no entry yet,
   *  which `db:check` warns on */
  species: SpeciesVocabularySchema,
  corpusDate: CorpusDateSchema,
}).strict();

export const ApiReportsSchema = ReportsDataSchema.extend({
  corpusDate: CorpusDateSchema,
}).strict();

/**
 * topic slug → the ids of every item carrying it, one list per content type on the topic
 * axis (TOPIC_CONTENT_TYPES, src/lib/topic-types.ts, which also says what each list holds):
 * papers by reference id, every other type by a string id (a catalog slug or a frozen id).
 */
export const ApiTopicIndexEntrySchema = z.strictObject(
  Object.fromEntries(
    TOPIC_CONTENT_TYPES.map((t) => [
      t.indexKey,
      t.type === 'paper' ? z.array(z.number().int().positive()) : z.array(z.string()),
    ]),
  ) as Record<TopicIndexKey, z.ZodArray<z.ZodNumber> | z.ZodArray<z.ZodString>>,
);

/**
 * The endpoint whose shape was guessed wrong: the theme→tag tree is under `tree`, and
 * the inverted index under `index`. There is no top-level `themes` or `tags`.
 */
export const ApiTopicsSchema = z.strictObject({
  tree: TopicsDataSchema,
  index: z.record(z.string(), ApiTopicIndexEntrySchema),
  corpusDate: CorpusDateSchema,
});

export const ApiTaxonomySchema = TaxonomyDataSchema.extend({
  searchTerms: SearchTermsSchema,
  corpusDate: CorpusDateSchema,
}).strict();

/**
 * A successor as the id map holds it (`MovedEntry` in id-map.ts): an item id of any type but a
 * topic's, which `isItemId` reads as its prefix and a colon. Built from `SUCCESSOR_PREFIXES`
 * (item-ids.ts), the list the id map's own message names, whose prefixes are lowercase letters,
 * so none needs escaping.
 */
const SUCCESSOR_ID = new RegExp(`^(?:${SUCCESSOR_PREFIXES.join('|')}):`);

/** The id map's url rule, zod's `httpUrl`, applied whole by the zod schema below. */
const HTTP_URL = z.httpUrl();

/** No capital A to Z: the part of the id map's lowercase DOI rule a JSON Schema pattern can carry. */
const NO_ASCII_CAPITAL = /^[^A-Z]*$/;

/** The fields every kind of served id map entry carries, in the order it carries them. */
const idMapItemFields = {
  v1Id: z.string().regex(V1_ID),
  doi: z.string().regex(DOI_SHAPE).regex(NO_ASCII_CAPITAL).refine((d) => d === d.toLowerCase()).nullable(),
  // A refinement, so the export gives no `format: "uri"` (see below).
  url: z.string().refine((u) => HTTP_URL.safeParse(u).success).nullable(),
  title: z.string().regex(ONE_LINE),
  reason: z.string().regex(ONE_LINE),
  date: z.iso.date(),
};

/**
 * One entry of the served id map (id-map-api.ts): an item id v1 served that no longer names a
 * current item, as `site/db/id-map.json` records it. As in the id map's own schema, `kind` selects
 * the shape: a retired entry's `successor` is null and it has no `crossType`; a renamed or
 * duplicate entry names its successor, and carries `crossType`, true, only where the successor is
 * of another type. `successor` is null on a retired entry rather than absent, so every other key
 * is present on every kind.
 *
 * This zod schema holds each field to the id map's own rule: the moved kinds and the one-line form
 * of `title` and `reason` from id-map-kinds.ts, the `v1Id` form and the successor prefixes from
 * item-ids.ts (as `SUCCESSOR_ID`), a bare DOI (`DOI_SHAPE`, doi-shape.ts) in lowercase, an http(s) URL
 * (`HTTP_URL`) and a calendar date. Each of those modules imports nothing, so this module, loaded
 * by site pages as well as by the parser, loads no DB layer and no node: built-in through them;
 * id-map.ts loads both, so this module cannot import it.
 *
 * The schema openapi.json publishes from it carries every rule but two, which JSON Schema cannot
 * state without refusing entries the id map accepts:
 *
 *   - `url` is published as a string, with no URL rule. The export's form for one, the `uri`
 *     format, refuses URLs the id map's rule accepts, such as one with a space, a `|` in its query,
 *     or a letter outside ASCII.
 *   - `doi` is published with no capital A to Z (`NO_ASCII_CAPITAL`), not as wholly lowercase: a
 *     capital outside ASCII, which the id map refuses, is left out.
 */
export const ApiIdMapItemSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('retired'),
    ...idMapItemFields,
    successor: z.null(),
  }),
  z.strictObject({
    kind: z.enum(MOVED_KINDS),
    ...idMapItemFields,
    successor: z.string().regex(SUCCESSOR_ID),
    crossType: z.literal(true).optional(),
  }),
]);

/** id-map.json: the item entries under `items`, a key of their own, with the note that explains them. */
export const ApiIdMapSchema = z.strictObject({
  corpusDate: CorpusDateSchema,
  itemsNote: z.string(),
  items: z.array(ApiIdMapItemSchema),
});

export type ApiManifest = z.infer<typeof ApiManifestSchema>;
export type ApiMatrix = z.infer<typeof ApiMatrixSchema>;

// ---------------------------------------------------------------------------
// Inferred TypeScript types
// ---------------------------------------------------------------------------

export type Area = z.infer<typeof AreaSchema>;
export type Cell = z.infer<typeof CellSchema>;
export type Reference = z.infer<typeof ReferenceSchema>;
export type PapersData = z.infer<typeof PapersDataSchema>;
export type Counts = z.infer<typeof CountsSchema>;
export type CatalogEntry = z.infer<typeof CatalogEntrySchema>;
export type Catalog = z.infer<typeof CatalogSchema>;
export type TalkItem = z.infer<typeof TalkItemSchema>;
export type TalkSection = z.infer<typeof TalkSectionSchema>;
export type Talks = z.infer<typeof TalksSchema>;
export type PrimerItem = z.infer<typeof PrimerItemSchema>;
export type PrimerSection = z.infer<typeof PrimerSectionSchema>;
export type Primer = z.infer<typeof PrimerSchema>;
export type Primers = z.infer<typeof PrimersSchema>;
export type AwesomeListItem = z.infer<typeof AwesomeListItemSchema>;
export type AwesomeListGroup = z.infer<typeof AwesomeListGroupSchema>;
export type AwesomeLists = z.infer<typeof AwesomeListsSchema>;
export type GraphNode = z.infer<typeof GraphNodeSchema>;
export type GraphEdge = z.infer<typeof GraphEdgeSchema>;
export type CitationEdge = z.infer<typeof CitationEdgeSchema>;
export type GraphModeStats = z.infer<typeof GraphModeStatsSchema>;
export type Graph = z.infer<typeof GraphSchema>;
export type MetricsSpecies = z.infer<typeof MetricsSpeciesSchema>;
export type MetricsDatasets = z.infer<typeof MetricsDatasetsSchema>;
export type Metrics = z.infer<typeof MetricsSchema>;
export type RecentEntry = z.infer<typeof RecentEntrySchema>;
export type Recent = z.infer<typeof RecentSchema>;
export type TaxonomyData = z.infer<typeof TaxonomyDataSchema>;
