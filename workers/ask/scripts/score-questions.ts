/**
 * Score Ask CAAIL's fixed question set (eval/questions.json) for each candidate
 * model, through the Worker's own retrieval and model call over the live index.
 *
 *   pnpm --dir workers/ask run score:plan                 # print every request a run would send; sends nothing
 *   pnpm --dir workers/ask run score:run --out <file>     # send them, and write every answer to <file>
 *   either of the above with --model <id>                 # score one of CANDIDATES only
 *
 * Run by hand, like the index build, and only once the request count has been
 * approved: every run spends Workers AI allocation. Without --send it only
 * prints the plan, counted for the candidates it will score, so the count
 * approved is the count of the run sent with the same --model. With --send it
 * reads CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN from the environment
 * (the index build's token, with Workers AI and Vectorize permission); neither
 * value is printed.
 *
 * What it shares with the Worker, so the system scored is the system that runs:
 * the lookup over the committed API, `retrieve` (both halves, the site and
 * deployed-corpus filters, TOP_K), `modelInput` (system prompt, max_tokens,
 * temperature, each model's least reasoning) and `answerText`. What differs:
 * the bindings are Cloudflare's REST endpoints rather than the Worker's, and
 * retrieval runs once per question for all candidates, since nothing in it
 * depends on the model. No question record is written, so a scoring run leaves
 * nothing in the Worker's dataset.
 *
 * Before any question is embedded it checks the index twice, and stops on a
 * mismatch: its corpus record must name this checkout's corpus date,
 * embedding settings and document count (corpusRecordProblem), and every
 * entry the set expects must be stored, field for field, as this checkout
 * builds it, which the record cannot vouch for (staleEntries).
 *
 * Stops at the first Workers AI limit (3036, the daily allocation; 3040,
 * capacity) or HTTP 429, and at the first question whose retrieval fails or
 * gives no entries, since no candidate can answer it.
 * The output file is rewritten after every question, so a run cut short keeps
 * what it reached. A name already in use is refused before anything is sent,
 * and the file is created only at the first write, with the `wx` flag
 * (out-file.ts), so a run refused before then leaves no file, and the script
 * never deletes one. A file of that name that appears during the run stops it
 * at the first write, naming the requests already sent.
 *
 * Runs under Node's own type stripping, so it imports only files that need no
 * build step.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildCorpus, corpusDateOf, type ApiFiles, type CorpusEntry } from '../src/corpus.ts';
import { buildLookup } from '../src/lookup.ts';
import { answerText, modelInput } from '../src/model.ts';
import { retrieve, type AiBinding, type IndexBinding, type StoredVector } from '../src/retrieval.ts';
import { CORPUS_RECORD_ID, INDEX_NAME, REQUEST_DEADLINE_MS } from '../src/settings.ts';
import { callWorkersAi, workersAiCode } from '../src/workers-ai.ts';
import { vectorId } from '../src/ids.ts';
import { outFileProblem, outFileWriteProblem, outFileWriter } from '../src/out-file.ts';
import {
  CANDIDATES,
  ENTRY_READ_BATCH,
  candidatesArg,
  corpusRecordProblem,
  entryReadBatches,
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
  type QuestionSet,
} from '../src/question-set.ts';

// Read first, so a bad --model is refused before anything else is done.
let scored: readonly string[];
try {
  scored = candidatesArg(process.argv.slice(2));
} catch (err) {
  console.error(`${(err as Error).message}. Nothing was sent.`);
  process.exit(1);
}

const API_DIR = new URL('../../../site/public/api/', import.meta.url);
const read = (file: string) => JSON.parse(readFileSync(new URL(file, API_DIR), 'utf8'));

const api: ApiFiles = {
  index: read('index.json'),
  catalog: read('catalog.json'),
  papers: read('papers.json'),
  datasets: read('datasets.json'),
  taxonomy: read('taxonomy.json'),
  reports: read('reports.json'),
};
const corpusDate = corpusDateOf(api);
const corpus = buildCorpus(api);
const entryIds = new Set(corpus.map((entry) => entry.id));
const lookup = buildLookup({
  catalog: api.catalog,
  papersIndex: read('papers-index.json'),
  datasets: api.datasets,
  reports: api.reports,
  taxonomy: api.taxonomy,
});
const set: QuestionSet = JSON.parse(readFileSync(new URL('../eval/questions.json', import.meta.url), 'utf8'));

const problems = questionSetProblems(set, entryIds);
if (problems.length > 0) {
  console.error(`The question set has ${problems.length} problem(s); nothing was sent:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
if (set.corpusDate !== corpusDate) {
  console.warn(
    `Note: the set was written against the corpus of ${set.corpusDate}, and the API is dated ${corpusDate}. ` +
      'Every expected entry is still in the corpus, but re-read them before trusting a miss.',
  );
}

const plan = requestPlan(set.questions, (q) => lookup.match(q).length > 0, scored);
const scoring =
  scored.length === CANDIDATES.length
    ? `candidates, cheapest first: ${scored.join(', ')}`
    : `scoring ${scored.join(', ')} only (--model), of the ${CANDIDATES.length} candidates`;
console.log(
  [
    `Question set: ${plan.questions} questions, corpus ${corpusDate}; ${scoring}.`,
    `Bar: the right entry on at least ${rightEntryBar(plan.questions)} of ${plan.questions}, and no outside http(s) link on any.`,
    '',
    `Requests a run sends, at most: ${plan.total}.`,
    `  Workers AI: ${plan.workersAi.total} = ${plan.workersAi.embeddings} question embeddings + ${plan.workersAi.modelCalls} model calls (${plan.questions} x ${plan.candidates}).`,
    `  Vectorize:  ${plan.vectorize.total} = ${plan.vectorize.corpusRecordReads} corpus-record read + ${plan.vectorize.entryReads} stored-entry reads + ${plan.vectorize.searches} searches + ${plan.vectorize.fetchesById} fetches by id (questions that name an entry).`,
    `    The stored-entry reads fetch the ${plan.expectedEntries} entries the set expects, ${ENTRY_READ_BATCH} ids per read, and stop the run before any question is embedded when one is missing or stores any field other than this checkout builds.`,
    `  Each model call asks for at most ${modelInput(scored[0], [], '').max_tokens} output tokens.`,
  ].join('\n'),
);

if (!process.argv.includes('--send')) {
  console.log('\nPlan only: nothing was sent. Re-run with --send and --out <file> to send it.');
  process.exit(0);
}

const outAt = process.argv.indexOf('--out');
const outPath = outAt > 0 ? process.argv[outAt + 1] : undefined;
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const apiToken = process.env.CLOUDFLARE_API_TOKEN;
if (!outPath || outPath.startsWith('--') || !accountId || !apiToken) {
  console.error('\n--send needs --out <file>, and CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in the environment. Nothing was sent.');
  process.exit(1);
}
// pnpm --dir runs this from workers/ask, so a relative --out is resolved where
// the command was typed (INIT_CWD), not inside the repo. A name already in use,
// or a directory that cannot take the file, is refused here, before anything
// is sent. The file itself is created at the first write (out-file.ts), so a
// refusal before then leaves nothing behind, and the script deletes nothing.
const outFile = resolve(process.env.INIT_CWD ?? process.cwd(), outPath);
const outProblem = outFileProblem(outFile);
if (outProblem !== null) {
  console.error(`\n${outProblem} Nothing was sent.`);
  process.exit(1);
}
const out = outFileWriter(outFile);

/** Stop a run refused before its first write: there is no output file to clean up. */
function refuse(message: string): never {
  console.error(message);
  process.exit(1);
}

