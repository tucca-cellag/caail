---
name: caail-db-authoring
description: Use when adding, editing, or removing a paper, software tool, database, dataset inventory row, curated dataset entry (atlas/GEM/reference), or field report in CAAIL. The structured catalog is authored in an in-repo SQLite DB (issue #78) and the canonical Markdown (Papers.md, Software.md, Databases.md, FieldReports.md, and the Datasets/*.md inventory tables + curated ### entries) is generated from it. Covers the edit-DB → export → emit → check → commit workflow. The DB-era successor to hand-editing the matrix and catalog files. While new items are paused until CAAIL v2, adding is refused; editing still works.
---

# Authoring CAAIL's structured catalog via the SQLite DB

> **New items are paused until CAAIL v2.** Do not add a paper, tool, database, dataset row
> or curated dataset entry, by `db:add` or by adding a row to the NDJSON, and do not add a
> study to a Data on request list either. While the pause holds, `db:add` refuses every
> descriptor and writes nothing. Edits to existing items (descriptions, licences, DOIs,
> corrections) still work through the full procedure below, and the pause does not stop
> `db:remove`.
> CI refuses a pull request that adds an item or a Data on request study to the NDJSON,
> however it got there (`db:check-new-items` in `lint-papers.yml`; an entry added to the
> Markdown alone fails the sync guard instead). A correction that adds an id declares it in
> a commit trailer, one per new id: a split of a held item into two, which keeps the held
> item, as `Splits: <new id> from <held id>`; a re-mint of an id that `CLAUDE.md` sanctions
> repairing, or of a Data on request study's DOI, which drops the old one, as
> `Re-mints: <new id> from <old id>`. Each is refused in the other's state, so name the act
> the change makes. Each held item may be named once, and neither trailer names a paper id
> or adds a new item. Merge such a branch with a merge commit or by rebase: a squash can
> rewrite the trailer away, and the push run on `main` then fails once, after the id has
> already landed.

## Overview

CAAIL's **structured catalog** is authored in an in-repo SQLite database and **generated**
back to Markdown. It covers the `Papers.md` matrix + references, the `Software.md` and
`Databases.md` entries, the `FieldReports.md` entries, and the `Datasets/*.md` inventory
tables + curated `### …` entries (featured atlases, GEMs, reference entries). The DB is the source of truth;
those Markdown regions are derived and must not be hand-edited: `db:emit` regenerates them,
so a hand edit is not safe, and the CI sync guard fails on the drift. The PreToolUse hook
(`.claude/hooks/block-generated-edits.py`) refuses some hand edits to the generated catalog
files. Its docstring and `MARKERS` say which, and what gets past it; the sync guard is what
catches the rest.

The DB is **authoring-time only** — it never runs in the deploy build. `pnpm build` still
parses the committed Markdown into `data/*.json`. This skill is the *workflow* for changing
the catalog; it does not restate schema rules — `CLAUDE.md` (the "SQLite authoring backend"
section + the `Papers.md` schema) is the source of truth for those.

Editorial **prose** (page intros, `## Category definitions`, group intros, dataset
narrative, `## Further reading`, the `> Note` blockquotes) stays hand-authored — `db:emit`
preserves it verbatim from the file. Only the structured blocks are regenerated. The
non-catalog files (`OtherResources.md`, `ReferenceWorks.md`, `AwesomeLists.md`, `Funding.md`,
`ResearchAreas/`, `Talks.md`, `Primers/`) are not DB-owned; edit them directly.

The mechanical steps are scripted; the judgment — which cells a paper belongs in, how to
classify a tool, whether a citation is faithful — is not, and is where it goes wrong. Route
every new/changed entry through the read-only reviewer subagents (`caail-citation-reviewer`,
`caail-claim-reviewer`, `caail-classification-reviewer`) before commit, exactly as the
Markdown-era workflow did.

**Describe papers in CAAIL's own words.** Every entry body, summary, curated description and
Data on request statement says what a paper says in CAAIL's own words, and quotes no sentence or
phrase from it. Two exemptions: a paper's title stays verbatim (in a citation or a Study cell), and
a paper's own name for its method, model or dataset may appear as a name. A paraphrase says no more
than the paper does.

## What lives where

| Content | `items.type` | frozen id | detail table(s) | generated file |
| --- | --- | --- | --- | --- |
| Paper (primary + review) | `paper` | `paper:N` (N = next ref id) | `papers`, `matrix_cells` | `Papers.md` |
| Software tool | `software` | `sw:<slug>` | `catalog` | `Software.md` |
| Database / lookup resource | `database` | `db:<slug>` | `catalog` | `Databases.md` |
| Dataset inventory row | `dataset` | `ds:<slug>` | `dataset_rows` | `Datasets/<page>.md` |
| Dataset curated entry (atlas / GEM / reference) | `dataset` | `ds:<slug>` | `dataset_entries` | `Datasets/<page>.md` |
| Study with data on request (not a dataset) | none (not an item) | none (keyed by DOI) | `datasets_on_request` | `Datasets/<page>.md` (`## Data on request`) |
| Field report (one edition) | `report` | `report:<slug>` | `reports` | `FieldReports.md` (see **Field reports** below) |
| Topic (subject tag) | `topic` | `topic:<slug>` | `topics`, `item_topics`, `aliases` | — (surfaced as card chips + the `/topics/` hub) |

A `dataset` item is an inventory row **or** a curated entry, never both (they share the `ds:` id
namespace; `db:check` enforces exactly-one). A curated entry is any `### …` heading outside
`## Complete data inventory` — the featured atlases + GEMs (class pages) and every reference-page
entry. It carries `section` + `kind` (atlas/gem/other); its `url` is nullable (unlinked GEM headings).
Entries are topic-tagged, rendered as `.ds-card`s with chips on `/datasets/<page>/`, and appear as
linkable items in the `/topics/` hub; inventory rows stay count-only.

**A study whose data are shared only on request** gets no inventory row or entry. If its own data
availability statement says the data are available on request, add it to the page's **Data on
request** list: one line in `site/db/ndjson/datasets_on_request.ndjson` with `doi` (bare, lowercase),
`page` (any dataset page but `Benchmarks`), `study` (title, then `(Author et al. YEAR)`), `statement`
(one short line in CAAIL's own words saying what the paper's statement says, such as "Data shared by
the corresponding author on reasonable request.", never a quotation of it; the page shows it unquoted)
and `ordinal` (its place in its own page's table, counting from 0; renumber only that page's later
rows, as `db:bootstrap` would, or `db:check` fails), then `db:emit`, `db:check` and `db:verify`. The
page renders the statement as Markdown while the API serves it as stored, so `db:check` refuses one
whose rendered text would differ from its words, whatever the syntax (emphasis or a tag, for example;
a bare URL, email address or `&` is fine), one that starts or ends with whitespace, and one that
holds any quote mark apart from an apostrophe or prime after a letter or digit (`authors'`,
`article's`, `5' end`, `3′-UTR`). `statementRendersAsStored` and `QUOTATION_MARKS` in `check.ts` are
the exact rules. The site also
curls quotes and dashes on every page, which changes glyphs, not words, and is not checked. The
words are CAAIL's, so write them without such syntax. These rows are not items, so
`db:add` and `db:remove` do not handle them; deleting a line and re-emitting removes the study, and
removing a page's last one removes its section. Read the paper's own statement (verify-citations),
never a summary of it, and then say what it says in CAAIL's words, no more.

**Licenses** are a coarse DB-owned tier axis (permissive/copyleft/restricted/unknown), NOT a table:
`catalog` + `dataset_entries` carry `license` + `license_source` (`auto`|`manual`). Like topics they
are DB-only (not in Markdown) and fold into the site JSON; the tier is derived at parse. To set one:
add a curator override to `site/scripts/db/licenses-manual.json` (catalog by url, datasets by ds: id;
`manual` wins over the GitHub-SPDX `license-cache.json`) then fold with **`db:reseed-axes`**, OR run
the opt-in `db:fetch-licenses` (GITHUB_TOKEN) to refresh the auto SPDX cache then `db:reseed-axes`.
**Never guess a license** — GitHub NOASSERTION and unverified data-use terms stay `unknown`. A reseed
reconciles adds, edits, and removals; `db:check` flags a manual override url that resolves to no entry
(a typo'd key is otherwise a silent no-op). Surfaced as a corner badge, the `/licenses/` hub, and the
catalog tier facet.

**DOIs & citation counts** are a second DB-owned axis, structured exactly like licenses. `catalog` +
`dataset_entries` carry `doi` + `doi_source` (`manual` = curator-verified; `auto` reserved). DB-only
(not in Markdown). To attach a DOI: add the tool/dataset's **associated-publication** DOI to
`site/scripts/db/dois-manual.json` (catalog by url, datasets by `ds:` id), then fold with
**`db:reseed-axes`**; papers need no entry (their DOI comes from the citation `raw`). **Verify every DOI against its source** before
adding it (Crossref title/author/year) — never guess; an entry with no genuine associated publication
stays blank. The OpenAlex `cited_by_count` is refreshed by the opt-in `pnpm --dir site fetch:citations`
(the same script now gathers catalog/dataset DOIs and selects `cited_by_count`) and folded at parse by
`citation-counts.ts`; the count is derived, never stored. `db:check` guards `doi_source` and manual-key
resolution. Surfaced as a "cited by N" badge on every card, the `/citations/` hub, and the catalog
"Most cited" facet. A coarse popularity signal, not a quality measure.

**A Zenodo DOI needs its record type recorded.** Whether an item's DOI names the item itself
(`doiRelation: own`) or a document about it (`publication`) is read from its registrant
(`site/scripts/parser/doi-relation.ts`), except that a Zenodo DOI on a catalog item or curated
entry is read by its record's Zenodo resource type, since Zenodo mints DOIs for software
documentation and reports as well as deposits (tucca-cellag/caail-planning#760). After adding or
changing one, run the opt-in `pnpm --dir site fetch:zenodo-types` and commit
`site/scripts/parser/zenodo-types.json` with the entry: `pnpm parse`, `db:check` and `pnpm test`
all refuse a Zenodo DOI with no recorded type. Where Zenodo cannot answer for a DOI (one that is
no `zenodo.<record>` DOI, or a record id it answers 404 to), record the type by hand in that file,
read from the record itself; the fetch keeps a type recorded that way.

For a **versioned resource** that publishes a paper per release (STRING, UniProt, KEGG, …), list its
**sibling version DOIs** in `site/scripts/db/dois-related.json` (catalog by url, datasets by `ds:` id →
array of bare DOIs, excluding the primary) so the badge SUMS `cited_by_count` across all of them (#102).
Folded into a `related_dois` column by `db:reseed-axes`; the badge then shows a `∑` marker + a
"summed across N papers" tooltip, still linking to the current (primary) paper. **Only include papers
describing the SAME resource** (verify each names it); `db:check` guards format, key resolution, and
no-overlap-with-primary. Re-run `fetch:citations` after adding related DOIs so their counts are cached.

A **curated dataset entry's own repository deposits** go in `site/scripts/db/dataset-accessions.json`
(`{ "datasets": { "ds:…": ["PRJEB…", …] } }`, bare accessions, primary first, never reused data),
since an entry has no Data cell. Folded into the `accessions` column by `db:reseed-axes` and served as
the entry's `accessions` in `api/datasets.json`. `db:check` refuses an unknown key, a value outside
`ACCESSION_SOURCE`'s families, a repeat, a value the entry's heading or description does not name, and a
column that no longer matches the file. A deposit with
no accession in those families (a Zenodo record, a code repository holding the data, or an accession
the families leave out, such as an SRA run or a CNGB project) goes in
`site/scripts/db/dataset-data-links.json` instead, same shape, as its http(s) link (a DOI as its
`https://doi.org/` link), folded into `data_links` and served as `dataLinks`. `db:check` refuses there a
link to a paper's DOI, one naming an accession of those families (list it in `dataset-accessions.json`), and
one repeating the entry's `doi` or heading link, as well as the same unknown-key, repeat and stale-column cases.

A dataset's **species** is recorded in `site/scripts/db/dataset-species.json` (by `ds:` id, a non-empty list of
keys of `site/scripts/db/species.json`, a group before the species within it: `["fish", "atlantic salmon"]`), never by
its page, which is a whole class of animal. Folded into the `species` column of both dataset tables by
`db:reseed-axes`. Every dataset on a class page, inventory row or curated entry, has one. `db:check` refuses a missing
one, a column that differs from the file, a list with no species of its own class page (or not opening with the page's
group), and an inventory row whose Species cell and list disagree; `db:add` takes the list as the descriptor's `species`
and `db:remove` deletes the key, so neither needs this file edited by hand. `db:check`
only warns on a name `species.json` lacks, which is the prompt to add its entry (its page, NCBI Taxonomy
taxa, and the scientific and common names a search uses, read from NCBI rather than from memory). `species.ts` has the
rules an entry is held to.

Topics are **two-tier**: a fixed 7-**theme** backbone + earned **fine tags** (each `tier='tag'` under
one `theme_slug`; theme and tag slugs share one namespace, so they must be disjoint). When tagging an
item, prefer an existing fine tag; mint a new fine tag only when ≥3 items cluster under it (curator
sign-off), and add new themes rarely and deliberately (they're defined in `Taxonomy.md`). `db:check`
guards the tiers.

IDs are **frozen**: assigned once, stored, and never changed on rename (a rename keeps the
id; that's the point). Paper ids reuse the numeric public anchor and are **never renumbered**
(the matrix and external bookmarks point at them). New paper = `max(ref_id) + 1`.

## Quick path — adding or removing one item

For a straight **add** or **remove**, use the one-command helpers (they assign the frozen
id, insert/delete correctly, run the guards, and regenerate NDJSON + Markdown). While new
items are paused (the note at the top), `db:add` refuses every descriptor; the pause does
not stop `db:remove`. `db:remove` has no case yet for field reports or curated dataset
entries, and fails on both with a foreign-key error (see Field reports):

```
pnpm --dir site db:add <descriptor.json>   # add a paper / tool / database / dataset row (refuses while new items are paused)
pnpm --dir site db:remove <id>             # e.g. sw:oldtool, paper:123 (paper ids retired)
```

Descriptor examples (see `ItemAdd` in `site/scripts/db/mutate.ts`):

```json
{ "type": "database", "name": "RefMet", "url": "https://…", "group": "Pathways, Metabolism & Metabolic Models",
  "body": "Summary: …", "topics": ["metabolic-modeling"] }
{ "type": "paper", "raw": "Author, A. (2026). Title. *Journal*. https://doi.org/…", "label": "Author 2026",
  "cells": [{ "method": "Deep Learning", "area": "Media Optimization" }], "topics": ["media-optimization"] }
```

Then **review the diff and commit the Markdown, the NDJSON, `site/db/corpus-stamp.json` and
`site/db/id-map.json` if it changed, together** (both helpers re-stamp the NDJSON and id map after writing).
The method/area/topic must
already exist (adding a new matrix row/column is a deliberate act — define it in `Taxonomy.md`
+ `Papers.md` first). For anything beyond a plain add/remove (editing an existing entry,
re-tagging, corrections), use the full procedure below.

## Procedure (full — for edits, corrections, bulk changes)

1. **Materialize the DB from the committed source** (the `.db` is gitignored):
   ```
   pnpm --dir site db:build      # site/db/ndjson/*.ndjson -> site/caail.db
   ```
2. **Make the change** — in the DB (`sqlite3 site/caail.db`) or, for a one-line change, by
   editing `site/db/ndjson/<table>.ndjson` directly and skipping to step 4. Skip step 3 on
   that route: `db:export` rewrites every NDJSON file from `caail.db`, which does not hold
   the edit, so it would revert it with no error. While new items
   are paused (the note at the top), only changes to held items belong here: the **Add …**
   bullets below wait for v2, whether the insert is made in the DB or in the NDJSON.
   - **Add a paper:** insert `items('paper:N','paper','N')` + `papers(...)` with the full
     citation markdown (including the `<a id="N">N</a>` anchor) in `raw`, `code_url`/`data_url`
     if present; then insert its `matrix_cells` rows (one per method×area cell). **The matrix
     rows and the reference must change together** — the #1 CAAIL error. A primary paper must
     appear in ≥1 cell; a Review/Perspective goes in a non-`References` section and gets no cell.
   - **Add a tool/database:** insert `items` + `catalog(name,url,grp,body_md,ordinal)`; `name`
     is the inline markdown of the H3 link text, `body_md` the entry body.
   - **Add a curated dataset entry:** insert `items('ds:<slug>','dataset',…)` + `dataset_entries`
     with `page` (basename, e.g. `Birds`), `section` (its H2), `kind` (atlas/gem/other),
     `heading_md` (raw H3 after `### `), `body_md`, and nullable `url`. Its `ds:` slug must not
     collide with any inventory row (`db:check` enforces a `dataset` item is in exactly one table).
     On a class page it also needs its species: add its key to `site/scripts/db/dataset-species.json`
     (the species paragraph above says what the list holds), and after `db:export` run
     `db:reseed-axes` to fold it into the NDJSON, or `db:check` refuses the entry.
   - **Tag topics:** insert `item_topics(item_id, topic_id)` (multi-tag is allowed and
     encouraged); add a new `topics` row + `aliases` if the subject is new.
3. **Export the DB back to NDJSON** (the tracked source):
   ```
   pnpm --dir site db:export     # site/caail.db -> site/db/ndjson/*.ndjson
   ```
4. **Regenerate the canonical Markdown:**
   ```
   pnpm --dir site db:emit       # NDJSON -> Papers.md / Software.md / Databases.md / FieldReports.md / Datasets/*.md
   ```
   `db:emit` also re-stamps the NDJSON and id map: `site/db/corpus-stamp.json` holds the corpus date the
   agent API and `llms.txt` carry, with a hash of the NDJSON and the id map, and is rewritten, dated today
   (UTC), whenever that hash no longer matches.
5. **Gate before commit** (all must pass):
   ```
   pnpm --dir site db:check      # id/RI integrity + matrix↔ref reachability + #81 column drift + corpus stamp
   pnpm --dir site db:verify     # round-trip: emitted Markdown re-parses to identical models
   pnpm --dir site lint:papers   # matrix↔reference integrity on the emitted Papers.md
   pnpm --dir site test          # parser vitest suite
   pnpm --dir site parse         # regenerate data/*.json + the agent API + llms.txt, dated by the stamp
   ```
   `parse` reads the stamp in the working tree, so running it before the commit is right: commit
   what it changes under `site/public/api/`, `site/public/setup.md` and `site/public/llms.txt`.
6. **Review the judgment**, then **commit the Markdown, the NDJSON, the stamp and the regenerated
   API together** in one commit
   (`git diff -- Papers.md site/db/ndjson` should be internally consistent). Conventional
   scopes: `papers`, `software`, `databases`, `data`/`datasets`. No AI attribution in CAAIL
   commits/PRs.

## Field reports

`FieldReports.md` is DB-owned in the same way. Each `###` entry is one edition of a report: a
row of `site/db/ndjson/reports.ndjson` with a `report:<slug>` id. `db:emit` writes each entry
back from its row's `heading_md` and `body_md`, matching the Nth `###` in the file to the Nth
row by `ordinal`, and passes everything else through from the file: the page intro, and each
series' `##` heading and intro. `pnpm parse` builds `api/reports.json` from the same rows.

To change an existing report, take either route in the procedure above: run `db:build`, edit
`caail.db`, then `db:export` and `db:emit`; or edit `reports.ndjson`, then `db:emit` alone. Then run the step 5
gates, and commit `FieldReports.md`, `reports.ndjson`, the stamp and what `parse` changed under
`site/public/` (`api/reports.json` among them) together. Two values are stored twice, and
nothing checks that the copies agree, so change both:

- **The edition.** `edition_label` and `edition_sort` are columns, and they are also the
  `*Edition <label>, published <sort>.*` line that leads `body_md`. The columns are what
  `api/reports.json` serves and what decides which edition of a series is current; the line
  is what `FieldReports.md` shows. What a valid pair is, and what a series may not hold, is
  `EDITION_SORT_RULE` in `site/scripts/parser/reports.ts`; `db:check` and `parse` both
  refuse data that breaks it.
- **The heading.** `title` and `url` are what `api/reports.json` serves; `heading_md` is what
  `db:emit` writes.

Three changes are not column edits. Raise them rather than improvising one:

- **Moving a report to another series.** `series_slug` is never emitted; the `##` a report sits
  under comes from the file.
- **Adding a report or a new edition.** It is a new item, paused like every other until v2.
  `db:add` does not handle reports either, and `db:emit` stops when `reports.ndjson` and
  `FieldReports.md` disagree on how many reports there are.
- **Removing a report.** `db:remove` has no case for reports: it fails on a foreign-key error
  and writes nothing. Deleting the row from `reports.ndjson` by hand instead stops `db:emit` on
  the same count check.

## Known pitfalls

| Pitfall | Reality |
| --- | --- |
| Hand-editing `Papers.md` / `Software.md` / `Databases.md` / `FieldReports.md` structured content | It's DB-owned: `db:emit` regenerates it, so a hand edit is not safe, and it fails the CI sync guard. Edit the DB. The PreToolUse hook (`.claude/hooks/block-generated-edits.py`) refuses only some such edits, and its docstring says which, so its silence is not permission. |
| Committing NDJSON without running `db:emit` | The CI sync guard (`git diff --exit-code`) fails: committed Markdown must equal the emit output. |
| Committing Markdown and NDJSON in separate commits | They move together — NDJSON is the source, Markdown is derived from it. |
| Changing the NDJSON and leaving the corpus stamp behind | `pnpm parse` and `db:check` refuse a stamp whose hash no longer matches, naming `db:stamp`. Since `pnpm build` runs `parse`, a stale stamp that reached main would fail the Pages deploy until re-stamped, deliberately, rather than publish a date belonging to another corpus. Every db command that writes the NDJSON re-stamps when it finishes, and so does `db:emit`; after a hand edit with no emit, or any hand edit to `site/db/id-map.json`, run `db:stamp`. Merging main into a branch when both changed the corpus conflicts on the stamp, and on the API files and `llms.txt` that carry its date: take either side of each, run `db:stamp --redate`, which dates the merged corpus today even when one side's stamp still matches (as it can when that side's NDJSON contains the other's), then `pnpm --dir site parse`, and commit all of them. The one exception: when the merged NDJSON and id map are both identical to main's, restore main's stamp (`git checkout origin/main -- site/db/corpus-stamp.json`) instead of re-dating, since the same corpus keeps its stamp and the order guard refuses it under another date. |
| Reverting a corpus commit | The revert restores the earlier stamp along with the earlier NDJSON, so the hash matches and `db:check` passes, but the corpus date goes back to the day that earlier state was stamped. `lint-papers.yml`'s corpus-stamp order guard (`db:check-stamp-order`) refuses most such reverts, and a stamp dated in the future; what exactly it refuses is in `check-stamp-order.ts`'s header, deliberately not restated here. Re-date a revert whether or not it would be refused: `db:stamp --redate`, which dates it today, then `pnpm --dir site parse`, and commit both with the revert. The exception is a revert that leaves the NDJSON and the id map identical to main's, such as a branch undoing its own corpus commit before it merges: restore main's stamp (`git checkout origin/main -- site/db/corpus-stamp.json`) instead. The same command repairs a future-dated stamp. |
| Editing `caail.db` but forgetting `db:export` | The `.db` is gitignored; only the NDJSON is tracked. Export or the change is lost. |
| Editing the NDJSON directly, then running `db:export` | `db:export` rewrites every NDJSON file from `caail.db`, which does not hold the edit, so the edit is reverted with no error and `db:emit` then regenerates unchanged Markdown. After a direct NDJSON edit, run `db:emit` alone. |
| Renumbering / reusing a `paper:N` id | Frozen and permanent (matrix links + external bookmarks). New paper = `max(ref_id)+1`; a removed paper's id is retired, not reused. |
| Adding a reference without a matrix cell (or a cell without the reference) | Same-commit rule; `db:check` reachability + `lint:papers` catch it. |
| Re-listing the matrix method rows in prose | They drift (see #81). The live set is `Papers.md`; only the columns are enumerated + guarded, and `db:check` asserts that list — so don't write the column *count* here either, it goes stale the next time one is added or retired. |
| Adding a paper without re-running `pnpm --dir site fetch:authors` | The new paper has no record in `author-cache.json`, so its shared-author joins use `surname\|first-initial` alone and can join a different person with the same surname and initial. `pnpm --dir site test` fails (and `pnpm parse` lists the paper) until the cache covers every paper with a DOI; one with no DOI can have no record and always joins by name. A DOI neither Crossref nor DataCite holds is recorded as `none` by the fetch, which satisfies the test, and `pnpm parse` lists it: check it for a typo. Re-run the fetch and commit the cache with the paper. |
| Running `db:bootstrap` to fold a new license/DOI | Bootstrap re-derives topics from classifiers (reverting `db:add` curation) and renumbers ordinals (#100). Use `db:reseed-axes` for the license/DOI fold; reserve `db:bootstrap` for a full canonical-Markdown re-import. |

## CLI reference

```
pnpm --dir site db:add <file>  # add one item from a JSON descriptor (mutate -> check -> emit); refuses while new items are paused
pnpm --dir site db:remove <id> # remove one item by frozen id (paper ids retired)
pnpm --dir site db:bootstrap   # one-time / re-import: canonical Markdown -> DB -> NDJSON
pnpm --dir site db:build       # NDJSON -> caail.db (materialize for editing/querying)
pnpm --dir site db:export      # caail.db -> NDJSON (after editing the DB)
pnpm --dir site db:reseed-axes # fold license/DOI from *-manual.json into NDJSON (safe; topics/ordinals intact)
pnpm --dir site db:emit        # NDJSON -> canonical Markdown (regenerate), then re-stamp the NDJSON and id map
pnpm --dir site db:stamp       # re-stamp site/db/corpus-stamp.json alone (after a hand edit or a merge; --redate after a revert)
pnpm --dir site db:check       # integrity + drift guards (incl. license provenance and the corpus stamp)
pnpm --dir site db:verify      # round-trip fidelity oracle (re-parse == identical model)
pnpm --dir site db:fetch-licenses  # OPT-IN, networked: refresh the GitHub-SPDX license cache
```

All are Node-22-only and set `--experimental-sqlite` internally. Run `source ~/.nvm/nvm.sh &&
nvm use 22` first if the shell defaults to an older Node, or, in a worktree-isolated session that
refuses `source`, put Node 22 first on `PATH` as `CLAUDE.md`'s Node bullet says.
