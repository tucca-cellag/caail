/**
 * v2-invariants.ts: the invariants CAAIL v2's one subject axis must hold, written before the v2
 * tables exist. Nothing runs them yet except v2-invariants.test.ts. The change that builds the v2
 * tables and moves the data adds them to `runChecks` in check.ts unchanged.
 *
 * ## What changes at v2
 *
 * v1 classifies an item two ways: by matrix research area (`areas`, `matrix_cells`) and, apart
 * from that, by topic, a backbone of themes with fine tags under them (`topics`, `item_topics`,
 * `aliases`), the two joined by `topics.area_key`. v2 keeps one subject axis: the research areas,
 * each with sub-areas, and an item's areas are one unordered list. Themes, fine tags and aliases
 * retire. Every v2 area and sub-area is defined in Taxonomy.md under its own heading, and each v2
 * area has one page in ResearchAreas/.
 *
 * ## What each function needs from the later change
 *
 * Every function returns `CheckResult[]`, check.ts's shape, and takes what it compares as input,
 * so none reads a table or a file whose name v2 has not settled.
 *
 *   - `checkOneSubjectAxis(db, v2AxisTables)`: the names of the v2 axis tables. It reads the
 *     retired tables (`RETIRED_SUBJECT_TABLES`) and the item registry itself.
 *   - `checkV2AreaDefinitions(areas, repoRoot)`: the v2 area list (`V2Area`: key, label, page,
 *     and sub-areas, each a key and a label) and the root holding Taxonomy.md and ResearchAreas/.
 *     How a v2 heading is written is `V2_DEFINITION_RULE`, the one place that says it.
 *   - `checkRetiredSubjectIds({ v1, carried, mapped })`: for each family in
 *     `V1_UNCHECKED_FAMILIES` (frozen-v1-ids.ts), the ids v1 served, the ids v2 carries, and the
 *     ids the retirement map retires or renames. The id map (id-map.ts) has no row shape for a
 *     subject id yet, so these are plain sets; whatever records them supplies them.
 *
 * Reads only: the DB it is given, and Taxonomy.md and ResearchAreas/ under the root it is given.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Root, RootContent } from 'mdast';
import { toString as mdToString } from 'mdast-util-to-string';

import type { CheckResult } from './check.js';
import type { Db } from './lib.js';
import { V1_UNCHECKED_FAMILIES } from './frozen-v1-ids.js';
import { parseMarkdown, sectionsAfter } from '../parser/markdown.js';

const ok = (label: string, cond: boolean, detail = ''): CheckResult => ({ label, ok: cond, detail });

/** The first `max` of `items`, joined, then how many more there are. */
function named(items: readonly string[], max = 10): string {
  const rest = items.length - max;
  return `${items.slice(0, max).join(', ')}${rest > 0 ? `, and ${rest} more` : ''}`;
}

/** The values `items` holds more than once, each named once. */
const repeatsIn = (items: readonly string[]): string[] => [...new Set(items.filter((v, i) => items.indexOf(v) !== i))];

/** A v2 sub-area: its key (unique across all sub-areas) and its label. */
export interface V2SubArea { key: string; label: string }

/**
 * A v2 area: its key, its label, its page (the file name in ResearchAreas/ without `.md`, as
 * check.ts's RESEARCH_AREA_PAGES holds a v1 one, since a page name is not derivable from a key),
 * and its sub-areas.
 */
export interface V2Area { key: string; label: string; page: string; subAreas: readonly V2SubArea[] }

// ---------------------------------------------------------------------------
// 1. One subject axis
// ---------------------------------------------------------------------------

/** v1's second subject axis: the topic vocabulary, its links to items, and the category aliases. */
export const RETIRED_SUBJECT_TABLES = ['topics', 'item_topics', 'aliases'] as const;

export const ONE_SUBJECT_AXIS_LABELS = {
  tables: 'one subject axis: every v2 area axis table named is in the DB, and none of them is a retired subject table',
  themes: 'one subject axis: no subject theme is left (topics, tier theme)',
  tags: 'one subject axis: no fine tag is left (topics, tier tag)',
  links: 'one subject axis: no item carries a topic (item_topics)',
  aliases: 'one subject axis: no alias maps a category to a topic (aliases)',
  registry: 'one subject axis: no topic id is left in the item registry (items, type topic)',
} as const;

function hasTable(db: Db, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined;
}

