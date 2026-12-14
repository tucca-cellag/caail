/**
 * v2-invariants.test.ts: the v2 subject-axis invariants, each tested both ways on synthetic
 * fixtures. A valid v2 fixture passes every rule, and a copy carrying exactly one defect fails
 * exactly one rule, whose detail names the defect. The invariants' own fixtures read nothing of
 * this checkout's tree or its vocabulary: the area keys (`area-a`, `area-a/sub-1`) are invented.
 *
 * The exceptions are the suites that hold this module's text to the tree it describes. They read
 * v2-invariants.ts, this file, and the spec files the inventory names:
 *   - "the module's doc comments"
 *   - "what checkV2AreaDefinitions leaves to its caller"
 *   - "which change wires each invariant"
 *   - "the parser precondition"
 *   - "readTestTitles, the reader the inventory test uses"
 *   - "the spec inventory in the module header"
 */

import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CheckResult } from './check.js';
import { V1_UNCHECKED_FAMILIES } from './frozen-v1-ids.js';
import { openDb, type Db } from './lib.js';
import { buildTaxonomyModel } from '../parser/taxonomy.js';
import {
  areaRoute,
  checkAreaKeys,
  checkAreaPageSet,
  checkAreaRegistry,
  checkLabelLookup,
  checkOneSubjectAxis,
  checkPinnedAreas,
  checkRetiredSubjectIds,
  checkStatedAreaTotal,
  checkV1DefinitionsRetired,
  checkV2AreaDefinitions,
  ONE_SUBJECT_AXIS_LABELS,
  retiredSubjectIdsLabel,
  RETIRED_SUBJECT_TABLES,
  areaListProblems,
  routeId,
  V1_DEFINITION_SECTIONS,
  V1_DEFINITIONS_RETIRED_LABEL,
  V1_PAGES_RETIRED_LABEL,
  V2_AREA_LABELS,
  V2_DEFINITION_RULE,
  type SubjectIdsByFamily,
  type SubjectRenamesByFamily,
  type V1SubjectFamily,
  type V2Area,
} from './v2-invariants.js';

/** Every directory a test here has made under the system temp dir and not yet removed. */
const madeDirs: string[] = [];

/** A new directory under the system temp dir, removed when the test that made it ends. */
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  madeDirs.push(dir);
  return dir;
}

