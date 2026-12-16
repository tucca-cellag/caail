/**
 * bootstrap.ts — one-time (and re-runnable) ETL: canonical Markdown -> in-memory
 * SQLite -> committed NDJSON source. This is how the DB is first populated from the
 * hand-authored files, and how the NDJSON is regenerated if the canonical files are
 * re-imported. After bootstrap the NDJSON (site/db/ndjson/) is the source of truth.
 *
 *   NODE_OPTIONS='--experimental-sqlite --no-warnings' pnpm --dir site db:bootstrap
 */

import { join } from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { buildPapersModel } from '../parser/papers.js';
import { openDb, exportNdjson, exitOnRefusal, RefusalError, runsAsMain, REPO_ROOT, NDJSON_DIR, type Db } from './lib.js';
import { describeStamp, stampAfterWriting } from './corpus-stamp.js';
import { extractCatalogEntries, extractReports } from './extract.js';
import { reservedRefs, stillLiveProblem, type IdMapRef } from './id-map.js';
import { seedPapers, seedCatalog, seedReports, seedDatasets, seedOnRequest, seedTopics, seedLicenses, seedDois, seedRelatedDois, seedAccessions, seedDataLinks, seedSubseries, seedSpecies } from './seed.js';

/**
 * Refuse when the v1Id of any of `refs`, the id map's entries (`reservedRefs`), is still an id in
 * the committed `items.ndjson` under `dir`, which the bootstrap is about to replace. The map says
 * each of those ids has left or moved, yet the corpus still holds it, so one of the two is wrong:
 * an entry written before its item was removed or moved, or a mistyped v1Id. Seeding on would not
 * say so. A slugged item under a reserved id is minted a suffixed id instead (`report:x` becomes
 * `report:x-2`), so a public id is renamed with the bootstrap exiting 0 and db:check passing; a
 * tagged one fails later in `preserveCuratedItemTopics` as an unrelated-looking "vocabulary
 * drift". Names every such entry, in the map's order, each with the fix db:check's `notLive` rule
 * gives for its kind (`stillLiveProblem`). An absent `items.ndjson` (a first import) holds nothing
 * to compare.
 */
export function refuseStillLiveV1Ids(refs: readonly IdMapRef[], dir: string = NDJSON_DIR): void {
  const path = join(dir, 'items.ndjson');
  if (refs.length === 0 || !existsSync(path)) return;
  const committed = new Set(
    readFileSync(path, 'utf-8').split('\n').filter((line) => line.trim())
      .map((line) => (JSON.parse(line) as { id: string }).id),
  );
  const live = refs.filter((r) => committed.has(r.v1Id));
  if (!live.length) return;
  throw new RefusalError(
    `No id was minted: the id map lists ${live.length === 1 ? 'a v1Id' : `${live.length} v1Ids`} that ${path} still ` +
      `holds as ${live.length === 1 ? 'a live item' : 'live items'}. A bootstrap now would mint such an item a new id, ` +
      'renaming an id v1 serves, or keep an id the map says has left or moved, so resolve each first:\n' +
      live.map((r) => `  - ${stillLiveProblem(r)}`).join('\n'),
  );
}

/**
 * Preserve retired paper-id tombstones across a re-bootstrap. They aren't in the
 * canonical Markdown (a removed paper leaves no trace there), so re-deriving from the
 * files alone would silently drop them and let a removed anchor be reused — regressing
 * the retired-id guarantee. Fold the committed tombstone NDJSON back in.
 */
export function preserveRetiredPaperIds(db: Db, dir: string = NDJSON_DIR): number {
  const path = join(dir, 'retired_paper_ids.ndjson');
  if (!existsSync(path)) return 0;
  const text = readFileSync(path, 'utf-8').trim();
  if (!text) return 0;
  const ins = db.prepare('INSERT OR IGNORE INTO retired_paper_ids(ref_id) VALUES(?)');
  let n = 0;
  for (const line of text.split('\n')) { ins.run((JSON.parse(line) as { ref_id: number }).ref_id); n += 1; }
  return n;
}

