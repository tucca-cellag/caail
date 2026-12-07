/**
 * The fixed question set against the corpus it was written for, and the two
 * measures it scores answers by, in both directions: a scorer that counted
 * every answer right would pass a test that only fed it right answers.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildCorpus, type ApiFiles, type CorpusEntry } from './corpus.ts';
import { citedEntryIds, modelInput } from './model.ts';
import type { RetrievedEntry } from './retrieval.ts';
import {
  CANDIDATES,
  ENTRY_READ_BATCH,
  INDEX_DISAGREEMENT_ADVICE,
  SHAPES,
  candidatesArg,
  corpusRecordProblem,
  entryReadBatches,
  linksIn,
  misnamedCitations,
  mustCiteIds,
  questionSetProblems,
  requestPlan,
  rightEntryBar,
  scoreAnswer,
  staleEntries,
  staleEntriesProblem,
  tally,
  type AnswerScore,
  type ExpectedEntry,
  type Question,
  type QuestionSet,
} from './question-set.ts';
import { corpusRecord, planBuild, refusingRecord, runBuild, type CloudflareApi, type IndexVector } from './index-build.ts';
import { EMBEDDING_DIMENSIONS } from './settings.ts';
import { vectorId } from './ids.ts';
import { fastestRun } from './test-env.ts';
import { WORD_LIMIT } from './words.ts';

const apiFile = (name: string) => JSON.parse(readFileSync(new URL(`../../../site/public/api/${name}`, import.meta.url), 'utf8'));
const api: ApiFiles = {
  index: apiFile('index.json'),
  catalog: apiFile('catalog.json'),
  papers: apiFile('papers.json'),
  datasets: apiFile('datasets.json'),
  taxonomy: apiFile('taxonomy.json'),
  reports: apiFile('reports.json'),
};
const corpus = buildCorpus(api);
const entryIds = new Set(corpus.map((entry) => entry.id));
const entry = (id: string): RetrievedEntry => {
  const found = corpus.find((e) => e.id === id);
  if (!found) throw new Error(`fixture: ${id} is not in the corpus`);
  return { id: found.id, kind: found.kind, name: found.name, link: found.link, text: found.text };
};

const committed: QuestionSet = JSON.parse(readFileSync(new URL('../eval/questions.json', import.meta.url), 'utf8'));

describe('the committed question set', () => {
  // Its corpusDate is deliberately not compared with the API's: every catalog
  // edit re-dates the corpus, and a set whose entries are all still there has
  // not failed. Each expected id is checked here instead, and score:plan warns
  // when the dates differ so the entries are re-read before a run.
  it('names only entries the corpus holds, with nothing else wrong', () => {
    expect(questionSetProblems(committed, entryIds)).toEqual([]);
  });

  it('covers every shape, and its bar is 17 of its 21 questions', () => {
    for (const shape of SHAPES) expect(committed.questions.some((q) => q.shape === shape)).toBe(true);
    // Read from the committed set, so a set that grows or shrinks fails here and
    // this name is corrected with it.
    expect(committed.questions).toHaveLength(21);
    expect(rightEntryBar(committed.questions.length)).toBe(17);
  });

  // A report question is only a report question if what it must cite are
  // reports: one citing a paper or a tool would not test that a model cites a
  // field report when that is the answer.
  it('asks each report question for field reports only', () => {
    const reports = committed.questions.filter((q) => q.shape === 'report');
    expect(reports.length).toBeGreaterThan(0);
    for (const q of reports) {
      for (const id of q.mustCite.flat()) expect(corpus.find((e) => e.id === id)?.kind, `${q.id}: ${id}`).toBe('report');
    }
  });
});

describe('questionSetProblems rejects', () => {
  const good: Question = { id: 'q', shape: 'tool', question: 'Which tool?', mustCite: [['sw:cellpose']] };
  const setOf = (...questions: Question[]): QuestionSet => ({
    corpusDate: '2026-11-14',
    questions: [
      ...questions,
      ...SHAPES.filter((s) => !questions.some((q) => q.shape === s)).map((shape) => ({ ...good, id: `fill-${shape}`, shape })),
    ],
  });

  it('accepts a well-formed set, so the rejections below are not a blanket refusal', () => {
    expect(questionSetProblems(setOf(good), entryIds)).toEqual([]);
  });

  it.each<[string, QuestionSet, RegExp]>([
    ['an entry the corpus does not hold', setOf({ ...good, mustCite: [['sw:no-such-tool']] }), /sw:no-such-tool is not in the corpus/],
    ['an id used twice', setOf(good, { ...good }), /id used twice/],
    ['an unknown shape', setOf({ ...good, shape: 'opinion' as never }), /shape "opinion"/],
    ['an empty group', setOf({ ...good, mustCite: [[]] }), /empty mustCite group/],
    ['no groups', setOf({ ...good, mustCite: [] }), /mustCite names no group/],
    ['an empty question', setOf({ ...good, question: '   ' }), /word limit/],
    ['a question over the word limit', setOf({ ...good, question: 'word '.repeat(WORD_LIMIT + 1) }), /word limit/],
    ['a corpus date that is not a date', { ...setOf(good), corpusDate: 'today' }, /corpusDate/],
    ['a missing shape', { corpusDate: '2026-11-14', questions: [good] }, /no question of shape dataset/],
    [
      'an entry that is not an object, reported rather than thrown',
      { ...setOf(good), questions: [...setOf(good).questions, null as never] },
      new RegExp(`question ${setOf(good).questions.length + 1}: not an object`),
    ],
    ['a missing report question', { ...setOf(good), questions: setOf(good).questions.filter((q) => q.shape !== 'report') }, /no question of shape report/],
  ])('%s', (_, set, problem) => {
    expect(questionSetProblems(set, entryIds).join('\n')).toMatch(problem);
  });
});

describe('scoreAnswer', () => {
  const cellpose = entry('sw:cellpose');
  const stardist = entry('sw:stardist');
  const fcs = entry('db:fcs-free-database');
  const entries = [cellpose, stardist, fcs];
  const segmentation: Question = { id: 's', shape: 'tool', question: 'q', mustCite: [['sw:cellpose', 'sw:cellprofiler']] };

  it('counts an answer citing one entry of the group as right', () => {
    const score = scoreAnswer(segmentation, entries, `Use [Cellpose](${cellpose.link}).`);
    expect(score).toMatchObject({ retrieved: true, rightEntry: true, cited: ['sw:cellpose'], outsideLinks: [] });
  });

  it('counts an answer citing only other entries as wrong', () => {
    const score = scoreAnswer(segmentation, entries, `Try [StarDist](${stardist.link}).`);
    expect(score).toMatchObject({ rightEntry: false, cited: ['sw:stardist'], outsideLinks: [] });
  });

  it('counts an answer that names the right entry without its link as wrong', () => {
    expect(scoreAnswer(segmentation, entries, 'Cellpose segments cells.').rightEntry).toBe(false);
  });

  it('needs one entry of every group, not of any group', () => {
    const both: Question = { ...segmentation, mustCite: [['sw:cellpose'], ['db:fcs-free-database']] };
    expect(scoreAnswer(both, entries, `[Cellpose](${cellpose.link})`).rightEntry).toBe(false);
    expect(scoreAnswer(both, entries, `[Cellpose](${cellpose.link}) and [FCS-Free](${fcs.link})`).rightEntry).toBe(true);
  });

  it('flags a made-up, an altered and an outside link, and still counts the real one', () => {
    const answer = [
      `[Cellpose](${cellpose.link})`,
      `[made up](${cellpose.link.replace(/[^/]+\/?$/, 'not-an-entry/')})`,
      'see https://www.cellpose.org for more',
    ].join(' ');
    const score = scoreAnswer(segmentation, entries, answer);
    expect(score.rightEntry).toBe(true);
    expect(score.outsideLinks).toHaveLength(2);
    expect(score.outsideLinks).toContain('https://www.cellpose.org');
  });

  it('flags a link to a real entry the answer was not given', () => {
    const notSupplied = entry('sw:cellprofiler');
    const score = scoreAnswer(segmentation, entries, `[CellProfiler](${notSupplied.link})`);
    expect(score).toMatchObject({ rightEntry: false, cited: [], outsideLinks: [notSupplied.link] });
  });

  it('says when retrieval never supplied a right entry, so the miss is not the model', () => {
    expect(scoreAnswer(segmentation, [stardist, fcs], 'CAAIL holds nothing on this.').retrieved).toBe(false);
  });

  // The link text measure is recorded, and changes neither of the others.
  it('records the entries cited other than by name, and still counts an answer citing [Entry 1](link) as right', () => {
    const score = scoreAnswer(segmentation, entries, `Use [Entry 1](${cellpose.link}) or [StarDist](${stardist.link}).`);
    expect(score).toMatchObject({ rightEntry: true, cited: ['sw:cellpose', 'sw:stardist'], outsideLinks: [], misnamed: ['sw:cellpose'] });
  });
});

describe('misnamedCitations', () => {
  const cellpose = entry('sw:cellpose');
  const paper = entry('paper:21');
  // A name holding balanced brackets, with a link of the corpus's own form.
  const bracketed: RetrievedEntry = { ...entry('sw:stardist'), id: 'sw:bracketed', name: 'StarDist [2D] (nuclei)' };
  const entries = [cellpose, paper, bracketed];

  it.each<[string, string, string[]]>([
    ['every entry cited as [name](link)', `[${cellpose.name}](${cellpose.link}) and [${paper.name}](${paper.link}).`, []],
    ['a name with balanced brackets, written whole', `See [${bracketed.name}](${bracketed.link}).`, []],
    ['a citation at the very start of the answer', `[${cellpose.name}](${cellpose.link}) segments cells.`, []],
    // The link is percent-encoded and still names the paper.
    ['a percent-encoded link with the name', `[${paper.name}](${paper.link.replace('paper:21', 'paper%3A21')})`, []],
    ['[Entry 1](link)', `Yes: [Entry 1](${cellpose.link}).`, ['sw:cellpose']],
    ['[here](link)', `See [here](${paper.link}).`, ['paper:21']],
    ['a bare link', `See ${cellpose.link}.`, ['sw:cellpose']],
    ['a bare link at the very start of the answer', `${cellpose.link} segments cells.`, ['sw:cellpose']],
    ['the inner part of a bracketed name', `See [2D] (nuclei)](${bracketed.link}).`, ['sw:bracketed']],
    ['the name in other case', `[${cellpose.name.toUpperCase()}](${cellpose.link})`, ['sw:cellpose']],
    ['the name inside longer link text', `[the ${cellpose.name} tool](${cellpose.link})`, ['sw:cellpose']],
    ['the name, with a Markdown title after the link', `[${cellpose.name}](${cellpose.link} "Cellpose")`, []],
    ['the name with the link never closed', `[${cellpose.name}](${cellpose.link} and more`, ['sw:cellpose']],
    // Harmless forms of the same citation, which the rule's exact name allows.
    ['an angle-bracket destination', `[${cellpose.name}](<${cellpose.link}>)`, []],
    ['an angle-bracket destination with a title', `[${cellpose.name}](<${cellpose.link}> "Cellpose")`, []],
    ['a title in single quotes', `[${cellpose.name}](${cellpose.link} 'Cellpose')`, []],
    ['a title in parentheses', `[${cellpose.name}](${cellpose.link} (Cellpose))`, []],
    ['a full stop the link reader strips, before the closing parenthesis', `[${cellpose.name}](${cellpose.link}.)`, []],
    ['a comma the link reader strips, before the closing parenthesis', `[${paper.name}](${paper.link},)`, []],
    ['emphasis the link reader strips, inside angle brackets', `[${cellpose.name}](<${cellpose.link}*>)`, []],
    // Still misnamed: the rule asks for the exact name, and a closed link.
    ['a shortened name', `[${paper.name.slice(0, 20)}](${paper.link})`, ['paper:21']],
    ['an altered name', `[${cellpose.name}s](${cellpose.link})`, ['sw:cellpose']],
    ['an angle bracket never closed', `[${cellpose.name}](<${cellpose.link})`, ['sw:cellpose']],
    ['a title with no space before it', `[${cellpose.name}](${cellpose.link}"Cellpose")`, ['sw:cellpose']],
    ['the name as a bare autolink', `${cellpose.name}: <${cellpose.link}>`, ['sw:cellpose']],
    ['one entry by name and once more not', `[${cellpose.name}](${cellpose.link}), also ${cellpose.link}`, ['sw:cellpose']],
    ['nothing cited', 'CAAIL holds nothing on that.', []],
    ['only an outside link', '[Cellpose](https://www.cellpose.org)', []],
  ])('for %s', (_label, answer, expected) => {
    expect(misnamedCitations(answer, entries)).toEqual(expected);
  });

  it('lists entries in the order retrieval supplied them, each once', () => {
    const answer = `[here](${bracketed.link}) [Entry 1](${cellpose.link}) [Entry 1](${cellpose.link})`;
    expect(misnamedCitations(answer, entries)).toEqual(['sw:cellpose', 'sw:bracketed']);
  });

  it('is read in linear time from an answer with many links', () => {
    const answer = `[Entry 1](${cellpose.link}) `.repeat(5_000);
    const { result, ms } = fastestRun(() => misnamedCitations(answer, entries), 200);
    expect(result).toEqual(['sw:cellpose']);
    expect(ms, `reading link text took ${ms.toFixed(0)} ms`).toBeLessThan(200);
  });

  // The runs of stripped punctuation and of space after a link are walked, so
  // long ones must not make the reading quadratic.
  it('is read in linear time past long runs of punctuation and space after links', () => {
    const answer = `[${cellpose.name}](${cellpose.link}${'.'.repeat(20_000)}${' '.repeat(20_000)}x `.repeat(5);
    const { result, ms } = fastestRun(() => misnamedCitations(answer, entries), 200);
    expect(result).toEqual(['sw:cellpose']);
    expect(ms, `reading link text took ${ms.toFixed(0)} ms`).toBeLessThan(200);
  });
});

describe('linksIn reads a link as the Worker does', () => {
  const entries = ['sw:cellpose', 'db:fcs-free-database', 'paper:21', 'term:scaffolding', 'ds:prjca049754'].map(entry);
  const answers = [
    entries.map((e) => `[${e.name}](${e.link})`).join(', '),
    entries.map((e) => `${e.link}.`).join(' '),
    `**${entries[0].link}** and _${entries[1].link}_; also ${entries[2].link}:`,
    `${entries[3].link.toUpperCase()} is not cited, ${entries[4].link}!`,
    'no links at all',
  ];

  it.each(answers)('cites the same entries as citedEntryIds: %s', (answer) => {
    expect(scoreAnswer({ id: 'x', shape: 'term', question: 'q', mustCite: [['x']] }, entries, answer).cited).toEqual(
      citedEntryIds(answer, entries),
    );
  });

  it('strips trailing punctuation and emphasis from a link', () => {
    expect(linksIn(`see ${entries[0].link}*.`)).toEqual([entries[0].link]);
  });
});

describe('the candidates', () => {
  const ENTRIES = [entry('sw:cellpose')];

  // A candidate missing from model.ts's reasoning table would be scored at its
  // default reasoning, which is not how the Worker would run it once chosen.
  it.each(CANDIDATES)('%s is scored with its least-reasoning setting', (model) => {
    expect(Object.keys(modelInput(model, ENTRIES, 'q')).sort()).not.toEqual(['max_tokens', 'messages', 'temperature']);
  });

  it('include the model wrangler.toml configures, so the shipped model is among those scored', () => {
    const configured = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8').match(/^MODEL_ID = "([^"]+)"$/m)?.[1];
    expect(CANDIDATES as readonly string[]).toContain(configured);
  });
});

describe('requestPlan', () => {
  const qs = (...texts: string[]): Question[] => texts.map((question, n) => ({ id: `q${n}`, shape: 'tool', question, mustCite: [['x']] }));

  it('retrieves once per question and calls every candidate on each', () => {
    const plan = requestPlan(qs('a', 'b'), () => false, CANDIDATES);
    expect(plan.workersAi).toEqual({ embeddings: 2, modelCalls: 6, total: 8 });
    // Both questions expect the one entry x, read back in one request.
    expect(plan.expectedEntries).toBe(1);
    expect(plan.vectorize).toEqual({ corpusRecordReads: 1, entryReads: 1, searches: 2, fetchesById: 0, total: 4 });
    expect(plan.total).toBe(12);
  });

  // The stored-text reads count each expected entry once, ENTRY_READ_BATCH ids
  // to a read, so the plan's total still bounds the run.
  it.each([
    [1, 1],
    [ENTRY_READ_BATCH, 1],
    [ENTRY_READ_BATCH + 1, 2],
    [2 * ENTRY_READ_BATCH, 2],
    [2 * ENTRY_READ_BATCH + 1, 3],
  ])('reads %s expected entries in %s requests', (entries, reads) => {
    const questions: Question[] = Array.from({ length: entries }, (_, n) => ({ id: `q${n}`, shape: 'tool', question: 'q', mustCite: [[`e${n}`]] }));
    const plan = requestPlan(questions, () => false, CANDIDATES);
    expect(plan.expectedEntries).toBe(entries);
    expect(plan.vectorize.entryReads).toBe(reads);
    expect(plan.vectorize.total).toBe(1 + reads + entries);
    expect(plan.total).toBe(plan.workersAi.total + plan.vectorize.total);
  });

  it("counts the committed set's stored-text reads from its distinct expected entries", () => {
    const ids = mustCiteIds(committed.questions);
    const plan = requestPlan(committed.questions, () => false, CANDIDATES);
    expect(plan.expectedEntries).toBe(new Set(committed.questions.flatMap((q) => q.mustCite.flat())).size);
    expect(plan.vectorize.entryReads).toBe(Math.ceil(ids.length / ENTRY_READ_BATCH));
    expect(entryReadBatches(ids).flat()).toEqual(ids);
    for (const batch of entryReadBatches(ids)) expect(batch.length).toBeLessThanOrEqual(ENTRY_READ_BATCH);
  });

  it('adds a fetch by id only for a question that names an entry', () => {
    expect(requestPlan(qs('names one', 'plain'), (q) => q.startsWith('names'), CANDIDATES).vectorize.fetchesById).toBe(1);
  });

  // The plan printed for --model is what a person approves, so it must count
  // one model call per question, and retrieval exactly as for every candidate.
  it('counts one model call per question when one candidate is scored, and the same retrieval', () => {
    const every = requestPlan(qs('a', 'b', 'c'), () => false, CANDIDATES);
    const one = requestPlan(qs('a', 'b', 'c'), () => false, candidatesArg(['--model', CANDIDATES[1]]));
    expect(one.candidates).toBe(1);
    expect(one.workersAi).toEqual({ embeddings: 3, modelCalls: 3, total: 6 });
    expect(one.vectorize).toEqual(every.vectorize);
    expect(every.total - one.total).toBe(3 * (CANDIDATES.length - 1));
  });
});

// What scripts/score-questions.ts reads from its command line, before it
// prints the plan or sends anything.
describe('the --model argument', () => {
  it.each<[string[], readonly string[]]>([
    [[], CANDIDATES],
    [['--send', '--out', 'x.json'], CANDIDATES],
    [['--model', CANDIDATES[0]], [CANDIDATES[0]]],
    [[`--model=${CANDIDATES[2]}`], [CANDIDATES[2]]],
    [['--send', '--model', CANDIDATES[1], '--out', 'x.json'], [CANDIDATES[1]]],
  ])('reads %j as %j', (args, expected) => {
    expect(candidatesArg(args)).toEqual(expected);
  });

  it.each<[string[], RegExp]>([
    [['--model', '@cf/meta/llama-3.1-8b-instruct'], /takes one of the candidates .*, not "@cf\/meta\/llama-3.1-8b-instruct"$/],
    [['--model', 'gemma-4-26b-a4b-it'], /not "gemma-4-26b-a4b-it"$/],
    [['--model', CANDIDATES[0].toUpperCase()], /takes one of the candidates/],
    [['--model'], /not nothing$/],
    [['--model='], /not nothing$/],
    [['--model', '--send'], /not "--send"$/],
    [['--model', CANDIDATES[0], '--model', CANDIDATES[1]], /more than once/],
    [[`--model=${CANDIDATES[0]}`, '--model', CANDIDATES[0]], /more than once/],
    [['--models', CANDIDATES[0]], /unknown argument --models/],
  ])('refuses %j', (args, message) => {
    expect(() => candidatesArg(args)).toThrow(message);
  });

  it('names every candidate in its refusal, so the right id is on the page', () => {
    expect(() => candidatesArg(['--model', 'x'])).toThrow(CANDIDATES.join(', '));
  });
});

describe('corpusRecordProblem', () => {
  const checkout = { corpusDate: api.index.corpusDate, documents: corpus.length };
  // A record as this checkout's index build writes it (index-build.ts).
  const built = async () => ({ ...corpusRecord(await planBuild(api)).metadata });
  // The refusal for a record that must be refused. Accepting it fails here,
  // saying so, rather than as a type error in the assertion after.
  const refusalOf = (record: Record<string, unknown>, what: string): string => {
    const problem = corpusRecordProblem(record, checkout);
    expect(problem, `a record with ${what} was accepted; it must be refused`).not.toBeNull();
    return problem ?? '';
  };

  it("accepts the record this checkout's index build writes", async () => {
    expect(corpusRecordProblem(await built(), checkout)).toBeNull();
  });

  // The count is the only field that tells apart two corpora of one date, and
  // it is in the record the run has read already.
  it('refuses a record whose document count differs from buildCorpus, naming both counts', async () => {
    const record = { ...(await built()), documents: corpus.length - 1 };
    expect(corpusRecordProblem(record, checkout)).toBe(
      `The index's corpus record does not match this checkout: ${corpus.length - 1} documents, where this checkout builds ${corpus.length}. ` +
        INDEX_DISAGREEMENT_ADVICE,
    );
  });

  it('refuses a record with no document count', async () => {
    const { documents: _dropped, ...record } = await built();
    expect(refusalOf(record, 'no document count')).toMatch(/: no document count, where this checkout builds \d+\. The index and/);
  });

  it.each<[string, Record<string, unknown>, RegExp]>([
    ['another corpus date', { corpusDate: '1999-01-01' }, /corpus date 1999-01-01, where this checkout bundles /],
    ['another embedding model', { embeddingModel: '@cf/other/model' }, /embedding model @cf\/other\/model, where this checkout embeds with /],
    ['other embedding prompts', { embeddingPrompts: 'other' }, /with other prompts, where this checkout embeds with /],
  ])('refuses a record with %s', async (label, change, message) => {
    expect(refusalOf({ ...(await built()), ...change }, label)).toMatch(message);
  });

  it('names every disagreement in one refusal', async () => {
    const problem = refusalOf({ ...(await built()), corpusDate: '1999-01-01', documents: 1 }, 'another date and another count');
    expect(problem).toContain('corpus date 1999-01-01');
    expect(problem).toContain('1 documents, where this checkout builds');
  });

  it('refuses an index with no corpus record', () => {
    expect(corpusRecordProblem(null, checkout)).toBe(`The index holds no corpus record. ${INDEX_DISAGREEMENT_ADVICE}`);
  });

  // The record a rebuild writes before its entries has no corpus date, so read
  // as an ordinary record it reads "corpus date undefined". It is named, and
  // then given the same advice as every other refusal.
  it('names the record a rebuild writes before its entries, then gives the shared advice', async () => {
    const rebuilding = { ...refusingRecord(await planBuild(api)).metadata };
    expect(rebuilding.corpusDate).toBeUndefined();
    const problem = refusalOf(rebuilding, 'the record a rebuild writes first');
    expect(problem).toBe(
      "The index's corpus record is the one a rebuild writes before its entries, " +
        `for the corpus of ${api.index.corpusDate}, which no Worker accepts. ${INDEX_DISAGREEMENT_ADVICE}`,
    );
    expect(problem).not.toMatch(/undefined/);
  });
});

/**
 * Every refusal a mismatched index can produce, built by the functions the
 * scorer calls, from a record as this checkout's index build writes it.
 */
