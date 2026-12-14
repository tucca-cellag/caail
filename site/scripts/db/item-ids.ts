/**
 * item-ids.ts: the item types and the prefix each type's ids carry, and what is built from them:
 * the shape of an id v1 served (`V1_ID`) and the prefixes an id map successor carries
 * (`SUCCESSOR_PREFIXES`).
 *
 * An item's id is its type's prefix, a colon, and its slug (`sw:alphafold`, `paper:249`). This is
 * the one map db:check's id-format rule (`checkIntegrity`) and the id map (id-map.ts) read; they,
 * and a test, each used to type their own, and the copies had already diverged, one lacking
 * `topic`. `schema.sql`'s `items.type` CHECK lists the same types, and item-ids.test.ts holds the
 * two equal in both directions.
 *
 * It is not the only place a prefix is written. The minters in mutate.ts (`db:add`) and seed.ts
 * (`db:bootstrap`) still spell every prefix themselves. An item they mint under a prefix this map
 * does not give its type fails `checkIntegrity` after the fact: in `db:add`, which builds the item
 * in memory and runs the checks before it emits, exports or stamps anything (and mints nothing
 * while new items are paused), and in `db:check` after a bootstrap. A misspelt prefix in an id
 * they only refer to, such as the topic an item is tagged with, names no item instead: `db:add`
 * refuses it as an unknown topic, and the bootstrap's insert fails its foreign key. A few readers
 * in the parser and in site/src also spell catalog prefixes, and nothing holds those to this map.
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

/**
 * The id an item of `type` with local part `slug` must carry: its type's prefix, a colon, the
 * slug. Undefined for a type the schema does not have. This is db:check's id-format rule, which
 * holds every item in the registry to `id === itemIdOf(type, slug)`.
 */
export function itemIdOf(type: string, slug: string): string | undefined {
  return Object.hasOwn(ITEM_PREFIX, type) ? `${ITEM_PREFIX[type as ItemType]}:${slug}` : undefined;
}

/**
 * Whether `id` passes that same rule read from the id alone: the type its prefix names, with the
 * slug after the first colon, writes it back unchanged. The rule constrains the prefix and not the
 * slug, so this is true for any id with an item type's prefix.
 */
export function isItemId(id: string): boolean {
  const type = itemTypeOf(id);
  return type !== undefined && itemIdOf(type, id.slice(id.indexOf(':') + 1)) === id;
}

/**
 * The prefixes an id map successor may carry: every item type's but a topic's, since a topic is a
 * subject tag and holds no item. The id map (id-map.ts) names them in its message for a successor
 * that is not an item id, and the served id map's schema (`ApiIdMapItemSchema` in
 * parser/types.ts) builds its successor pattern from them, so the two name one list.
 */
export const SUCCESSOR_PREFIXES: readonly string[] = Object.entries(ITEM_PREFIX)
  .filter(([type]) => type !== 'topic')
  .map(([, prefix]) => prefix);

/** The prefixes of items with a slug a consumer may bookmark: every one but papers (numbered) and topics. */
export const SLUGGED_PREFIXES: readonly string[] = Object.entries(ITEM_PREFIX)
  .filter(([type]) => type !== 'paper' && type !== 'topic')
  .map(([, prefix]) => prefix);

/**
 * An id as v1 served it: the paper prefix and a ref id with no leading zero, or one of
 * `SLUGGED_PREFIXES` and a slug of lowercase letters and digits joined by single hyphens, which
 * is every form `slugify` mints. Topics are not items a consumer bookmarks, so a topic id is not
 * one. Built from `ITEM_PREFIX`, whose prefixes are lowercase letters, so none needs escaping.
 * The id map (id-map.ts) holds every `v1Id` to it, and the served id map's schema
 * (`ApiIdMapItemSchema` in parser/types.ts) reads it from here, which loads no DB.
 */
export const V1_ID = new RegExp(
  `^(?:${ITEM_PREFIX.paper}:[1-9]\\d*|(?:${SLUGGED_PREFIXES.join('|')}):[a-z0-9]+(?:-[a-z0-9]+)*)$`,
);
