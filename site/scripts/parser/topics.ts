/**
 * topics.ts — build the site's topic model from the committed topic NDJSON
 * (`site/db/ndjson/{topics,item_topics,items}.ndjson`), read offline like the
 * citation cache. `topicsByItemId` maps each content item to its topic refs (for
 * folding onto catalog/paper entries); `buildTopicsModel` builds the theme→tag tree
 * with per-content-type counts (for `topics.json`, the hub, and filters).
 *
 * A theme's count is over the UNION of items tagging the theme directly OR any of its
 * fine tags — deduped by item id, so an item tagging both a fine tag and its theme
 * counts once.
 *
 * Which content types the axis spans is TOPIC_CONTENT_TYPES (src/lib/topic-types.ts),
 * read by the counts and the orphan guard here and by every other surface of the axis.
 */

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toString as mdastToString } from 'mdast-util-to-string';
import { parseMarkdown } from './markdown.js';
import { TopicsDataSchema, type TopicRef, type TopicNode, type TopicsData } from './types.js';
import {
  TOPIC_CONTENT_TYPES,
  TOPIC_TYPE_KEYS,
  topicTypeOfId,
  type TopicCounts,
  type TopicType,
} from '../../src/lib/topic-types.ts';

const NDJSON_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'db', 'ndjson');

interface TopicRow { item_id: string; slug: string; label: string; tier: 'theme' | 'tag'; theme_slug: string | null; area_key: string | null; }
interface ItemTopicRow { item_id: string; topic_id: string; }
interface ItemRow { id: string; type: string; slug: string; }

function readNdjson<T>(name: string, dir: string = NDJSON_DIR): T[] {
  const p = join(dir, `${name}.ndjson`);
  if (!existsSync(p)) return [];
  const text = readFileSync(p, 'utf-8').trim();
  return text ? text.split('\n').map((l) => JSON.parse(l) as T) : [];
}

const topicRows = (dir: string): TopicRow[] => readNdjson<TopicRow>('topics', dir);
const topicById = (dir: string) => new Map(topicRows(dir).map((t) => [t.item_id, t]));

/**
 * Map every content item id → its topic refs (fine tag or theme + parent theme slug).
 * `ndjsonDir` defaults to the committed NDJSON; tests pass a fixture directory.
 */
export function topicsByItemId(ndjsonDir: string = NDJSON_DIR): Map<string, TopicRef[]> {
  const byId = topicById(ndjsonDir);
  const out = new Map<string, TopicRef[]>();
  for (const it of readNdjson<ItemTopicRow>('item_topics', ndjsonDir)) {
    const t = byId.get(it.topic_id);
    if (!t) continue;
    const ref: TopicRef = { slug: t.slug, label: t.label, theme: t.tier === 'tag' ? (t.theme_slug as string) : t.slug };
    const arr = out.get(it.item_id) ?? out.set(it.item_id, []).get(it.item_id)!;
    if (!arr.some((r) => r.slug === ref.slug)) arr.push(ref);
  }
  return out;
}

/**
 * Normalize a catalog entry name to the SAME plain text on both sides of the topic join.
 * The NDJSON `name` is `inlineMd` output (markdown-preserving: `` `code` ``, `*em*`,
 * `**strong**`, `~~del~~`, `![alt](src)`, …); the parser `name` is `mdastToString(link)`
 * (plain text). Re-parsing the name as markdown and flattening with `mdastToString` yields
 * the plain text either way — for EVERY inline construct `inlineMd` can emit (not just a
 * hand-picked marker set), so a formatted or badge-decorated link text can't key
 * differently and silently lose its topics. Intraword `_` stays literal (CommonMark).
 */
export function catalogNameKey(name: string): string {
  return mdastToString(parseMarkdown(name)).trim();
}

/**
 * A catalog topic lookup keyed on the ORDER-INDEPENDENT content triple `(type, url, name)`
 * (name normalized via `catalogNameKey`). `(type, url)` alone is not unique — two same-type
 * entries can share a URL (the GFI seafood databases) and would collapse onto one topic set
 * — but the name disambiguates (verified unique across all catalog rows). Being content-
 * based, it can't drift with row order, so it is immune to every db:add / db:remove /
 * empty-then-refilled-group sequence that broke the earlier positional joins. Cross-type
 * dual-listing (sw:gnps / db:gnps) is separated by the `type` component.
 */
export function catalogTopicLookup(): (type: 'software' | 'database', url: string, name: string) => TopicRef[] {
  const byId = topicsByItemId();
  const keyToId = catalogIdByJoinKey();
  return (type, url, name) => byId.get(keyToId.get(catalogJoinKey(type, url, name)) ?? '') ?? [];
}

/** The join key `catalogTopicLookup` uses, for building the guard's parsed-key set. */
export function catalogJoinKey(type: 'software' | 'database', url: string, name: string): string {
  return `${type}\x00${url}\x00${catalogNameKey(name)}`;
}