/**
 * No item carries a subject classification outside the one area axis. One result per rule in
 * `ONE_SUBJECT_AXIS_LABELS`:
 *
 *   - `tables`: `v2AxisTables` names at least one table, each is in the DB, and none is a
 *     retired one, so the axis the rest of the rules leave standing is the v2 one and not v1's;
 *   - `themes`, `tags`, `links`, `aliases`: the retired tables hold no row, each naming what it
 *     found. A retired table that is gone altogether holds nothing, so either a dropped table or
 *     an empty one passes;
 *   - `registry`: no `topic:` id is left in `items`. A theme or tag is an item there, so emptying
 *     `topics` without it would leave subject ids behind that nothing defines.
 *
 * What a retired subject id becomes (carried on the area axis, or retired or renamed in the
 * retirement map) is `checkRetiredSubjectIds`'s question; this asks only that none is left here.
 */
export function checkOneSubjectAxis(db: Db, v2AxisTables: readonly string[]): CheckResult[] {
  const L = ONE_SUBJECT_AXIS_LABELS;
  const retired: readonly string[] = RETIRED_SUBJECT_TABLES;

  const tableProblems: string[] = [];
  if (v2AxisTables.length === 0) tableProblems.push('no v2 axis table was named, so nothing says which tables hold the one axis');
  const namedRetired = v2AxisTables.filter((t) => retired.includes(t));
  if (namedRetired.length) tableProblems.push(`named as v2 axis tables, but retired: ${namedRetired.join(', ')}`);
  const absent = v2AxisTables.filter((t) => !retired.includes(t) && !hasTable(db, t));
  if (absent.length) tableProblems.push(`not in the DB: ${absent.join(', ')}`);

  const rows = <T>(table: string, sql: string): T[] => (hasTable(db, table) ? (db.prepare(sql).all() as T[]) : []);
  const slugs = (tier: string): string[] =>
    rows<{ slug: string }>('topics', `SELECT slug FROM topics WHERE tier='${tier}' ORDER BY slug`).map((r) => r.slug);
  const themes = slugs('theme');
  const tags = slugs('tag');
  const links = rows<{ item_id: string; topic_id: string }>('item_topics', 'SELECT item_id, topic_id FROM item_topics ORDER BY item_id, topic_id')
    .map((r) => `${r.item_id} -> ${r.topic_id}`);
  const aliases = rows<{ alias: string; topic_id: string }>('aliases', 'SELECT alias, topic_id FROM aliases ORDER BY alias')
    .map((r) => `"${r.alias}" -> ${r.topic_id}`);
  const topicIds = (db.prepare("SELECT id FROM items WHERE type='topic' ORDER BY id").all() as { id: string }[]).map((r) => r.id);

  return [
    ok(L.tables, tableProblems.length === 0, tableProblems.join('; ')),
    ok(L.themes, themes.length === 0, `topics still holds ${themes.length} theme(s): ${named(themes)}`),
    ok(L.tags, tags.length === 0, `topics still holds ${tags.length} fine tag(s): ${named(tags)}`),
    ok(L.links, links.length === 0, `item_topics still holds ${links.length} link(s): ${named(links)}`),
    ok(L.aliases, aliases.length === 0, `aliases still holds ${aliases.length} alias(es): ${named(aliases)}`),
    ok(L.registry, topicIds.length === 0, `items still holds ${topicIds.length} topic id(s): ${named(topicIds)}`),
  ];
}

// ---------------------------------------------------------------------------
// 2. Every area has a definition and a page
// ---------------------------------------------------------------------------

/**
 * How Taxonomy.md writes a v2 definition. How a v2 heading is written is not settled, so this is
 * the one place that says it, and `readV2Definitions` is the one reader of it; a change to the
 * rule is a change here.
 *
 * The rule chosen reuses how taxonomy.ts finds a v1 definition, where that fits:
 *
 *   - An area is a `###` heading under `## Research areas (columns)`, its text the area's label,
 *     as a v1 research area is today. A heading of that text anywhere else does not count, as a
 *     v1 definition counts only under its own axis's `##`.
 *   - A sub-area is a `####` heading inside its own area's `###` section, its text the
 *     sub-area's label. The same heading under another area does not define it.
 *   - A heading defines only when it carries prose: one or more paragraphs, read as taxonomy.ts
 *     reads them (paragraphs only, whitespace collapsed, non-empty). Where this differs from v1:
 *     only the paragraphs before the heading's first deeper heading count, so an area whose only
 *     prose sits under its sub-areas is not defined. taxonomy.ts's reader takes every paragraph
 *     in an area's section, sub-headings included, which is why this does not call it.
 *   - A heading written twice at one level (two `###` of one text, or two `####` of one text
 *     under one area) is refused, as taxonomy.ts refuses a label defined twice within one axis.
 *
 * The labels are matched exactly, as v1 matches them. If v2 heads its definitions some other way
 * (by key, say), `heading` is what changes.
 */
