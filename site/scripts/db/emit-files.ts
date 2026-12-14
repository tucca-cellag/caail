/**
 * emit-files.ts — write the DB-owned canonical Markdown back to the repo from a DB.
 * `emitAll` is the reusable core (used by db:emit, db:add, db:remove); the CLI
 * rebuilds the DB from committed NDJSON and calls it. This is the authoring
 * "regenerate" step (and the cutover step): after editing the DB, refresh the
 * Markdown, then commit the NDJSON + Markdown diff together, with the corpus stamp the
 * CLI refreshes. The CI sync guard runs db:emit and asserts `git diff` is empty
 * (committed Markdown must match the DB).
 *
 *   NODE_OPTIONS='--experimental-sqlite --no-warnings' pnpm --dir site db:emit
 */

import { writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { INVENTORY_PAGES, REFERENCE_PAGES, BENCHMARKS_PAGE } from '../parser/datasets.js';
import { exitOnRefusal, importNdjson, NDJSON_DIR, REPO_ROOT, type Db } from './lib.js';
import { describeStamp, stampAfterWriting } from './corpus-stamp.js';
import { emitPapersFile, emitCatalogFile, emitDatasetPage, emitReportsFile } from './emit.js';
import { extractInventory, extractDatasetEntries, extractOnRequest, refuseStrayInventory, refuseUnlistedOnRequest } from './extract.js';

/**
 * Write every DB-owned canonical file from `db`. Returns the repo-relative paths.
 * `root` defaults to the repo root; it's injectable so tests can run against a fixture
 * dir. Each emit computes its string (and throws on a bad state) BEFORE its `writeFileSync`,
 * and Papers.md is emitted first — so a failure writes nothing, which is why
 * `checkAndRegenerate` (regenerate.ts, the db:add / db:remove tail) calls emitAll BEFORE
 * exportNdjson (a throw can't desync NDJSON vs Markdown).
 */
export function emitAll(db: Db, root: string = REPO_ROOT): string[] {
  // Compute EVERY file's content first — any emitter that throws (a bad state) aborts here,
  // before a single write — then write them all. So a failure genuinely leaves nothing on
  // disk (not just when the failing emitter happens to run first), which is why
  // `checkAndRegenerate` (regenerate.ts) runs emitAll before exportNdjson: a throw can't
  // desync NDJSON vs Markdown.
  // A Data on request section on a page that carries none (Benchmarks, which is emitted
  // below, or an unlisted page) stops the emit rather than being deleted with no word, and so
  // does an inventory table on a page outside INVENTORY_PAGES, whose rows the emit would drop.
  refuseUnlistedOnRequest(root, 'db:emit');
  refuseStrayInventory(root, 'db:emit');
  const files: Array<{ rel: string; text: string }> = [
    { rel: 'Papers.md', text: emitPapersFile(db, join(root, 'Papers.md')) },
    { rel: 'Software.md', text: emitCatalogFile(db, join(root, 'Software.md'), 'software') },
    { rel: 'Databases.md', text: emitCatalogFile(db, join(root, 'Databases.md'), 'database') },
  ];
  // FieldReports.md is a single DB-owned file at the repo root (tucca-cellag/caail-planning#331). Guarded by
  // existsSync — like the dataset pages, not unconditional like the three above — so an
  // early repo state (or a checkout predating the file) degrades gracefully instead of
  // throwing on a missing source; once committed it is always present and always emitted.
  const reportsSrc = join(root, 'FieldReports.md');
  if (existsSync(reportsSrc)) {
    files.push({ rel: 'FieldReports.md', text: emitReportsFile(db, reportsSrc) });
  }
  // Mirror seed.ts's ENTRY_PAGES exactly (incl. BENCHMARKS_PAGE) so a page that ever gains
  // H3 entries can't be seeded-but-never-emitted (which would pass the sync guard for the
  // wrong reason).
  for (const page of [...INVENTORY_PAGES, ...REFERENCE_PAGES, BENCHMARKS_PAGE]) {
    const src = join(root, 'Datasets', `${page}.md`);
    if (existsSync(src) && isDbOwnedDatasetPage(db, src, page)) {
      files.push({ rel: `Datasets/${page}.md`, text: emitDatasetPage(db, src, page) });
    }
  }
  for (const f of files) writeFileSync(join(root, f.rel), f.text);
  return files.map((f) => f.rel);
}

/**
 * Whether db:emit owns any part of an existing dataset page. An inventory table or curated
 * `### …` entries make it so, which is why reference pages (entries only) are emitted too.
 * So does a Data on request list (tucca-cellag/caail-planning#750), whether the DB holds rows
 * for the page (so a page with nothing else gains its section) or the page still shows a
 * section (so removing its last row removes the section).
 */
export function isDbOwnedDatasetPage(db: Db, src: string, page: string): boolean {
  // The DB lookup first: it costs no parse of the page.
  return db.prepare('SELECT 1 FROM datasets_on_request WHERE page=? LIMIT 1').get(page) !== undefined
    || Boolean(extractInventory(src)) || extractDatasetEntries(src).length > 0
    || extractOnRequest(src) !== null;
}

/**
 * The CLI also stamps the NDJSON and id map (corpus-stamp.ts) after the emit, since db:emit is the
 * last step of every edit flow, a hand edit to the NDJSON included. `emitAll` itself does not:
 * tests call it on fixtures, and the stamp is about the NDJSON and id map, not the Markdown.
 */
function main(): void {
  const written = emitAll(importNdjson());
  console.log(`db:emit wrote ${written.length} canonical files from the DB:`);
  for (const f of written) console.log(`  ${f}`);
  try {
    console.log(`db:emit ${describeStamp(stampAfterWriting(NDJSON_DIR, 'db:emit wrote the canonical Markdown'))}`);
  } catch (err) {
    exitOnRefusal(err);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
