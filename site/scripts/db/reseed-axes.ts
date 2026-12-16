/**
 * reseed-axes.ts — fold ONLY the DB-owned side axes (license, DOI, related DOIs, SuperSeries
 * membership, and curated entries' own accessions and data links) from their committed inputs
 * into the NDJSON, without going through `db:bootstrap`.
 *
 *   NODE_OPTIONS='--experimental-sqlite --no-warnings' pnpm --dir site db:reseed-axes
 *
 * Why this exists (issue #100): `db:bootstrap` re-derives EVERYTHING from the canonical
 * Markdown — including `item_topics` (from keyword classifiers, which overwrites the
 * topics `db:add` assigned from a descriptor) and catalog `ordinal`s. So using bootstrap
 * to fold a new license or DOI silently reverts curated topics and renumbers ordinals.
 *
 * This command instead materializes the committed NDJSON as-is and re-runs the axis
 * seeders (idempotent UPDATEs keyed by url / ds: id), then exports. The diff is confined
 * to `license` / `doi` (and their `_source`), `related_dois` on catalog + dataset_entries,
 * `accessions` and `data_links` on dataset_entries, `subseries` on dataset_rows, and `species` on both — topics,
 * ordinals, and all Markdown are untouched. This is the fold step for the license, DOI,
 * subseries, species and entry-deposit curation workflow (see the `caail-db-authoring` skill).
 *
 * Keep this list in step with `reseedAxes` below. It has already gone stale once: the
 * subseries axis was added to the clear-and-reseed while three separate comments and the
 * CLI's own output still said "license + DOI only", which is precisely the drift class
 * CLAUDE.md names as this repo's most expensive recurring defect.
 *
 * The testable core (`reseedAxes`) takes an already-imported DB and is side-effect-free;
 * the NDJSON write happens only under the isMain CLI guard.
 */

import { fileURLToPath } from 'node:url';
import { importNdjson, exportNdjson, exitOnRefusal, NDJSON_DIR, type Db } from './lib.js';
import { describeStamp, stampAfterWriting } from './corpus-stamp.js';
import { seedLicenses, seedDois, seedRelatedDois, seedAccessions, seedDataLinks, seedSubseries, seedSpecies } from './seed.js';

export interface ReseedSummary {
  licenses: { auto: number; manual: number };
  dois: { manual: number };
  relatedDois: { rows: number };
  accessions: { rows: number };
  dataLinks: { rows: number };
  subseries: { rows: number };
  species: { rows: number };
}

/**
 * Re-seed the license + DOI axes onto an already-imported DB. In-place, returns counts.
 *
 * Clears the side-axis columns first, THEN re-seeds. This makes a reseed a pure
 * function of the current committed inputs (`licenses-manual.json` + `license-cache.json`
 * + `dois-manual.json` + `dois-related.json` + `dataset-accessions.json` + `dataset-data-links.json` + `subseries.json` + `dataset-species.json`), so removing a manual
 * override reconciles — the underlying seeders only UPDATE keys still present, so without the clear a
 * retracted value would persist stale (the DB here is already populated, unlike the
 * fresh rows `db:bootstrap` seeds onto). Every license/DOI is reproducible from those
 * inputs (DOIs are all `manual`; licenses are `manual` or the auto SPDX cache), so the
 * clear loses nothing and stays a no-op on a clean tree.
 */
export function reseedAxes(db: Db): ReseedSummary {
  db.exec(
    'UPDATE catalog SET license=NULL, license_source=NULL, doi=NULL, doi_source=NULL, related_dois=NULL;' +
      'UPDATE dataset_entries SET license=NULL, license_source=NULL, doi=NULL, doi_source=NULL, related_dois=NULL, accessions=NULL, data_links=NULL, species=NULL;' +
      'UPDATE dataset_rows SET subseries=NULL, species=NULL;',
  );
  const licenses = seedLicenses(db);
  const dois = seedDois(db);
  const relatedDois = seedRelatedDois(db);
  const accessions = seedAccessions(db);
  const dataLinks = seedDataLinks(db);
  const subseries = seedSubseries(db);
  const species = seedSpecies(db);
  return { licenses, dois, relatedDois, accessions, dataLinks, subseries, species };
}

function main(): void {
  const db = importNdjson(NDJSON_DIR);
  const { licenses, dois, relatedDois, accessions, dataLinks, subseries, species } = reseedAxes(db);
  exportNdjson(db, NDJSON_DIR);
  db.close();
  console.log(
    `db:reseed-axes — folded side axes into NDJSON: ` +
      `licenses ${licenses.manual} manual + ${licenses.auto} auto (GitHub SPDX); ` +
      `dois ${dois.manual} manual; related-doi sets ${relatedDois.rows}; ` +
      `entry accession sets ${accessions.rows}; entry data-link sets ${dataLinks.rows}; subseries sets ${subseries.rows}; dataset species sets ${species.rows}.`,
  );
  console.log(
    `  Only the side-axis columns change (license, doi, related_dois on catalog + ` +
      `dataset_entries; accessions and data_links on dataset_entries; subseries on dataset_rows; species on both); topics + ordinals are left intact. ` +
      `Review the diff, run pnpm --dir site parse, and commit the NDJSON with its input file(s), the corpus ` +
        `stamp and what parse changed under site/public/.`,
  );
  // The reseed changes the NDJSON without a db:emit after it (these columns are not in the
  // Markdown), so it stamps here (corpus-stamp.ts).
  try {
    console.log(`db:reseed-axes ${describeStamp(stampAfterWriting(NDJSON_DIR, 'db:reseed-axes wrote the NDJSON'))}`);
  } catch (err) {
    exitOnRefusal(err);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
