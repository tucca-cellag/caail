/**
 * subject-id-map-api.ts (parser): the subject half of the id map, in the form the agent API is to
 * serve it beside the item half.
 *
 * Version 1 of the agent API served three kinds of subject id: research-area keys, topic slugs, and
 * catalog `group` strings, each of which followed one topic (the DB's aliases). Version 2 places
 * every item by the placement spec's research areas and sub-areas instead, so each of those ids
 * maps to the spec's keys. `site/db/subject-id-map.json` records the mapping; db:subject-map
 * generates it from the spec's pinned v1 dry run (placement-spec.ts) and the v1 ids the DB holds,
 * and db:check holds it to both (db/subject-id-map.ts).
 *
 * This module holds what both the file and the served form share: the entry schema, the note that
 * explains an entry, and `buildSubjectMapApi`, which shapes the entries as the served file carries
 * them. It loads zod and nothing else, so `types.ts`, which site pages load, can take the schema
 * from it without pulling in the DB layer or a node: built-in.
 *
 * Nothing serves it yet. The agent API serves the item half as `id-map.json`; the subject half
 * joins it there at the switch to version 2, as `subjectsNote` and `subjects` beside `items`.
 *
 * ## An entry
 *
 * `family` says what kind of id `v1Id` is, and `kind` what became of it:
 *
 *   - `id`: everything under the v1 id is now under the one key in `v2Key`;
 *   - `list`: the keys in `v2Keys` together are the whole answer, in the dry run's order;
 *   - `split`: its items went to more than one place, so each item's own placement says where.
 *     `v2Keys` names the areas and sub-areas they reach and `otherTargets` the places that are not
 *     one key (`OTHER_TARGETS`); either may be empty, not both.
 *
 * There is no retired kind: the dry run always gives a v1 id at least one target, so none maps to
 * nothing. An alias names the topic it followed in `topic` and maps exactly as that topic does.
 */

import { z } from 'zod';

/** The form of every key the dry run holds: a v1 area key, a topic slug, a spec key, a target token. */
export const KEY_FORM = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** One line of text, with no space at either end: an alias, which is a catalog group heading. */
const ONE_LINE = /^\S(?:[^\n\r]*\S)?$/;

/** The kinds of subject id version 1 served, in the order the served entries are sorted by. */
export const SUBJECT_FAMILIES = ['area', 'topic', 'alias'] as const;
export type SubjectFamily = (typeof SUBJECT_FAMILIES)[number];

/**
 * What became of a v1 id, in the order the generator reports them. Exported so the report, the
 * note and the tests count the same kinds rather than each naming them again: this list was three
 * copies, and the generator's own per-kind breakdown was one of them.
 *
 * It is typed here rather than derived, so a FOURTH kind has to be added in both this list and
 * `SubjectMapping` below, which is the union every kind reaches `tally` through (`mappingOf`
 * returns it). Diverge them and the breakdown leaves that kind out while the family total counts
 * it, so the generator's report contradicts itself.
 *
 * What holds them together is a test over the committed map, not a type: no CI step type-checks
 * these scripts (there is no `astro check` or `tsc` in any workflow), so a compile-time assertion
 * between the two would fire in an editor and nowhere else. `subject-id-map-check.test.ts` asserts
 * instead that every entry in the committed map has a kind this list names, which fails in CI at
 * the moment a fourth kind reaches the data and the report would start lying.
 */
export const SUBJECT_KINDS = ['id', 'list', 'split'] as const;
export type SubjectKind = (typeof SUBJECT_KINDS)[number];

/**
 * The places a v1 id's items went that are not one spec key, each with what it means. The dry run
 * names them by these tokens; a token not here is refused wherever the dry run is read, so none is
 * ever served unexplained.
 */
export const OTHER_TARGETS = {
  'own-areas': 'some of its items went to the areas their own placement lists, which differ from item to item',
  'method-side':
    'some of its items are on the method side: general methods not yet applied to a cell-ag problem, ' +
    'so they have no area',
  'method-rows': 'some of its items also carry a row of the method axis, beside their areas',
} as const satisfies Record<string, string>;
export type OtherTarget = keyof typeof OTHER_TARGETS;
export const OTHER_TARGET_TOKENS = Object.keys(OTHER_TARGETS) as OtherTarget[];

