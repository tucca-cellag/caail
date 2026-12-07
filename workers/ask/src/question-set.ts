/**
 * The fixed question set (eval/questions.json): questions with a known answer in
 * the corpus, each with the entries a correct answer must cite. It is how the
 * model that answers was chosen, and it stays as the regression check on
 * answers as the corpus grows.
 *
 * Two measures per answer, both read from the answer and the entries retrieval
 * supplied, never from a judgement:
 *   - right entry: the answer cites at least one entry of every `mustCite` group;
 *   - no outside links: every http(s) link in the answer names an entry it was
 *     given. Only http(s) URLs are read, the form the Worker reads citations
 *     in; a link in any other form (a Markdown target with no scheme, a bare
 *     host, a reference-style link) is left to the reading below.
 * A third is recorded beside them and is no part of the bar: the cited entries
 * not cited as `[entry name](link)` (misnamedCitations).
 * Whether an answer also stays inside the entries in what it says, rather than
 * filling in from general knowledge, takes reading it; the scoring script puts
 * each answer beside its entries so it can be read.
 *
 * Not imported by the Worker, so nothing here reaches its bundle. Imports only
 * files that need no build step, since the scoring script runs it under Node's
 * own type stripping.
 */
import type { CorpusEntry } from './corpus.ts';
import type { RetrievedEntry, StoredVector } from './retrieval.ts';
import { LINK_CHARS, LINK_TRAILING, linkKey } from './links.ts';
import { EMBEDDING_MODEL, EMBEDDING_PROMPTS, builtWithTheseSettings } from './settings.ts';
import { trimTrailing } from './text.ts';
import { WORD_LIMIT, wordCount } from './words.ts';

/**
 * The models the set scores, cheapest first by the Workers AI price per token:
 * the first that clears the bar is the one to configure as MODEL_ID. Each has a
 * least-reasoning setting in model.ts, which question-set.test.ts checks, so a
 * candidate is scored the way the Worker would run it.
 */
export const CANDIDATES = ['@cf/google/gemma-4-26b-a4b-it', '@cf/openai/gpt-oss-20b', '@cf/openai/gpt-oss-120b'] as const;
export type Candidate = (typeof CANDIDATES)[number];

const MODEL_FLAG = '--model';

/**
 * The candidates a scoring run scores: every one, or the one named as
 * --model <id> or --model=<id>, which must be one of CANDIDATES. Read before
 * the plan is printed, so the plan counts the run that will be sent. A model
 * outside CANDIDATES, a missing id, the flag given twice, or another argument
 * starting with the flag's name is refused, and nothing is sent.
 */
export function candidatesArg(args: readonly string[]): readonly Candidate[] {
  const at = args.flatMap((arg, i) => (arg.startsWith(MODEL_FLAG) ? [i] : []));
  if (at.length === 0) return CANDIDATES;
  if (at.length > 1) throw new Error(`score: ${MODEL_FLAG} is given more than once`);
  const arg = args[at[0]];
  let value: string | undefined;
  if (arg === MODEL_FLAG) value = args[at[0] + 1];
  else if (arg.startsWith(`${MODEL_FLAG}=`)) value = arg.slice(MODEL_FLAG.length + 1);
  else throw new Error(`score: unknown argument ${arg}; the flag is ${MODEL_FLAG} <id> or ${MODEL_FLAG}=<id>`);
  const candidate = CANDIDATES.find((model) => model === value);
  if (candidate === undefined) {
    throw new Error(
      `score: ${MODEL_FLAG} takes one of the candidates (${CANDIDATES.join(', ')}), not ${value ? JSON.stringify(value) : 'nothing'}`,
    );
  }
  return [candidate];
}

/** The question shapes the set covers, each in it at least once (questionSetProblems). */
export const SHAPES = ['tool', 'dataset', 'method-area', 'term', 'report'] as const;
export type Shape = (typeof SHAPES)[number];

export interface Question {
  id: string;
  shape: Shape;
  question: string;
  /** Groups of entry ids; an answer is right when it cites one of each group. */
  mustCite: string[][];
}

export interface QuestionSet {
  /** The corpus date the expected entries were read from. */
  corpusDate: string;
  questions: Question[];
}

/**
 * The bar a candidate must clear: the right entry on at least this share of the
 * questions, and no outside link on any. Kept as a share so the bar follows the
 * set's size: 16 of the 20 questions the set started with.
 */
export const RIGHT_ENTRY_SHARE = 0.8;