/**
 * Join key → frozen `sw:`/`db:` id, built once from the catalog NDJSON. The single
 * place the `item_id` prefix is turned back into a content type, so the topic lookup,
 * the orphan check and the id lookup below can't drift apart on it.
 */
function catalogIdByJoinKey(ndjsonDir: string = NDJSON_DIR): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of readNdjson<{ item_id: string; url: string; name: string }>('catalog', ndjsonDir)) {
    const type = r.item_id.startsWith('sw:') ? 'software' : r.item_id.startsWith('db:') ? 'database' : null;
    if (type) out.set(catalogJoinKey(type, r.url, r.name), r.item_id);
  }
  return out;
}

/**
 * Resolve a parsed catalog entry to its frozen `sw:`/`db:` id, or null when the entry
 * has no NDJSON row.
 *
 * Needed because the frozen id is DB-owned and appears nowhere in the canonical Markdown,
 * yet the site has to surface it: it is what a reader's correction report carries. It is
 * looked up on the SAME content triple as the topic join rather than guessed from the
 * slug, because `sw:${slug}` is not reliably the id — a dual-listed entry (`sw:gnps` /
 * `db:gnps`) shares a URL and only `(type, url, name)` separates the two.
 */
export function catalogItemIdLookup(): (
  type: 'software' | 'database',
  url: string,
  name: string,
) => string | null {
  const keyToId = catalogIdByJoinKey();
  return (type, url, name) => keyToId.get(catalogJoinKey(type, url, name)) ?? null;
}

/**
 * Every tagged item id that does NOT resolve to a parsed site entry (orphan). Papers
 * resolve by `paper:id`; a catalog item resolves iff its full join key `(type, url,
 * normalized-name)` — the SAME key `catalogTopicLookup` uses — appears in the parsed
 * catalog. (Checking the full key, not just the url, means a name that diverges between
 * the parser and the NDJSON fails the build loudly instead of silently losing its topics.)
 * A curated dataset entry (`ds:`) resolves by appearing in datasets.json; dataset
 * INVENTORY rows are exempt — they have no site JSON. A field report (`report:`) resolves
 * by appearing in reports.json. Drives the build guard.
 *
 * An id whose prefix names no content type on the axis is flagged, not skipped. Skipping
 * is how a `report:` tag once passed this guard unchecked: the guard's branches were typed
 * out per prefix, and an id matching none of them fell through every one.
 */
export function unresolvedTopicItems(
  resolved: {
    paperIds: Set<string>;
    catalogKeys: Set<string>;
    datasetEntryIds: Set<string>;
    reportIds: Set<string>;
  },
  ndjsonDir: string = NDJSON_DIR,
): string[] {
  const { paperIds, catalogKeys, datasetEntryIds, reportIds } = resolved;
  const idToKey = new Map([...catalogIdByJoinKey(ndjsonDir)].map(([k, id]) => [id, k]));
  const inventoryIds = new Set(readNdjson<{ item_id: string }>('dataset_rows', ndjsonDir).map((r) => r.item_id));
  const inCatalog = (id: string) => {
    const k = idToKey.get(id);
    return k !== undefined && catalogKeys.has(k);
  };
  const resolves: Record<TopicType, (id: string) => boolean> = {
    paper: (id) => paperIds.has(id),
    software: inCatalog,
    database: inCatalog,
    // A ds: tag resolves iff it is an inventory row (exempt) OR a datasets.json entry.
    dataset: (id) => inventoryIds.has(id) || datasetEntryIds.has(id),
    report: (id) => reportIds.has(id),
  };
  // A type added to TOPIC_CONTENT_TYPES with no resolver here would otherwise never be
  // checked, which is the gap this function exists to close.
  const unhandled = TOPIC_TYPE_KEYS.filter((t) => typeof resolves[t] !== 'function');
  if (unhandled.length > 0) {
    throw new Error(
      `topics: unresolvedTopicItems has no resolver for ${unhandled.join(', ')}. Add one for ` +
        'each content type in TOPIC_CONTENT_TYPES (src/lib/topic-types.ts).',
    );
  }
  const bad: string[] = [];
  for (const id of new Set(readNdjson<ItemTopicRow>('item_topics', ndjsonDir).map((r) => r.item_id))) {
    const type = topicTypeOfId(id);
    if (type === null || !resolves[type](id)) bad.push(id);
  }
  return bad;
}

/** Item types that are not content: a `topic:` row in items.ndjson is a topic itself. */
const NON_CONTENT_ITEM_TYPES = new Set(['topic']);

/**
 * Refuse a corpus holding an item the topic axis cannot place: a content type that
 * TOPIC_CONTENT_TYPES does not name, or an id without its type's prefix.
 *
 * The first is how field reports went uncounted. Their items and their tags were in the
 * NDJSON, and every count read past them, because each enumerated the types it knew and
 * dropped the rest without a word. The second keeps the list's prefixes honest: the orphan
 * guard reads an item's type off its prefix, so a wrong one there would misfile every id.
 */