const indexRefusals: [string, string | null][] = await (async () => {
  const checkout = { corpusDate: api.index.corpusDate, documents: corpus.length };
  const plan = await planBuild(api);
  const record = { ...corpusRecord(plan).metadata };
  return [
    ['another corpus date', corpusRecordProblem({ ...record, corpusDate: '1999-01-01' }, checkout)],
    ['another document count', corpusRecordProblem({ ...record, documents: 1 }, checkout)],
    ['another embedding model', corpusRecordProblem({ ...record, embeddingModel: '@cf/other/model' }, checkout)],
    ['other embedding prompts', corpusRecordProblem({ ...record, embeddingPrompts: 'other' }, checkout)],
    ['a missing corpus record', corpusRecordProblem(null, checkout)],
    ['the record a rebuild writes first', corpusRecordProblem({ ...refusingRecord(plan).metadata }, checkout)],
    ['a missing entry', staleEntriesProblem({ missing: ['sw:x'], differing: [] })],
    ['a differing entry', staleEntriesProblem({ missing: [], differing: [{ id: 'sw:x', fields: ['link', 'text'] }] })],
  ];
})();

// A mismatch does not say which side is stale, so no refusal may tell the
// reader to rebuild from the checkout that happens to be running the scorer.
describe('the advice every index refusal gives', () => {
  it('says the two disagree, and that either may be stale', () => {
    expect(INDEX_DISAGREEMENT_ADVICE).toMatch(/^The index and this checkout disagree, and either may be the stale side\./);
  });

  it('gives each of the three causes its own remedy', () => {
    expect(INDEX_DISAGREEMENT_ADVICE).toContain(
      'If the index was built from other code (another branch, or main after a change), rebuild it (index:plan, then index:build) only from the code that should be live.',
    );
    expect(INDEX_DISAGREEMENT_ADVICE).toMatch(/If a rebuild has not become visible yet, [^.]*, wait and re-run\./);
    expect(INDEX_DISAGREEMENT_ADVICE).toMatch(/If this checkout changes entry text or links that are not live yet, it can be scored only once /);
  });

  // An unmerged branch that changes entries on purpose: waiting never helps,
  // and rebuilding from the live code changes nothing. When its change goes
  // live, and whether the Worker is deployed before or after a merge, is the
  // ship procedure's to say; a copy here would go on saying the old thing
  // after that changed.
  it('tells a checkout whose changes are not live that it scores once they are, at the point the ship procedure sets, naming no deploy order or merge', () => {
    const [, third] = INDEX_DISAGREEMENT_ADVICE.split('If this checkout changes');
    expect(third).toBeDefined();
    expect(third).toContain("Worker is deployed and the index rebuilt from that code, at the point the repo's ship procedure sets; then re-run.");
    expect(third, 'the advice names when the change merges').not.toMatch(/merge|\bmain\b/i);
    expect(third, 'the advice orders the deploy and the rebuild').not.toMatch(/(deploy|rebuil)[^.;]*\b(then|before|after|first)\b[^.;]*(deploy|rebuil)/i);
  });

  // The meaning, not a figure: Vectorize applies writes late, so waiting is a
  // remedy. A measured range belongs where its date and source can be given,
  // which is not public code.
  it('says a rebuild can be late to show because Vectorize applies writes with a delay, and that waiting is the remedy', () => {
    expect(INDEX_DISAGREEMENT_ADVICE).toMatch(/a rebuild has not become visible yet, since Vectorize applies writes with a delay/);
    expect(INDEX_DISAGREEMENT_ADVICE).toMatch(/wait and re-run/);
    expect(INDEX_DISAGREEMENT_ADVICE).not.toMatch(/\d/);
  });

  const refusals = indexRefusals;

  it.each(refusals)('refuses %s, so each case below is a real refusal', (_label, message) => {
    expect(message).not.toBeNull();
  });

  it.each(refusals)('ends the refusal for %s with it', (_label, message) => {
    expect((message ?? '').endsWith(INDEX_DISAGREEMENT_ADVICE)).toBe(true);
  });

  // In any wording, in any sentence: "rebuild" and then "from this checkout"
  // before the sentence ends.
  it.each([['the advice itself', INDEX_DISAGREEMENT_ADVICE] as [string, string | null], ...refusals])(
    'never tells the reader to rebuild from this checkout, in %s',
    (_label, message) => {
      expect(message ?? '').not.toMatch(/rebuild[^.]*from this checkout/i);
    },
  );
});

