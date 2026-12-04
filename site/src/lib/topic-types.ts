/**
 * topic-types.ts — the content types the subject (topic) axis spans, named once.
 *
 * Every place that enumerates them reads this list: the per-type counts and the orphan
 * guard (scripts/parser/topics.ts), the count and index shapes served in api/topics.json
 * (scripts/parser/types.ts), the inverted index (agent-api.ts), the /topics/ hub
 * (TopicHub.tsx), the homepage band (TopicsBand.astro), and the copy that names what the
 * axis spans (WhyCaail, MetricsDashboard, the topics page).
 *
 * Some copies cannot read it and are typed by hand. Two are checked: the topics page's
 * frontmatter description and lines of the plugin's query skill
 * (plugin/skills/caail/SKILL.md). `HAND_TYPED_COPIES` in topic-types.test.ts names each
 * one and fails when it leaves out a type here, so adding a type means editing those too.
 *
 * Two more are known and NOT yet checked: Taxonomy.md (its "Subject themes" section, and
 * the research-areas-versus-themes note near its top) and GLOSSARY.md (the "Subject theme"
 * entry, and the research-area entry's closing contrast). Each either lists the four types
 * the axis spanned before field reports or says it spans "any" or "every" content type. They
 * are definition files, whose wording a curator corrects on its own track
 * (tucca-cellag/caail-planning#924), so they are left to that rather than edited or pinned
 * here. Add each to `HAND_TYPED_COPIES` once it names every type.
 *
 * Why one list: the axis used to be enumerated by hand in each of those places. When field
 * reports gained topic tags, a tagged report rendered a chip on its own card while every
 * enumeration left it out, so it was uncounted, missing from the hub its chip links to,
 * absent from api/topics.json, and invisible to the orphan guard. A list held once cannot
 * leave one place behind. And `buildTopicsModel` refuses a corpus holding an item type
 * this list does not name, so a new type fails the build until it is added here.
 *
 * No JSON imports, on purpose: the e2e specs import this module, and Playwright's ESM
 * loader rejects a JSON import without an import attribute.
 */

export interface TopicContentType {
  /** the item's `type` in the DB (`items.ndjson`), and its key in a topic node's `counts` */
  readonly type: string;
  /** the prefix of this type's frozen item ids, e.g. `sw:` */
  readonly idPrefix: string;
  /** the key of this type's list in an api/topics.json index entry */
  readonly indexKey: string;
  /** what that list holds for each item, for the endpoint's description */
  readonly indexId: string;
  /** lower-case plural, for counts and running prose */
  readonly plural: string;
  /** the group heading in the /topics/ hub */
  readonly heading: string;
}

/** In display order: the hub's groups, the band's count cells, and every prose list. */
export const TOPIC_CONTENT_TYPES = [
  { type: 'paper', idPrefix: 'paper:', indexKey: 'papers', indexId: 'reference ids', plural: 'papers', heading: 'Papers' },
  { type: 'software', idPrefix: 'sw:', indexKey: 'software', indexId: 'catalog slugs', plural: 'software', heading: 'Software' },
  { type: 'database', idPrefix: 'db:', indexKey: 'databases', indexId: 'catalog slugs', plural: 'databases', heading: 'Databases' },
  {
    type: 'dataset', idPrefix: 'ds:', indexKey: 'datasets',
    indexId: 'frozen `ds:` ids of curated entries; inventory rows are counted in `tree` but not listed',
    plural: 'datasets', heading: 'Datasets',
  },
  { type: 'report', idPrefix: 'report:', indexKey: 'reports', indexId: 'frozen `report:` ids', plural: 'field reports', heading: 'Field reports' },
] as const;

export type TopicType = (typeof TOPIC_CONTENT_TYPES)[number]['type'];
export type TopicIndexKey = (typeof TOPIC_CONTENT_TYPES)[number]['indexKey'];

/** One count per content type plus their `total`: a topic node's `counts`. */
export type TopicCounts = Record<TopicType, number> & { total: number };

/** The `type` keys, in display order. */
export const TOPIC_TYPE_KEYS: readonly TopicType[] = TOPIC_CONTENT_TYPES.map((t) => t.type);

/** The content type a frozen item id belongs to, by its prefix; null when it names none. */
export function topicTypeOfId(id: string): TopicType | null {
  return TOPIC_CONTENT_TYPES.find((t) => id.startsWith(t.idPrefix))?.type ?? null;
}

/** Words joined as English prose: "a", "a and b", "a, b and c". */
export function listPhrase(words: readonly string[]): string {
  return words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

/** What the axis spans, as prose: "papers, software, databases, datasets and field reports". */
export const TOPIC_TYPES_PHRASE = listPhrase(TOPIC_CONTENT_TYPES.map((t) => t.plural));