function assertItemsOnAxis(items: ItemRow[]): void {
  const prefixOf = new Map<string, string>(TOPIC_CONTENT_TYPES.map((t) => [t.type, t.idPrefix]));
  const problems: string[] = [];
  for (const it of items) {
    if (NON_CONTENT_ITEM_TYPES.has(it.type)) continue;
    const prefix = prefixOf.get(it.type);
    if (prefix === undefined) problems.push(`${it.id}: type "${it.type}" is not on the topic axis`);
    else if (!it.id.startsWith(prefix)) problems.push(`${it.id}: a ${it.type} id should start "${prefix}"`);
  }
  if (problems.length > 0) {
    throw new Error(
      `topics: ${problems.length} item(s) in items.ndjson that the topic axis cannot place:\n` +
        problems.slice(0, 8).map((p) => `  - ${p}`).join('\n') +
        (problems.length > 8 ? `\n  …and ${problems.length - 8} more` : '') +
        '\nThe content types the axis spans, and their id prefixes, are TOPIC_CONTENT_TYPES in ' +
        'site/src/lib/topic-types.ts: add a new type there, or fix the id.',
    );
  }
}

/**
 * Library-wide topic-assignment stats for the dashboard panel.
 *
 * Three deliberately distinct numbers — conflating them overstates coverage:
 *   - `assignments`   `item_topics` rows on those items (an item tagged with 3 topics counts 3×)
 *   - `taggedItems`   DISTINCT items carrying at least one topic
 *   - `taggableItems` every item that *could* be tagged
 *
 * All three count ONE population: every item, as the DB holds it, of a content type on
 * the topic axis (TOPIC_CONTENT_TYPES). That is papers in every section, software,
 * databases, datasets with their inventory rows as well as their curated entries, and
 * field reports, which is also what each theme's `counts.total` counts, so the dashboard's
 * "X of Y items" and the theme bars beneath it measure the same things. `topic:` rows in
 * items.ndjson are the topics themselves and fall outside it.
 */
export function topicAssignmentStats(ndjsonDir: string = NDJSON_DIR): {
  assignments: number;
  taggedItems: number;
  taggableItems: number;
} {
  const onAxis = new Set<string>(TOPIC_TYPE_KEYS);
  const contentIds = new Set(
    readNdjson<ItemRow>('items', ndjsonDir).filter((i) => onAxis.has(i.type)).map((i) => i.id),
  );
  const rows = readNdjson<ItemTopicRow>('item_topics', ndjsonDir).filter((r) => contentIds.has(r.item_id));
  return {
    assignments: rows.length,
    taggedItems: new Set(rows.map((r) => r.item_id)).size,
    taggableItems: contentIds.size,
  };
}

/** Build the theme→tag tree with per-content-type counts. */
export function buildTopicsModel(ndjsonDir: string = NDJSON_DIR): TopicsData {
  const rows = topicRows(ndjsonDir);
  const byId = new Map(rows.map((t) => [t.item_id, t]));
  const items = readNdjson<ItemRow>('items', ndjsonDir);
  assertItemsOnAxis(items);
  const itemType = new Map(items.map((i) => [i.id, i.type]));

  const direct = new Map<string, Set<string>>(); // topic slug → directly-tagged item ids
  for (const t of rows) direct.set(t.slug, new Set());
  for (const it of readNdjson<ItemTopicRow>('item_topics', ndjsonDir)) {
    const t = byId.get(it.topic_id);
    if (t) direct.get(t.slug)!.add(it.item_id);
  }
  const childTags = new Map<string, string[]>(); // theme slug → its fine-tag slugs
  for (const t of rows) if (t.tier === 'theme') childTags.set(t.slug, []);
  for (const t of rows) if (t.tier === 'tag' && t.theme_slug) childTags.get(t.theme_slug)?.push(t.slug);

  const onAxis = new Set<string>(TOPIC_TYPE_KEYS);
  const countOf = (members: Set<string>): TopicCounts => {
    const c = Object.fromEntries([...TOPIC_TYPE_KEYS, 'total'].map((k) => [k, 0])) as TopicCounts;
    for (const id of members) {
      const ty = itemType.get(id);
      if (ty !== undefined && onAxis.has(ty)) { c[ty as TopicType]++; c.total++; }
    }
    return c;
  };

  const tags: TopicNode[] = rows.filter((t) => t.tier === 'tag').map((t) => ({
    slug: t.slug, label: t.label, tier: 'tag', theme: t.theme_slug, areaKey: null,
    counts: countOf(direct.get(t.slug)!), tags: [],
  }));
  const themes: TopicNode[] = rows.filter((t) => t.tier === 'theme').map((t) => {
    const members = new Set(direct.get(t.slug)!);
    for (const child of childTags.get(t.slug) ?? []) for (const id of direct.get(child)!) members.add(id);
    return {
      slug: t.slug, label: t.label, tier: 'theme' as const, theme: null, areaKey: t.area_key,
      counts: countOf(members), tags: childTags.get(t.slug) ?? [],
    };
  });

  return TopicsDataSchema.parse({ themes, tags });
}
