/**
 * subject-id-map-check.test.ts: db:check's rules for the subject half of the id map and the v1
 * method labels, each passing on the committed tree and failing on a fixture checkout with one
 * defect. The fixture checkouts copy the committed map, spec copy and Taxonomy.md and change one
 * thing; the DB is the committed one, so every id a case names is read from it, not typed.
 */

import { afterAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { importNdjson, REPO_ROOT } from './lib';
import {
  checkSubjectIdMap,
  checkV1MethodLabels,
  DB_SOURCE,
  placementSpecDirOf,
  readDbV1MethodLabels,
  SUBJECT_ID_MAP_COMMAND,
  SUBJECT_MAP_DERIVED_LABEL,
  subjectIdMapPathOf,
  subjectMapCoverageLabel,
  subjectMapCoverageProblems,
  v1MethodLabelProblems,
  v1MethodLabelsLabel,
} from './subject-id-map';
import { V1_DRY_RUN_FILE, VOCABULARY_FILE } from '../parser/placement-spec';
import { SUBJECT_KINDS } from '../parser/subject-id-map-api';
import type { SubjectEntry } from '../parser/subject-id-map-api';

const db = importNdjson();
const mapText = readFileSync(subjectIdMapPathOf(REPO_ROOT), 'utf-8');
const entries = (JSON.parse(mapText) as { entries: SubjectEntry[] }).entries;
const specDir = placementSpecDirOf(REPO_ROOT);
const specFile = (f: string) => readFileSync(join(specDir, f), 'utf-8');
const vocab = JSON.parse(specFile(VOCABULARY_FILE));
const taxonomyText = readFileSync(join(REPO_ROOT, 'Taxonomy.md'), 'utf-8');
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

const scratch = mkdtempSync(join(tmpdir(), 'subject-id-map-check-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let roots = 0;

interface Change {
  /** The map's entries, changed; or a text to write as the map; or null for no map. */
  map?: ((e: SubjectEntry[]) => SubjectEntry[]) | string | null;
  /** The dry run, changed, then pinned unless `repin` is false. */
  dry?: (d: Record<string, Record<string, { v2_keys: string[]; other_targets: string[]; split: boolean }>>) => void;
  repin?: boolean;
  taxonomy?: string | null;
}

/** A checkout holding the committed map, spec copy and Taxonomy.md, with `change` applied. */
function root(change: Change = {}): string {
  const dir = join(scratch, `root-${++roots}`);
  const spec = placementSpecDirOf(dir);
  mkdirSync(join(dir, 'site', 'db'), { recursive: true });
  mkdirSync(spec, { recursive: true });
  const map = change.map;
  if (map !== null) {
    const text = map === undefined ? mapText : typeof map === 'string' ? map : json({ entries: map(structuredClone(entries)) });
    writeFileSync(subjectIdMapPathOf(dir), text);
  }
  const dry = JSON.parse(specFile(V1_DRY_RUN_FILE));
  change.dry?.(dry);
  const dryText = json(dry);
  const pin = JSON.parse(specFile('PIN.json'));
  if (change.repin !== false) pin.files[V1_DRY_RUN_FILE] = createHash('sha256').update(dryText).digest('hex');
  writeFileSync(join(spec, VOCABULARY_FILE), specFile(VOCABULARY_FILE));
  writeFileSync(join(spec, V1_DRY_RUN_FILE), dryText);
  writeFileSync(join(spec, 'PIN.json'), json(pin));
  if (change.taxonomy !== null) writeFileSync(join(dir, 'Taxonomy.md'), change.taxonomy ?? taxonomyText);
  return dir;
}

const run = (dir: string) => {
  const [derived, covered] = checkSubjectIdMap(db, dir);
  return { derived: derived!, covered: covered! };
};
const firstOf = (test: (e: SubjectEntry) => boolean) => {
  const e = entries.find(test);
  if (e === undefined) throw new Error('fixture: the committed map has no entry of the shape this case needs');
  return e;
};

describe('the subject id map rules', () => {
  it('pass on the committed tree, and on a checkout copying it unchanged', () => {
    for (const results of [checkSubjectIdMap(db), checkSubjectIdMap(db, root())]) {
      expect(results.map((r) => r.label)).toEqual([SUBJECT_MAP_DERIVED_LABEL, subjectMapCoverageLabel(DB_SOURCE)]);
      expect(results.filter((r) => !r.ok), results.map((r) => r.detail).join('; ')).toEqual([]);
    }
  });

  it('refuse an entry the dry run maps otherwise, naming it and saying how to regenerate', () => {
    const target = firstOf((e) => e.kind === 'id');
    const other = vocab.sub_areas.find((k: string) => target.kind === 'id' && k !== target.v2Key);
    const changed = (e: SubjectEntry) => (e.family === target.family && e.v1Id === target.v1Id ? { ...e, v2Key: other } as SubjectEntry : e);
    const { derived, covered } = run(root({ map: (es) => es.map(changed) }));
    expect(derived.ok).toBe(false);
    expect(derived.detail).toContain(`the dry run maps these otherwise: ${target.family} "${target.v1Id}"`);
    expect(derived.detail).toContain(SUBJECT_ID_MAP_COMMAND);
    expect(covered.ok).toBe(true);
  });
  it('refuse a map missing an entry, by both rules', () => {
    const target = firstOf((e) => e.family === 'area');
    const { derived, covered } = run(root({ map: (es) => es.filter((e) => !(e.family === 'area' && e.v1Id === target.v1Id)) }));
    expect(derived.detail).toContain(`the dry run maps the area "${target.v1Id}", which the map has no entry for`);
    expect(covered.detail).toContain(`no entry for the v1 area "${target.v1Id}", which the DB holds`);
  });
  it('refuse an alias the DB does not hold, though the dry run maps it as its topic', () => {
    const like = firstOf((e) => e.family === 'alias');
    const { derived, covered } = run(root({ map: (es) => [...es, { ...like, v1Id: 'Zz Fixture Group' } as SubjectEntry] }));
    expect(derived.ok, derived.detail).toBe(true);
    expect(covered.detail).toContain('an entry for the alias "Zz Fixture Group", which the DB does not hold');
  });
  it('refuse an alias recorded as following another topic than the DB says', () => {
    const alias = firstOf((e) => e.family === 'alias');
    const topic = firstOf((e) => e.family === 'topic' && alias.family === 'alias' && e.v1Id !== alias.topic);
    const { family: _f, v1Id: _v, ...mapping } = topic;
    const moved = { family: 'alias', v1Id: alias.v1Id, topic: topic.v1Id, ...mapping } as SubjectEntry;
    const { derived, covered } = run(root({ map: (es) => es.map((e) => (e.family === 'alias' && e.v1Id === alias.v1Id ? moved : e)) }));
    expect(derived.ok, derived.detail).toBe(true);
    expect(covered.detail).toContain(`aliases following another topic than in the DB: "${alias.v1Id}"`);
  });
  it('refuse an entry listed twice', () => {
    const twice = firstOf((e) => e.family === 'topic');
    const { derived } = run(root({ map: (es) => [...es, twice] }));
    expect(derived.detail).toContain(`the topic "${twice.v1Id}" has more than one entry`);
  });
  it('refuse a map whose entries are right but not written as the generator writes them', () => {
    const { derived, covered } = run(root({ map: JSON.stringify({ entries }) }));
    expect(derived.detail).toContain('every entry is what the dry run gives, but not in the order or form the generator writes');
    expect(covered.ok).toBe(true);
  });
  it.each([
    ['no map', null, 'cannot be read'],
    ['a map that is not JSON', '{ "entries": [', 'is not JSON'],
    ['a map with an entry no schema allows', json({ entries: [{ family: 'area', v1Id: 'media', kind: 'retired' }] }), 'does not hold { entries: [...] } of valid entries'],
  ])('refuse %s, by both rules', (_what, map, message) => {
    const { derived, covered } = run(root({ map }));
    expect(derived.detail).toContain(message);
    expect(covered.detail).toContain(message);
  });
  it('refuse a map the pinned dry run no longer gives', () => {
    const target = firstOf((e) => e.family === 'topic' && e.kind === 'id');
    const { derived } = run(root({ dry: (d) => { d.topics![target.v1Id]!.v2_keys = [vocab.areas[0]]; } }));
    expect(derived.detail).toContain(`the dry run maps these otherwise: topic "${target.v1Id}"`);
  });
  it('refuse a dry run edited after it was pinned, without telling anyone to regenerate', () => {
    const target = firstOf((e) => e.family === 'topic');
    const { derived } = run(root({ dry: (d) => { d.topics![target.v1Id]!.split = !d.topics![target.v1Id]!.split; }, repin: false }));
    expect(derived.detail).toContain('no longer matches its pin');
    // The remedy the other cases name cannot work here: main() calls the same loader and throws
    // the same error, so regenerating cannot mend a pin. Asserted as an absence because that is
    // the half a revert would take out quietly: the positive direction is covered above.
    expect(derived.detail).not.toContain(SUBJECT_ID_MAP_COMMAND);
    expect(derived.detail).toContain('spec:vendor');
  });
  it('refuse a map it cannot read AND a dry run off its pin, naming both and neither remedy', () => {
    const target = firstOf((e) => e.family === 'topic');
    const { derived } = run(root({
      map: null,
      dry: (d) => { d.topics![target.v1Id]!.split = !d.topics![target.v1Id]!.split; },
      repin: false,
    }));
    // Both problems, because fixing either alone leaves the check red, and an earlier form of the
    // suppression reported only the map and then named the command that cannot run.
    expect(derived.detail).toContain('cannot be read');
    expect(derived.detail).toContain('no longer matches its pin');
    expect(derived.detail).not.toContain(SUBJECT_ID_MAP_COMMAND);
  });
  it('accounts for every committed entry in the kinds the generator reports', () => {
    // What holds SUBJECT_KINDS to the schema, since no CI step type-checks these scripts. It
    // fires once a kind the list lacks reaches the data, which is the moment the generator's
    // per-kind breakdown would start disagreeing with its own family totals. A kind added to the
    // schema and not yet used by any entry still passes here, deliberately: nothing is lying yet.
    for (const e of entries) expect(SUBJECT_KINDS).toContain(e.kind);
    expect(entries.length).toBeGreaterThan(0);
  });
});

describe('the coverage rule, from any source', () => {
  const population = { areas: ['area-one'], topics: ['topic-one'], aliases: [{ alias: 'Group One', topic: 'topic-one' }] };
  const map: SubjectEntry[] = [
    { family: 'area', v1Id: 'area-one', kind: 'id', v2Key: 'key-a' },
    { family: 'topic', v1Id: 'topic-one', kind: 'id', v2Key: 'key-a' },
    { family: 'alias', v1Id: 'Group One', topic: 'topic-one', kind: 'id', v2Key: 'key-a' },
  ];
  it('passes a map listing exactly the ids the source holds', () => {
    expect(subjectMapCoverageProblems(map, population, 'the fixture')).toEqual([]);
  });
  it('names the source in what it refuses, both ways', () => {
    expect(subjectMapCoverageProblems(map.slice(1), population, 'the fixture')).toEqual(['no entry for the v1 area "area-one", which the fixture holds']);
    expect(subjectMapCoverageProblems(map, { ...population, topics: [] }, 'the fixture'))
      .toContain('an entry for the topic "topic-one", which the fixture does not hold');
  });
});

describe('the v1 method label rule', () => {
  const labels = readDbV1MethodLabels(db);

  it('passes on the committed tree', () => {
    expect(checkV1MethodLabels(db)).toEqual([{ label: v1MethodLabelsLabel(DB_SOURCE), ok: true, detail: '' }]);
  });
  it('refuses a v1 method row renamed in Taxonomy.md, naming the v1 label and asking for a decision', () => {
    const label = labels[0]!;
    const heading = `### ${label}\n`;
    expect(taxonomyText.split(heading).length - 1).toBe(1);
    const [result] = checkV1MethodLabels(db, root({ taxonomy: taxonomyText.replace(heading, `### ${label} (renamed)\n`) }));
    expect(result!.ok).toBe(false);
    expect(result!.detail).toContain(`no longer a method row in Taxonomy.md: "${label}"`);
    expect(result!.detail).toContain('needs a decision on what its v1 label maps to');
  });
  it('refuses when Taxonomy.md cannot be read', () => {
    const [result] = checkV1MethodLabels(db, root({ taxonomy: null }));
    expect(result!.ok).toBe(false);
    expect(result!.detail).toContain('Taxonomy.md cannot be read as a taxonomy');
  });
  it('names every label that is no row, and none that is', () => {
    expect(v1MethodLabelProblems(['Row A', 'Row B'], new Set(['Row A', 'Row B']))).toEqual([]);
    expect(v1MethodLabelProblems(['Row A', 'Row B', 'Row C'], new Set(['Row B']))).toEqual(['no longer a method row in Taxonomy.md: "Row A", "Row C"']);
  });
});
