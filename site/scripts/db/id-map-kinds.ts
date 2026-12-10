/**
 * id-map-kinds.ts: the kinds an entry of the id map (`site/db/id-map.json`) can be, the form of its
 * one-line fields, and the map's file name, in a module that imports nothing.
 *
 * id-map.ts reads them from here, and so does the agent API's schema for the served id map
 * (`ApiIdMapItemSchema` in parser/types.ts). types.ts is loaded by site pages as well as by the
 * parser, so it cannot import id-map.ts, whose reader brings the DB layer with it. Keeping them
 * here lets both name the kinds and the form from one place rather than each typing its own.
 *
 * The file name is here for the same reason: the corpus stamp (corpus-stamp.ts) hashes the map
 * and needs only its name, which it should not load the reader, zod and the parser behind it to
 * read.
 */

/** The kinds whose item lives on under another id, so whose entry names a successor. */
export const MOVED_KINDS = ['renamed', 'duplicate'] as const;

/** The kinds an entry can be. */
export const ID_MAP_KINDS = ['retired', ...MOVED_KINDS] as const;

/** The form of an entry's `title` and `reason`: non-empty, one line, no space at either end. */
export const ONE_LINE = /^\S(?:.*\S)?$/;

/** The id map's file name. It sits in `site/db/`, beside the `ndjson/` directory. */
export const ID_MAP_FILE = 'id-map.json';