/** An entry of this checkout's corpus, whole. */
const corpusEntry = (id: string): CorpusEntry => {
  const found = corpus.find((e) => e.id === id);
  if (!found) throw new Error(`fixture: ${id} is not in the corpus`);
  return found;
};
/** An entry the set could expect, as this checkout builds it. */
const expectedOf = async (id: string): Promise<ExpectedEntry> => ({ vectorId: await vectorId(id), entry: corpusEntry(id) });
const staleIds = ['sw:cellpose', 'ds:prjca049754', 'term:scaffolding'];
const staleExpected = await Promise.all(staleIds.map(expectedOf));

describe('staleEntries', () => {
  const ids = staleIds;
  const expected = staleExpected;
  // What the index build stores for an entry: its vector id, and the whole
  // corpus entry as metadata (index-build.ts).
  const storedOf = (e: ExpectedEntry, metadata: Record<string, unknown> = { ...e.entry }) => ({ id: e.vectorId, namespace: 'entries', metadata });
  const allFields = (e: ExpectedEntry) => Object.keys(e.entry);

  it("finds nothing stale in an index holding this checkout's entries", () => {
    const stale = staleEntries(expected, expected.map((e) => storedOf(e)));
    expect(stale).toEqual({ missing: [], differing: [] });
    expect(staleEntriesProblem(stale)).toBeNull();
  });

  // One case per field the corpus builds, read from the entry so a field added
  // to CorpusEntry gets a case without this changing. The model reads every
  // one of them: the text it answers from, the name and link it cites.
  it.each(Object.keys(staleExpected[1].entry))('names an entry whose stored %s alone differs, and that field', (field) => {
    const [cellpose, goat, scaffolding] = expected;
    const built = goat.entry as unknown as Record<string, unknown>;
    const stored = [storedOf(cellpose), storedOf(goat, { ...built, [field]: `${String(built[field])}-old` }), storedOf(scaffolding)];
    const stale = staleEntries(expected, stored);
    expect(stale).toEqual({ missing: [], differing: [{ id: 'ds:prjca049754', fields: [field] }] });
    expect(staleEntriesProblem(stale)).toContain(`for ds:prjca049754 (${field})`);
  });

  it('has a case above for every field CorpusEntry has', () => {
    expect(Object.keys(staleExpected[1].entry).sort()).toEqual(['id', 'kind', 'link', 'name', 'text']);
  });

  // A link-only change: the same entry, its text unchanged, cited at a link
  // this checkout no longer builds (here, another form of the item query).
  it('names an entry whose stored link alone differs, as when the ?item= form changes', () => {
    const goat = expected[1];
    const old = goat.entry.link.replace('?item=', '?entry=');
    expect(old).not.toBe(goat.entry.link);
    const stale = staleEntries([goat], [storedOf(goat, { ...goat.entry, link: old })]);
    expect(stale.differing).toEqual([{ id: goat.entry.id, fields: ['link'] }]);
  });

  // The same text under another id: the vector holds another entry's identity,
  // though what the model would read is the same.
  it('names a vector holding the same text under another id', () => {
    const cellpose = expected[0];
    const stale = staleEntries([cellpose], [storedOf(cellpose, { ...cellpose.entry, id: 'sw:cellpose-old' })]);
    expect(stale.differing).toEqual([{ id: 'sw:cellpose', fields: ['id'] }]);
  });

  it('names a field the stored entry lacks, and one this checkout does not build', () => {
    const [cellpose, goat] = expected;
    const { kind: _dropped, ...withoutKind } = cellpose.entry;
    const stored = [storedOf(cellpose, withoutKind), storedOf(goat, { ...goat.entry, topics: 'x' })];
    expect(staleEntries([cellpose, goat], stored).differing).toEqual([
      { id: 'sw:cellpose', fields: ['kind'] },
      { id: 'ds:prjca049754', fields: ['topics'] },
    ]);
  });

  // The case the check exists for: a rebuild that changes only some entries'
  // text, as the unavailable rows' Data line once did, leaves the corpus record
  // as it was. An index still holding the old line is refused by its entries.
  it("catches an index still holding an unavailable row's former Data line", () => {
    const goat = expected[1];
    const old = goat.entry.text.replace(
      /^Data: .*$/m,
      'Data: a repository deposit exists but is embargoed and not yet public; the description says what lifts the embargo.',
    );
    expect(old).not.toBe(goat.entry.text);
    expect(staleEntries([goat], [storedOf(goat, { ...goat.entry, text: old })]).differing).toEqual([{ id: goat.entry.id, fields: ['text'] }]);
  });

  it('names an entry the index holds no vector for', () => {
    const stale = staleEntries(expected, expected.slice(1).map((e) => storedOf(e)));
    expect(stale).toEqual({ missing: ['sw:cellpose'], differing: [] });
    expect(staleEntriesProblem(stale)).toMatch(/holds no vector for sw:cellpose\./);
  });

  it('names a vector whose metadata is another entry, or no entry', () => {
    const [cellpose, goat, scaffolding] = expected;
    const stored = [storedOf(cellpose, { ...corpusEntry('sw:stardist') }), storedOf(goat, {}), { id: scaffolding.vectorId }];
    expect(staleEntries(expected, stored)).toEqual({
      missing: [],
      differing: [
        // Both are software, so the kind alone agrees.
        { id: ids[0], fields: ['id', 'name', 'link', 'text'] },
        { id: ids[1], fields: allFields(goat) },
        { id: ids[2], fields: allFields(scaffolding) },
      ],
    });
  });

  it('names both kinds in one refusal', () => {
    const goat = expected[1];
    const stale = staleEntries(expected, [storedOf(goat, { ...goat.entry, text: 'x', link: 'y' })]);
    expect(staleEntriesProblem(stale)).toBe(
      'The index holds no vector for sw:cellpose, term:scaffolding, and stores other values than this checkout builds for ds:prjca049754 (link, text). ' +
        INDEX_DISAGREEMENT_ADVICE,
    );
  });

  it('ignores vectors for entries it was not asked about', () => {
    const extra = { id: 'f'.repeat(32), metadata: { id: 'sw:other', text: 'other' } };
    expect(staleEntries(expected, [...expected.map((e) => storedOf(e)), extra])).toEqual({ missing: [], differing: [] });
  });

  // The vectors runBuild itself upserts, captured by a stand-in for Cloudflare
  // that sends nothing. buildCorpus is on both sides, so what this can catch is
  // the scorer and the build disagreeing on how an entry is stored: the vector
  // id it is read back under, or the metadata runBuild writes for it.
  it('accepts, for every entry the committed set expects, the vector id and metadata runBuild writes', async () => {
    const upserted: IndexVector[] = [];
    const cf: CloudflareApi = {
      getIndex: async () => null,
      createIndex: async () => {},
      embed: async (texts) => texts.map(() => Array<number>(EMBEDDING_DIMENSIONS).fill(0.01)),
      listPage: async () => ({ ids: [], totalCount: 0, truncated: false, nextCursor: null }),
      readCorpusRecord: async () => null,
      upsert: async (vectors) => (upserted.push(...vectors), 'm'),
      deleteByIds: async () => 'm',
    };
    await runBuild(await planBuild(api), cf, { createIndex: true });
    const all = await Promise.all(mustCiteIds(committed.questions).map(expectedOf));
    expect(staleEntries(all, upserted)).toEqual({ missing: [], differing: [] });
  });
});