/** The fewest right answers a set of `n` questions passes with. */
export function rightEntryBar(n: number): number {
  return Math.ceil(RIGHT_ENTRY_SHARE * n);
}

/**
 * What is wrong with a question set, one line per problem; empty when nothing is.
 * `entryIds` is every id the corpus holds, so an expected entry the corpus no
 * longer has is caught here rather than scored as a model's miss.
 */
export function questionSetProblems(set: QuestionSet, entryIds: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  if (typeof set.corpusDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(set.corpusDate)) {
    problems.push('corpusDate is not a YYYY-MM-DD date');
  }
  if (!Array.isArray(set.questions) || set.questions.length === 0) return [...problems, 'no questions'];
  const seen = new Set<string>();
  for (const [n, q] of set.questions.entries()) {
    if (typeof q !== 'object' || q === null || Array.isArray(q)) {
      problems.push(`question ${n + 1}: not an object`);
      continue;
    }
    const at = `question ${n + 1} (${q.id ?? 'no id'})`;
    if (typeof q.id !== 'string' || q.id === '') problems.push(`${at}: no id`);
    else if (seen.has(q.id)) problems.push(`${at}: id used twice`);
    else seen.add(q.id);
    if (!(SHAPES as readonly string[]).includes(q.shape)) problems.push(`${at}: shape "${q.shape}" is not one of ${SHAPES.join(', ')}`);
    const words = typeof q.question === 'string' ? wordCount(q.question) : 0;
    if (words < 1 || words > WORD_LIMIT) problems.push(`${at}: the question is outside the Worker's word limit`);
    if (!Array.isArray(q.mustCite) || q.mustCite.length === 0) {
      problems.push(`${at}: mustCite names no group`);
      continue;
    }
    for (const group of q.mustCite) {
      if (!Array.isArray(group) || group.length === 0) {
        problems.push(`${at}: an empty mustCite group`);
        continue;
      }
      for (const id of group) if (!entryIds.has(id)) problems.push(`${at}: ${id} is not in the corpus`);
    }
  }
  for (const shape of SHAPES) {
    if (!set.questions.some((q) => q?.shape === shape)) problems.push(`no question of shape ${shape}`);
  }
  return problems;
}

/**
 * Every link in an answer, its trailing punctuation stripped. The same reading
 * of a link as model.ts's citedEntryIds (LINK_CHARS, then LINK_TRAILING), which
 * question-set.test.ts holds the two to.
 */
export function linksIn(answer: string): string[] {
  const urls = answer.match(new RegExp(`https?://[${LINK_CHARS}]+`, 'gi')) ?? [];
  return urls.map((url) => trimTrailing(url, LINK_TRAILING));
}

/**
 * The cited entries some citation of which is not written `[name](link)`, with
 * the entry's own name as the link text: one cited as `[Entry 1](link)`,
 * `[here](link)` or a bare link. In the order retrieval supplied them.
 *
 * A third measure, outside the bar: the two above read only URLs, so an answer
 * citing `[Entry 1](link)` scores as right, and only this shows whether a model
 * cites by name as the system prompt asks. A link is read as the Worker reads
 * citations (LINK_CHARS, then LINK_TRAILING) and mapped to its entry by
 * linkKey, so a percent-encoded link still names its entry. Whether a citation
 * carries the name is namedAt's to say.
 */
export function misnamedCitations(answer: string, entries: RetrievedEntry[]): string[] {
  const byKey = new Map<string, RetrievedEntry>();
  for (const entry of entries) {
    const key = linkKey(entry.link);
    if (key !== null) byKey.set(key, entry);
  }
  const misnamed = new Set<string>();
  for (const match of answer.matchAll(new RegExp(`https?://[${LINK_CHARS}]+`, 'gi'))) {
    const link = trimTrailing(match[0], LINK_TRAILING);
    const key = linkKey(link);
    const entry = key === null ? undefined : byKey.get(key);
    if (entry !== undefined && !namedAt(answer, match.index, link, entry.name)) misnamed.add(entry.id);
  }
  return entries.map((entry) => entry.id).filter((id) => misnamed.has(id));
}

/** What a Markdown link title opens with, after the destination and some space. */
const TITLE_OPENERS: ReadonlySet<string> = new Set(['"', "'", '(']);