// Remove only what tempDir made, so a run leaves nothing behind and touches nothing else.
afterEach(() => {
  for (const dir of madeDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The labels of the rules that failed, in order. */
const failedLabels = (rs: CheckResult[]): string[] => rs.filter((r) => !r.ok).map((r) => r.label);

/** Asserts every rule in `labels` reported, in that order, and passed. */
function expectAllPass(rs: CheckResult[], labels: readonly string[]): void {
  expect(rs.map((r) => r.label)).toEqual([...labels]);
  expect(failedLabels(rs), rs.filter((r) => !r.ok).map((r) => `${r.label}: ${r.detail}`).join('\n')).toEqual([]);
}

/** Asserts that `label`, and no other rule, failed, and returns its result. */
function onlyFailure(rs: CheckResult[], label: string): CheckResult {
  expect(failedLabels(rs)).toEqual([label]);
  return rs.find((r) => r.label === label)!;
}

/** `text` with the one occurrence of `from` replaced by `to`; throws when `from` is absent or repeated. */
function swap(text: string, from: string, to: string): string {
  const n = text.split(from).length - 1;
  if (n !== 1) throw new Error(`fixture edit: expected one ${JSON.stringify(from)}, found ${n}`);
  return text.replace(from, to);
}

// ---------------------------------------------------------------------------
// The v2 area list every fixture uses
// ---------------------------------------------------------------------------

const AREAS: readonly V2Area[] = [
  { key: 'area-a', label: 'Area A', page: 'AreaA', subAreas: [{ key: 'area-a/sub-1', label: 'Sub One' }] },
  { key: 'area-b', label: 'Area B', page: 'AreaB', subAreas: [] },
];

describe('the temporary directories the tests make', () => {
  let made: string[] = [];

  it('are made under the system temp dir, as a fixture tree is', () => {
    made = [tree(), tempDir('caail-v2-cleanup-')];
    expect(made.filter((d) => existsSync(d))).toEqual(made);
  });

  it('are gone once the test that made them ends', () => {
    expect(made).toHaveLength(2);
    expect(made.filter((d) => existsSync(d)), 'directories a test left behind').toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 1. One subject axis
// ---------------------------------------------------------------------------

const AXIS_TABLES = ['v2_areas', 'v2_sub_areas', 'v2_item_areas'];
const ONE_AXIS = Object.values(ONE_SUBJECT_AXIS_LABELS);

/** Today's schema, its retired subject tables empty, plus a v2 axis holding one tagged item. */
function v2Db(): Db {
  const db = openDb();
  db.exec(`
    CREATE TABLE v2_areas (key TEXT PRIMARY KEY, label TEXT NOT NULL);
    CREATE TABLE v2_sub_areas (key TEXT PRIMARY KEY, area_key TEXT NOT NULL REFERENCES v2_areas(key), label TEXT NOT NULL);
    CREATE TABLE v2_item_areas (item_id TEXT NOT NULL REFERENCES items(id), area_key TEXT NOT NULL, PRIMARY KEY (item_id, area_key));
  `);
  db.prepare('INSERT INTO v2_areas(key,label) VALUES(?,?)').run('area-a', 'Area A');
  db.prepare('INSERT INTO v2_sub_areas(key,area_key,label) VALUES(?,?,?)').run('area-a/sub-1', 'area-a', 'Sub One');
  db.prepare('INSERT INTO items(id,type,slug) VALUES(?,?,?)').run('paper:1', 'paper', '1');
  db.prepare('INSERT INTO v2_item_areas(item_id,area_key) VALUES(?,?)').run('paper:1', 'area-a');
  return db;
}

/** `v2Db()` with foreign keys off, so one retired row can be added with nothing else beside it. */
function v2DbLoose(): Db {
  const db = v2Db();
  db.exec('PRAGMA foreign_keys = OFF');
  return db;
}

describe('checkOneSubjectAxis', () => {
  it('passes on a DB holding only the v2 axis, the retired subject tables empty', () => {
    expectAllPass(checkOneSubjectAxis(v2Db(), AXIS_TABLES), ONE_AXIS);
  });

  it('passes on a DB whose retired subject tables are gone altogether', () => {
    const db = v2Db();
    for (const t of ['item_topics', 'aliases', 'topics']) db.exec(`DROP TABLE ${t}`);
    expectAllPass(checkOneSubjectAxis(db, AXIS_TABLES), ONE_AXIS);
  });

  it('fails naming a subject theme left in topics', () => {
    const db = v2DbLoose();
    db.prepare("INSERT INTO topics(item_id,slug,label,tier,theme_slug,area_key) VALUES('topic:old-theme','old-theme','Old Theme','theme',NULL,NULL)").run();
    const r = onlyFailure(checkOneSubjectAxis(db, AXIS_TABLES), ONE_SUBJECT_AXIS_LABELS.themes);
    expect(r.detail).toContain('old-theme');
  });

  it('fails naming a fine tag left in topics', () => {
    const db = v2DbLoose();
    db.prepare("INSERT INTO topics(item_id,slug,label,tier,theme_slug,area_key) VALUES('topic:old-tag','old-tag','Old Tag','tag','old-theme',NULL)").run();
    const r = onlyFailure(checkOneSubjectAxis(db, AXIS_TABLES), ONE_SUBJECT_AXIS_LABELS.tags);
    expect(r.detail).toContain('old-tag');
  });

  it('fails naming each topics row of another tier, or none, with its tier', () => {
    // v1's schema allows only theme and tag, but a topics table of another shape need not.
    const db = v2DbLoose();
    db.exec("DROP TABLE topics; CREATE TABLE topics (slug TEXT, tier TEXT); INSERT INTO topics VALUES ('legacy-row', 'legacy'), ('untiered', NULL)");
    const r = onlyFailure(checkOneSubjectAxis(db, AXIS_TABLES), ONE_SUBJECT_AXIS_LABELS.otherTopics);
    expect(r.detail).toBe('topics still holds 2 other row(s): legacy-row (tier "legacy"), untiered (tier NULL)');
  });

  it('fails naming an item-topic link left in item_topics', () => {
    const db = v2DbLoose();
    db.prepare("INSERT INTO item_topics(item_id,topic_id) VALUES('paper:1','topic:old-theme')").run();
    const r = onlyFailure(checkOneSubjectAxis(db, AXIS_TABLES), ONE_SUBJECT_AXIS_LABELS.links);
    expect(r.detail).toContain('paper:1');
    expect(r.detail).toContain('topic:old-theme');
  });

  it('fails naming an alias left in aliases', () => {
    const db = v2DbLoose();
    db.prepare("INSERT INTO aliases(alias,topic_id) VALUES('Old Category','topic:old-theme')").run();
    const r = onlyFailure(checkOneSubjectAxis(db, AXIS_TABLES), ONE_SUBJECT_AXIS_LABELS.aliases);
    expect(r.detail).toContain('Old Category');
  });

  it('fails naming a topic id left in the item registry', () => {
    const db = v2Db();
    db.prepare("INSERT INTO items(id,type,slug) VALUES('topic:old-theme','topic','old-theme')").run();
    const r = onlyFailure(checkOneSubjectAxis(db, AXIS_TABLES), ONE_SUBJECT_AXIS_LABELS.registry);
    expect(r.detail).toContain('topic:old-theme');
  });

  it.each([
    ['topics', 'CREATE TABLE topics (slug TEXT)', ['themes', 'tags', 'otherTopics'], 'no such column: tier'],
    ['item_topics', 'CREATE TABLE item_topics (item_id TEXT)', ['links'], 'no such column: topic_id'],
    ['aliases', 'CREATE TABLE aliases (alias TEXT)', ['aliases'], 'no such column: topic_id'],
    ['items', 'CREATE TABLE items (id TEXT PRIMARY KEY, slug TEXT)', ['registry'], 'no such column: type'],
  ] as const)('reports %s in another shape as a failed rule naming SQLite\'s refusal, rather than throwing', (table, create, rules, refusal) => {
    const db = v2DbLoose();
    db.exec(`DROP TABLE ${table}; ${create}`);
    let rs: CheckResult[] = [];
    expect(() => { rs = checkOneSubjectAxis(db, AXIS_TABLES); }, 'a throw here would abort all of db:check').not.toThrow();
    expect(failedLabels(rs)).toEqual(rules.map((r) => ONE_SUBJECT_AXIS_LABELS[r]));
    for (const r of rs.filter((x) => !x.ok)) expect(r.detail).toBe(`cannot read ${table}: ${refusal}`);
  });

  it('passes a v2 axis built as a view', () => {
    const db = v2Db();
    db.exec('CREATE VIEW v2_area_labels AS SELECT key, label FROM v2_areas');
    expectAllPass(checkOneSubjectAxis(db, [...AXIS_TABLES, 'v2_area_labels']), ONE_AXIS);
  });

  it('fails naming an alias a retired table serves as a view', () => {
    const db = v2DbLoose();
    db.exec("DROP TABLE aliases; CREATE VIEW aliases AS SELECT 'Old Category' AS alias, 'topic:old-theme' AS topic_id");
    const r = onlyFailure(checkOneSubjectAxis(db, AXIS_TABLES), ONE_SUBJECT_AXIS_LABELS.aliases);
    expect(r.detail).toContain('"Old Category" -> topic:old-theme');
  });

  it('fails naming an alias left in a retired table written in another case', () => {
    const db = v2DbLoose();
    db.exec("DROP TABLE aliases; CREATE TABLE ALIASES (alias TEXT, topic_id TEXT); INSERT INTO ALIASES VALUES ('Old Category', 'topic:old-theme')");
    const r = onlyFailure(checkOneSubjectAxis(db, AXIS_TABLES), ONE_SUBJECT_AXIS_LABELS.aliases);
    expect(r.detail).toContain('"Old Category" -> topic:old-theme');
  });

  it('fails naming an alias left in a TEMP table of a retired name, with none in main', () => {
    const db = v2DbLoose();
    db.exec("DROP TABLE aliases; CREATE TEMP TABLE aliases (alias TEXT, topic_id TEXT); INSERT INTO temp.aliases VALUES ('Old Category', 'topic:old-theme')");
    const r = onlyFailure(checkOneSubjectAxis(db, AXIS_TABLES), ONE_SUBJECT_AXIS_LABELS.aliases);
    expect(r.detail).toContain('"Old Category" -> topic:old-theme');
  });

  it('fails naming an alias in main that an empty TEMP table of the same name hides', () => {
    // An unqualified read resolves to the temp table first, so it would see nothing here.
    const db = v2DbLoose();
    db.exec("INSERT INTO main.aliases VALUES ('Old Category', 'topic:old-theme'); CREATE TEMP TABLE aliases (alias TEXT, topic_id TEXT)");
    const r = onlyFailure(checkOneSubjectAxis(db, AXIS_TABLES), ONE_SUBJECT_AXIS_LABELS.aliases);
    expect(r.detail).toContain('"Old Category" -> topic:old-theme');
  });

  it('finds a v2 axis table named in another case, and one in the temp schema', () => {
    const db = v2Db();
    db.exec('CREATE TEMP TABLE v2_scratch (key TEXT)');
    expectAllPass(checkOneSubjectAxis(db, ['V2_AREAS', 'v2_sub_areas', 'v2_item_areas', 'v2_scratch']), ONE_AXIS);
  });

  it('refuses a retired table named as the v2 axis in another case, and calls no present table absent', () => {
    const r = onlyFailure(checkOneSubjectAxis(v2Db(), ['V2_AREAS', 'Topics']), ONE_SUBJECT_AXIS_LABELS.tables);
    expect(r.detail).toBe('named as v2 axis tables, but retired: Topics');
  });

  it('fails naming the registry when there is no items table, rather than passing on nothing', () => {
    const db = v2DbLoose();
    db.exec('ALTER TABLE items RENAME TO items_v2');
    db.prepare("INSERT INTO items_v2(id,type,slug) VALUES('topic:x','topic','x')").run();
    const r = onlyFailure(checkOneSubjectAxis(db, AXIS_TABLES), ONE_SUBJECT_AXIS_LABELS.registry);
    expect(r.detail).toBe('no items table found: the item registry is never dropped, so its absence means the registry was not read');
  });

  it('fails naming a topic id stored in the registry under another type', () => {
    const db = v2Db();
    db.prepare("INSERT INTO items(id,type,slug) VALUES('topic:sneaky','paper','sneaky')").run();
    const r = onlyFailure(checkOneSubjectAxis(db, AXIS_TABLES), ONE_SUBJECT_AXIS_LABELS.registry);
    expect(r.detail).toBe('items still holds 1 topic id(s): topic:sneaky (type "paper")');
  });

  it('fails naming an alias left in an ATTACHed database, which an unqualified name resolves into', () => {
    const db = v2Db();
    db.exec("ATTACH DATABASE ':memory:' AS extra; CREATE TABLE extra.aliases (alias TEXT, topic_id TEXT); INSERT INTO extra.aliases VALUES ('Old Category', 'topic:old-theme')");
    const r = onlyFailure(checkOneSubjectAxis(db, AXIS_TABLES), ONE_SUBJECT_AXIS_LABELS.aliases);
    expect(r.detail).toBe('aliases still holds 1 alias(es): "Old Category" -> topic:old-theme');
  });

  it('fails naming a v2 axis table the DB does not hold', () => {
    const r = onlyFailure(checkOneSubjectAxis(v2Db(), [...AXIS_TABLES, 'v2_missing']), ONE_SUBJECT_AXIS_LABELS.tables);
    expect(r.detail).toContain('v2_missing');
  });

  it.each(RETIRED_SUBJECT_TABLES)('fails when the v2 axis is said to include the retired table %s', (table) => {
    const r = onlyFailure(checkOneSubjectAxis(v2Db(), [...AXIS_TABLES, table]), ONE_SUBJECT_AXIS_LABELS.tables);
    expect(r.detail).toContain(table);
  });

  it('fails when no v2 axis table is named, rather than passing on nothing', () => {
    const r = onlyFailure(checkOneSubjectAxis(v2Db(), []), ONE_SUBJECT_AXIS_LABELS.tables);
    expect(r.detail).toMatch(/no v2 axis table/);
  });
});

// ---------------------------------------------------------------------------
// 2. Every area has a definition and a page
// ---------------------------------------------------------------------------

const AREA_RULES = Object.values(V2_AREA_LABELS);

const AREA_A_PROSE = 'Area A covers the first fixture subject.\n\n';
const SUB_ONE = '#### Sub One\n\nSub One covers part of Area A.\n\n';
const AREA_B = '### Area B\n\nArea B covers the second fixture subject.\n\n';
const METHODS = '## AI/ML methods (rows)\n\n### Method M\n\nMethod M is a fixture method.\n';
const AREA_C = '### Area C\n\nArea C covers a third fixture subject.\n\n';
const SUB_TWO = '#### Sub Two\n\nSub Two covers part of the area above it.\n\n';

const TAXONOMY =
  '# Taxonomy fixture\n\n' +
  `## ${V2_DEFINITION_RULE.section}\n\nThe areas preamble.\n\n` +
  `### Area A\n\n${AREA_A_PROSE}${SUB_ONE}${AREA_B}` +
  METHODS;

/** A fixture repo root: Taxonomy.md (none when `taxonomy` is null) and a ResearchAreas page per name. */
function tree(opts: { taxonomy?: string | null; pages?: readonly string[] } = {}): string {
  const root = tempDir('caail-v2-areas-');
  if (opts.taxonomy !== null) writeFileSync(join(root, 'Taxonomy.md'), opts.taxonomy ?? TAXONOMY);
  mkdirSync(join(root, 'ResearchAreas'));
  for (const p of opts.pages ?? ['AreaA', 'AreaB']) writeFileSync(join(root, 'ResearchAreas', `${p}.md`), `# ${p}\n`);
  return root;
}

describe('checkV2AreaDefinitions', () => {
  it('passes on a fixture tree where every area and sub-area is defined and every area has its page', () => {
    expectAllPass(checkV2AreaDefinitions(AREAS, tree()), AREA_RULES);
  });

  it('fails naming an area with no definition heading', () => {
    const root = tree({ taxonomy: swap(TAXONOMY, AREA_B, '') });
    const r = onlyFailure(checkV2AreaDefinitions(AREAS, root), V2_AREA_LABELS.areaDefined);
    expect(r.detail).toContain('area-b');
    expect(r.detail).toContain('### Area B');
  });

  it('fails naming an area whose heading carries no prose of its own, only its sub-area\'s', () => {
    const root = tree({ taxonomy: swap(TAXONOMY, AREA_A_PROSE, '') });
    const r = onlyFailure(checkV2AreaDefinitions(AREAS, root), V2_AREA_LABELS.areaDefined);
    expect(r.detail).toContain('area-a');
    expect(r.detail).not.toContain('area-b');
  });

  it('counts prose under a ##### heading as its area\'s and its sub-area\'s own', () => {
    // Deeper headings are prose, so a definition ends only at the next #### or shallower heading.
    const deeper = swap(swap(TAXONOMY, AREA_A_PROSE, '##### Scope\n\nArea A covers the first fixture subject.\n\n'),
      'Sub One covers part of Area A.\n\n', '##### Scope\n\nSub One covers part of Area A.\n\n');
    expectAllPass(checkV2AreaDefinitions(AREAS, tree({ taxonomy: deeper })), AREA_RULES);
  });

  it('fails naming an area defined only under another section of Taxonomy.md', () => {
    const moved = swap(swap(TAXONOMY, AREA_B, ''), METHODS, `${METHODS}\n${AREA_B}`);
    const r = onlyFailure(checkV2AreaDefinitions(AREAS, tree({ taxonomy: moved })), V2_AREA_LABELS.areaDefined);
    expect(r.detail).toContain('area-b');
  });

  it('fails naming a sub-area with no definition heading', () => {
    const root = tree({ taxonomy: swap(TAXONOMY, SUB_ONE, '') });
    const r = onlyFailure(checkV2AreaDefinitions(AREAS, root), V2_AREA_LABELS.subAreaDefined);
    expect(r.detail).toContain('area-a/sub-1');
    expect(r.detail).toContain('#### Sub One');
  });

  it('fails naming a sub-area defined under an area that is not its own, from both sides', () => {
    const moved = swap(swap(TAXONOMY, SUB_ONE, ''), AREA_B, `${AREA_B}${SUB_ONE}`);
    const rs = checkV2AreaDefinitions(AREAS, tree({ taxonomy: moved }));
    expect(failedLabels(rs)).toEqual([V2_AREA_LABELS.subAreaDefined, V2_AREA_LABELS.claimed]);
    const missing = rs.find((r) => r.label === V2_AREA_LABELS.subAreaDefined)!;
    expect(missing.detail).toContain('area-a/sub-1');
    expect(missing.detail).toContain('### Area A');
    const unclaimed = rs.find((r) => r.label === V2_AREA_LABELS.claimed)!;
    expect(unclaimed.detail).toContain('"#### Sub One" under "### Area B"');
  });

  it('fails naming a ### in the area section that no listed area claims', () => {
    const root = tree({ taxonomy: swap(TAXONOMY, AREA_B, `${AREA_B}${AREA_C}`) });
    const r = onlyFailure(checkV2AreaDefinitions(AREAS, root), V2_AREA_LABELS.claimed);
    expect(r.detail).toContain('"### Area C" is no listed area');
  });

  it('fails naming a #### that no sub-area of its own area claims', () => {
    const root = tree({ taxonomy: swap(TAXONOMY, AREA_B, `${AREA_B}${SUB_TWO}`) });
    const r = onlyFailure(checkV2AreaDefinitions(AREAS, root), V2_AREA_LABELS.claimed);
    expect(r.detail).toContain('"#### Sub Two" under "### Area B"');
  });

  it('fails naming a #### in the area section that sits before any area heading', () => {
    const root = tree({ taxonomy: swap(TAXONOMY, 'The areas preamble.\n\n', `The areas preamble.\n\n${SUB_TWO}`) });
    const r = onlyFailure(checkV2AreaDefinitions(AREAS, root), V2_AREA_LABELS.claimed);
    expect(r.detail).toContain('"#### Sub Two" sits under no area heading');
  });

  it('passes, by this module\'s reading alone, a tree holding v1\'s sections beside v2\'s', () => {
    // v2's section coexists with v1's until v1's data retires. A label in both (Scaffolding, as
    // an area kept from v1 would be) is not written twice for this rule, and v1's headings that
    // no v2 entry claims, its themes among them, are not read at all. This checks
    // checkV2AreaDefinitions' own reading of the file, not the site parser's: taxonomy.ts throws
    // on such a file until it knows v2's section, the precondition the module header states.
    const [v1Areas, v1Themes] = V1_DEFINITION_SECTIONS;
    const areas = [...AREAS, { key: 'area-s', label: 'Scaffolding', page: 'AreaS', subAreas: [] }];
    const v2 = swap(TAXONOMY, AREA_B, `${AREA_B}### Scaffolding\n\nScaffolding, as v2 defines it.\n\n`);
    const v1 = `## ${v1Areas}\n\n### Scaffolding\n\nScaffolding, as v1 defines it.\n\n` +
      '### V1 Only Area\n\nAn area v2 does not keep.\n\n#### V1 Sub\n\nA sub-heading in v1\'s section.\n\n' +
      `## ${v1Themes}\n\n### Theme T\n\nA v1 theme.\n\n`;
    const root = tree({ taxonomy: swap(v2, METHODS, `${v1}${METHODS}`), pages: ['AreaA', 'AreaB', 'AreaS'] });
    expectAllPass(checkV2AreaDefinitions(areas, root), AREA_RULES);
  });

  it('fails naming an area whose page is not on disk', () => {
    const r = onlyFailure(checkV2AreaDefinitions(AREAS, tree({ pages: ['AreaA'] })), V2_AREA_LABELS.page);
    expect(r.detail).toContain('area-b');
    expect(r.detail).toContain('ResearchAreas/AreaB.md');
  });

  it('fails naming a page that matches a file only when case is ignored', () => {
    // On a case-insensitive filesystem a lookup by path takes `areab` for AreaB.md.
    const lower = AREAS.map((a) => (a.key === 'area-b' ? { ...a, page: 'areab' } : a));
    const r = onlyFailure(checkV2AreaDefinitions(lower, tree()), V2_AREA_LABELS.page);
    expect(r.detail).toBe('area-b needs ResearchAreas/areab.md');
  });

  it('fails naming a page that reaches outside ResearchAreas/', () => {
    const root = tree();
    writeFileSync(join(root, 'Papers.md'), '# Papers\n');
    const escaping = AREAS.map((a) => (a.key === 'area-b' ? { ...a, page: '../Papers' } : a));
    const r = onlyFailure(checkV2AreaDefinitions(escaping, root), V2_AREA_LABELS.page);
    expect(r.detail).toBe('area-b\'s page "../Papers" holds a path separator');
  });

  it('takes a page holding a dot run inside its name, which is a file name like any other', () => {
    const dotted = AREAS.map((a) => (a.key === 'area-b' ? { ...a, page: 'Area..B' } : a));
    expectAllPass(checkV2AreaDefinitions(dotted, tree({ pages: ['AreaA', 'Area..B'] })), AREA_RULES);
  });

  it.each([
    ['', 'is empty'],
    ['..', 'names a directory, not a file'],
    ['.', 'names a directory, not a file'],
  ])('fails naming the page %j for what it is: %s', (page, problem) => {
    const odd = AREAS.map((a) => (a.key === 'area-b' ? { ...a, page } : a));
    const r = onlyFailure(checkV2AreaDefinitions(odd, tree()), V2_AREA_LABELS.page);
    expect(r.detail).toBe(`area-b's page ${JSON.stringify(page)} ${problem}`);
  });

  it.each([['CLAUDE', 'CLAUDE'], ['AreaB.local', 'AreaB.local']])('fails naming the page %s, a file the site does not publish', (page, file) => {
    const odd = AREAS.map((a) => (a.key === 'area-b' ? { ...a, page } : a));
    const r = onlyFailure(checkV2AreaDefinitions(odd, tree({ pages: ['AreaA', file] })), V2_AREA_LABELS.page);
    expect(r.detail).toBe(`area-b's page ResearchAreas/${file}.md is a file the site does not publish as a page`);
  });

  it('fails naming an area whose page is a directory rather than a file', () => {
    const root = tree({ pages: ['AreaA'] });
    mkdirSync(join(root, 'ResearchAreas', 'AreaB.md'));
    const r = onlyFailure(checkV2AreaDefinitions(AREAS, root), V2_AREA_LABELS.page);
    expect(r.detail).toBe('area-b needs ResearchAreas/AreaB.md');
  });

  it('fails once, naming the directory, when ResearchAreas/ cannot be listed', () => {
    const root = tempDir('caail-v2-nopages-');
    writeFileSync(join(root, 'Taxonomy.md'), TAXONOMY);
    const r = onlyFailure(checkV2AreaDefinitions(AREAS, root), V2_AREA_LABELS.page);
    expect(r.detail).toMatch(/^cannot list ResearchAreas\/ under .*ENOENT/);
  });

  it('takes two pages differing only in case for one page, as their route is one', () => {
    const cased = AREAS.map((a) => (a.key === 'area-b' ? { ...a, page: 'areaa' } : a));
    expect(areaListProblems(cased).pageShared).toEqual(['area-a (page AreaA), area-b (page areaa) share the route research-areas/areaa']);
  });

  it('fails naming a page two areas share', () => {
    const shared = AREAS.map((a) => (a.key === 'area-b' ? { ...a, page: 'AreaA' } : a));
    const r = onlyFailure(checkV2AreaDefinitions(shared, tree()), V2_AREA_LABELS.pageShared);
    expect(r.detail).toContain('AreaA');
  });

  it('fails naming a heading written twice', () => {
    const twice = swap(TAXONOMY, AREA_B, `${AREA_B}${AREA_B}`);
    const r = onlyFailure(checkV2AreaDefinitions(AREAS, tree({ taxonomy: twice })), V2_AREA_LABELS.once);
    expect(r.detail).toContain('### Area B');
  });

  it('fails naming an area key listed twice', () => {
    const areas = [...AREAS, { key: 'area-a', label: 'Area C', page: 'AreaC', subAreas: [] }];
    const root = tree({ taxonomy: swap(TAXONOMY, AREA_B, `${AREA_B}${AREA_C}`), pages: ['AreaA', 'AreaB', 'AreaC'] });
    const r = onlyFailure(checkV2AreaDefinitions(areas, root), V2_AREA_LABELS.keysOnce);
    expect(r.detail).toContain('area key area-a');
  });

  it('fails naming an area label listed twice', () => {
    const areas = [...AREAS, { key: 'area-c', label: 'Area B', page: 'AreaC', subAreas: [] }];
    const r = onlyFailure(checkV2AreaDefinitions(areas, tree({ pages: ['AreaA', 'AreaB', 'AreaC'] })), V2_AREA_LABELS.labelsOnce);
    expect(r.detail).toContain('"Area B"');
  });

  it('fails naming a sub-area key listed twice, across two areas', () => {
    const areas = AREAS.map((a) => (a.key === 'area-b' ? { ...a, subAreas: [{ key: 'area-a/sub-1', label: 'Sub Two' }] } : a));
    const root = tree({ taxonomy: swap(TAXONOMY, AREA_B, `${AREA_B}${SUB_TWO}`) });
    const r = onlyFailure(checkV2AreaDefinitions(areas, root), V2_AREA_LABELS.subKeysOnce);
    expect(r.detail).toContain('sub-area key area-a/sub-1');
  });

  it('fails naming a sub-area key that is also an area key', () => {
    const areas = AREAS.map((a) => (a.key === 'area-b' ? { ...a, subAreas: [{ key: 'area-a', label: 'Sub Two' }] } : a));
    const root = tree({ taxonomy: swap(TAXONOMY, AREA_B, `${AREA_B}${SUB_TWO}`) });
    const r = onlyFailure(checkV2AreaDefinitions(areas, root), V2_AREA_LABELS.subKeyNotArea);
    expect(r.detail).toContain('area-a is both an area key and a sub-area key');
  });

  it('fails naming a sub-area label that is also an area label', () => {
    const areas = AREAS.map((a) => (a.key === 'area-a'
      ? { ...a, subAreas: [...a.subAreas, { key: 'area-a/sub-b', label: 'Area B' }] } : a));
    const root = tree({ taxonomy: swap(TAXONOMY, SUB_ONE, `${SUB_ONE}#### Area B\n\nA sub-area labelled as an area is.\n\n`) });
    const r = onlyFailure(checkV2AreaDefinitions(areas, root), V2_AREA_LABELS.subLabelNotArea);
    expect(r.detail).toBe('"Area B" is both an area label and the label of sub-area area-a/sub-b');
  });

  it('fails naming a sub-area label listed twice under one area', () => {
    const areas = AREAS.map((a) => (a.key === 'area-a'
      ? { ...a, subAreas: [...a.subAreas, { key: 'area-a/sub-2', label: 'Sub One' }] } : a));
    const r = onlyFailure(checkV2AreaDefinitions(areas, tree()), V2_AREA_LABELS.subLabelsOnce);
    expect(r.detail).toContain('"Sub One"');
  });

  it('fails two areas of one key and one label, each with the same sub-area, on every repeat', () => {
    // Two entries that are one id: before these rules each found the one definition and its own
    // page, so every rule passed.
    const twins: V2Area[] = [
      { key: 'a', label: 'Same', page: 'P1', subAreas: [{ key: 'a/s', label: 'Sub S' }] },
      { key: 'a', label: 'Same', page: 'P2', subAreas: [{ key: 'a/s', label: 'Sub S' }] },
    ];
    const taxonomy = `## ${V2_DEFINITION_RULE.section}\n\n### Same\n\nSame covers a subject.\n\n#### Sub S\n\nSub S covers part of it.\n`;
    const rs = checkV2AreaDefinitions(twins, tree({ taxonomy, pages: ['P1', 'P2'] }));
    expect(failedLabels(rs)).toEqual([V2_AREA_LABELS.keysOnce, V2_AREA_LABELS.labelsOnce, V2_AREA_LABELS.subKeysOnce]);
    const r = single(checkAreaKeys(['a'], twins, { what: 'fixture keys' }));
    expect(r.ok, 'checkAreaKeys passed against a list holding one key twice').toBe(false);
    expect(r.detail).toContain('area key a is listed more than once');
  });

  it('reports an area heading written twice once, still reading the sub-areas of its first copy', () => {
    const twice = swap(TAXONOMY, AREA_B, `${AREA_B}### Area A\n\nA second copy of Area A.\n\n`);
    const r = onlyFailure(checkV2AreaDefinitions(AREAS, tree({ taxonomy: twice })), V2_AREA_LABELS.once);
    expect(r.detail).toBe('### Area A is written more than once');
  });

  it('still reads an unclaimed sub-heading under the second copy of a repeated area heading', () => {
    const twice = swap(TAXONOMY, AREA_B, `${AREA_B}### Area A\n\nA second copy of Area A.\n\n${SUB_TWO}`);
    const rs = checkV2AreaDefinitions(AREAS, tree({ taxonomy: twice }));
    expect(failedLabels(rs)).toEqual([V2_AREA_LABELS.once, V2_AREA_LABELS.claimed]);
    expect(rs.find((r) => r.label === V2_AREA_LABELS.claimed)!.detail).toContain('"#### Sub Two" under "### Area A"');
  });

  it('fails when the area list is empty, rather than passing on nothing', () => {
    // An area section with no headings, so the only defect is the empty list: against the full
    // fixture every heading would also be unclaimed.
    const root = tree({ taxonomy: `## ${V2_DEFINITION_RULE.section}\n\nNo areas yet.\n`, pages: [] });
    const r = onlyFailure(checkV2AreaDefinitions([], root), V2_AREA_LABELS.listed);
    expect(r.detail).toMatch(/no area/);
  });

  it('fails every rule that reads Taxonomy.md, naming the file, when it is absent, and still checks the pages', () => {
    const rs = checkV2AreaDefinitions(AREAS, tree({ taxonomy: null }));
    expect(failedLabels(rs)).toEqual([
      V2_AREA_LABELS.areaDefined, V2_AREA_LABELS.subAreaDefined, V2_AREA_LABELS.once, V2_AREA_LABELS.claimed,
    ]);
    for (const r of rs.filter((x) => !x.ok)) expect(r.detail).toContain('Taxonomy.md not found');
  });

  it('fails every rule that reads Taxonomy.md, naming the read error, when it is a directory', () => {
    const root = tree({ taxonomy: null });
    mkdirSync(join(root, 'Taxonomy.md'));
    let rs: CheckResult[] = [];
    expect(() => { rs = checkV2AreaDefinitions(AREAS, root); }, 'a throw here would abort all of db:check').not.toThrow();
    expect(failedLabels(rs)).toEqual([V2_AREA_LABELS.areaDefined, V2_AREA_LABELS.subAreaDefined, V2_AREA_LABELS.once, V2_AREA_LABELS.claimed]);
    for (const r of rs.filter((x) => !x.ok)) expect(r.detail).toMatch(/^cannot read Taxonomy\.md under .*EISDIR/);
  });
});

describe('checkV1DefinitionsRetired', () => {
  it('passes on a Taxonomy.md holding v2\'s section and neither of v1\'s', () => {
    expectAllPass(checkV1DefinitionsRetired(AREAS, tree()), [V1_DEFINITIONS_RETIRED_LABEL, V1_PAGES_RETIRED_LABEL]);
  });

  it.each(V1_DEFINITION_SECTIONS)('fails naming the v1 section "## %s" while it remains', (section) => {
    const root = tree({ taxonomy: `${TAXONOMY}\n## ${section}\n\n### V1 Heading\n\nA v1 definition.\n` });
    const r = onlyFailure(checkV1DefinitionsRetired(AREAS, root), V1_DEFINITIONS_RETIRED_LABEL);
    expect(r.detail).toBe(`Taxonomy.md still has "## ${section}"`);
  });

  it('fails naming both v1 sections when both remain', () => {
    const v1 = V1_DEFINITION_SECTIONS.map((h) => `## ${h}\n\n### V1 Heading\n\nA v1 definition.\n`).join('\n');
    const r = onlyFailure(checkV1DefinitionsRetired(AREAS, tree({ taxonomy: `${TAXONOMY}\n${v1}` })), V1_DEFINITIONS_RETIRED_LABEL);
    for (const h of V1_DEFINITION_SECTIONS) expect(r.detail).toContain(`"## ${h}"`);
  });

  it('fails naming the read error, without throwing, when Taxonomy.md is a directory', () => {
    const root = tree({ taxonomy: null });
    mkdirSync(join(root, 'Taxonomy.md'));
    let rs: CheckResult[] = [];
    expect(() => { rs = checkV1DefinitionsRetired(AREAS, root); }, 'a throw here would abort all of db:check').not.toThrow();
    expect(onlyFailure(rs, V1_DEFINITIONS_RETIRED_LABEL).detail).toMatch(/^cannot read Taxonomy\.md under .*EISDIR/);
  });

  it('fails naming the file when Taxonomy.md is absent', () => {
    const r = onlyFailure(checkV1DefinitionsRetired(AREAS, tree({ taxonomy: null })), V1_DEFINITIONS_RETIRED_LABEL);
    expect(r.detail).toContain('Taxonomy.md not found');
  });

  it('passes when every published page is a v2 area\'s, files the site does not publish aside', () => {
    const root = tree({ pages: ['AreaA', 'AreaB', 'CLAUDE', 'AreaB.local'] });
    expectAllPass(checkV1DefinitionsRetired(AREAS, root), [V1_DEFINITIONS_RETIRED_LABEL, V1_PAGES_RETIRED_LABEL]);
  });

  it('fails naming a published page no v2 area claims, as a v1 column\'s page left behind', () => {
    const r = onlyFailure(checkV1DefinitionsRetired(AREAS, tree({ pages: ['AreaA', 'AreaB', 'OldColumn'] })), V1_PAGES_RETIRED_LABEL);
    expect(r.detail).toBe('ResearchAreas/OldColumn.md is no v2 area\'s page');
  });

  it('fails the page rule, naming why, when ResearchAreas/ cannot be listed', () => {
    const root = tempDir('caail-v2-nopages-');
    writeFileSync(join(root, 'Taxonomy.md'), TAXONOMY);
    const r = onlyFailure(checkV1DefinitionsRetired(AREAS, root), V1_PAGES_RETIRED_LABEL);
    expect(r.detail).toMatch(/^cannot list ResearchAreas\/ under .*ENOENT/);
  });

  it('names v1\'s sections as taxonomy.ts files them today, its area and theme axes', () => {
    // The headings are typed here and in taxonomy.ts's AXIS_BY_SECTION. A misspelling here would
    // make the rule never fire, so the spelling is held to the parser's own reading of a fixture.
    // Delete this test with v1's sections, when taxonomy.ts stops reading them.
    const [v1Areas, v1Themes] = V1_DEFINITION_SECTIONS;
    const path = join(tempDir('caail-v1-sections-'), 'Taxonomy.md');
    writeFileSync(path, `## ${v1Areas}\n\n### Fixture Area\n\nAn area.\n\n## ${v1Themes}\n\n### Fixture Theme\n\nA theme.\n`);
    const { axes } = buildTaxonomyModel(path);
    expect(Object.keys(axes.area)).toEqual(['Fixture Area']);
    expect(Object.keys(axes.theme)).toEqual(['Fixture Theme']);
  });
});

// ---------------------------------------------------------------------------
// 3. Every retired subject id is in the retirement map
// ---------------------------------------------------------------------------

const sets = (o: Record<V1SubjectFamily, string[]>): SubjectIdsByFamily =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, new Set(v)])) as SubjectIdsByFamily;
const maps = (o: Record<V1SubjectFamily, Array<[string, string]>>): SubjectRenamesByFamily =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, new Map(v)])) as SubjectRenamesByFamily;

type SubjectLists = { v1: string[]; carried: string[]; retired: string[]; renamed: Array<[string, string]> };

/** v1 ids per family, each carried by v2, retired, or renamed to an id v2 carries; never two of these. */
const SUBJECT_IDS = {
  v1: { 'topic slug': ['t-1', 't-2'], 'area key': ['a-1', 'a-2', 'a-3'], alias: ['Al One', 'Al Two'], 'method label': ['M One', 'M Two'] },
  carried: { 'topic slug': [], 'area key': ['a-1', 'a-new'], alias: [], 'method label': ['M One', 'M New'] },
  retired: { 'topic slug': ['t-1', 't-2'], 'area key': ['a-2'], alias: ['Al One', 'Al Two'], 'method label': [] },
  renamed: { 'topic slug': [], 'area key': [['a-3', 'a-new']], alias: [], 'method label': [['M Two', 'M New']] },
} satisfies {
  v1: Record<V1SubjectFamily, string[]>; carried: Record<V1SubjectFamily, string[]>;
  retired: Record<V1SubjectFamily, string[]>; renamed: Record<V1SubjectFamily, Array<[string, string]>>;
};

/** The fixture with `edit` applied to one family's lists, the others untouched. */
function subjectIds(family: V1SubjectFamily, edit: (f: SubjectLists) => void) {
  const copy = structuredClone(SUBJECT_IDS) as {
    v1: Record<V1SubjectFamily, string[]>; carried: Record<V1SubjectFamily, string[]>;
    retired: Record<V1SubjectFamily, string[]>; renamed: Record<V1SubjectFamily, Array<[string, string]>>;
  };
  const lists: SubjectLists = { v1: copy.v1[family], carried: copy.carried[family], retired: copy.retired[family], renamed: copy.renamed[family] };
  edit(lists);
  copy.v1[family] = lists.v1;
  copy.carried[family] = lists.carried;
  copy.retired[family] = lists.retired;
  copy.renamed[family] = lists.renamed;
  return { v1: sets(copy.v1), carried: sets(copy.carried), retired: sets(copy.retired), renamed: maps(copy.renamed) };
}

describe('checkRetiredSubjectIds', () => {
  const labels = V1_UNCHECKED_FAMILIES.map(retiredSubjectIdsLabel);

  it('passes when every v1 subject id is carried, retired, or renamed to an id v2 carries', () => {
    expectAllPass(checkRetiredSubjectIds(subjectIds('topic slug', () => {})), labels);
  });

  it.each(V1_UNCHECKED_FAMILIES)('words the %s family\'s label and details with no "a" before a vowel', (family) => {
    // The family names start with consonants and vowels both, so an article written before one
    // reads "a area key" or "a alias" for some family.
    const ids = subjectIds(family, (f) => { f.v1.push('old-id'); f.renamed.push(['old-id', 'gone-id']); f.retired.push('never-served'); });
    const r = checkRetiredSubjectIds(ids).find((x) => x.label === retiredSubjectIdsLabel(family))!;
    expect(r.ok).toBe(false);
    expect(`${r.label}\n${r.detail}`).not.toMatch(/\ba [aeiou]/i);
  });

  describe.each(V1_UNCHECKED_FAMILIES)('the %s family', (family) => {
    const label = retiredSubjectIdsLabel(family);

    it('fails naming a v1 id that is neither carried, retired nor renamed', () => {
      const r = onlyFailure(checkRetiredSubjectIds(subjectIds(family, (f) => { f.v1.push('dropped-id'); })), label);
      expect(r.detail).toBe('neither carried by v2 nor retired nor renamed: dropped-id');
    });

    it('fails naming an id that is both carried and retired', () => {
      const ids = subjectIds(family, (f) => { f.v1.push('dual-id'); f.carried.push('dual-id'); f.retired.push('dual-id'); });
      const r = onlyFailure(checkRetiredSubjectIds(ids), label);
      expect(r.detail).toBe('carried by v2 and also retired or renamed by the map: dual-id');
    });

    it('fails naming an id that is both carried and renamed', () => {
      const ids = subjectIds(family, (f) => { f.v1.push('dual-id'); f.carried.push('kept-id', 'dual-id'); f.renamed.push(['dual-id', 'kept-id']); });
      const r = onlyFailure(checkRetiredSubjectIds(ids), label);
      expect(r.detail).toBe('carried by v2 and also retired or renamed by the map: dual-id');
    });

    it('fails naming a rename to an id v2 does not carry in the family', () => {
      const ids = subjectIds(family, (f) => { f.v1.push('old-id'); f.renamed.push(['old-id', 'gone-id']); });
      const r = onlyFailure(checkRetiredSubjectIds(ids), label);
      expect(r.detail).toBe(`renamed to a successor v2 does not carry in the ${family} family: old-id -> gone-id`);
    });

    it('fails naming an id that is both retired and renamed', () => {
      const ids = subjectIds(family, (f) => { f.v1.push('dual-id'); f.carried.push('kept-id'); f.retired.push('dual-id'); f.renamed.push(['dual-id', 'kept-id']); });
      const r = onlyFailure(checkRetiredSubjectIds(ids), label);
      expect(r.detail).toBe('both retired and renamed by the map: dual-id');
    });

    it('fails naming an id the map retires that v1 never served', () => {
      const r = onlyFailure(checkRetiredSubjectIds(subjectIds(family, (f) => { f.retired.push('never-served'); })), label);
      expect(r.detail).toBe('retired or renamed by the map, but never served by v1: never-served');
    });

    it('fails naming an id the map renames that v1 never served', () => {
      const ids = subjectIds(family, (f) => { f.carried.push('kept-id'); f.renamed.push(['never-served', 'kept-id']); });
      const r = onlyFailure(checkRetiredSubjectIds(ids), label);
      expect(r.detail).toBe('retired or renamed by the map, but never served by v1: never-served');
    });

    it.each(['v1', 'carried', 'retired', 'renamed'] as const)('fails this family by name, without throwing, when the %s input lacks it', (input) => {
      const ids = subjectIds(family, () => {});
      const short = { ...ids, [input]: Object.fromEntries(Object.entries(ids[input]).filter(([k]) => k !== family)) } as typeof ids;
      let rs: CheckResult[] = [];
      expect(() => { rs = checkRetiredSubjectIds(short); }, 'a throw here would abort all of db:check').not.toThrow();
      const r = onlyFailure(rs, label);
      expect(r.detail).toContain(`the ${input} input has no ${family} entry`);
    });

    it('fails when no v1 id is given, rather than passing on nothing', () => {
      const r = onlyFailure(checkRetiredSubjectIds(subjectIds(family, (f) => { f.v1 = []; })), label);
      expect(r.detail).toMatch(/no v1 .* id was given/);
    });
  });
});

// ---------------------------------------------------------------------------
// 4. The v2 assertions that replace the specs holding v1's subject counts and names
// ---------------------------------------------------------------------------

/** The one result a spec-replacing function returns. */
function single(rs: CheckResult[]): CheckResult {
  expect(rs).toHaveLength(1);
  return rs[0]!;
}

describe('checkAreaKeys', () => {
  it('passes on exactly the v2 area keys, in any order', () => {
    const r = single(checkAreaKeys(['area-b', 'area-a'], AREAS, { what: 'fixture keys' }));
    expect(r.ok, r.detail).toBe(true);
    expect(r.label).toContain('fixture keys');
  });

  it('fails naming a v2 area key that is missing', () => {
    const r = single(checkAreaKeys(['area-a'], AREAS, { what: 'fixture keys' }));
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('area-b');
  });

  it('fails naming a key that is not a v2 area, a sub-area key included', () => {
    const r = single(checkAreaKeys(['area-a', 'area-b', 'area-a/sub-1'], AREAS, { what: 'fixture keys' }));
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('area-a/sub-1');
  });

  it('fails naming a key listed twice', () => {
    const r = single(checkAreaKeys(['area-a', 'area-b', 'area-b'], AREAS, { what: 'fixture keys' }));
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('area-b');
  });

  it('when ordered, passes on the v2 order and fails on another, naming both orders', () => {
    expect(single(checkAreaKeys(['area-a', 'area-b'], AREAS, { what: 'fixture keys', ordered: true })).ok).toBe(true);
    const r = single(checkAreaKeys(['area-b', 'area-a'], AREAS, { what: 'fixture keys', ordered: true }));
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('area-b, area-a');
    expect(r.detail).toContain('area-a, area-b');
  });
});

describe('checkAreaRegistry', () => {
  it('passes on the v2 areas in key, label and order', () => {
    const r = single(checkAreaRegistry([{ key: 'area-a', label: 'Area A' }, { key: 'area-b', label: 'Area B' }], AREAS, 'fixture registry'));
    expect(r.ok, r.detail).toBe(true);
  });

  it('fails naming an entry whose label is not its area\'s', () => {
    const r = single(checkAreaRegistry([{ key: 'area-a', label: 'Area A' }, { key: 'area-b', label: 'Old B' }], AREAS, 'fixture registry'));
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('Old B');
  });

  it('fails on the right entries in another order', () => {
    const r = single(checkAreaRegistry([{ key: 'area-b', label: 'Area B' }, { key: 'area-a', label: 'Area A' }], AREAS, 'fixture registry'));
    expect(r.ok).toBe(false);
    expect(r.detail).toBe('entry 1 is key "area-b" label "Area B", where the v2 list has key "area-a" label "Area A"');
  });

  it('compares key and label apart, so a "=" in either cannot make two entries look alike', () => {
    const v2: V2Area[] = [{ key: 'a', label: 'b=c', page: 'P', subAreas: [] }];
    const r = single(checkAreaRegistry([{ key: 'a=b', label: 'c' }], v2, 'fixture registry'));
    expect(r.ok, 'key a=b, label c passed for key a, label b=c').toBe(false);
    expect(r.detail).toBe('entry 1 is key "a=b" label "c", where the v2 list has key "a" label "b=c"');
  });
});

describe('checkLabelLookup', () => {
  const lookupOf = (pairs: Record<string, string>) => (label: string): string | null => pairs[label] ?? null;

  it('passes when every v2 area label resolves to its own key', () => {
    const r = single(checkLabelLookup(lookupOf({ 'Area A': 'area-a', 'Area B': 'area-b' }), AREAS, 'fixture lookup'));
    expect(r.ok, r.detail).toBe(true);
  });

  it('fails naming a label that resolves to nothing', () => {
    const r = single(checkLabelLookup(lookupOf({ 'Area A': 'area-a' }), AREAS, 'fixture lookup'));
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('Area B');
  });

  it('fails naming a label that resolves to another key', () => {
    const r = single(checkLabelLookup(lookupOf({ 'Area A': 'area-a', 'Area B': 'area-a' }), AREAS, 'fixture lookup'));
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('Area B');
  });
});

describe('checkPinnedAreas', () => {
  it.each([
    ['key', ['area-a', 'area-a/sub-1']],
    ['label', ['Area B', 'Sub One']],
    ['page', ['AreaA']],
  ] as const)('passes when every pinned %s names a v2 area or sub-area', (by, pins) => {
    const r = single(checkPinnedAreas(pins, AREAS, by, 'fixture spec'));
    expect(r.ok, r.detail).toBe(true);
  });

  it.each([
    ['key', 'area-a', 'old-area'],
    ['label', 'Area A', 'Old Area'],
    ['page', 'AreaA', 'OldArea'],
  ] as const)('fails naming a pinned %s that is not in the v2 list, and only that one', (by, held, stale) => {
    const r = single(checkPinnedAreas([held, stale], AREAS, by, 'fixture spec'));
    expect(r.ok).toBe(false);
    expect(r.detail).toContain(stale);
    expect(r.detail).not.toContain(held);
  });

  it('reads a page\'s route through the site\'s own mapping, and a pinned route as the site writes it', () => {
    expect(areaRoute({ page: 'Bioprocess' })).toBe('research-areas/bioprocess');
    expect(['./research-areas/areaa/', '/research-areas/areaa', 'research-areas/areaa'].map(routeId))
      .toEqual(['research-areas/areaa', 'research-areas/areaa', 'research-areas/areaa']);
  });

  it('reads a pinned route without its fragment, query or index.html', () => {
    const pins = ['/research-areas/areab/#scope', './research-areas/areab?x=1', 'research-areas/areab/index.html', '/research-areas/areaa/index.html#top'];
    expect(pins.map(routeId)).toEqual(['research-areas/areab', 'research-areas/areab', 'research-areas/areab', 'research-areas/areaa']);
    expect(single(checkPinnedAreas(pins, AREAS, 'route', 'fixture spec')).ok, 'a route with a fragment, query or index.html was reported stale').toBe(true);
  });

  it('passes routes pinned as the specs write them, and fails naming a stale one', () => {
    const pins = ['research-areas/areaa', './research-areas/areab/', '/research-areas/areaa'];
    expect(single(checkPinnedAreas(pins, AREAS, 'route', 'fixture spec')).ok).toBe(true);
    const r = single(checkPinnedAreas([...pins, './research-areas/oldarea/'], AREAS, 'route', 'fixture spec'));
    expect(r.ok).toBe(false);
    expect(r.detail).toBe('pinned, and not in the v2 list: ./research-areas/oldarea/');
  });

  it.each([
    ['area key', 'area-a', 'area-a/sub-1'],
    ['area label', 'Area A', 'Sub One'],
  ] as const)('by %s, takes an area and fails naming a sub-area', (by, area, sub) => {
    // A spec pinning a matrix column or an area page needs an area; a v1 name v2 keeps as a
    // sub-area is neither, so it must fail here rather than pass as it does by key or label.
    expect(single(checkPinnedAreas([area], AREAS, by, 'fixture spec')).ok).toBe(true);
    const r = single(checkPinnedAreas([area, sub], AREAS, by, 'fixture spec'));
    expect(r.ok, `a sub-area passed as an ${by}`).toBe(false);
    expect(r.detail).toBe(`pinned, and not in the v2 list: ${sub}`);
  });

  it('does not take a sub-area for a page', () => {
    const r = single(checkPinnedAreas(['Sub One'], AREAS, 'page', 'fixture spec'));
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('Sub One');
  });

  it('fails when nothing is pinned, rather than passing on nothing', () => {
    const r = single(checkPinnedAreas([], AREAS, 'key', 'fixture spec'));
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/nothing is pinned/);
  });
});