describe('tally', () => {
  const score = (rightEntry: boolean, outside = 0, misnamed: string[] = []): AnswerScore => ({
    retrieved: true,
    rightEntry,
    cited: rightEntry ? ['sw:x'] : [],
    outsideLinks: Array<string>(outside).fill('https://example.org'),
    misnamed,
  });
  const of = (right: number, total: number) => [
    ...Array.from({ length: right }, () => score(true)),
    ...Array.from({ length: total - right }, () => score(false)),
  ];

  it('counts the answers that cite an entry other than by name, out of those that cite one', () => {
    const scores = [score(true, 0, ['sw:x']), score(true), score(true, 0, ['sw:x']), score(false), null];
    expect(tally('m', scores)).toMatchObject({ answered: 4, citing: 3, misnamed: 2 });
  });

  // The link text measure is reported beside the bar, never as part of it.
  it('meets the bar at 16 of 20 even when every answer cites by something other than the name', () => {
    const everyMisnamed = of(16, 20).map((s) => ({ ...s, misnamed: s.cited }));
    expect(tally('m', everyMisnamed)).toMatchObject({ misnamed: 16, meetsMechanicalBar: true });
    expect(tally('m', of(15, 20).map((s) => ({ ...s, misnamed: [] }))).meetsMechanicalBar).toBe(false);
  });

  it('meets the bar at 16 of 20 with no outside links', () => {
    expect(tally('m', of(16, 20)).meetsMechanicalBar).toBe(true);
  });

  it('misses it at 15 of 20', () => {
    expect(tally('m', of(15, 20))).toMatchObject({ rightEntry: 15, meetsMechanicalBar: false });
  });

  it('misses it with one outside link, however many are right', () => {
    expect(tally('m', [...of(19, 19), score(true, 1)])).toMatchObject({ rightEntry: 20, noOutsideLinks: 19, meetsMechanicalBar: false });
  });

  it('never passes a run that answered nothing', () => {
    expect(tally('m', []).meetsMechanicalBar).toBe(false);
    expect(tally('m', Array<null>(20).fill(null))).toMatchObject({ answered: 0, rightEntry: 0, meetsMechanicalBar: false });
  });

  it('counts an unanswered question as wrong, and misses the bar while any is unanswered', () => {
    // 19 right and one with no answer the Worker would deliver: 19 clears 16,
    // but the run did not answer the whole set, so it is not a pass.
    expect(tally('m', [...of(19, 19), null])).toMatchObject({ questions: 20, answered: 19, rightEntry: 19, meetsMechanicalBar: false });
    // Judged on the four it reached, 4 of 4 would clear the bar; on the set of 20 it cannot.
    expect(tally('m', [...of(4, 4), ...Array<null>(16).fill(null)])).toMatchObject({ rightEntry: 4, meetsMechanicalBar: false });
  });
});