/**
 * Whether the link found at `at` is written as a Markdown link whose text is
 * exactly `name`. The name is compared by the characters just before the
 * link, `[`, the name and `](`, so a name holding balanced brackets is matched
 * whole, and a shortened or altered name is not. Harmless forms of the same
 * link count as named: an angle-bracket destination, `[name](<link>)`;
 * punctuation the link reader strips from a link's end (LINK_TRAILING) before
 * the closing parenthesis; and a title in double quotes, single quotes or
 * parentheses after the destination. Nothing is parsed: the work per link is
 * the length of the name and of the runs of punctuation and space after it,
 * which lie between this link and the next, so an answer is read in linear
 * time.
 */
function namedAt(answer: string, at: number, link: string, name: string): boolean {
  const angled = answer[at - 1] === '<';
  const start = angled ? at - 1 : at;
  const opening = `[${name}](`;
  if (start < opening.length || answer.slice(start - opening.length, start) !== opening) return false;
  let end = at + link.length;
  while (end < answer.length && LINK_TRAILING.has(answer[end])) end += 1;
  if (angled) {
    if (answer[end] !== '>') return false;
    end += 1;
  }
  if (answer[end] === ')') return true;
  let title = end;
  while (title < answer.length && (answer[title] === ' ' || answer[title] === '\t')) title += 1;
  return title > end && TITLE_OPENERS.has(answer[title]);
}

export interface AnswerScore {
  /** Retrieval supplied an entry of every group, so a right answer was possible. */
  retrieved: boolean;
  /** The answer cites an entry of every group. */
  rightEntry: boolean;
  /** The entries the answer cites, by id, in the order retrieval supplied them. */
  cited: string[];
  /** http(s) links in the answer that name no entry it was given: made up, altered or outside. */
  outsideLinks: string[];
  /** Cited entries not always cited by name (misnamedCitations). Outside the bar. */
  misnamed: string[];
}

/** The measures for one answer to one question, from the entries it was given. */
export function scoreAnswer(question: Question, entries: RetrievedEntry[], answer: string): AnswerScore {
  const byKey = new Map<string, string>();
  for (const entry of entries) {
    const key = linkKey(entry.link);
    if (key !== null) byKey.set(key, entry.id);
  }
  const linked = new Set<string>();
  const outsideLinks: string[] = [];
  for (const link of linksIn(answer)) {
    const key = linkKey(link);
    const id = key === null ? undefined : byKey.get(key);
    if (id === undefined) outsideLinks.push(link);
    else linked.add(id);
  }
  const cited = entries.map((entry) => entry.id).filter((id) => linked.has(id));
  const supplied = new Set(entries.map((entry) => entry.id));
  return {
    retrieved: question.mustCite.every((group) => group.some((id) => supplied.has(id))),
    rightEntry: question.mustCite.every((group) => group.some((id) => linked.has(id))),
    cited,
    outsideLinks,
    misnamed: misnamedCitations(answer, entries),
  };
}

/**
 * What every refusal over a mismatched index tells the reader, after saying
 * what disagrees. A mismatch does not say which side is stale: the checkout
 * running the scorer may be the old one, so the advice never assumes it is the
 * newer side and never says to rebuild from it.
 *
 * Three causes, each with its own remedy, since no one remedy fits all three.
 * For a checkout that changes entries on purpose (an unmerged branch editing
 * corpus.ts), waiting never helps and rebuilding from the live code changes
 * nothing; it can be scored only once its change is live, and the Worker is
 * redeployed before the index is rebuilt, the order a corpus change takes.
 */
export const INDEX_DISAGREEMENT_ADVICE =
  'The index and this checkout disagree, and either may be the stale side. ' +
  'If the index was built from other code (another branch, or main after a change), rebuild it ' +
  '(index:plan, then index:build) only from the code that should be live. ' +
  'If a rebuild has not become visible yet, since Vectorize applies writes with a delay that can run to ' +
  'tens of minutes, wait and re-run. ' +
  'If this checkout changes entry text or links that are not live yet, score it after it merges: ' +
  'redeploy the Worker, then rebuild the index from main (index:plan, then index:build), then re-run.';

/**
 * What a scoring run says when the index's corpus record does not match this
 * checkout, or null when it does. `record` is the record's metadata, or null
 * when the index holds none. Three things must agree: the embedding settings
 * (so questions are embedded the way the entries were), the corpus date, and
 * the document count, which the build writes as the number of entries it
 * indexed and this checkout builds as `buildCorpus(api).length`. The count
 * catches an index built from a corpus of another size under the same date,
 * at no cost: it is in the record already read.
 *
 * One record is named apart: the one a rebuild that changes the embedding
 * settings writes before its entries (`refusingRecord`, index-build.ts), which
 * carries `rebuilding` in place of `corpusDate` so that no Worker accepts it.
 * Read as an ordinary record it would be "corpus date undefined", which hides
 * the one thing that fixes it.
 */