describe('checkAreaPageSet', () => {
  it('passes when the pages are exactly the v2 areas\' pages', () => {
    const r = single(checkAreaPageSet(['AreaB', 'AreaA'], AREAS, 'fixture pages'));
    expect(r.ok, r.detail).toBe(true);
  });

  it('compares routes, read as the specs write them, when given the route form', () => {
    expect(single(checkAreaPageSet(['research-areas/areaa', './research-areas/areab/'], AREAS, 'fixture routes', 'route')).ok).toBe(true);
    const r = single(checkAreaPageSet(['research-areas/areaa', 'research-areas/areab', 'research-areas/oldarea'], AREAS, 'fixture routes', 'route'));
    expect(r.ok).toBe(false);
    expect(r.detail).toBe('routes no v2 area has: research-areas/oldarea');
  });

  it('fails naming a page listed more than once, which a comparison of sets would miss', () => {
    const r = single(checkAreaPageSet(['AreaA', 'AreaA', 'AreaB'], AREAS, 'fixture pages'));
    expect(r.ok, 'a repeated page passed').toBe(false);
    expect(r.detail).toBe('pages listed more than once: AreaA');
  });

  it('fails two areas sharing one page, though the page is listed once', () => {
    const sharing = AREAS.map((a) => ({ ...a, page: 'P' }));
    const r = single(checkAreaPageSet(['P'], sharing, 'fixture pages'));
    expect(r.ok, 'two areas on one page passed').toBe(false);
    expect(r.detail).toContain('the v2 area list: area-a (page P), area-b (page P) share the route research-areas/p');
  });

  it('fails naming a page no v2 area has', () => {
    const r = single(checkAreaPageSet(['AreaA', 'AreaB', 'OldColumn'], AREAS, 'fixture pages'));
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('OldColumn');
  });

  it('fails naming an area whose page is not among them', () => {
    const r = single(checkAreaPageSet(['AreaA'], AREAS, 'fixture pages'));
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('AreaB');
  });
});