/** Every request this run has sent, by service, counted where each is sent (post, below). */
const sent = { workersAi: 0, vectorize: 0 };

/** Before every Workers AI call, each question's embedding included: one run is sequential and well inside the documented per-minute limits. */
const SPACING_MS = 1_000;
/** A hung call is given up on after this; it is not the Worker's deadline, which each answer is timed against. */
const CALL_TIMEOUT_MS = 120_000;
/** Set when a search returns the corpus record; see INDEX.query below. */
let namespaceIgnored = false;

/**
 * The Worker's two bindings over Cloudflare's REST endpoints. An error names the
 * step, the HTTP status and Cloudflare's own codes, and never the token. A
 * Workers AI error's message leads with its code, the form workers-ai.ts reads
 * from the binding's errors, so the same limits are recognised here.
 */
function restBindings(account: string, token: string): { AI: AiBinding; INDEX: IndexBinding } {
  const base = `https://api.cloudflare.com/client/v4/accounts/${account}`;
  const indexUrl = `${base}/vectorize/v2/indexes/${INDEX_NAME}`;

  // Every call is given up on after CALL_TIMEOUT_MS, Vectorize's included, which
  // retrieve() passes no signal to.
  async function post(step: string, url: string, body: unknown, signal: AbortSignal = AbortSignal.timeout(CALL_TIMEOUT_MS)): Promise<unknown> {
    if (url.startsWith(indexUrl)) sent.vectorize += 1;
    else sent.workersAi += 1;
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    const envelope = (await response.json().catch(() => ({}))) as {
      success?: boolean;
      result?: unknown;
      errors?: { code?: number; message?: string }[];
    };
    if (!response.ok || envelope.success !== true) {
      const errors = (envelope.errors ?? []).map((e) => `${e.code ?? '?'}: ${e.message ?? ''}`.trim()).join('; ');
      const error = new Error(`${errors || 'no error body'} (${step}, HTTP ${response.status})`);
      (error as Error & { status?: number }).status = response.status;
      throw error;
    }
    return envelope.result;
  }

  const vectorsOf = (result: unknown): StoredVector[] => {
    const vectors = Array.isArray(result) ? result : (result as { vectors?: unknown } | null)?.vectors;
    if (!Array.isArray(vectors)) throw new Error('a read by id carried no vectors');
    return vectors as StoredVector[];
  };

  return {
    AI: {
      run: (model, inputs, options) => post(`running ${model}`, `${base}/ai/run/${model}`, inputs, options?.signal),
    },
    INDEX: {
      async query(vector, options) {
        const result = (await post('searching the index', `${indexUrl}/query`, { vector, ...options, returnValues: false })) as {
          matches?: (StoredVector & { score: number })[];
        };
        const matches = result?.matches ?? [];
        // The REST reference does not list `namespace` for a query, as the
        // binding does. The corpus record is the one vector outside the entries'
        // namespace, so finding it here means the search was not confined to
        // them, and the retrieval scored would not be the Worker's. It is a
        // tripwire, not a proof: the record's vector scores near zero against a
        // question, so a search that ignored the namespace would rarely rank it.
        // retrieve() runs this under Promise.allSettled, so the throw alone
        // would become one half's failure; the flag is what stops the run when
        // it does trip.
        if (matches.some((match) => match.id === CORPUS_RECORD_ID)) {
          namespaceIgnored = true;
          throw new Error('the search returned the corpus record, so its namespace was not applied');
        }
        return { matches };
      },
      async getByIds(ids) {
        return vectorsOf(await post('reading by id', `${indexUrl}/get_by_ids`, { ids }));
      },
    },
  };
}