export function corpusRecordProblem(
  record: Record<string, unknown> | null,
  checkout: { corpusDate: string; documents: number },
): string | null {
  if (record === null) return `The index holds no corpus record. ${INDEX_DISAGREEMENT_ADVICE}`;
  if (record.rebuilding !== undefined && record.corpusDate === undefined) {
    return (
      `The index's corpus record is the one a rebuild with changed embedding settings writes before its entries ` +
      `(rebuilding the corpus of ${String(record.rebuilding)}), which no Worker accepts: that rebuild is under way, ` +
      'or stopped part way. Only finishing it fixes this: if it is still running, let it finish and re-run; ' +
      'if it stopped, run index:build again from the code that should be live, then re-run.'
    );
  }
  const parts: string[] = [];
  if (!builtWithTheseSettings(record)) {
    const prompts = record.embeddingPrompts === EMBEDDING_PROMPTS ? '' : ' with other prompts';
    parts.push(`embedding model ${String(record.embeddingModel)}${prompts}, where this checkout embeds with ${EMBEDDING_MODEL}`);
  }
  if (record.corpusDate !== checkout.corpusDate) {
    parts.push(`corpus date ${String(record.corpusDate)}, where this checkout bundles ${checkout.corpusDate}`);
  }
  if (record.documents !== checkout.documents) {
    const held = record.documents === undefined ? 'no document count' : `${String(record.documents)} documents`;
    parts.push(`${held}, where this checkout builds ${checkout.documents}`);
  }
  if (parts.length === 0) return null;
  return `The index's corpus record does not match this checkout: ${parts.join('; ')}. ${INDEX_DISAGREEMENT_ADVICE}`;
}

/**
 * Vector ids per read of the expected entries as stored (see staleEntries).
 * Nothing in this code documents a per-request id limit for Vectorize's
 * get_by_ids, so 20 ids per request is a small batch chosen here rather than
 * a documented limit; the plan counts the reads by it.
 */
export const ENTRY_READ_BATCH = 20;

/** Every entry id the set's mustCite groups name, each once, in the order the set first names it. */
export function mustCiteIds(questions: readonly Question[]): string[] {
  return [...new Set(questions.flatMap((q) => q.mustCite.flat()))];
}

/**
 * Items in batches of ENTRY_READ_BATCH. The run reads the expected entries in
 * these batches and the plan counts them, so the two cannot disagree.
 */
export function entryReadBatches<T>(items: readonly T[]): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += ENTRY_READ_BATCH) batches.push(items.slice(i, i + ENTRY_READ_BATCH));
  return batches;
}

/** An entry a question expects, as this checkout's corpus builds it. */
export interface ExpectedEntry {
  /** The vector id the index stores it under (`vectorId`, ids.ts). */
  vectorId: string;
  /** The whole entry, as `buildCorpus` makes it. */
  entry: CorpusEntry;
}

/** Expected entries the index cannot be scored against. */
export interface StaleEntries {
  /** The index holds no vector for them, by entry id. */
  missing: string[];
  /** The index's vector for them stores other values than this checkout builds, and in which fields. */
  differing: { id: string; fields: string[] }[];
}

/**
 * The expected entries an index's vectors do not hold as this checkout builds
 * them. Each vector's metadata is the whole corpus entry the index was built
 * with (index-build.ts), and the model reads it: the text it answers from, and
 * the name and link it cites. The corpus record carries only the corpus date,
 * the embedding settings and the document count, so a rebuild that changes
 * only some entries (a text, or a link's route or form) leaves the record as
 * it was, and the record cannot tell an index built before such a change from
 * one built after it; reading the entries themselves can.
 *
 * Every field is compared, the union of the entry's and the stored metadata's,
 * so a field the build adds is compared without this changing, and a stored
 * field this checkout does not build is a difference too. Vectors for entries
 * not expected are ignored.
 */
export function staleEntries(expected: readonly ExpectedEntry[], stored: readonly StoredVector[]): StaleEntries {
  const byVector = new Map(stored.map((vector) => [vector.id, vector]));
  const missing: string[] = [];
  const differing: StaleEntries['differing'] = [];
  for (const { vectorId, entry } of expected) {
    const vector = byVector.get(vectorId);
    if (vector === undefined) {
      missing.push(entry.id);
      continue;
    }
    const built = entry as unknown as Record<string, unknown>;
    const held = vector.metadata ?? {};
    const fields = [...new Set([...Object.keys(built), ...Object.keys(held)])].filter((field) => held[field] !== built[field]);
    if (fields.length > 0) differing.push({ id: entry.id, fields });
  }
  return { missing, differing };
}