describe('checkStatedAreaTotal', () => {
  it('passes when every stated total is the v2 area count', () => {
    const r = single(checkStatedAreaTotal([2, 2, 2], AREAS, 'fixture page'));
    expect(r.ok, r.detail).toBe(true);
  });

  it('fails naming a stated total that is not the v2 area count', () => {
    const r = single(checkStatedAreaTotal([2, 8, 2], AREAS, 'fixture page'));
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('8');
  });

  it('fails when no total is stated, rather than passing on nothing', () => {
    const r = single(checkStatedAreaTotal([], AREAS, 'fixture page'));
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/states no total/);
  });
});

describe('every spec-replacing check, given an empty v2 area list', () => {
  it.each([
    ['checkAreaKeys', () => checkAreaKeys([], [], { what: 'fixture keys' })],
    ['checkAreaRegistry', () => checkAreaRegistry([], [], 'fixture registry')],
    ['checkLabelLookup', () => checkLabelLookup(() => null, [], 'fixture lookup')],
    ['checkPinnedAreas', () => checkPinnedAreas(['area-a'], [], 'key', 'fixture spec')],
    ['checkAreaPageSet', () => checkAreaPageSet([], [], 'fixture pages')],
    ['checkStatedAreaTotal', () => checkStatedAreaTotal([0], [], 'fixture page')],
  ] as const)('%s fails, naming the empty list', (name, run) => {
    const r = single(run());
    expect(r.ok, `${name} passed on an empty v2 area list`).toBe(false);
    expect(r.detail).toMatch(/the v2 area list: no area was given/);
  });
});

