/**
 * id-map-kinds.ts: the kinds an entry of the id map (`site/db/id-map.json`) can be, in a module
 * that imports nothing.
 *
 * id-map.ts reads them from here, and so does the agent API's schema for the served id map
 * (`ApiIdMapItemSchema` in parser/types.ts). types.ts is loaded by site pages as well as by the
 * parser, so it cannot import id-map.ts, whose reader brings the DB layer with it. Keeping the
 * list here lets both name the kinds from one place rather than each typing its own.
 */

/** The kinds whose item lives on under another id, so whose entry names a successor. */
export const MOVED_KINDS = ['renamed', 'duplicate'] as const;

/** The kinds an entry can be. */
export const ID_MAP_KINDS = ['retired', ...MOVED_KINDS] as const;
