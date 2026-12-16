/**
 * id-map-api.ts (parser): the id map, served as `site/public/api/id-map.json`.
 *
 * `site/db/id-map.json` (id-map.ts) records item ids v1 served that no longer name a current item:
 * retired, renamed or a duplicate. An id it lacks is not evidence about what became of it. An agent
 * that recorded such an id needs to find out what became of it, and the agent API is where it
 * looks, so `pnpm parse` serves the map there beside the other files, with the `corpusDate` every
 * one of them carries. The corpus stamp hashes the map when it exists (`STAMPED_BESIDE` in
 * corpus-stamp.ts), so that date moves when the map does.
 *
 * What is served, and why in this form:
 *
 *   - Each entry carries every field the id map's schema holds, in that schema's order. `successor`
 *     is null on a retired entry rather than absent, so one shape reads every kind; `crossType` is
 *     present only where the entry sets it, as in the file, since its absence is what says the
 *     successor keeps the type.
 *   - The entries are sorted by `v1Id`, compared by UTF-16 code unit, so the served order does not
 *     depend on the order the file happens to be written in, and the order is the one
 *     the served text states. The sort is stable, so two entries with one v1Id (which db:check
 *     refuses) keep their file order.
 *   - They sit under `items`, in an object, so another key can be added beside it later without
 *     renaming this one.
 *
 * The entries come from `readIdMap`, which throws, naming the file and every problem, when the
 * file cannot be read or parsed or any entry breaks the schema, so parse never publishes part of
 * the map. An absent file is an empty list, served as `items: []`. The rules that compare the
 * entries with each other and with the item registry (`idMapProblems`) need the DB, which parse
 * does not load; db:check runs them, in `lint-papers.yml` on any change under `site/db/`.
 *
 * The served text is written here once and reused: `ID_MAP_ITEMS_NOTE` in the file,
 * `ID_MAP_SUMMARY`, `ID_MAP_DESCRIPTION` and `ID_MAP_RESPONSE` in openapi.json, `ID_MAP_USE` in
 * index.json. None of it says how much of v1 the map covers, and each but the summary says an id
 * missing from the map is not evidence about what became of it, as the query skill and llms.txt
 * say where they name the map; the summary says the ids are the recorded ones. id-map-api.test.ts
 * holds those, and that every backticked word is a key the file serves or a kind.
 */

import type { IdMapEntry } from '../db/id-map.js';
import type { ApiIdMapItemSchema, ApiIdMapSchema } from './types.js';
import type { z } from 'zod';

/** The served file's name, under the agent API's directory. */
export const ID_MAP_API_FILE = 'id-map.json';

/** What each field of an entry holds, shared by the note in the file and the OpenAPI description. */
const FIELDS =
  '`kind` says what happened to the id: `retired`, the item left CAAIL and nothing replaces it; ' +
  '`renamed`, the same item is now held under the id in `successor`; `duplicate`, the id was a second ' +
  'one for an item CAAIL holds under `successor`. `successor` is null on a retired entry. `crossType` ' +
  'is present, set to true, only where the successor is an item of another type. `doi`, `url` and ' +
  "`title` are the item's own, so it can be recognised if it turns up again; `reason` says briefly why " +
  'the id changed, and `date` is the day it changed.';

/** The order the entries are served in, as the served text states it. */
const ORDER = 'sorted by `v1Id` in character-code order';

/** What a reader may not conclude from an id the map lacks, said by every text here but the summary. */
const MISS = 'an id missing from the map is not evidence about what became of it';

/** The endpoint's summary in openapi.json: too short for `MISS`, so it says the ids are the recorded ones. */
export const ID_MAP_SUMMARY = 'Version 1 item ids recorded as no longer naming a current item';

/** The description of the endpoint's response in openapi.json. */
export const ID_MAP_RESPONSE = `${ID_MAP_SUMMARY}; ${MISS}.`;

/** The note served in the file, beside the entries it explains. */
export const ID_MAP_ITEMS_NOTE =
  'Each entry records an item id that version 1 of this API served and that no longer names a current ' +
  `item; ${MISS}. ${FIELDS} Entries are ${ORDER}.`;

/** The endpoint's description in openapi.json. */
export const ID_MAP_DESCRIPTION =
  `Entries under \`items\`, ${ORDER}, each recording an item id that version 1 of this API served and ` +
  `that no longer names a current item; ${MISS}. ${FIELDS}`;

/** The endpoint's line in index.json's `endpoints`. */
export const ID_MAP_USE =
  'Item ids that version 1 of this API served, recorded as no longer naming a current item, each with what ' +
  'happened to it (`kind`), the id that holds the item now where it lives on (`successor`), and the ' +
  `item's own DOI, URL and title. Look an id up here when one you recorded no longer resolves; ${MISS}. ` +
  '`itemsNote` says what each field holds.';

/** One served entry. */
export type ApiIdMapItem = z.infer<typeof ApiIdMapItemSchema>;

/** Code-unit order, the same on every machine, unlike `localeCompare`. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The served id map for `entries` (as `readIdMap` returns them), dated `corpusDate`: every entry
 * with every field the schema holds, sorted by `v1Id`, under `items`. Writes nothing.
 */
export function buildIdMapApi(entries: readonly IdMapEntry[], corpusDate: string): z.infer<typeof ApiIdMapSchema> {
  const items: ApiIdMapItem[] = [...entries]
    .sort((a, b) => byCodeUnit(a.v1Id, b.v1Id))
    .map((e): ApiIdMapItem => {
      const fields = { v1Id: e.v1Id, doi: e.doi, url: e.url, title: e.title, reason: e.reason, date: e.date };
      return e.kind === 'retired'
        ? { kind: e.kind, ...fields, successor: null }
        : { kind: e.kind, ...fields, successor: e.successor, ...(e.crossType === true ? { crossType: true as const } : {}) };
    });
  return { corpusDate, itemsNote: ID_MAP_ITEMS_NOTE, items };
}