// ---------------------------------------------------------------------------
// The spec inventory in the module header
// ---------------------------------------------------------------------------

/** site/, which the inventory's spec paths are relative to. */
const SITE = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The inventory block of v2-invariants.ts's header, comment prefixes stripped, one string per line. */
function inventoryLines(): string[] {
  const src = readFileSync(join(SITE, 'scripts', 'db', 'v2-invariants.ts'), 'utf-8');
  const start = " * ## The specs that hold v1's subject counts and names\n";
  const end = ' * Reads only:';
  expect(src.split(start).length - 1, 'the inventory heading, once').toBe(1);
  expect(src.split(end).length - 1, 'the line after the inventory, once').toBe(1);
  return src.slice(src.indexOf(start), src.indexOf(end)).split('\n').map((l) => l.replace(/^ \* ?/, ''));
}

/** The bullets among `lines`, each joined with its continuation lines. */
function bulletsOf(lines: readonly string[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    if (/^ {2}- /.test(line)) out.push(line.trim());
    else if (/^ {4}\S/.test(line) && out.length) out[out.length - 1] += ` ${line.trim()}`;
  }
  return out;
}

/** The bullets of the inventory, each joined with its continuation lines. */
function inventoryBullets(): string[] {
  return bulletsOf(inventoryLines());
}