/**
 * Preserve curated item↔topic tags across a re-bootstrap (#100 option b). `seedTopics`
 * re-derives every assignment from keyword classifiers, but the committed
 * `item_topics.ndjson` is authored by `db:add` (descriptor topics) and is the source of
 * truth once the DB exists — so a plain re-derive silently reverts that curation (e.g.
 * `sw:bridgedb` flipping metabolic-modeling -> ai-methods-tooling). When a committed file
 * is present, REPLACE the classifier-derived assignments with it (the committed tags win);
 * on a genuine first import (no committed file) keep the classifier output as the seed. The
 * topic *vocabulary* (themes + fine tags) is always freshly created by seedTopics either way.
 *
 * Replacement is scoped PER COMMITTED ITEM (not a whole-table wipe): the committed tags win
 * for items the curator has tagged, while an item ABSENT from the snapshot — e.g. a new
 * `db:add` entry without explicit topics — keeps its classifier-derived seed instead of being
 * silently zeroed. Every committed tag is validated against the freshly seeded vocabulary +
 * items BEFORE any mutation (a tag referencing an unknown topic/item — vocabulary drift since
 * it was written — fails loudly, leaving the DB untouched), and the replace runs inside a
 * savepoint. An empty/absent file is a genuine first import and keeps the classifier seed
 * (never wipe on an empty or corrupt snapshot). Returns the number of tags restored.
 */
export function preserveCuratedItemTopics(db: Db, dir: string = NDJSON_DIR): number {
  const path = join(dir, 'item_topics.ndjson');
  if (!existsSync(path)) return 0;
  const text = readFileSync(path, 'utf-8').trim();
  if (!text) return 0;
  const topicIds = new Set((db.prepare("SELECT id FROM items WHERE type='topic'").all() as { id: string }[]).map((r) => r.id));
  const itemIds = new Set((db.prepare('SELECT id FROM items').all() as { id: string }[]).map((r) => r.id));

  // Parse + validate the whole snapshot BEFORE touching the table (no half-applied state).
  const byItem = new Map<string, string[]>();
  const bad: string[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue; // tolerate a stray blank line (e.g. a hand-resolved merge)
    const r = JSON.parse(line) as { item_id: string; topic_id: string };
    if (!itemIds.has(r.item_id) || !topicIds.has(r.topic_id)) { bad.push(`${r.item_id} -> ${r.topic_id}`); continue; }
    (byItem.get(r.item_id) ?? byItem.set(r.item_id, []).get(r.item_id)!).push(r.topic_id);
  }
  if (bad.length) {
    throw new Error(
      `preserveCuratedItemTopics: ${bad.length} committed tag(s) reference an unknown item/topic ` +
        `(vocabulary drift?): ${bad.slice(0, 5).join('; ')}`,
    );
  }

  db.exec('SAVEPOINT preserve_item_topics');
  try {
    const del = db.prepare('DELETE FROM item_topics WHERE item_id=?');
    const ins = db.prepare('INSERT INTO item_topics(item_id,topic_id) VALUES(?,?)');
    let n = 0;
    for (const [itemId, topics] of byItem) {
      del.run(itemId); // replace only THIS item's tags — items absent from the snapshot are untouched
      for (const t of topics) { ins.run(itemId, t); n += 1; }
    }
    db.exec('RELEASE preserve_item_topics');
    return n;
  } catch (e) {
    db.exec('ROLLBACK TO preserve_item_topics');
    db.exec('RELEASE preserve_item_topics');
    throw e;
  }
}

/**
 * Preserve curator-minted TOPIC VOCABULARY across a re-bootstrap (tucca-cellag/caail-planning#339). `seedTopics`
 * creates only the classifier backbone (THEMES + the FINE_TAGS list in seed.ts), but a curator
 * mints FINE TAGS directly into the committed `topics.ndjson` via db:add (e.g.
 * `comparative-study` from tucca-cellag/caail-planning#293, `cryopreservation` from tucca-cellag/caail-planning#292). Those are the source
 * of truth once the DB exists, yet a fresh bootstrap re-derives the vocabulary from seed.ts
 * alone, so `preserveCuratedItemTopics` then THREW: its committed item→topic tags referenced
 * topics the re-seeded vocabulary did not contain, and bootstrap aborted before writing
 * anything. That made db:bootstrap — the documented full-reimport tool — unrunnable.
 *
 * Fold the curator-minted FINE TAGS the seed lacks back in — INSERT-only. seedTopics owns the
 * seeded tags: their attributes come from seed.ts's FINE_TAGS, so this deliberately does NOT
 * overwrite an existing seeded tag from committed, which would silently discard a seed.ts edit
 * on re-bootstrap (seed and committed for a SEEDED tag are expected to agree; a divergence is a
 * seed-vs-NDJSON bug, not something to resolve silently here). Themes are likewise not folded:
 * they are the fixed backbone, `seedTopics` creates all of them, and `db:check` asserts the
 * theme set is exactly the seed's (checkTopicTiers) and seed == committed (the seed-drift
 * guard) — so a committed theme the seed did NOT create must surface as a db:check failure, not
 * be silently accepted here.
 *
 * Runs AFTER seedTopics (so a folded tag's parent theme exists) and BEFORE
 * preserveCuratedItemTopics. A folded tag is validated: its parent theme must resolve to a real
 * theme, its slug must not collide with a theme slug (a clear message, mirroring seedTopics'
 * own guard, rather than a raw UNIQUE error), and its area_key must be null (area_key is a
 * theme-only column). An empty/absent file folds nothing (first import). Returns the count
 * inserted (the tags that would otherwise make the item-topic preserve throw).
 */