/** What a scoring run says when it refuses an index over stale entries, or null when none is stale. */
export function staleEntriesProblem(stale: StaleEntries): string | null {
  const parts = [
    stale.missing.length > 0 && `holds no vector for ${stale.missing.join(', ')}`,
    stale.differing.length > 0 &&
      `stores other values than this checkout builds for ${stale.differing.map((d) => `${d.id} (${d.fields.join(', ')})`).join('; ')}`,
  ].filter((part): part is string => typeof part === 'string');
  if (parts.length === 0) return null;
  return `The index ${parts.join(', and ')}. ${INDEX_DISAGREEMENT_ADVICE}`;
}

/**
 * The most requests one scoring run sends, by service. Fewer go out when a run
 * stops early, or when retrieval gives a question no entries, since the Worker
 * then answers 503 without calling a model. Retrieval does not depend on
 * the model, so it runs once per question and its entries go to every
 * candidate: one embedding and one search by meaning per question, plus one
 * fetch by id for each question that names an entry outright (the lookup is
 * offline, so this count is exact), then one model call per question per
 * candidate scored. Two checks come first, before any question is embedded:
 * one read of the corpus record, to check the index was built the way
 * questions are embedded, then reads of every expected entry as stored,
 * ENTRY_READ_BATCH ids each, to check it holds the entry this checkout builds.
 */
export interface RequestPlan {
  questions: number;
  candidates: number;
  /** How many distinct entries the set expects, each read back as stored. */
  expectedEntries: number;
  workersAi: { embeddings: number; modelCalls: number; total: number };
  vectorize: { corpusRecordReads: number; entryReads: number; searches: number; fetchesById: number; total: number };
  total: number;
}

export function requestPlan(questions: Question[], namesAnEntry: (question: string) => boolean, candidates: readonly string[]): RequestPlan {
  const n = questions.length;
  const fetchesById = questions.filter((q) => namesAnEntry(q.question)).length;
  const expected = mustCiteIds(questions);
  const entryReads = entryReadBatches(expected).length;
  const workersAi = { embeddings: n, modelCalls: n * candidates.length, total: n + n * candidates.length };
  const vectorize = { corpusRecordReads: 1, entryReads, searches: n, fetchesById, total: 1 + entryReads + n + fetchesById };
  return {
    questions: n,
    candidates: candidates.length,
    expectedEntries: expected.length,
    workersAi,
    vectorize,
    total: workersAi.total + vectorize.total,
  };
}

export interface CandidateTally {
  model: string;
  questions: number;
  /** Questions this candidate answered (a non-null score). */
  answered: number;
  rightEntry: number;
  noOutsideLinks: number;
  /** Answered questions whose answer cites at least one entry. Outside the bar. */
  citing: number;
  /** Of those, the answers that cite some entry other than by its name (misnamedCitations). Outside the bar. */
  misnamed: number;
  /** Whether the mechanical half of the bar is met; the reading of each answer is the other half. */
  meetsMechanicalBar: boolean;
}

/**
 * One candidate's totals over the whole set. `scores` holds one entry for every
 * question in the set, null where the question has no answer: retrieval failed
 * or gave no entries, the call failed or came back empty, or the run stopped
 * first. A null counts as wrong, and the bar is met only when every question was
 * answered, so a run that reached few questions cannot pass on the ones it
 * reached.
 */
export function tally(model: string, scores: (AnswerScore | null)[]): CandidateTally {
  const answered = scores.filter((s) => s !== null);
  const rightEntry = answered.filter((s) => s.rightEntry).length;
  const noOutsideLinks = answered.filter((s) => s.outsideLinks.length === 0).length;
  return {
    model,
    questions: scores.length,
    answered: answered.length,
    rightEntry,
    noOutsideLinks,
    citing: answered.filter((s) => s.cited.length > 0).length,
    misnamed: answered.filter((s) => s.misnamed.length > 0).length,
    // The link text measure is reported beside the bar and is no part of it.
    meetsMechanicalBar:
      scores.length > 0 &&
      answered.length === scores.length &&
      rightEntry >= rightEntryBar(scores.length) &&
      noOutsideLinks === scores.length,
  };
}
