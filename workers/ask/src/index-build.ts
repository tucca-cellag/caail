/**
 * Building the Vectorize index from the committed API, run by hand after a
 * corpus change (scripts/build-index.ts).
 *
 * The build is split in two so it can be approved before it runs. `planBuild`
 * makes the documents and the vectors' metadata and sends nothing; `describePlan`
 * says, request by request, what a run will send. `runBuild` sends it, through a
 * `CloudflareApi`, which the tests replace with a stub; `restApi` is the real one,
 * over Cloudflare's REST API.
 *
 * A run fails closed, and never lists the index past the count the plan printed.
 * An index that exists is listed and its corpus record read first, so a listing
 * that stops at the plan's count costs no embeddings. Every document is then
 * embedded and checked before anything is written, so a failed embedding leaves
 * the index as it was. The writes then go
 * in an order where any failure leaves an index that a Worker reading its corpus
 * record either uses correctly or refuses:
 *   1. When the index's corpus record was written with other embedding settings,
 *      or cannot be read, it is first replaced with a record no Worker accepts,
 *      since the entries about to be written are embedded another way.
 *   2. The entries.
 *   3. The corpus record, in a write of its own, which is what the Worker checks
 *      and the GET reports, so it names a build only once every entry was
 *      accepted.
 *   4. Only then the deletes of entries that have left the corpus.
 * A failure part way leaves extra entries, never missing ones, under either the
 * old record (same settings) or the refusing one (changed settings).
 *
 * That guarantee covers a Worker that reads the record, and a warm instance
 * does not: it trusts a match for INDEX_RECHECK_MS. So a rebuild that changes
 * the embedding settings is safe only in one order, which `settingsChangeNotice`
 * states and the build prints when it sees the settings change: deploy the
 * Worker with the new settings first, then rebuild. Instances on the new
 * settings refuse the old record, and the refusing one, until the real record
 * lands. Rebuilt first, a warm instance still on the old settings would query
 * the new entries the old way for up to INDEX_RECHECK_MS, with no error.
 */
import { buildCorpus, corpusDateOf, type ApiFiles, type CorpusEntry } from './corpus.ts';
import { vectorId } from './ids.ts';
import {
  CORPUS_RECORD_ID,
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  EMBEDDING_PROMPTS,
  ENTRY_NAMESPACE,
  INDEX_NAME,
  INDEX_RECHECK_MS,
  META_NAMESPACE,
  builtWithTheseSettings,
  documentInput,
} from './settings.ts';

/** Documents per embedding request. */
export const EMBED_BATCH = 100;
/** Vectors per upsert request. */
export const UPSERT_BATCH = 1_000;
/**
 * Vector ids per list request. Cloudflare documents 1 to 1,000, but in 2026-12
 * a 1,000-id page timed out (HTTP 504) against this index while 100, its
 * default, answered.
 */
export const LIST_PAGE = 100;
/** Vector ids per delete request. */
export const DELETE_BATCH = 1_000;
/** Vectorize's cap on one vector's metadata. */
export const METADATA_LIMIT_BYTES = 10_240;

export const INDEX_METRIC = 'cosine';

export interface IndexVector {
  id: string;
  namespace: string;
  values: number[];
  metadata: Record<string, string | number>;
}

export interface PlannedEntry {
  vectorId: string;
  entry: CorpusEntry;
}

export interface BuildPlan {
  corpusDate: string;
  entries: PlannedEntry[];
}

/** One page of a listing. */
export interface ListPage {
  ids: string[];
  /** How many vectors the index says it holds, or null when the response says nothing. */
  totalCount: number | null;
  /** Whether the response says more pages remain. */
  truncated: boolean;
  /** The next page's cursor, or null when the response gives none or an empty one. */
  nextCursor: string | null;
}

/**
 * The list requests a listing of `vectors` ids can take: one per page, and one
 * more when they fill their last page exactly, for the empty page that can
 * follow it. An empty index is one request. The plan's count and the run's stop
 * both read it, so they cannot disagree.
 */