/**
 * Each spec file a bullet among `lines` names, with every backticked span in that bullet as a
 * title of it, wherever the span sits: in the inventory, backticks mark test titles and nothing
 * else, so a title after a note is read as surely as one before it.
 */
function anchorsIn(lines: readonly string[]): Array<{ file: string; title: string }> {
  return bulletsOf(lines).flatMap((b) => {
    const file = /^- (\S+\.(?:test|spec)\.ts),/.exec(b)?.[1];
    return file === undefined ? [] : [...b.matchAll(/`([^`]+)`/g)].map((m) => ({ file, title: m[1]! }));
  });
}

/** Each spec file the inventory names, with each of its titles. */
function inventoryAnchors(): Array<{ file: string; title: string }> {
  return anchorsIn(inventoryLines());
}

/**
 * Spec files that test the v1 area registry itself (AREAS and areaKeyForLabel), which v2
 * rewrites. The later change needs the fate of every test in them, not only of those that name
 * a v1 label, so the inventory must account for each.
 */
const WHOLE_FILES = ['scripts/parser/areas.test.ts'];

/** One token of JavaScript or TypeScript source, as far as the title reader needs to tell them apart. */
interface Token { kind: 'ident' | 'string' | 'template' | 'punct' | 'regex' | 'other'; text: string; pos: number }

/** After these keywords a `/` opens a regular expression, not a division. */
const REGEX_AFTER_WORDS = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);

/**
 * The top-level tokens of `src` from `start`, skipping comments and reading strings, template
 * literals (their `${...}` parts read and dropped) and regular expressions whole, so a call
 * written inside any of them is never taken for code. With `untilBrace`, it stops at the `}`
 * that closes a template's `${`, and returns where it stopped.
 */
function lexJs(src: string, start = 0, untilBrace = false): { tokens: Token[]; end: number } {
  const tokens: Token[] = [];
  let depth = 0;
  let i = start;
  const regexAllowed = (): boolean => {
    const p = tokens[tokens.length - 1];
    if (p === undefined) return true;
    if (p.kind === 'ident') return REGEX_AFTER_WORDS.has(p.text);
    return p.kind === 'punct' && p.text !== ')' && p.text !== ']';
  };
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) { i += 1; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i += 1; continue; }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 2; continue; }
    if (c === '/' && regexAllowed()) {
      let j = i + 1;
      let inClass = false;
      for (; j < src.length && src[j] !== '\n'; j += 1) {
        if (src[j] === '\\') { j += 1; continue; }
        if (src[j] === '[') inClass = true;
        else if (src[j] === ']') inClass = false;
        else if (src[j] === '/' && !inClass) break;
      }
      j += 1;
      while (j < src.length && /[a-z]/i.test(src[j]!)) j += 1;
      tokens.push({ kind: 'regex', text: src.slice(i, j), pos: i });
      i = j;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      tokens.push({ kind: 'string', text: src.slice(i + 1, j).replace(/\\(.)/g, '$1'), pos: i });
      i = j + 1;
      continue;
    }
    if (c === '`') {
      let j = i + 1;
      while (j < src.length && src[j] !== '`') {
        if (src[j] === '\\') j += 2;
        else if (src[j] === '$' && src[j + 1] === '{') j = lexJs(src, j + 2, true).end + 1;
        else j += 1;
      }
      tokens.push({ kind: 'template', text: src.slice(i + 1, j), pos: i });
      i = j + 1;
      continue;
    }
    const word = /^[A-Za-z_$][\w$]*/.exec(src.slice(i, i + 64));
    if (word) { tokens.push({ kind: 'ident', text: word[0], pos: i }); i += word[0].length; continue; }
    if (/\d/.test(c)) {
      const num = /^\d[\w.]*/.exec(src.slice(i, i + 64))![0];
      tokens.push({ kind: 'other', text: num, pos: i });
      i += num.length;
      continue;
    }
    if (untilBrace && c === '}' && depth === 0) return { tokens, end: i };
    if (c === '{') depth += 1;
    if (c === '}') depth -= 1;
    tokens.push({ kind: 'punct', text: c, pos: i });
    i += 1;
  }
  return { tokens, end: i };
}