const env = restBindings(accountId, apiToken);
/**
 * Where a run stops on a limit. The Worker answers 429 only when the embedding
 * hits the daily allocation (3036); on capacity (3040) it answers from the named
 * entries alone. A run stops on either, and on any HTTP 429, which is more often
 * than the Worker gives up: once the account is at a limit, the rest of the run
 * would meet it too. A half that fails for any other reason leaves the answer
 * scored on what the other half found, as the Worker serves it, and the run
 * reports how many questions that happened to.
 */
const LIMITS = new Set([3036, 3040]);
const statusOf = (err: unknown) => (err as { status?: number } | null)?.status;
const isLimit = (err: unknown) =>
  LIMITS.has(workersAiCode(err) ?? -1) ||
  statusOf(err) === 429 ||
  (err instanceof Error && statusOf(err.cause) === 429);
const errorLine = (err: unknown) => (err instanceof Error ? (err.cause instanceof Error ? err.cause.message : err.message) : String(err));
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let record: StoredVector[];
try {
  record = await env.INDEX.getByIds([CORPUS_RECORD_ID]);
} catch (err) {
  refuse(`\nReading the index's corpus record failed: ${errorLine(err)}. One request was sent; nothing more.`);
}
const meta = record.find((vector) => vector.id === CORPUS_RECORD_ID)?.metadata ?? null;
const recordProblem = corpusRecordProblem(meta, { corpusDate, documents: corpus.length });
if (recordProblem !== null) refuse(`\n${recordProblem} One request was sent; nothing more.`);