export function listRequestsFor(vectors: number): number {
  return vectors === 0 ? 1 : Math.ceil(vectors / LIST_PAGE) + (vectors % LIST_PAGE === 0 ? 1 : 0);
}

/**
 * The most list requests a run sends, which the plan prints and the run is held
 * to alike: the number approved with --list-requests, or what `vectors` can take
 * plus one, slack for an index a little larger than the corpus, such as one an
 * entry has just left.
 */
export function listLimit(vectors: number, approved?: number): number {
  return approved === undefined ? listRequestsFor(vectors) + 1 : checkListRequests(approved);
}

function checkListRequests(n: number): number {
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`index build: --list-requests takes a whole number of requests, at least 1, not ${n}`);
  }
  return n;
}

const LIST_FLAG = '--list-requests';

/**
 * The number given as --list-requests <n> or --list-requests=<n>, or undefined
 * when the flag is absent. Any other argument starting with the flag's name, a
 * missing or malformed number, or the flag given twice is refused.
 */
export function listRequestsArg(args: string[]): number | undefined {
  const at = args.flatMap((arg, i) => (arg.startsWith(LIST_FLAG) ? [i] : []));
  if (at.length === 0) return undefined;
  if (at.length > 1) throw new Error(`index build: ${LIST_FLAG} is given more than once`);
  const arg = args[at[0]];
  let value: string | undefined;
  if (arg === LIST_FLAG) value = args[at[0] + 1];
  else if (arg.startsWith(`${LIST_FLAG}=`)) value = arg.slice(LIST_FLAG.length + 1);
  else throw new Error(`index build: unknown argument ${arg}; the flag is ${LIST_FLAG} <n> or ${LIST_FLAG}=<n>`);
  if (value === undefined || !/^\d+$/.test(value)) {
    throw new Error(`index build: ${LIST_FLAG} needs a whole number, as ${LIST_FLAG} <n> or ${LIST_FLAG}=<n>, not ${value ? JSON.stringify(value) : 'nothing'}`);
  }
  return checkListRequests(Number(value));
}