export function preserveCuratedTopics(db: Db, dir: string = NDJSON_DIR): number {
  const path = join(dir, 'topics.ndjson');
  if (!existsSync(path)) return 0;
  const text = readFileSync(path, 'utf-8').trim();
  if (!text) return 0;

  interface TopicRow { item_id: string; slug: string; label: string; tier: 'theme' | 'tag'; theme_slug: string | null; area_key: string | null; }
  const committed = text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as TopicRow);
  const tagSlugs = new Set((db.prepare("SELECT slug FROM topics WHERE tier='tag'").all() as { slug: string }[]).map((r) => r.slug));
  const themeSlugs = new Set((db.prepare("SELECT slug FROM topics WHERE tier='theme'").all() as { slug: string }[]).map((r) => r.slug));
  // Only tags the seed did not already create; a seeded tag stays seedTopics' (see docstring).
  const missing = committed.filter((t) => t.tier === 'tag' && !tagSlugs.has(t.slug));

  // Validate every candidate BEFORE inserting, collecting issues PER ROW so the reported count
  // is the number of bad tags, not the number of messages, and a duplicate slug within the file
  // fails here with the offending slug rather than as a raw UNIQUE error mid-insert.
  const badRows = new Set<string>();
  const problems: string[] = [];
  const seenSlugs = new Set<string>();
  for (const t of missing) {
    const issues: string[] = [];
    if (seenSlugs.has(t.slug)) issues.push('duplicate fine-tag slug in topics.ndjson');
    seenSlugs.add(t.slug);
    if (themeSlugs.has(t.slug)) issues.push('slug collides with a theme slug');
    if (!themeSlugs.has(t.theme_slug ?? '')) issues.push(`theme '${t.theme_slug}' is not a known theme`);
    if (t.area_key !== null) issues.push('carries an area_key (a theme-only column)');
    if (issues.length) { badRows.add(t.slug); problems.push(`${t.slug}: ${issues.join(', ')}`); }
  }
  if (badRows.size) {
    throw new Error(
      `preserveCuratedTopics: ${badRows.size} committed fine tag(s) are malformed or reference an ` +
        `unknown theme (vocabulary drift?): ${problems.slice(0, 5).join(' | ')}`,
    );
  }

  db.exec('SAVEPOINT preserve_topics');
  try {
    const insItem = db.prepare('INSERT OR IGNORE INTO items(id,type,slug) VALUES(?,?,?)');
    const insTopic = db.prepare("INSERT INTO topics(item_id,slug,label,tier,theme_slug,area_key) VALUES(?,?,?,'tag',?,?)");
    for (const t of missing) {
      insItem.run(t.item_id, 'topic', t.slug);
      insTopic.run(t.item_id, t.slug, t.label, t.theme_slug, t.area_key);
    }
    db.exec('RELEASE preserve_topics');
    return missing.length;
  } catch (e) {
    db.exec('ROLLBACK TO preserve_topics');
    db.exec('RELEASE preserve_topics');
    throw e;
  }
}

