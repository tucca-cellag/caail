/**
 * item-ids.ts: the item types and the prefix each type's ids carry, as one source of truth.
 *
 * An item's id is its type's prefix, a colon, and its slug (`sw:alphafold`, `paper:249`). The
 * map was typed in three places (db:check's id-format rule, the id map's type rule, and a test)
 * and they had already diverged: one lacked `topic`. Import these rather than retyping them.
 * `schema.sql`'s `items.type` CHECK lists the same types; item-ids.test.ts holds the two equal in
 * both directions.
 *
 * No imports, so the parser can use it without loading the DB.
 */

/** Item type to the prefix its ids carry. */
export const ITEM_PREFIX = {
  paper: 'paper',
  software: 'sw',
  database: 'db',
  dataset: 'ds',
  report: 'report',
  topic: 'topic',
} as const;

export type ItemType = keyof typeof ITEM_PREFIX;

/**
 * Prefix to the item type it names: `ITEM_PREFIX` read the other way. A Map, not an object, so a
 * prefix such as `constructor` finds nothing rather than a property every object inherits.
 */
export const TYPE_OF_PREFIX: ReadonlyMap<string, ItemType> = new Map(
  Object.entries(ITEM_PREFIX).map(([type, prefix]) => [prefix, type as ItemType]),
);

/** The type an id's prefix names, or undefined when it has no colon or an unknown prefix. */
export function itemTypeOf(id: string): ItemType | undefined {
  const colon = id.indexOf(':');
  return colon < 0 ? undefined : TYPE_OF_PREFIX.get(id.slice(0, colon));
}