export const V2_DEFINITION_RULE = {
  /** The `##` section the area axis is defined under: v1's research-area section, kept. */
  section: 'Research areas (columns)',
  /** An area's heading depth: `###`, as a v1 research area is written. */
  areaDepth: 3,
  /** A sub-area's heading depth: `####`, inside its own area's section. */
  subAreaDepth: 4,
  /** The heading text an area or sub-area is defined under. */
  heading: (entry: { key: string; label: string }): string => entry.label,
} as const;

/** What `readV2Definitions` found, by `V2_DEFINITION_RULE`. */
export interface V2Definitions {
  /** Each area heading's text, to its own prose and to each of its sub-area headings' prose. */
  areas: Map<string, { prose: string; subAreas: Map<string, string> }>;
  /** Each heading written more than once at its level, as it is written in Taxonomy.md. */
  repeated: string[];
}

const hashes = (depth: number): string => '#'.repeat(depth);

/** The prose of the paragraphs in `nodes` before its first heading, as taxonomy.ts flattens it. */
function ownProse(nodes: readonly RootContent[]): string {
  const end = nodes.findIndex((n) => n.type === 'heading');
  return (end === -1 ? nodes : nodes.slice(0, end))
    .filter((n) => n.type === 'paragraph')
    .map((n) => mdToString(n).replace(/\s+/g, ' ').trim())
    .filter((t) => t.length > 0)
    .join(' ');
}

/** Every area and sub-area definition in Taxonomy.md's text `src`, read by `V2_DEFINITION_RULE`. */
export function readV2Definitions(src: string): V2Definitions {
  const R = V2_DEFINITION_RULE;
  const asRoot = (children: RootContent[]): Root => ({ type: 'root', children });
  const areas: V2Definitions['areas'] = new Map();
  const repeated: string[] = [];
  for (const group of sectionsAfter(parseMarkdown(src), 2)) {
    if (group.heading !== R.section) continue;
    for (const area of sectionsAfter(asRoot(group.nodes), R.areaDepth)) {
      const areaHeading = `${hashes(R.areaDepth)} ${area.heading}`;
      if (areas.has(area.heading)) repeated.push(areaHeading);
      const subAreas = new Map<string, string>();
      for (const sub of sectionsAfter(asRoot(area.nodes), R.subAreaDepth)) {
        if (subAreas.has(sub.heading)) repeated.push(`${hashes(R.subAreaDepth)} ${sub.heading} (under ${areaHeading})`);
        subAreas.set(sub.heading, ownProse(sub.nodes));
      }
      areas.set(area.heading, { prose: ownProse(area.nodes), subAreas });
    }
  }
  return { areas, repeated };
}

export const V2_AREA_LABELS = {
  listed: 'v2 areas: the area list given is not empty',
  areaDefined: 'v2 areas: every area has its definition in Taxonomy.md',
  subAreaDefined: 'v2 areas: every sub-area has its definition in Taxonomy.md, under its own area',
  once: 'v2 areas: no area or sub-area heading is written twice in Taxonomy.md',
  page: 'v2 areas: every area has its ResearchAreas page on disk',
  pageShared: 'v2 areas: no two areas share a ResearchAreas page',
} as const;

/**
 * Every v2 area and sub-area has its definition in Taxonomy.md, and every area its page, under
 * `repoRoot`. The v2 form of `checkTaxonomyAxes`'s area rule and of part 3 of
 * `checkAxisBijection` in check.ts. One result per rule in `V2_AREA_LABELS`:
 *
 *   - `listed`: `areas` is not empty, since every other rule passes on an empty list;
 *   - `areaDefined`, `subAreaDefined`, `once`: by `V2_DEFINITION_RULE`. A missing Taxonomy.md
 *     fails the first two, naming the file, and the page rules still run;
 *   - `page`: `ResearchAreas/<page>.md` exists for every area;
 *   - `pageShared`: no two areas name one page, which would pass `page` while two areas deep-link
 *     to one file.
 */