export function main(): void {
  const db = openDb(); // :memory:
  // The id map's entries, read once through the path db:check reads, before anything is seeded:
  // their v1 ids are the ones no minted id may take. A map that cannot be read refuses here, so
  // nothing is minted without the reservation db:add mints with, and so does a map listing an id
  // the committed NDJSON still holds, which the seed would otherwise rename.
  let reserved: Set<string>;
  try {
    const refs = reservedRefs(REPO_ROOT);
    reserved = new Set(refs.map((r) => r.v1Id));
    refuseStillLiveV1Ids(refs);
  } catch (err) {
    exitOnRefusal(err);
  }

  const papersPath = join(REPO_ROOT, 'Papers.md');
  const papers = buildPapersModel(papersPath);
  seedPapers(db, papers, papersPath);

  const sw = extractCatalogEntries(join(REPO_ROOT, 'Software.md'));
  const dbs = extractCatalogEntries(join(REPO_ROOT, 'Databases.md'));
  seedCatalog(db, sw, 'software', reserved);
  seedCatalog(db, dbs, 'database', reserved);

  // Field reports (tucca-cellag/caail-planning#331) — a single DB-owned file at the repo root. Guarded by
  // existsSync so a checkout predating the file still bootstraps.
  const reportsPath = join(REPO_ROOT, 'FieldReports.md');
  const reportCount = existsSync(reportsPath) ? seedReports(db, extractReports(reportsPath), reserved) : 0;

  const dsCounts = seedDatasets(db, reserved);
  seedOnRequest(db);
  seedTopics(db);
  const preservedTopics = preserveCuratedTopics(db);
  const preservedTags = preserveCuratedItemTopics(db);
  const retired = preserveRetiredPaperIds(db);
  const licenseSummary = seedLicenses(db);
  const doiSummary = seedDois(db);
  const relatedDoiSummary = seedRelatedDois(db);
  const accessionSummary = seedAccessions(db);
  const dataLinkSummary = seedDataLinks(db);
  const subseriesSummary = seedSubseries(db);
  const speciesSummary = seedSpecies(db);

  const counts = exportNdjson(db, NDJSON_DIR);

  console.log('CAAIL DB bootstrap — canonical Markdown -> SQLite -> NDJSON');
  console.log(`  papers        ${papers.references.length} refs, ${papers.cells.length} cells, ${counts.matrix_cells} citations`);
  console.log(`  software      ${sw.length} entries`);
  console.log(`  databases     ${dbs.length} entries`);
  console.log(`  field reports ${reportCount} entries`);
  console.log(`  datasets      ${counts.dataset_rows} inventory rows across ${Object.keys(dsCounts.rows).length} pages`);
  console.log(`  dataset entr. ${counts.dataset_entries} curated entries (atlases / GEMs / reference)`);
  console.log(`  on request    ${counts.datasets_on_request} studies whose data are shared only on request (not datasets)`);
  console.log(`  curated topics ${preservedTopics} minted fine tag(s) preserved from committed NDJSON`);
  // Counts derived from the exported rows, not the pre-fold seed summary, so the printed totals
  // match what actually landed in the NDJSON (curated tags folded in, curated item_topics preserved).
  console.log(
    `  topics        ${counts.topics} topics, ${counts.item_topics} item-topic tags ` +
      `(${preservedTags ? 'curated, preserved from committed NDJSON' : 'classifier-derived — first import'})`,
  );
  console.log(`  retired ids   ${retired} paper tombstone(s) preserved`);
  console.log(`  licenses      ${licenseSummary.manual} manual, ${licenseSummary.auto} auto (GitHub SPDX)`);
  console.log(`  dois          ${doiSummary.manual} manual (associated-publication DOIs)`);
  console.log(`  related dois  ${relatedDoiSummary.rows} sibling-version sets (#102)`);
  console.log(`  accessions    ${accessionSummary.rows} curated-entry accession sets (tucca-cellag/caail-planning#752)`);
  console.log(`  data links    ${dataLinkSummary.rows} curated-entry data-link sets (tucca-cellag/caail-planning#752)`);
  console.log(`  subseries     ${subseriesSummary.rows} SuperSeries member sets (tucca-cellag/caail-planning#226)`);
  console.log(`  species       ${speciesSummary.rows} dataset species sets (tucca-cellag/caail-planning#907)`);
  console.log(`  -> NDJSON written to ${NDJSON_DIR}`);
  try {
    console.log(`  ${describeStamp(stampAfterWriting(NDJSON_DIR, 'db:bootstrap wrote the NDJSON'))}`);
    console.log('  Then run pnpm --dir site parse, and commit the NDJSON, the stamp and what parse changed under site/public/.');
    console.log('  To undo a run made only as a check, restore site/db/ndjson and site/db/corpus-stamp.json together.');
  } catch (err) {
    exitOnRefusal(err);
  }
}

if (runsAsMain(import.meta.url)) main();
