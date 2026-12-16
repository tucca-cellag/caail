/**
 * add-item.ts (db:add) — add one item to the catalog from a JSON descriptor.
 * New items are paused until CAAIL v2, and until then db:add refuses every descriptor
 * (NEW_ITEMS_PAUSED below). Otherwise it rebuilds the DB from committed NDJSON, inserts
 * the item (auto frozen-id), runs the integrity guards, and — only if clean — writes the
 * updated NDJSON + canonical Markdown and stamps the NDJSON and id map. Review the diff and
 * commit them together.
 *
 *   NODE_OPTIONS='--experimental-sqlite --no-warnings' pnpm --dir site db:add <descriptor.json>
 *
 * Descriptor shape: see ItemAdd in mutate.ts. Examples:
 *   { "type":"software", "name":"CameoPy", "url":"https://…", "group":"Metabolic Modeling & Strain Design", "body":"Summary: …", "topics":["metabolic-modeling"] }
 *   { "type":"paper", "raw":"Author, A. (2026). Title. *Journal*. https://doi.org/…", "label":"Author 2026", "cells":[{"method":"Deep Learning","area":"Media Optimization"}] }
 */

import { readFileSync } from 'node:fs';
import { exitOnRefusal, importNdjson, RefusalError, runsAsMain } from './lib.js';
import { addItem, type ItemAdd } from './mutate.js';
import { checkAndRegenerate, type Regenerated, type RegeneratePaths } from './regenerate.js';

/**
 * New items are paused until CAAIL v2. Every item db:add can create is new, since `addItem`
 * mints a frozen id no held item has: a paper gets the ref id after every held and retired
 * one, and every other type a slug `nextFreeId` keeps clear of every id in `items` and every
 * v1Id the id map lists. So while the pause holds, db:add refuses every descriptor, first,
 * through `assertAddsOpen`: `main` before it reads the descriptor file, and `dbAdd` before it
 * reads the NDJSON or validates the descriptor. Held items still change through the edit flow
 * (db:build, edit, db:export, db:emit), which this does not touch, and db:remove is unaffected.
 *
 * db:check-new-items, the CI guard on every other way a new key reaches the NDJSON, reads
 * this constant too. The hand-written statements of the pause (the notes opening the
 * caail-db-authoring and zotero-to-caail-sync skills, and CONTRIBUTING.md's pull-request
 * route) are held to it by add-item.test.ts, so lifting it means removing them in the same
 * change.
 */
export const NEW_ITEMS_PAUSED = true;

export const NEW_ITEMS_PAUSED_MESSAGE =
  'db:add: new items are paused until CAAIL v2, so nothing was added or written. ' +
  'Edits to existing items still work: pnpm --dir site db:build, change the item in the DB, ' +
  'then db:export, db:emit, db:check and db:verify (the caail-db-authoring skill has the full flow). ' +
  'db:remove still works.';

/** Throws the pause message while new items are paused: the one place the code reads the flag. */
export function assertAddsOpen(): void {
  if (NEW_ITEMS_PAUSED) throw new RefusalError(NEW_ITEMS_PAUSED_MESSAGE);
}

/**
 * Add one item and regenerate. Returns the frozen id it assigned, the canonical files it wrote
 * and the passing checks' warnings. Throws, writing nothing, while new items are paused and when
 * a guard fails.
 */
export function dbAdd(spec: ItemAdd, paths: RegeneratePaths = {}): { id: string } & Regenerated {
  assertAddsOpen();

  const db = importNdjson(paths.ndjsonDir);
  // The same root the checks below read, so the new id keeps clear of that root's id map.
  const id = addItem(db, spec, paths.root);
  const species = spec.type === 'dataset' ? { id, species: spec.species } : undefined;
  return { id, ...checkAndRegenerate(db, `db:add: integrity check failed after adding ${id}`, paths, species) };
}

function main(): void {
  let result: { id: string } & Regenerated;
  try {
    assertAddsOpen();
    const file = process.argv[2];
    if (!file) throw new RefusalError('usage: db:add <descriptor.json>');
    result = dbAdd(JSON.parse(readFileSync(file, 'utf-8')) as ItemAdd);
  } catch (err) {
    exitOnRefusal(err);
  }
  console.log(`Added ${result.id}. Regenerated ${result.written.length} canonical files + NDJSON, and stamped it and any id map.`);
  for (const w of result.warnings) console.log(`warning: ${w}`);
  console.log(
    'Review the diff, run pnpm --dir site parse, then commit the Markdown, the NDJSON, ' +
      'site/db/corpus-stamp.json, site/scripts/db/dataset-species.json for a dataset, and what parse changed ' +
      'under site/public/ together.',
  );
}

if (runsAsMain(import.meta.url)) main();