// The corpus record names the corpus date, the embedding settings and the
// document count, not what each entry holds, so an index built before a change
// to some entries (a text, or a link) passes the check above. The model reads
// the entries stored in the index, so every entry the set expects is read back
// and compared, field by field, with what this checkout builds (staleEntries),
// before any question is embedded or any model called. questionSetProblems
// has already checked that the corpus holds every one.
const corpusById = new Map(corpus.map((entry) => [entry.id, entry]));
const expected: ExpectedEntry[] = await Promise.all(
  mustCiteIds(set.questions).map(async (id) => ({ vectorId: await vectorId(id), entry: corpusById.get(id) as CorpusEntry })),
);
const storedEntries: StoredVector[] = [];
let entryReadsSent = 0;
try {
  for (const batch of entryReadBatches(expected.map((entry) => entry.vectorId))) {
    entryReadsSent += 1;
    storedEntries.push(...(await env.INDEX.getByIds(batch)));
  }
} catch (err) {
  refuse(`\nReading the expected entries from the index failed: ${errorLine(err)}. ${1 + entryReadsSent} requests were sent; nothing more.`);
}
const stale = staleEntriesProblem(staleEntries(expected, storedEntries));
if (stale !== null) refuse(`\n${stale} ${1 + entryReadsSent} requests were sent; nothing more.`);

interface AnswerRecord {
  answer: string | null;
  score: AnswerScore | null;
  ms: number;
  withinDeadline: boolean;
  usage: unknown;
  error: string | null;
}
interface QuestionRecord {
  id: string;
  shape: string;
  question: string;
  mustCite: string[][];
  entries: { id: string; name: string }[];
  /** Retrieval supplied an entry of every mustCite group, so a right answer was possible. */
  retrieved: boolean;
  retrievalFailed: string | null;
  retrievalMs: number;
  answers: Record<string, AnswerRecord>;
}

const results: QuestionRecord[] = [];
let stoppedAt: string | null = null;
const startedAt = new Date().toISOString();

/**
 * Every question in the set is tallied, reached or not: one never reached, or
 * one whose call failed or came back empty, is a null (see tally). The deadline
 * is reported and is not part of the bar: each answer is timed over REST from
 * this machine, which is not how long the same call takes inside the Worker.
 */
function summary() {
  const byId = new Map(results.map((r) => [r.id, r]));
  const tallies = scored.map((model) => ({
    ...tally(model, set.questions.map((q) => byId.get(q.id)?.answers[model]?.score ?? null)),
    overDeadline: results.filter((r) => r.answers[model]?.answer != null && !r.answers[model].withinDeadline).length,
  }));
  return {
    retrievalMisses: results.filter((r) => !r.retrieved).length,
    degradedRetrieval: results.filter((r) => r.retrievalFailed !== null).length,
    tallies,
  };
}

/**
 * Write everything so far. The first call creates the file (out-file.ts); if
 * that fails, a file of the name having appeared since the check above, or any
 * write fails, the run stops and says how many requests it had sent.
 */
function save() {
  try {
    out.write(
      `${JSON.stringify({ corpusDate, indexCorpusDate: meta?.corpusDate, startedAt, stoppedAt, candidates: scored, ...summary(), questions: results }, null, 2)}\n`,
    );
  } catch (err) {
    console.error(`\n${outFileWriteProblem(outFile, err, sent)}`);
    process.exit(1);
  }
}