/** What a build run needs from Cloudflare. */
export interface CloudflareApi {
  /** The index's configuration, or null when there is no index by that name. */
  getIndex(): Promise<{ dimensions: number; metric: string } | null>;
  createIndex(): Promise<void>;
  embed(texts: string[]): Promise<number[][]>;
  /**
   * One page of the index's vector ids, at most LIST_PAGE of them, from the start
   * or after `cursor`. `runBuild` pages through it and holds the count.
   */
  listPage(cursor: string | null): Promise<ListPage>;
  /** The index's corpus record metadata, or null when it holds none. */
  readCorpusRecord(): Promise<Record<string, unknown> | null>;
  /** Returns the mutation id. */
  upsert(vectors: IndexVector[]): Promise<string>;
  /** Returns the mutation id. */
  deleteByIds(ids: string[]): Promise<string>;
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** The documents and their vector ids, checked against Vectorize's limits. Sends nothing. */
export async function planBuild(api: ApiFiles): Promise<BuildPlan> {
  const corpusDate = corpusDateOf(api);
  const corpus = buildCorpus(api);
  const entries = await Promise.all(corpus.map(async (entry) => ({ vectorId: await vectorId(entry.id), entry })));
  const ids = new Set(entries.map((planned) => planned.vectorId));
  if (ids.size !== entries.length || ids.has(CORPUS_RECORD_ID)) {
    throw new Error('index build: two entries hash to one vector id');
  }
  for (const { entry } of entries) {
    if (bytes(entry) > METADATA_LIMIT_BYTES) {
      throw new Error(`index build: ${entry.id}'s metadata is over Vectorize's ${METADATA_LIMIT_BYTES}-byte limit`);
    }
  }
  return { corpusDate, entries };
}

/**
 * The corpus record: a unit vector in its own namespace, which no entry query
 * reaches, carrying the corpus date the Worker's GET reports.
 */
export function corpusRecord(plan: BuildPlan): IndexVector {
  const values = Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  values[0] = 1;
  return {
    id: CORPUS_RECORD_ID,
    namespace: META_NAMESPACE,
    values,
    metadata: {
      corpusDate: plan.corpusDate,
      embeddingModel: EMBEDDING_MODEL,
      embeddingPrompts: EMBEDDING_PROMPTS,
      documents: plan.entries.length,
    },
  };
}

/**
 * A corpus record no Worker accepts: it has no corpus date, so the Worker reads
 * it as an index not yet built. It stands while a rebuild with changed embedding
 * settings writes its entries.
 */
export function refusingRecord(plan: BuildPlan): IndexVector {
  const { corpusDate, ...rest } = corpusRecord(plan).metadata;
  return { ...corpusRecord(plan), metadata: { ...rest, rebuilding: corpusDate } };
}

/** The index a run meets, which decides how many requests some steps send. */
export interface IndexState {
  indexExists: boolean;
  /** How many vectors the index already holds. */
  existing: number;
  /** How many of those are for items that have left the corpus. */
  stale: number;
  /** Whether its corpus record was written with other embedding settings, or could not be read. */
  settingsChanged?: boolean;
}

interface RequestStep {
  /** The request, as the plan prints it. */
  what: (plan: BuildPlan, listRequests?: number) => string;
  /** The most of it a run sends for this plan into an index in this state. */
  count: (plan: BuildPlan, state: IndexState, listRequests?: number) => number;
}

/**
 * Every request a run sends, in the order `runBuild` sends them. Each count is
 * the most a run sends into an index in the state it is given: `requestCounts`
 * counts from here, the tests hold a run to never sending more, and
 * `describePlan` prints from here, so the plan a person approves bounds what a
 * run sends into each state it prices.
 */
const REQUEST_STEPS = {
  getIndex: {
    what: () => "GET the list of indexes, for this index's configuration",
    count: () => 1,
  },
  // A new index is known to be empty, so it is neither listed nor read. An index
  // that exists is, before anything is embedded.
  list: {
    what: (_plan: BuildPlan, listRequests?: number) =>
      `GET listing the index's vector ids, ${LIST_PAGE} per request, only when it already existed, ` +
      (listRequests === undefined
        ? 'counting one to spare, and one more when the vectors fill their last page exactly'
        : `at most the ${listRequests} that --list-requests approved`),
    count: (_plan: BuildPlan, state: IndexState, listRequests?: number) => (state.indexExists ? listLimit(state.existing, listRequests) : 0),
  },
  readRecord: {
    what: () => "POST reading the index's corpus record, only when it already existed",
    count: (_plan: BuildPlan, state: IndexState) => (state.indexExists ? 1 : 0),
  },
  embed: {
    what: () => `POST to Workers AI, embedding up to ${EMBED_BATCH} documents each (nothing is written if one fails)`,
    count: (plan: BuildPlan) => Math.ceil(plan.entries.length / EMBED_BATCH),
  },
  createIndex: {
    what: () => 'POST creating the index, only when it does not exist and --create-index is given',
    count: (_plan: BuildPlan, state: IndexState) => (state.indexExists ? 0 : 1),
  },
  refusingRecord: {
    what: () =>
      "POST replacing the index's corpus record with one the Worker refuses, only when it was written with other embedding settings or could not be read",
    count: (_plan: BuildPlan, state: IndexState) => (state.indexExists && state.settingsChanged ? 1 : 0),
  },
  upsertEntries: {
    what: (plan: BuildPlan) => `POST upserting the ${plan.entries.length} entries, ${UPSERT_BATCH} per request`,
    count: (plan: BuildPlan) => Math.ceil(plan.entries.length / UPSERT_BATCH),
  },
  upsertRecord: {
    what: () => 'POST upserting the corpus record, in a request of its own, once every entry was accepted',
    count: () => 1,
  },
  delete: {
    what: () => `POST deleting vectors whose item has left the corpus, ${DELETE_BATCH} per request, last`,
    count: (_plan: BuildPlan, state: IndexState) => Math.ceil(state.stale / DELETE_BATCH),
  },
};

type RequestStepKey = keyof typeof REQUEST_STEPS;

/**
 * The most requests each step sends, for this plan into an index in this state,
 * with the list requests approved by --list-requests when given.
 */
export function requestCounts(plan: BuildPlan, state: IndexState, listRequests?: number): Record<RequestStepKey, number> {
  const steps = Object.entries(REQUEST_STEPS) as [RequestStepKey, RequestStep][];
  return Object.fromEntries(steps.map(([key, step]) => [key, step.count(plan, state, listRequests)])) as Record<RequestStepKey, number>;
}

export function totalRequests(counts: Record<RequestStepKey, number>): number {
  return Object.values(counts).reduce((sum, n) => sum + n, 0);
}

/**
 * The index states a plan prices a run for: none, one holding this corpus with
 * these settings, and one holding it embedded another way. Vectors for items
 * that have left the corpus need more list requests, which a run sends only once
 * --list-requests approves them, and add delete requests.
 */
function plannedStates(plan: BuildPlan): { label: string; state: IndexState }[] {
  const held = plan.entries.length + 1;
  return [
    { label: 'into a new index', state: { indexExists: false, existing: 0, stale: 0 } },
    { label: 'rebuilding an index that holds this corpus with these settings', state: { indexExists: true, existing: held, stale: 0 } },
    { label: 'rebuilding an index built with other embedding settings', state: { indexExists: true, existing: held, stale: 0, settingsChanged: true } },
  ];
}

/** The order a rebuild that changes the embedding settings has to follow, and why. */
export function settingsChangeNotice(): string {
  const minutes = INDEX_RECHECK_MS / 60_000;
  return (
    "When this build's embedding settings differ from the index's (a new model or new prompts): " +
    'deploy the Worker with these settings (pnpm --dir workers/ask run deploy) first, then run this build. ' +
    `A warm instance still on the old settings trusts the index it last checked for up to ${minutes} minutes, ` +
    'so rebuilt first, the index would be queried the old way; instances on these settings refuse the old ' +
    "record until this build's lands."
  );
}

/**
 * The plan, for a person to approve: what is indexed, and the most requests a
 * run sends. Each step's line and count, and each total, come from REQUEST_STEPS
 * through `requestCounts`, so the counts on the page sum to its totals.
 * `listRequests` is the number --list-requests approved, when given.
 */
export function describePlan(plan: BuildPlan, options: { listRequests?: number } = {}): string {
  const { listRequests } = options;
  const byKind = new Map<string, number>();
  for (const { entry } of plan.entries) byKind.set(entry.kind, (byKind.get(entry.kind) ?? 0) + 1);
  const priced = plannedStates(plan).map(({ label, state }) => ({ label, counts: requestCounts(plan, state, listRequests) }));
  const width = Math.max(...priced.flatMap(({ counts }) => Object.values(counts).map((n) => String(n).length)));
  const steps = Object.entries(REQUEST_STEPS) as [RequestStepKey, RequestStep][];
  const vectors = plan.entries.length + 1;
  return [
    `Corpus date: ${plan.corpusDate}`,
    `Documents: ${plan.entries.length} (${[...byKind].map(([kind, n]) => `${kind} ${n}`).join(', ')})`,
    `Vectors written: ${vectors} (the documents and the corpus record)`,
    `Index: ${INDEX_NAME}, ${EMBEDDING_DIMENSIONS} dimensions, ${INDEX_METRIC}; embedding model ${EMBEDDING_MODEL}`,
    '',
    `The most requests a run sends to Cloudflare, in order. The ${priced.length} counts on each line are for:`,
    ...priced.map(({ label }, n) => `  ${n + 1}. a run ${label}`),
    ...steps.map(([key, step]) => `  ${priced.map(({ counts }) => String(counts[key]).padStart(width)).join(' / ')}  ${step.what(plan, listRequests)}`),
    '',
    ...priced.map(({ label, counts }) => `Total ${label}: ${totalRequests(counts)}.`),
    `An index that also holds vectors for items that have left the corpus can need more list requests (${LIST_PAGE} ids each) and adds delete requests (${DELETE_BATCH} each), which these totals do not include. ` +
      'A run never lists past the count above: it stops before embedding or writing anything and names the n to re-run with as --list-requests <n>, ' +
      'or, when the size the index reports cannot say, the least n could be.',
    '',
    settingsChangeNotice(),
  ].join('\n');
}

/** An entry's text after its first line, which is its name and is embedded as the title. */
function bodyOf(entry: CorpusEntry): string {
  return entry.text.startsWith(`${entry.name}\n`) ? entry.text.slice(entry.name.length + 1) : entry.text;
}

function checkEmbeddings(vectors: number[][], expected: number): void {
  if (vectors.length !== expected) throw new Error(`index build: asked for ${expected} embeddings, got ${vectors.length}`);
  for (const vector of vectors) {
    if (vector.length !== EMBEDDING_DIMENSIONS || !vector.every((value) => Number.isFinite(value))) {
      throw new Error(`index build: an embedding is not ${EMBEDDING_DIMENSIONS} finite numbers`);
    }
  }
}

export interface BuildResult {
  created: boolean;
  /** Whether the old corpus record was replaced with a refusing one before the entries were written. */
  refused: boolean;
  written: number;
  deleted: number;
  mutationIds: string[];
}

/**
 * Every vector id in an index, sending at most `limit` list requests: the plan's
 * count for the `held` vectors it holds, or the number `approved` with
 * --list-requests. It stops after the first request when that page says more
 * remain and reports more vectors than the limit can list, by the count
 * `listRequestsFor` gives the plan, naming the number they need; at the limit,
 * where no reported total can name one, naming the least it could be; and when
 * the list API misbehaves, with a
 * cursor it already returned or a page that says more remain and gives no cursor.
 */
async function listIndex(cf: CloudflareApi, held: number, approved: number | undefined): Promise<string[]> {
  const limit = listLimit(held, approved);
  const allowed =
    approved === undefined
      ? `the ${limit} list requests the plan allows for its ${held} vectors`
      : `the ${limit} list requests --list-requests approved`;
  const untouched = 'Nothing was embedded or written.';
  const anomaly = (what: string) =>
    new Error(`index build: listing the index stopped: the list API ${what}. That is the API misbehaving, not a limit to raise. ${untouched}`);
  const ids: string[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  let reported: number | null = null;
  for (let sent = 0; ; sent += 1) {
    if (sent === limit) {
      const basis =
        reported === null
          ? 'and the index reported no total, so this run cannot name the number it needs'
          : `though the index reported ${reported} vectors, which take ${listRequestsFor(reported)} list requests, so its total cannot name the number it needs`;
      throw new Error(
        `index build: listing the index reached ${allowed} with pages still to come, ${basis}. ${untouched} ` +
          `Re-run with --list-requests of at least ${limit + 1}.`,
      );
    }
    const page = await cf.listPage(cursor);
    // A listing that ends on its first page has sent all it needs, whatever total it reports.
    if (sent === 0 && page.totalCount !== null && page.truncated) {
      reported = page.totalCount;
      const needs = listRequestsFor(reported);
      if (needs > limit) {
        throw new Error(
          `index build: listing the index stopped after its first request: the index reports ${reported} vectors, ` +
            `which take up to ${needs} list requests, more than ${allowed}. ${untouched} ` +
            `To approve them, re-run with --list-requests ${needs}.`,
        );
      }
    }
    ids.push(...page.ids);
    if (!page.truncated) return ids;
    if (page.nextCursor === null) throw anomaly('said more pages remain but gave no cursor to reach them');
    if (seen.has(page.nextCursor)) throw anomaly('returned a cursor it had already returned, so its pages would repeat without end');
    seen.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}

/**
 * Send the plan. `createIndex` allows creating the index when it does not exist;
 * `listRequests` is the number of list requests --list-requests approved, which
 * replaces the plan's count when given.
 */
export async function runBuild(
  plan: BuildPlan,
  cf: CloudflareApi,
  options: { createIndex: boolean; listRequests?: number; log?: (line: string) => void },
): Promise<BuildResult> {
  const keep = new Set([...plan.entries.map((planned) => planned.vectorId), CORPUS_RECORD_ID]);
  // A bad approval is refused before anything is sent.
  listLimit(keep.size, options.listRequests);

  const index = await cf.getIndex();
  if (index && (index.dimensions !== EMBEDDING_DIMENSIONS || index.metric !== INDEX_METRIC)) {
    throw new Error(
      `index build: ${INDEX_NAME} is ${index.dimensions} dimensions, ${index.metric}; this build needs ${EMBEDDING_DIMENSIONS}, ${INDEX_METRIC}`,
    );
  }
  if (!index && !options.createIndex) {
    throw new Error(`index build: there is no index ${INDEX_NAME}; re-run with --create-index to create it`);
  }

  // An index that exists is listed and its record read before anything is
  // embedded, so a listing that stops costs no embeddings.
  const stale = index ? (await listIndex(cf, keep.size, options.listRequests)).filter((id) => !keep.has(id)) : [];

  // A record written with other settings, or one that cannot be read, is
  // refused before entries embedded another way are written over its own. A new
  // index, or one with no record, the Worker refuses already.
  let refuse = false;
  if (index) {
    try {
      const existing = await cf.readCorpusRecord();
      refuse = existing !== null && !builtWithTheseSettings(existing);
    } catch {
      refuse = true;
    }
  }

  // Said before anything is written, so it can still be acted on.
  if (refuse) options.log?.(settingsChangeNotice());

  // Everything is embedded and checked before the first write.
  const vectors: IndexVector[] = [];
  for (const batch of chunks(plan.entries, EMBED_BATCH)) {
    const embedded = await cf.embed(batch.map(({ entry }) => documentInput(entry.name, bodyOf(entry))));
    checkEmbeddings(embedded, batch.length);
    batch.forEach(({ vectorId: id, entry }, n) => {
      vectors.push({ id, namespace: ENTRY_NAMESPACE, values: embedded[n], metadata: { ...entry } });
    });
  }

  if (!index) await cf.createIndex();

  const mutationIds: string[] = [];
  if (refuse) mutationIds.push(await cf.upsert([refusingRecord(plan)]));
  for (const batch of chunks(vectors, UPSERT_BATCH)) mutationIds.push(await cf.upsert(batch));
  mutationIds.push(await cf.upsert([corpusRecord(plan)]));
  for (const batch of chunks(stale, DELETE_BATCH)) mutationIds.push(await cf.deleteByIds(batch));

  return { created: !index, refused: refuse, written: vectors.length + 1, deleted: stale.length, mutationIds };
}

/** Rounded to float32 precision, which is what Vectorize stores, so the upload is not twice the size it needs to be. */
function compact(values: number[]): number[] {
  return values.map((value) => Number(Math.fround(value).toPrecision(9)));
}

interface Envelope<T> {
  success?: boolean;
  result?: T;
  errors?: { code?: number; message?: string }[];
}

/**
 * The real API, over Cloudflare's REST endpoints. The token is sent only as the
 * Authorization header and is never written out, including in errors, which name
 * the step, the HTTP status and Cloudflare's own error codes and messages.
 */
export function restApi(options: { accountId: string; apiToken: string; fetch?: typeof fetch }): CloudflareApi {
  const send = options.fetch ?? fetch;
  const base = `https://api.cloudflare.com/client/v4/accounts/${options.accountId}`;
  const indexUrl = `${base}/vectorize/v2/indexes/${INDEX_NAME}`;

  async function call<T>(step: string, url: string, init: RequestInit = {}): Promise<T | null> {
    const response = await send(url, {
      ...init,
      headers: { Authorization: `Bearer ${options.apiToken}`, ...(init.headers ?? {}) },
    });
    const body = (await response.json().catch(() => ({}))) as Envelope<T>;
    if (!response.ok || body.success !== true) {
      const errors = (body.errors ?? []).map((e) => `${e.code ?? '?'} ${e.message ?? ''}`.trim()).join('; ');
      throw new Error(`index build: ${step} failed (HTTP ${response.status})${errors ? `: ${errors}` : ''}`);
    }
    return (body.result ?? null) as T | null;
  }

  const jsonInit = (method: string, body: unknown): RequestInit => ({
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  return {
    // Read from the list of indexes, whose response Cloudflare documents (a
    // `result` array of { name, config }), rather than from reading the one
    // index, whose answer when it is missing is not documented.
    async getIndex() {
      const result = await call<{ name?: string; config?: { dimensions?: number; metric?: string } }[]>(
        'reading the index list',
        `${base}/vectorize/v2/indexes`,
      );
      if (!Array.isArray(result)) throw new Error('index build: the index list carried no result array');
      const ours = result.find((index) => index.name === INDEX_NAME);
      if (!ours) return null;
      return { dimensions: Number(ours.config?.dimensions), metric: String(ours.config?.metric) };
    },

    async createIndex() {
      await call(
        'creating the index',
        `${base}/vectorize/v2/indexes`,
        jsonInit('POST', {
          name: INDEX_NAME,
          description: 'Ask CAAIL: one vector per entry in the published API',
          config: { dimensions: EMBEDDING_DIMENSIONS, metric: INDEX_METRIC },
        }),
      );
    },

    async embed(texts) {
      const result = await call<{ data?: number[][] }>(
        'embedding',
        `${base}/ai/run/${EMBEDDING_MODEL}`,
        jsonInit('POST', { text: texts }),
      );
      if (!Array.isArray(result?.data)) throw new Error('index build: an embedding response carried no data');
      return result.data;
    },

    // The response's documented shape is `result.vectors`; a bare array is read
    // too. Anything else throws, which the build takes as a record it cannot
    // read, and so refuses before writing.
    async readCorpusRecord() {
      const result = await call<unknown>('reading the corpus record', `${indexUrl}/get_by_ids`, jsonInit('POST', { ids: [CORPUS_RECORD_ID] }));
      const vectors = Array.isArray(result) ? result : (result as { vectors?: unknown } | null)?.vectors;
      if (!Array.isArray(vectors)) throw new Error('index build: the corpus record read carried no vectors');
      const record = (vectors as { id?: string; metadata?: Record<string, unknown> }[]).find((v) => v.id === CORPUS_RECORD_ID);
      return record?.metadata ?? null;
    },

    // A total that is not a whole number is read as none, and the plan's bound applies.
    async listPage(cursor) {
      const query = new URLSearchParams({ count: String(LIST_PAGE), ...(cursor ? { cursor } : {}) });
      const page = await call<{ vectors?: { id: string }[]; isTruncated?: boolean; nextCursor?: string | null; totalCount?: number }>(
        'listing the index',
        `${indexUrl}/list?${query}`,
      );
      const total = page?.totalCount;
      return {
        ids: (page?.vectors ?? []).map((vector) => vector.id),
        totalCount: typeof total === 'number' && Number.isInteger(total) && total >= 0 ? total : null,
        truncated: page?.isTruncated === true,
        nextCursor: typeof page?.nextCursor === 'string' && page.nextCursor !== '' ? page.nextCursor : null,
      };
    },

    async upsert(vectors) {
      const ndjson = vectors.map((vector) => JSON.stringify({ ...vector, values: compact(vector.values) })).join('\n');
      const result = await call<{ mutationId?: string }>('upserting vectors', `${indexUrl}/upsert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-ndjson' },
        body: ndjson,
      });
      return String(result?.mutationId ?? '');
    },

    async deleteByIds(ids) {
      const result = await call<{ mutationId?: string }>('deleting vectors', `${indexUrl}/delete_by_ids`, jsonInit('POST', { ids }));
      return String(result?.mutationId ?? '');
    },
  };
}