/** Members after `it`, `test` or `describe` that change how a test runs, and take nothing. */
const PLAIN_MODIFIERS = new Set(['skip', 'only', 'todo', 'concurrent', 'sequential', 'shuffle', 'fails', 'serial', 'parallel', 'fixme', 'fail', 'slow']);
/** Members that take a condition or a table before the call that carries the title. */
const ARGUMENT_MODIFIERS = new Set(['skipIf', 'runIf', 'each', 'for']);
/** Members that are not a test or a group at all: hooks, fixtures and settings, with no title. */
const UNTITLED_MEMBERS = new Set(['beforeEach', 'afterEach', 'beforeAll', 'afterAll', 'use', 'extend', 'info', 'setTimeout', 'step', 'configure', 'expect']);
/** Playwright's in-test annotations, which take a condition, not a title: `test.skip(cond, why)`. */
const ANNOTATIONS = new Set(['skip', 'fixme', 'fail', 'slow']);

/** A title the runner shows, and whether it names a test or a group. */
interface ReadTitle { kind: 'test' | 'describe'; title: string }

/**
 * Every test and describe title in `src`, as the runner shows it, and every call to `it`, `test`
 * or `describe` the reader cannot read: it fails closed, so a form it does not know is reported
 * rather than skipped. It reads a bare call and one after any chain of the modifiers vitest and
 * Playwright write (`.skip`, `.only`, `.todo`, `.concurrent`, `.sequential`, `.shuffle`,
 * `.fails`, `.skipIf(c)`, `.runIf(c)`, `.each(table)`, `` .each`table` ``, `.for(table)`,
 * Playwright's `test.describe` and `.serial`), and passes over hooks, fixtures and Playwright's
 * condition annotations. A name after a `.` is a method, not the runner, so a regular
 * expression's `.test('x')` is never read; nor is anything in a comment, string or template.
 * A template title keeps its `${...}` as written.
 *
 * A file may also bind one of the three names itself, `(it) => it.kind` being the common case. A
 * use the reader cannot read is set aside as that binding only when it stands in an expression
 * (not at the start of a statement) and the file binds the name (an arrow parameter, or after
 * `const`, `let`, `var` or `function`); any other is reported.
 */
function readTestTitles(src: string): { titles: ReadTitle[]; problems: string[] } {
  const tokens = lexJs(src).tokens;
  const titles: ReadTitle[] = [];
  const allProblems: string[] = [];
  const line = (pos: number): number => src.slice(0, pos).split('\n').length;
  const pastGroup = (k: number): number => {
    let depth = 0;
    for (let j = k; j < tokens.length; j += 1) {
      const t = tokens[j]!;
      if (t.kind !== 'punct') continue;
      if ('([{'.includes(t.text)) depth += 1;
      else if (')]}'.includes(t.text) && (depth -= 1) === 0) return j + 1;
    }
    return -1;
  };
  const RUNNER_NAMES = ['it', 'test', 'describe'];
  const isPunct = (t: Token | undefined, text: string): boolean => t?.kind === 'punct' && t.text === text;
  const arrowAt = (j: number): boolean => isPunct(tokens[j], '=') && isPunct(tokens[j + 1], '>');
  // The names this file binds itself: an arrow parameter, or a declaration.
  const bound = new Set<string>();
  tokens.forEach((t, k) => {
    if (t.kind !== 'ident' || !RUNNER_NAMES.includes(t.text)) return;
    const prev = tokens[k - 1];
    const next = tokens[k + 1];
    if (prev?.kind === 'ident' && ['const', 'let', 'var', 'function'].includes(prev.text)) bound.add(t.text);
    if (arrowAt(k + 1)) bound.add(t.text);
    if ((isPunct(prev, '(') || isPunct(prev, ',')) && (isPunct(next, ')') || isPunct(next, ','))) {
      for (let j = k + 1, depth = 0; j < tokens.length; j += 1) {
        if (isPunct(tokens[j], '(')) depth += 1;
        else if (isPunct(tokens[j], ')') && depth-- === 0) { if (arrowAt(j + 1)) bound.add(t.text); break; }
      }
    }
  });
  tokens.forEach((base, k) => {
    if (base.kind !== 'ident' || !RUNNER_NAMES.includes(base.text)) return;
    const before = tokens[k - 1];
    if (before?.kind === 'punct' && before.text === '.') return;
    const after = tokens[k + 1];
    if (after?.kind !== 'punct' || (after.text !== '.' && after.text !== '(')) return;
    const statement = before === undefined || (before.kind === 'punct' && ';{})'.includes(before.text));
    const problems = statement || !bound.has(base.text) ? allProblems : [];
    let kind: ReadTitle['kind'] = base.text === 'describe' ? 'describe' : 'test';
    const where = `line ${line(base.pos)}: ${base.text}`;
    let j = k + 1;
    let annotated = false;
    for (;;) {
      const t = tokens[j];
      if (t?.kind === 'punct' && t.text === '.') {
        const name = tokens[j + 1];
        if (name?.kind !== 'ident') return void problems.push(`${where}: a "." with no member after it`);
        j += 2;
        if (name.text === 'describe') { kind = 'describe'; continue; }
        if (UNTITLED_MEMBERS.has(name.text)) return;
        if (PLAIN_MODIFIERS.has(name.text)) { annotated ||= ANNOTATIONS.has(name.text); continue; }
        if (ARGUMENT_MODIFIERS.has(name.text)) {
          const arg = tokens[j];
          if (arg?.kind === 'template' && (name.text === 'each' || name.text === 'for')) { j += 1; continue; }
          if (arg?.kind === 'punct' && arg.text === '(') {
            const next = pastGroup(j);
            if (next < 0) return void problems.push(`${where}.${name.text}: its argument does not close`);
            j = next;
            continue;
          }
          return void problems.push(`${where}.${name.text}: not followed by its argument`);
        }
        return void problems.push(`${where}: a member the reader does not know, .${name.text}`);
      }
      if (t?.kind === 'punct' && t.text === '(') {
        const first = tokens[j + 1];
        if (first?.kind === 'string' || first?.kind === 'template') return void titles.push({ kind, title: first.text });
        if (annotated) return;
        return void problems.push(`${where}: a call whose first argument is not a title`);
      }
      return void problems.push(`${where}: a chain that does not end in a call`);
    }
  });
  return { titles, problems: allProblems };
}

describe('the module\'s doc comments', () => {
  it('sit directly above the exported function each describes', () => {
    const src = readFileSync(join(SITE, 'scripts', 'db', 'v2-invariants.ts'), 'utf-8');
    const exported = [...src.matchAll(/^export function (\w+)/gm)];
    expect(exported.length).toBeGreaterThan(0);
    const undocumented = exported.filter((m) => !src.slice(0, m.index).trimEnd().endsWith('*/')).map((m) => m[1]);
    expect(undocumented, 'exported functions with no doc comment directly above them').toEqual([]);
  });
});

describe('what checkV2AreaDefinitions leaves to its caller', () => {
  it('is stated in its doc: the list comes from the DB, and the agreement is the wiring change\'s', () => {
    const src = readFileSync(join(SITE, 'scripts', 'db', 'v2-invariants.ts'), 'utf-8');
    const at = src.indexOf('export function checkV2AreaDefinitions');
    const doc = src.slice(src.lastIndexOf('/**', at), at).split('\n').map((l) => l.replace(/^\s*\/?\*+\/?\s?/, '')).join(' ').replace(/\s+/g, ' ');
    expect(doc, 'the doc does not say where the list comes from').toContain('The caller builds `areas` from the DB\'s v2 area rows');
    expect(doc, 'the doc does not say who asserts the list is the DB\'s').toContain('that agreement is the wiring change\'s to assert');
  });
});