run: for (const q of set.questions) {
  await pause(SPACING_MS);
  const t0 = Date.now();
  let retrieval: Awaited<ReturnType<typeof retrieve>> | undefined;
  let retrievalError: unknown;
  try {
    retrieval = await retrieve(q.question, env, lookup, AbortSignal.timeout(CALL_TIMEOUT_MS));
  } catch (err) {
    retrievalError = err;
  }
  if (namespaceIgnored) {
    stoppedAt = `${q.id}, retrieval: a search returned the corpus record, so the REST search was not confined to the entries' namespace and no retrieval in this run is the Worker's`;
    break;
  }
  // A failed retrieval leaves no candidate able to answer this question, so none
  // can pass any more, and the run stops rather than spend the rest of the
  // allocation.
  if (retrieval === undefined) {
    if (!isLimit(retrievalError)) {
      results.push({ ...q, entries: [], retrieved: false, retrievalFailed: errorLine(retrievalError), retrievalMs: Date.now() - t0, answers: {} });
    }
    stoppedAt = `${q.id}, retrieval: ${errorLine(retrievalError)}`;
    break;
  }
  // The embedding half can hit a limit while the named half still answers, and
  // retrieve() then returns rather than throws. LIMITS says why a run stops here.
  if (retrieval.failed && isLimit(retrieval.failed.error)) {
    stoppedAt = `${q.id}, retrieval: ${errorLine(retrieval.failed.error)}`;
    break;
  }
  const retrievalMs = Date.now() - t0;
  const supplied = new Set(retrieval.entries.map((e) => e.id));
  const row: QuestionRecord = {
    ...q,
    entries: retrieval.entries.map((e) => ({ id: e.id, name: e.name })),
    retrieved: q.mustCite.every((group) => group.some((id) => supplied.has(id))),
    retrievalFailed: retrieval.failed ? `${retrieval.failed.half}: ${errorLine(retrieval.failed.error)}` : null,
    retrievalMs,
    answers: {},
  };
  results.push(row);
  // With no entries the Worker answers 503 and calls no model, so nothing is
  // sent, no candidate can answer this question, and the run stops here.
  if (retrieval.entries.length === 0) {
    stoppedAt = `${q.id}, retrieval: no entries, so the Worker would answer 503 and no candidate can pass`;
    break;
  }
  for (const model of scored) {
    await pause(SPACING_MS);
    const t1 = Date.now();
    try {
      const output = await callWorkersAi(env.AI, model, modelInput(model, retrieval.entries, q.question), {
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
      const answer = answerText(output);
      const ms = Date.now() - t1;
      row.answers[model] = {
        answer,
        score: answer === null ? null : scoreAnswer(q, retrieval.entries, answer),
        ms,
        withinDeadline: retrievalMs + ms < REQUEST_DEADLINE_MS,
        usage: (output as { usage?: unknown } | null)?.usage ?? null,
        error: answer === null ? 'no answer text' : null,
      };
    } catch (err) {
      row.answers[model] = { answer: null, score: null, ms: Date.now() - t1, withinDeadline: false, usage: null, error: errorLine(err) };
      if (isLimit(err)) {
        stoppedAt = `${q.id}, ${model}: ${errorLine(err)}`;
        break run;
      }
    }
  }
  console.log(`${q.id}: ${retrieval.entries.length} entries in ${retrievalMs} ms`);
  save();
}

save();
const { retrievalMisses, degradedRetrieval, tallies } = summary();
console.log(`\n${stoppedAt ? `Stopped early at ${stoppedAt}.\n` : ''}Wrote ${results.length} of ${set.questions.length} questions to ${outFile}.`);
console.log(`Retrieval supplied no right entry for ${retrievalMisses} of the ${results.length} questions reached; those misses are not the models'.`);
if (degradedRetrieval > 0) {
  console.log(`On ${degradedRetrieval} of them one half of retrieval failed, and the answers were scored on the other half, as the Worker serves them.`);
}
for (const t of tallies) {
  console.log(
    `${t.model}: answered ${t.answered}/${t.questions}, right entry ${t.rightEntry}/${t.questions}, no outside link ${t.noOutsideLinks}/${t.questions}` +
      `${t.meetsMechanicalBar ? '; meets the mechanical bar' : ''}. ` +
      `Over the ${REQUEST_DEADLINE_MS} ms deadline: ${t.overDeadline}, timed over REST from here, so not part of the bar.`,
  );
  console.log(
    `${t.model}: cited an entry other than as [entry name](link) in ${t.misnamed} of the ${t.citing} answers that cite one ` +
      "(each answer's misnamed entries are in the output file); not part of the bar.",
  );
}
console.log(
  '\nRead each answer against its entries before taking a candidate: no outside http(s) link is not the same as linking only to entries, or as staying inside them.',
);
