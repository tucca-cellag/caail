-- CAAIL SQLite re-platform — production schema (issue #78).
--
-- The DB is the AUTHORING source of truth for CAAIL's structured catalog (papers +
-- matrix, software, databases, dataset inventory rows, topics). It is NOT in the
-- deploy build path: `pnpm build` still parses the committed, DB-generated canonical
-- Markdown. The git-tracked source is per-table PK-sorted NDJSON (site/db/*.ndjson);
-- site/caail.db is a gitignored build artifact rebuilt from the NDJSON.
--
-- Design: class-table inheritance. A thin universal `items` registry owns the
-- cross-cutting concerns (topic tagging, cross-content joins); one detail table per
-- content type FKs back to it. IDs are namespaced frozen slugs assigned once and
-- stored (papers keep their numeric public anchor as the local part). The DB stores
-- CONTENT only (raw citation markdown incl. the <a id> anchor, matrix cell membership,
-- entry body markdown, inventory cells); all derived fields (APA authors/year/title/
-- journal/doi, catalog summary/summaryHtml, slugs, methods/areas) are recomputed by
-- the existing parser at parse time, so the single source of truth stays the content.

PRAGMA foreign_keys = ON;

-- Universal item registry (class-table-inheritance parent) --------------------
CREATE TABLE items (
  id    TEXT PRIMARY KEY,   -- namespaced frozen slug: 'paper:249','sw:alphafold','db:geo','ds:cattlegtex','report:gfi-state-of-the-industry','topic:metabolic-modeling'
  type  TEXT NOT NULL CHECK (type IN ('paper','software','database','dataset','report','topic')),
  slug  TEXT NOT NULL       -- local part (numeric string for papers)
);

-- Papers detail ---------------------------------------------------------------
-- `raw` is the full citation markdown INCLUDING the <a id="N"> anchor; the APA
-- fields (authors/year/title/journal/doi) and the slug are DERIVED at parse time,
-- so they are not stored (single source of truth = raw).
CREATE TABLE papers (
  item_id         TEXT PRIMARY KEY REFERENCES items(id),
  ref_id          INTEGER NOT NULL UNIQUE,   -- numeric public anchor id (never renumbered)
  section         TEXT NOT NULL,             -- '## <section>' the ref lives under
  raw             TEXT NOT NULL,
  -- Verbatim run of the `> …` blockquote block(s) trailing this citation (Code / Data /
  -- Models / any label), stored whole so the emitter reproduces them in place. (Typed
  -- code_url/data_url only modelled two labels, so an unmodelled `> **Models**:` used to
  -- float onto the wrong paper on re-emit.) The site parser still derives codeUrl/dataUrl
  -- from the emitted Markdown, so this is content, not a duplicated derived field.
  blockquotes_md  TEXT,
  ordinal         INTEGER NOT NULL           -- document order (stable emit)
);

-- Retired paper ref_ids: a tombstone so a removed paper's numeric anchor is NEVER
-- reused (matrix links + external bookmarks point at ref_ids by number). `removeItem`
-- records the id here; the next `addItem` takes MAX over papers AND this table, so a
-- freed number can't be handed to a different paper. Reachability/emit ignore it.
CREATE TABLE retired_paper_ids (
  ref_id INTEGER PRIMARY KEY
);

-- Matrix axes -----------------------------------------------------------------
-- `header_md` is the raw linked markdown of the axis header/row-label, e.g.
-- '[Media Optimization](./Taxonomy.md#media-optimization)'. It is stored verbatim
-- because the parser's short `key` ('media') is not the Taxonomy.md anchor
-- ('media-optimization'), and method labels carry no key at all — so the emitter
-- cannot reconstruct the header links and must preserve them from source.
CREATE TABLE areas   (key   TEXT PRIMARY KEY, label TEXT NOT NULL, header_md TEXT NOT NULL, ordinal INTEGER NOT NULL);
CREATE TABLE methods (label TEXT PRIMARY KEY, header_md TEXT NOT NULL, ordinal INTEGER NOT NULL);

-- Matrix cell membership: one row per (method × area) citation, ordered within
-- the cell. A cell exists only when it cites >=1 ref.
CREATE TABLE matrix_cells (
  method   TEXT NOT NULL REFERENCES methods(label),
  area_key TEXT NOT NULL REFERENCES areas(key),
  ref_id   INTEGER NOT NULL REFERENCES papers(ref_id),
  label    TEXT NOT NULL,              -- link display text ('Ndahiro et al. 2025')
  ordinal  INTEGER NOT NULL,           -- global order (reproduces cell + within-cell order)
  PRIMARY KEY (method, area_key, ref_id)
);

-- Catalog detail (Software.md + Databases.md share one table; type on items) --
-- `heading_md` is the FULL raw H3 heading after '### ' (e.g. '[GNPS](url) (cross-listed)'),
-- emitted verbatim so trailing curator annotations survive; `name`/`url` are the parsed
-- link used for the frozen id + tally. `body_md` is the raw entry body; summary/summaryHtml
-- are DERIVED.
-- `license` is an SPDX-ish token or a curator's manual string; `license_source`
-- records provenance ('auto' = GitHub SPDX via db:fetch-licenses, 'manual' =
-- hand-verified). Both nullable (unknown = not detected). The coarse tier is DERIVED
-- at parse time (licenseTier), never stored. License is DB-only (like topics) — not
-- written into canonical Markdown — so it's surfaced only on the site.
-- `doi` is the DOI of the tool/resource's associated publication (curator-supplied);
-- `doi_source` records provenance ('manual' = hand-verified; 'auto' reserved for a
-- future resolver). Both nullable (unknown = no associated publication recorded). Like
-- license it is DB-only — never written to canonical Markdown — and is folded into the
-- site JSON at parse, where an OpenAlex `cited_by_count` is joined onto it for the
-- "cited by N" badge. The count itself is NOT stored (derived from the citation cache).
CREATE TABLE catalog (
  item_id        TEXT PRIMARY KEY REFERENCES items(id),
  name           TEXT NOT NULL,            -- inline markdown of the H3 link text (id/tally)
  url            TEXT NOT NULL,
  grp            TEXT NOT NULL,            -- H2 group label (seeds a topic via aliases)
  heading_md     TEXT NOT NULL,            -- full H3 heading source after '### '
  body_md        TEXT NOT NULL,
  license        TEXT,                     -- SPDX-ish token or manual string; NULL = unknown
  license_source TEXT CHECK (license_source IN ('auto','manual')),
  doi            TEXT,                     -- associated-publication DOI (bare); NULL = none recorded
  doi_source     TEXT CHECK (doi_source IN ('auto','manual')),
  related_dois   TEXT,                     -- JSON array of sibling version DOIs (bare) summed into the badge; NULL = none (#102)
  ordinal        INTEGER NOT NULL
);

-- Dataset inventory rows promoted to first-class records ----------------------
-- `subseries` records the MEMBER ACCESSIONS of a repository SuperSeries whose row
-- names only the parent (tucca-cellag/caail-planning#226). A GEO SuperSeries publishes one accession that
-- resolves to nothing analysable: GSE173199's row said "RNA-seq / serum-starvation
-- series", while the five-timepoint n=4 timecourse everyone actually wants is the
-- separate accession GSE173198. An agent could not reach it, so CAAIL answered worse
-- than a ten-minute GEO search. DB-only like license/doi/related_dois — never written
-- to canonical Markdown, folded into the site JSON at parse, where each member is
-- RESOLVED against the inventory so the row says which members are catalogued in
-- their own right and which are recorded here only.
CREATE TABLE dataset_rows (
  item_id    TEXT PRIMARY KEY REFERENCES items(id),
  page       TEXT NOT NULL,            -- class page ('Mammals')
  cells_json TEXT NOT NULL,            -- inventory-table row cells (ordered), JSON array of markdown strings
  subseries  TEXT,                     -- JSON array of member accessions (bare, uppercase); NULL = not a SuperSeries (tucca-cellag/caail-planning#226)
  species    TEXT,                     -- JSON array of species values, the species vocabulary's keys (tucca-cellag/caail-planning#907)
  ordinal    INTEGER NOT NULL
);

-- Curated dataset entries (the `### …` featured atlases / GEMs / reference
-- entries under a NON-inventory section) promoted to first-class, tagged records.
-- Catalog-shaped, but `url` is nullable (a GEM heading like '### iES1300 — …'
-- carries no link) and it adds `section` (enclosing H2) + `kind`. `heading_md` is
-- the full raw H3 source after '### ' (emitted verbatim, same GNPS fidelity lesson
-- as catalog); `name`/`url` are the parsed link (or heading text) for the id + join.
-- A `dataset` item lives in EITHER dataset_rows OR dataset_entries (never both) —
-- enforced app-side in check.ts (checkIntegrity), sharing the ds: id namespace.
CREATE TABLE dataset_entries (
  item_id    TEXT PRIMARY KEY REFERENCES items(id),
  name       TEXT NOT NULL,            -- inline markdown of the H3 link text, or the heading text when unlinked
  url        TEXT,                     -- H3 link target; NULL for unlinked GEM/reference headings
  page       TEXT NOT NULL,            -- dataset page basename ('Birds', 'HumanReference')
  section    TEXT NOT NULL,            -- enclosing H2 label ('Featured atlases')
  kind       TEXT NOT NULL CHECK (kind IN ('atlas','gem','other')),
  heading_md TEXT NOT NULL,            -- full H3 heading source after '### '
  body_md    TEXT NOT NULL,
  license        TEXT,                 -- data-use token / manual string; NULL = unknown
  license_source TEXT CHECK (license_source IN ('auto','manual')),
  doi            TEXT,                 -- associated-publication DOI (bare); NULL = none recorded
  doi_source     TEXT CHECK (doi_source IN ('auto','manual')),
  related_dois   TEXT,                 -- JSON array of sibling version DOIs (bare) summed into the badge; NULL = none (#102)
  accessions     TEXT,                 -- JSON array of the entry's own repository accessions (bare, primary first); NULL = none (tucca-cellag/caail-planning#752)
  data_links     TEXT,                 -- JSON array of the entry's own deposit links (http(s), primary first); NULL = none (tucca-cellag/caail-planning#752)
  species        TEXT,                 -- JSON array of species values, the species vocabulary's keys (tucca-cellag/caail-planning#907); NULL = none recorded
  ordinal    INTEGER NOT NULL          -- document order across all dataset pages
);

-- Studies whose data are shared only on request (tucca-cellag/caail-planning#750). They get
-- no inventory row or curated entry, so without this list a study cited nowhere else in
-- CAAIL would vanish from the library. Deliberately NOT items: no `items` row, no `ds:` id,
-- no topics and no part of `counts.datasets`, so nothing a consumer joins on can read an
-- on-request study as a held dataset. Keyed by the paper's DOI, so a study goes on one
-- page; `db:bootstrap` and `pnpm parse` refuse one listed on two. `db:emit` writes each
-- page's rows as the table under a `## Data on request` heading, which it creates just
-- before `## Further reading` and afterwards regenerates where it stands.
CREATE TABLE datasets_on_request (
  doi       TEXT PRIMARY KEY,          -- the paper's bare lowercase DOI
  page      TEXT NOT NULL,             -- dataset page basename ('Mammals', 'CHOReference')
  study     TEXT NOT NULL,             -- the Study cell: the study as a reader names it, with authors and year
  statement TEXT NOT NULL,             -- what the paper's data availability statement says, in CAAIL's own words, unquoted
  ordinal   INTEGER NOT NULL           -- place in its page's table, counting from 0
);

-- Field reports — recurring institutional state-of-field surveys (GFI State of the
-- Industry, the Rethink Priorities landscape report) promoted to first-class, queryable
-- records (tucca-cellag/caail-planning#331). Catalog-shaped and link-headed like `dataset_entries`: `heading_md`
-- is the full raw H3 source after '### ' (emitted verbatim, GNPS fidelity lesson) and
-- `body_md` the entry body; `title`/`url` are the parsed link (or heading text) for the id
-- and tally, and `url` is nullable (matching dataset_entries) for a future unlinked heading.
--
-- tucca-cellag/caail-planning#331 (T1) shipped the skeleton: the DB -> FieldReports.md -> reports.json pipeline
-- with content columns only. tucca-cellag/caail-planning#332 (T2) adds the series/recency model below. The
-- `license` / `doi` side axes remain a later slice.
--
-- Series / edition (T2): a report line that recurs annually is one SERIES with many
-- EDITIONS. `series_slug` groups the editions; it is NULL for a one-off. `edition_label`
-- is the human label ("2026") and `edition_sort` the sortable key that defines "latest"
-- (validity rules: seriesRecency in site/scripts/parser/reports.ts). Unlike license/doi
-- these are INTRINSIC CONTENT, stored AND emitted into the Markdown (the H2 series section
-- + an italic edition line), so a verbatim reader of llms-full.txt sees the grouping too. A
-- DB-only side axis would reach reports.json but be invisible there. The derived `current` / `supersededBy` /
-- `seriesEditions` are NOT stored: the parser computes them from max(edition_sort) per
-- series, so next year's edition self-demotes this year's with zero stored-flag edits.
CREATE TABLE reports (
  item_id       TEXT PRIMARY KEY REFERENCES items(id),
  title         TEXT NOT NULL,         -- inline markdown of the H3 link text (id/tally)
  url           TEXT,                  -- canonical report home; NULL for an unlinked heading
  series_slug   TEXT,                  -- groups editions of one recurring line; NULL = one-off
  edition_label TEXT NOT NULL,         -- human edition label, e.g. '2026'
  edition_sort  TEXT NOT NULL,         -- sortable latest-key; max wins (rules: parser/reports.ts seriesRecency)
  heading_md    TEXT NOT NULL,         -- full H3 heading source after '### '
  body_md       TEXT NOT NULL,         -- raw entry body (incl. the emitted italic edition line)
  ordinal       INTEGER NOT NULL       -- document order (stable emit)
);

-- Topic vocabulary — two-tier: a fixed backbone of `theme`s + earned fine `tag`s.
-- `slug` is UNIQUE across BOTH tiers (one namespace), so a theme and a tag can never
-- share a slug. A theme: tier='theme', theme_slug NULL, optional area_key. A fine tag:
-- tier='tag', theme_slug = its parent theme. The compound CHECK enforces that invariant.
CREATE TABLE topics (
  item_id    TEXT PRIMARY KEY REFERENCES items(id),   -- 'topic:metabolism-modeling'
  slug       TEXT NOT NULL UNIQUE,
  label      TEXT NOT NULL,
  tier       TEXT NOT NULL CHECK (tier IN ('theme','tag')),
  theme_slug TEXT REFERENCES topics(slug),            -- set iff tier='tag'
  area_key   TEXT REFERENCES areas(key),              -- set only on themes aligned to a matrix column
  CHECK ((tier='theme' AND theme_slug IS NULL) OR (tier='tag' AND theme_slug IS NOT NULL))
);

-- Many-to-many tagging (the multi-tag join #78 exists to enable) --------------
CREATE TABLE item_topics (
  item_id   TEXT NOT NULL REFERENCES items(id),
  topic_id  TEXT NOT NULL REFERENCES items(id),
  PRIMARY KEY (item_id, topic_id)
);

-- Alias map: existing per-type category string -> topic (auto-tag on ETL) -----
CREATE TABLE aliases (
  alias     TEXT PRIMARY KEY,          -- e.g. 'Metabolic Modeling & Strain Design'
  topic_id  TEXT NOT NULL REFERENCES items(id)
);