export function checkV2AreaDefinitions(areas: readonly V2Area[], repoRoot: string): CheckResult[] {
  const L = V2_AREA_LABELS;
  const R = V2_DEFINITION_RULE;
  const out: CheckResult[] = [
    ok(L.listed, areas.length > 0, 'no area was given, so every rule below would pass while checking nothing'),
  ];

  const taxonomyPath = join(repoRoot, 'Taxonomy.md');
  if (!existsSync(taxonomyPath)) {
    const absent = `Taxonomy.md not found at ${repoRoot}`;
    out.push(ok(L.areaDefined, false, absent), ok(L.subAreaDefined, false, absent), ok(L.once, true));
  } else {
    const defs = readV2Definitions(readFileSync(taxonomyPath, 'utf-8'));
    const areaHeading = (a: V2Area): string => `"${hashes(R.areaDepth)} ${R.heading(a)}"`;
    const noArea = areas
      .filter((a) => !defs.areas.get(R.heading(a))?.prose)
      .map((a) => `${a.key} (${areaHeading(a)} with prose of its own)`);
    out.push(ok(L.areaDefined, noArea.length === 0,
      `areas with no definition under "## ${R.section}": ${named(noArea)}`));

    const noSub = areas.flatMap((a) => a.subAreas
      .filter((s) => !defs.areas.get(R.heading(a))?.subAreas.get(R.heading(s)))
      .map((s) => `${s.key} ("${hashes(R.subAreaDepth)} ${R.heading(s)}" with prose, under ${areaHeading(a)})`));
    out.push(ok(L.subAreaDefined, noSub.length === 0, `sub-areas with no definition: ${named(noSub)}`));

    out.push(ok(L.once, defs.repeated.length === 0, `headings written more than once: ${named(defs.repeated)}`));
  }

  const noPage = areas
    .filter((a) => !existsSync(join(repoRoot, 'ResearchAreas', `${a.page}.md`)))
    .map((a) => `${a.key} needs ResearchAreas/${a.page}.md`);
  out.push(ok(L.page, noPage.length === 0, `areas whose page is not on disk: ${named(noPage)}`));

  const shared = repeatsIn(areas.map((a) => a.page))
    .map((p) => `${p} (${areas.filter((a) => a.page === p).map((a) => a.key).join(', ')})`);
  out.push(ok(L.pageShared, shared.length === 0, `pages claimed by more than one area: ${named(shared)}`));
  return out;
}

// ---------------------------------------------------------------------------
// 3. Every retired subject id is in the retirement map
// ---------------------------------------------------------------------------

/** A family of subject ids v1 serves, which `checkFrozenV1Ids` does not check (frozen-v1-ids.ts). */
export type V1SubjectFamily = (typeof V1_UNCHECKED_FAMILIES)[number];

/** A set of ids for each subject family. */
export type SubjectIdsByFamily = Readonly<Record<V1SubjectFamily, ReadonlySet<string>>>;

export const retiredSubjectIdsLabel = (family: V1SubjectFamily): string =>
  `retired subject ids: every v1 ${family} is carried by v2 or in the retirement map, and none is both`;

/**
 * The subject half of `checkFrozenV1Ids`: every subject id v1 served is either carried by v2 or
 * retired or renamed by the retirement map, and no id is both, since a reader told an id has left
 * would find it still served. One result per family in `V1_UNCHECKED_FAMILIES` (topic slugs, area
 * keys, aliases, method labels), so a family the later change forgets fails by name.
 *
 * `v1` is what v1 served in each family; `carried`, the ids v2 still serves; `mapped`, the ids the
 * map retires or renames. A family given no v1 id fails, since it would pass while checking
 * nothing. Ids are compared exactly, within their family only: an area key and a topic slug that
 * happen to be spelled alike are different ids.
 */
export function checkRetiredSubjectIds(ids: { v1: SubjectIdsByFamily; carried: SubjectIdsByFamily; mapped: SubjectIdsByFamily }): CheckResult[] {
  return V1_UNCHECKED_FAMILIES.map((family) => {
    const carried = ids.carried[family];
    const mapped = ids.mapped[family];
    const problems: string[] = [];
    if (ids.v1[family].size === 0) problems.push(`no v1 ${family} id was given, so this would pass while checking nothing`);
    const neither = [...ids.v1[family]].filter((id) => !carried.has(id) && !mapped.has(id)).sort();
    if (neither.length) problems.push(`neither carried by v2 nor in the retirement map: ${named(neither)}`);
    const both = [...mapped].filter((id) => carried.has(id)).sort();
    if (both.length) problems.push(`carried by v2 and also retired or renamed by the map: ${named(both)}`);
    return ok(retiredSubjectIdsLabel(family), problems.length === 0, problems.join('; '));
  });
}