const key = z.string().regex(KEY_FORM);
const keyFamily = { family: z.enum(['area', 'topic']), v1Id: key };
const aliasFamily = { family: z.literal('alias'), v1Id: z.string().regex(ONE_LINE), topic: key };
const idKind = { kind: z.literal('id'), v2Key: key };
const listKind = { kind: z.literal('list'), v2Keys: z.array(key).min(2) };
const splitKind = { kind: z.literal('split'), v2Keys: z.array(key), otherTargets: z.array(z.enum(OTHER_TARGET_TOKENS)) };
const someTarget = (e: { v2Keys: string[]; otherTargets: string[] }) => e.v2Keys.length + e.otherTargets.length > 0;
const SPLIT_NEEDS_A_TARGET = { message: 'a split entry names at least one v2 key or other target' };

/** One entry of the subject half, in the file and as served. */
export const SubjectEntrySchema = z.union([
  z.strictObject({ ...keyFamily, ...idKind }),
  z.strictObject({ ...keyFamily, ...listKind }),
  z.strictObject({ ...keyFamily, ...splitKind }).refine(someTarget, SPLIT_NEEDS_A_TARGET),
  z.strictObject({ ...aliasFamily, ...idKind }),
  z.strictObject({ ...aliasFamily, ...listKind }),
  z.strictObject({ ...aliasFamily, ...splitKind }).refine(someTarget, SPLIT_NEEDS_A_TARGET),
]);
export type SubjectEntry = z.infer<typeof SubjectEntrySchema>;

/** What an entry maps to, apart from which id it is: the part an alias copies from its topic. */
export type SubjectMapping =
  | { kind: 'id'; v2Key: string }
  | { kind: 'list'; v2Keys: string[] }
  | { kind: 'split'; v2Keys: string[]; otherTargets: OtherTarget[] };

/** The served subject half. */
export const ApiSubjectMapSchema = z.strictObject({
  subjectsNote: z.string(),
  subjects: z.array(SubjectEntrySchema),
});

const targets = OTHER_TARGET_TOKENS.map((t) => `\`${t}\`, ${OTHER_TARGETS[t]}`).join('; ');

/** The note served beside the entries, saying what each field holds. */
export const SUBJECTS_NOTE =
  'Each entry maps a subject id that version 1 of this API served to the research areas and ' +
  "sub-areas of the placement spec, by the spec's keys. `family` says what `v1Id` is: `area`, a " +
  'research-area key; `topic`, a topic slug; or `alias`, a catalog `group` string, which followed ' +
  'the topic in `topic` and maps as that topic does. `kind` says what became of it: `id`, the key ' +
  'in `v2Key` is the whole answer; `list`, the keys in `v2Keys` together are the whole answer; ' +
  "`split`, its items went to more than one place, so each item's own placement says where it " +
  'went, `v2Keys` naming the areas and sub-areas they reach and `otherTargets` the places that are ' +
  `not one key: ${targets}. An area key means the whole area, whatever its sub-area. Entries are ` +
  'sorted by `family` (area, topic, alias), then by `v1Id` in character-code order.';

/** Code-unit order, the same on every machine, unlike `localeCompare`. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The order entries are kept and served in: by family as `SUBJECT_FAMILIES` lists them, then by v1Id. */
export function compareSubjectEntries(a: SubjectEntry, b: SubjectEntry): number {
  return SUBJECT_FAMILIES.indexOf(a.family) - SUBJECT_FAMILIES.indexOf(b.family) || byCodeUnit(a.v1Id, b.v1Id);
}

/** The served subject half for `entries`: every entry, sorted, beside the note. Writes nothing. */
export function buildSubjectMapApi(entries: readonly SubjectEntry[]): z.infer<typeof ApiSubjectMapSchema> {
  return { subjectsNote: SUBJECTS_NOTE, subjects: [...entries].sort(compareSubjectEntries) };
}