describe('which change wires each invariant', () => {
  it('is named in the header: three by the change building v2\'s tables, one by the change retiring v1\'s data', () => {
    const src = readFileSync(join(SITE, 'scripts', 'db', 'v2-invariants.ts'), 'utf-8');
    const opening = src.slice(0, src.indexOf(' * ## What changes at v2')).split('\n').map((l) => l.replace(/^\s*\/?\*+\/?\s?/, '')).join(' ').replace(/\s+/g, ' ');
    expect(opening, 'the header no longer names what the v2-building change wires')
      .toContain('adds `checkOneSubjectAxis`, `checkV2AreaDefinitions` and `checkRetiredSubjectIds` to `runChecks`');
    expect(opening, 'the header no longer says who wires the retirement check')
      .toContain('`checkV1DefinitionsRetired` is wired by the change that retires v1\'s data');
    expect(opening, 'a count of functions, which hides which ones').not.toMatch(/\bfirst (three|four|five)\b/);
  });
});

describe('the parser precondition', () => {
  /** A doc comment's text, its `*` prefixes dropped and its whitespace collapsed. */
  const prose = (comment: string): string => comment.split('\n').map((l) => l.replace(/^\s*\/?\*+\/?\s?/, '')).join(' ').replace(/\s+/g, ' ');
  const src = readFileSync(join(SITE, 'scripts', 'db', 'v2-invariants.ts'), 'utf-8');
  const sentence = `taxonomy.ts must know the \`${V2_DEFINITION_RULE.section}\` section before Taxonomy.md carries it`;

  it('is stated in the module header', () => {
    expect(prose(src.slice(0, src.indexOf('*/'))), 'the header no longer states the precondition').toContain(sentence);
  });

  it('is stated in V2_DEFINITION_RULE\'s comment', () => {
    const at = src.indexOf('export const V2_DEFINITION_RULE');
    const comment = src.slice(src.lastIndexOf('/**', at), at);
    expect(prose(comment), 'the rule\'s comment no longer states the precondition').toContain(sentence);
  });
});

/** How many test or describe titles in `src` the reader reads as `title`: a string that is not a title never counts. */
function titleCount(src: string, title: string): number {
  return readTestTitles(src).titles.filter((t) => t.title === title).length;
}

describe('readTestTitles, the reader the inventory test uses', () => {
  it('counts a title only where it is one, never an equal string elsewhere', () => {
    const src = ["const label = 'a shared phrase';", "it('a shared phrase', () => {});", "expect(x).toBe('only a string');"].join('\n');
    expect(titleCount(src, 'a shared phrase')).toBe(1);
    expect(titleCount(src, 'only a string')).toBe(0);
  });

  it('reads every form of test and describe call, and nothing in a comment, string or method', () => {
    const src = [
      "it('plain', () => {});",
      'test("double", () => {});',
      "it.skip('skipped', () => {});",
      'it.only(`only`, () => {});',
      "it.todo('todo');",
      "it.concurrent.sequential('chained', () => {});",
      "describe.shuffle('shuffled', () => {});",
      "test.each([\n  [1, 'a (b)'],\n  [2, ')'],\n])('each %s', () => {});",
      "it.each(WHOLE)( 'each spaced', () => {});",
      "it.for([1, 2])('for %s', () => {});",
      "it.skipIf(process.env.CI)('skip if', () => {});",
      "it.runIf(isMac)('run if', () => {});",
      'it.each`\n  a    | b\n  ${1} | ${2}\n`(\'tagged $a\', () => {});',
      "test('on ${route}'.length ? `on ${route}` : '', () => {});",
      "describe('a group', () => {});",
      "test.describe.serial('a serial group', () => {});",
      "test.describe.configure({ mode: 'serial' });",
      "test.beforeEach(async () => {});",
      "test.skip(process.platform === 'win32', 'a reason, not a title');",
      "test.use({ locale: 'en' });",
      "// it('in a comment', () => {});",
      "const s = \"it('in a string')\";",
      "const t = `it('in a template ${'x'}')`;",
      "const re = /it\\('x'\\)/; re.test('not a title');",
      "expect(/['\"]/.test('nor this')).toBe(true);",
    ].join('\n');
    const read = readTestTitles(src);
    expect(read.problems).toEqual([]);
    expect(read.titles.map((t) => `${t.kind}: ${t.title}`)).toEqual([
      'test: plain', 'test: double', 'test: skipped', 'test: only', 'test: todo', 'test: chained',
      'describe: shuffled', 'test: each %s', 'test: each spaced', 'test: for %s', 'test: skip if',
      'test: run if', 'test: tagged $a', 'test: on ${route}', 'describe: a group', 'describe: a serial group',
    ]);
  });

  it('sets aside the file\'s own binding of a runner name, and only that', () => {
    const src = [
      "list.filter((it) => it.kind === 'paper');",
      "const pick = (x, it) => it.slug;",
      "it('real', () => {});",
    ].join('\n');
    expect(readTestTitles(src)).toEqual({ titles: [{ kind: 'test', title: 'real' }], problems: [] });
    expect(readTestTitles("const x = foo(it.kind);").problems).toEqual(['line 1: it: a member the reader does not know, .kind']);
  });

  it('reports a call it cannot read, rather than skipping it', () => {
    const read = readTestTitles(["it.weird('x', () => {});", 'it(nameOfTest, () => {});', 'test.each;'].join('\n'));
    expect(read.titles).toEqual([]);
    expect(read.problems).toEqual([
      'line 1: it: a member the reader does not know, .weird',
      'line 2: it: a call whose first argument is not a title',
      'line 3: test.each: not followed by its argument',
    ]);
  });

  it('reads this very file, it.each titles and all, with nothing it cannot read', () => {
    const read = readTestTitles(readFileSync(fileURLToPath(import.meta.url), 'utf-8'));
    expect(read.problems).toEqual([]);
    const titles = read.titles.map((t) => t.title);
    expect(titles).toContain('accounts for every test in %s, the v1 registry\'s own tests');
    expect(titles).toContain('fails naming the v1 section "## %s" while it remains');
  });
});

describe('the spec inventory in the module header', () => {
  it.each(WHOLE_FILES)('accounts for every test in %s, the v1 registry\'s own tests', (file) => {
    const read = readTestTitles(readFileSync(join(SITE, file), 'utf-8'));
    expect(read.problems, `calls in ${file} the reader cannot read`).toEqual([]);
    const titles = read.titles.filter((t) => t.kind === 'test').map((t) => t.title);
    expect(titles.length, `no test title read from ${file}`).toBeGreaterThan(0);
    const named = new Set(inventoryAnchors().filter((a) => a.file === file).map((a) => a.title));
    expect(titles.filter((title) => !named.has(title)), `tests in ${file} the inventory does not account for`).toEqual([]);
  });

  it('reads every backticked title in a bullet, one after a note included', () => {
    const lines = ['  - scripts/a.test.ts, `one` (a fixture note) and `two`: what it asserts -> retires.', '    continued, `three`.'];
    expect(anchorsIn(lines).map((a) => a.title)).toEqual(['one', 'two', 'three']);
  });

  it('anchors no entry by a line number, which moves with any edit to the spec', () => {
    const byLine = inventoryLines().join(' ').match(/\S+\.(?:test|spec)\.ts:\d[\d, -]*/g) ?? [];
    expect(byLine, 'entries anchored by line number').toEqual([]);
  });

  it('gives every entry a spec file and at least one test title', () => {
    const bullets = inventoryBullets();
    expect(bullets.length).toBeGreaterThan(0);
    const untitled = bullets.filter((b) => !/^- \S+\.(?:test|spec)\.ts, `[^`]+`/.test(b));
    expect(untitled, 'entries with no test title').toEqual([]);
  });

  it('names only titles that are, once each, a test or describe title the reader reads in that file', () => {
    const anchors = inventoryAnchors();
    expect(anchors.length, 'the inventory names no test title at all').toBeGreaterThan(0);
    const wrong: string[] = [];
    for (const { file, title } of anchors) {
      const path = join(SITE, file);
      if (!existsSync(path)) { wrong.push(`${file}: no such file`); continue; }
      const times = titleCount(readFileSync(path, 'utf-8'), title);
      if (times !== 1) wrong.push(`${file}: "${title}" is ${times} titles`);
    }
    expect(wrong).toEqual([]);
  });

  it('reads every spec file it names without a call the reader cannot read', () => {
    const files = [...new Set(inventoryAnchors().map((a) => a.file))].filter((f) => existsSync(join(SITE, f)));
    expect(files.length).toBeGreaterThan(0);
    const problems = files.flatMap((f) => readTestTitles(readFileSync(join(SITE, f), 'utf-8')).problems.map((p) => `${f} ${p}`));
    expect(problems, 'calls the reader would otherwise skip').toEqual([]);
  });

  it('is labelled a dated snapshot and carries the command that re-derives it', () => {
    const text = inventoryLines().join('\n');
    expect(text).toContain('Snapshot taken 2026-12-14');
    expect(text).toMatch(/^ {2}grep -rnE /m);
  });
});

describe('this file\'s header', () => {
  it('names, as the exceptions, exactly the suites that read this checkout\'s tree', () => {
    const own = readFileSync(fileURLToPath(import.meta.url), 'utf-8');
    const header = own.slice(0, own.indexOf('*/'));
    const named = [...header.matchAll(/^ \* {3}- "(.+)"$/gm)].map((m) => m[1]!);
    // A top-level suite reads the tree when its body reads a file under SITE or this file itself.
    const lines = own.split('\n');
    const readers: string[] = [];
    lines.forEach((line, i) => {
      const title = /^describe\((['"])(.*)\1, /.exec(line)?.[2]?.replace(/\\(.)/g, '$1');
      if (title === undefined || title === 'this file\'s header') return;
      const close = lines.findIndex((l, j) => j > i && l === '});');
      const body = lines.slice(i, close).join('\n');
      if (/\bSITE\b|import\.meta\.url/.test(body)) readers.push(title);
    });
    expect(readers.length, 'no suite reads the tree, so this would check nothing').toBeGreaterThan(0);
    expect(named, 'the header\'s list of suites that read the tree').toEqual(readers);
  });
});
