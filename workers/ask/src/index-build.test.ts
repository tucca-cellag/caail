/**
 * The index build, against stand-ins for Cloudflare: never against the real API.
 *
 * Two layers are tested. `runBuild` against a recording CloudflareApi, for the
 * order of the steps and that a failure writes nothing. Then the same build
 * through `restApi` against a fake HTTP API, which is what holds the request
 * count the plan prints to the requests a run actually sends.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DELETE_BATCH,
  EMBED_BATCH,
  LIST_PAGE,
  METADATA_LIMIT_BYTES,
  UPSERT_BATCH,
  corpusRecord,
  describePlan,
  listRequestsArg,
  listRequestsFor,
  planBuild,
  requestCounts,
  restApi,
  runBuild,
  settingsChangeNotice,
  totalRequests,
  type CloudflareApi,
  type IndexVector,
} from './index-build.ts';
import { buildCorpus, type ApiFiles } from './corpus.ts';
import { CORPUS_RECORD_ID, EMBEDDING_DIMENSIONS, EMBEDDING_MODEL, ENTRY_NAMESPACE, INDEX_NAME, META_NAMESPACE } from './settings.ts';
import { ask, captureLogs, handlerWith, harness } from './test-env.ts';

const apiFile = (name: string) => JSON.parse(readFileSync(new URL(`../../../site/public/api/${name}`, import.meta.url), 'utf8'));
const api: ApiFiles = {
  index: apiFile('index.json'),
  catalog: apiFile('catalog.json'),
  papers: apiFile('papers.json'),
  datasets: apiFile('datasets.json'),
  taxonomy: apiFile('taxonomy.json'),
  reports: apiFile('reports.json'),
};
const plan = await planBuild(api);

const vector = () => Array<number>(EMBEDDING_DIMENSIONS).fill(0.03);

/** A finished build's corpus record metadata, as this build would write it. */
const builtRecord = () => ({ ...corpusRecord(plan).metadata });
const isRecord = (v: IndexVector) => v.id === CORPUS_RECORD_ID;
const isRealRecord = (v: IndexVector) => isRecord(v) && typeof v.metadata.corpusDate === 'string';

/**
 * A recording CloudflareApi. `index` is what getIndex reports; `existing` is what
 * listing returns; `record` is the corpus record the index holds (a finished
 * build's with this build's settings by default), which successful writes
 * replace, so `stored()` is what the Worker would read after the run.
 */
function recordingApi(
  options: {
    index?: { dimensions: number; metric: string } | null;
    existing?: string[];
    embed?: CloudflareApi['embed'];
    failUpsert?: boolean;
    failDelete?: boolean;
    record?: Record<string, unknown> | null;
    recordReadFails?: boolean;
    failRecordWrite?: boolean;
  } = {},
) {
  const steps: string[] = [];
  const embedded: string[] = [];
  const upserted: IndexVector[][] = [];
  const deleted: string[][] = [];
  let stored: Record<string, unknown> | null = options.record === undefined ? builtRecord() : options.record;
  const cf: CloudflareApi = {
    getIndex: async () => (steps.push('getIndex'), options.index === undefined ? null : options.index),
    createIndex: async () => void steps.push('createIndex'),
    embed: options.embed ?? (async (texts) => (steps.push('embed'), embedded.push(...texts), texts.map(vector))),
    listPage: async () => (steps.push('list'), { ids: options.existing ?? [], totalCount: (options.existing ?? []).length, truncated: false, nextCursor: null }),
    readCorpusRecord: async () => {
      steps.push('readRecord');
      if (options.recordReadFails) throw new Error('index build: reading the corpus record failed (HTTP 500)');
      return stored;
    },
    upsert: async (vectors) => {
      steps.push('upsert');
      if (options.failUpsert) throw new Error('index build: upserting vectors failed (HTTP 500)');
      if (options.failRecordWrite && vectors.some(isRealRecord)) throw new Error('index build: upserting vectors failed (HTTP 500)');
      upserted.push(vectors);
      const record = vectors.find(isRecord);
      if (record) stored = { ...record.metadata };
      return `m-up-${upserted.length}`;
    },
    deleteByIds: async (ids) => {
      steps.push('delete');
      if (options.failDelete) throw new Error('index build: deleting vectors failed (HTTP 500)');
      deleted.push(ids);
      return `m-del-${deleted.length}`;
    },
  };
  return { cf, steps, upserted, deleted, embedded, stored: () => stored };
}

const EXISTING = { dimensions: EMBEDDING_DIMENSIONS, metric: 'cosine' };
const writes = (steps: string[]) => steps.filter((step) => ['createIndex', 'upsert', 'delete'].includes(step));

describe('the plan', () => {
  it('has one entry per corpus document, each under a unique vector id Vectorize accepts', () => {
    expect(plan.entries.map((planned) => planned.entry)).toEqual(buildCorpus(api));
    const ids = plan.entries.map((planned) => planned.vectorId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(new TextEncoder().encode(id).length).toBeLessThanOrEqual(64);
    expect(ids).not.toContain(CORPUS_RECORD_ID);
  });

  it('keeps every entry\'s metadata inside Vectorize\'s limit', () => {
    for (const { entry } of plan.entries) {
      expect(new TextEncoder().encode(JSON.stringify(entry)).length).toBeLessThanOrEqual(METADATA_LIMIT_BYTES);
    }
  });

  it('records the corpus date, the embedding model and the count in a vector outside the entries namespace', () => {
    const record = corpusRecord(plan);
    expect(record.id).toBe(CORPUS_RECORD_ID);
    expect(record.namespace).toBe(META_NAMESPACE);
    expect(record.namespace).not.toBe(ENTRY_NAMESPACE);
    expect(record.values).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(record.metadata).toMatchObject({ corpusDate: api.index.corpusDate, embeddingModel: EMBEDDING_MODEL, documents: plan.entries.length });
  });

  it('states the safe order for a rebuild that changes the settings', () => {
    expect(describePlan(plan)).toContain(settingsChangeNotice());
  });

  // The plan is what a person reads to approve the requests a run sends, so its
  // per-step counts and its totals must be one set of numbers. Each column of
  // step counts is one of the index states the plan prices a run for.
  describe('agrees with itself', () => {
    const lines = describePlan(plan).split('\n');
    const rows = lines.flatMap((line) => {
      const match = /^\s+(\d+) \/\s+(\d+) \/\s+(\d+)  \S/.exec(line);
      return match ? [match.slice(1, 4).map(Number)] : [];
    });
    const totals = lines.flatMap((line) => {
      const match = /^Total (.+): (\d+)\.$/.exec(line);
      return match ? [{ label: match[1], total: Number(match[2]) }] : [];
    });

    it('prints a count line for every request step and a total for each state', () => {
      expect(rows).toHaveLength(Object.keys(requestCounts(plan, { indexExists: false, existing: 0, stale: 0 })).length);
      expect(totals).toHaveLength(3);
    });

    it.each([
      ['into a new index', 0, { indexExists: false, existing: 0, stale: 0 }],
      ['rebuilding an index that holds this corpus with these settings', 1, { indexExists: true, existing: plan.entries.length + 1, stale: 0 }],
      [
        'rebuilding an index built with other embedding settings',
        2,
        { indexExists: true, existing: plan.entries.length + 1, stale: 0, settingsChanged: true },
      ],
    ])('sums its step counts to the total it prints %s', (label, column, state) => {
      const printed = totals[column];
      expect(printed.label).toBe(label);
      const summed = rows.reduce((sum, row) => sum + row[column], 0);
      expect(summed, `the step counts for a run ${label} sum to ${summed}, the plan says ${printed.total}`).toBe(printed.total);
      expect(printed.total).toBe(totalRequests(requestCounts(plan, state)));
    });
  });

  it('prints the request totals it computes', () => {
    const text = describePlan(plan);
    const fresh = totalRequests(requestCounts(plan, { indexExists: false, existing: 0, stale: 0 }));
    expect(text).toContain(`Total into a new index: ${fresh}.`);
    expect(text).toContain(`Documents: ${plan.entries.length} `);
    expect(text).toContain(`Corpus date: ${api.index.corpusDate}`);
  });

  const rebuild = { indexExists: true, existing: plan.entries.length + 1, stale: 0 };

  it('prints the listing and the record read before the embedding, the order a run sends them', () => {
    const lines = describePlan(plan).split('\n');
    const at = (start: string) => lines.findIndex((line) => line.replace(/^[\s\d/]+/, '').startsWith(start));
    expect(at('GET listing')).toBeGreaterThan(-1);
    expect(at('GET listing')).toBeLessThan(at('POST to Workers AI'));
    expect(at("POST reading the index's corpus record")).toBeLessThan(at('POST to Workers AI'));
  });

  // One request per page, and one more only when the vectors fill their last page
  // exactly, for the empty page that can follow; an empty index is one request.
  // The plan allows one request past that, for an index a little larger than the
  // corpus, such as one an entry has just left.
  it.each([
    [0, 1],
    [1, 1],
    [LIST_PAGE - 1, 1],
    [LIST_PAGE, 2],
    [3.5 * LIST_PAGE, 4],
    [10 * LIST_PAGE - 1, 10],
    [10 * LIST_PAGE, 11],
  ])('counts %s vectors as %s list requests, and the plan one more', (vectors, requests) => {
    expect(listRequestsFor(vectors)).toBe(requests);
    expect(requestCounts(plan, { indexExists: true, existing: vectors, stale: 0 }).list).toBe(requests + 1);
  });

  it("prices a rebuild's listing by the vectors the plan holds, and a new index's at nothing", () => {
    expect(requestCounts(plan, rebuild).list).toBe(listRequestsFor(plan.entries.length + 1) + 1);
    expect(requestCounts(plan, { indexExists: false, existing: 0, stale: 0 }).list).toBe(0);
  });

  it('says how to approve more list requests, and prints an approved number as the most a rebuild lists', () => {
    expect(describePlan(plan)).toContain('--list-requests <n>');
    const approved = describePlan(plan, { listRequests: 40 });
    expect(requestCounts(plan, rebuild, 40).list).toBe(40);
    expect(approved).toMatch(/^\s+0 \/\s+40 \/\s+40  GET listing/m);
    expect(approved).toContain(`Total rebuilding an index that holds this corpus with these settings: ${totalRequests(requestCounts(plan, rebuild, 40))}.`);
  });

  it.each([0, -1, 2.5, Number.NaN])('refuses %s list requests, as a plan and as a run, sending nothing', async (n) => {
    expect(() => describePlan(plan, { listRequests: n })).toThrow(/--list-requests/);
    const { cf, steps } = recordingApi({ index: EXISTING });
    await expect(runBuild(plan, cf, { createIndex: false, listRequests: n })).rejects.toThrow(/--list-requests/);
    expect(steps).toEqual([]);
  });
});

// What scripts/build-index.ts reads from its command line.
describe('the --list-requests argument', () => {
  it.each([
    [[], undefined],
    [['--write', '--create-index'], undefined],
    [['--list-requests', '26'], 26],
    [['--write', '--list-requests=26'], 26],
  ])('reads %j as %s', (args, expected) => {
    expect(listRequestsArg(args)).toBe(expected);
  });

  it.each([
    [['--list-requests']],
    [['--list-requests', '--write']],
    [['--list-requests=']],
    [['--list-requests=0']],
    [['--list-requests', '2.5']],
    [['--list-requests=26abc']],
    [['--list-requestsx=26']],
    [['--list-requests-max', '26']],
    [['--list-requests', '26', '--list-requests=27']],
  ])('refuses %j', (args) => {
    expect(() => listRequestsArg(args)).toThrow(/--list-requests/);
  });

  it.each([
    [['--list-requests='], ', not nothing'],
    [['--list-requests'], ', not nothing'],
    [['--list-requests=26abc'], ', not "26abc"'],
  ])('says what it read in %j', (args, ending) => {
    let message = '';
    try {
      listRequestsArg(args);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message.endsWith(ending), message).toBe(true);
  });
});

describe('a run', () => {
  it('into a new index: embeds everything, then creates, then writes, the corpus record last', async () => {
    const { cf, steps, upserted } = recordingApi({ index: null });
    const result = await runBuild(plan, cf, { createIndex: true });

    const embeds = Math.ceil(plan.entries.length / EMBED_BATCH);
    // The entries, then the corpus record in a write of its own.
    expect(steps).toEqual(['getIndex', ...Array(embeds).fill('embed'), 'createIndex', ...Array(Math.ceil(plan.entries.length / UPSERT_BATCH) + 1).fill('upsert')]);
    expect(upserted.at(-1)?.map((v) => v.id)).toEqual([CORPUS_RECORD_ID]);
    const all = upserted.flat();
    expect(all).toHaveLength(plan.entries.length + 1);
    expect(all.at(-1)?.id).toBe(CORPUS_RECORD_ID);
    expect(all.slice(0, -1).every((v) => v.namespace === ENTRY_NAMESPACE)).toBe(true);
    expect(all[0].metadata).toEqual({ ...plan.entries[0].entry });
    expect(result).toMatchObject({ created: true, written: plan.entries.length + 1, deleted: 0 });
  });

  // EmbeddingGemma's document prompt, titled, as Google's EmbeddingGemma docs give
  // it; the question side uses the query prompt (index.test.ts).
  it('embeds each entry as a titled document, never with the query prompt', async () => {
    const { cf, embedded } = recordingApi({ index: null });
    await runBuild(plan, cf, { createIndex: true });

    expect(embedded).toHaveLength(plan.entries.length);
    plan.entries.forEach(({ entry }, n) => {
      const body = entry.text.slice(entry.name.length + 1);
      expect(embedded[n]).toBe(`title: ${entry.name} | text: ${body}`);
    });
    expect(embedded.some((text) => text.includes('task: search result'))).toBe(false);
  });

  it('records the prompts beside the model in the corpus record', () => {
    expect(corpusRecord(plan).metadata.embeddingPrompts).toBe('task: search result | query: {query} / title: {title} | text: {text}');
  });

  it('will not create an index unless told to, and sends nothing past the check', async () => {
    const { cf, steps } = recordingApi({ index: null });
    await expect(runBuild(plan, cf, { createIndex: false })).rejects.toThrow(/--create-index/);
    expect(steps).toEqual(['getIndex']);
  });

  it('refuses an index of the wrong shape, writing nothing', async () => {
    const { cf, steps } = recordingApi({ index: { dimensions: 384, metric: 'cosine' } });
    await expect(runBuild(plan, cf, { createIndex: true })).rejects.toThrow(/384 dimensions/);
    expect(writes(steps)).toEqual([]);
  });

  it('deletes what has left the corpus, keeping the corpus record and every current entry', async () => {
    const current = plan.entries.slice(0, 3).map((planned) => planned.vectorId);
    const { cf, steps, deleted } = recordingApi({ index: EXISTING, existing: [...current, CORPUS_RECORD_ID, 'gone-1', 'gone-2'] });
    const result = await runBuild(plan, cf, { createIndex: false });

    expect(deleted).toEqual([['gone-1', 'gone-2']]);
    expect(result.deleted).toBe(2);
    // Deletes come last, after every entry and the corpus record were written, so
    // a failure leaves extra entries, never missing ones.
    expect(steps.indexOf('delete')).toBeGreaterThan(steps.lastIndexOf('upsert'));
  });

  // A rebuild with the settings the index already has keeps the plain order. The
  // index is listed and its record read before anything is embedded, so a listing
  // that stops costs no embeddings.
  it('lists and reads the record, then embeds, then writes the entries, the record, and deletes, when the settings are unchanged', async () => {
    const { cf, steps, upserted } = recordingApi({ index: EXISTING, existing: [CORPUS_RECORD_ID, 'gone-1'] });
    await runBuild(plan, cf, { createIndex: false });

    expect(steps).toEqual([
      'getIndex',
      'list',
      'readRecord',
      ...Array(Math.ceil(plan.entries.length / EMBED_BATCH)).fill('embed'),
      ...Array(Math.ceil(plan.entries.length / UPSERT_BATCH) + 1).fill('upsert'),
      'delete',
    ]);
    expect(upserted.flat().filter(isRecord)).toHaveLength(1);
  });

  /**
   * A rebuild that changes the embedding overwrites entries a Worker still on the
   * old settings would query the old way, and the old record would tell it they
   * match. So the old record is first replaced with one no Worker accepts, and
   * the real record is written only once every entry was accepted.
   */
  const OLD_RECORD = { ...builtRecord(), corpusDate: '2026-01-01', embeddingModel: '@cf/test/older-embedding' };

  it('replaces the old record with one no Worker accepts before writing entries embedded another way', async () => {
    const { cf, upserted } = recordingApi({ index: EXISTING, existing: [CORPUS_RECORD_ID], record: OLD_RECORD });
    await runBuild(plan, cf, { createIndex: false });

    const [first, ...rest] = upserted;
    expect(first.map((v) => v.id), 'the first write was not the refusing record alone').toEqual([CORPUS_RECORD_ID]);
    expect(first[0].metadata.corpusDate).toBeUndefined();
    expect(rest.at(-1)?.map((v) => v.id)).toEqual([CORPUS_RECORD_ID]);
    expect(rest.at(-1)?.[0].metadata.corpusDate).toBe(api.index.corpusDate);
  });

  it('leaves a record the Worker refuses when the final record write fails after a model change', async () => {
    const { cf, stored } = recordingApi({ index: EXISTING, existing: [CORPUS_RECORD_ID], record: OLD_RECORD, failRecordWrite: true });
    await expect(runBuild(plan, cf, { createIndex: false })).rejects.toThrow(/upserting vectors failed/);

    expect(stored()?.corpusDate, 'the old record still stands over entries embedded another way').toBeUndefined();
    const logs = captureLogs();
    try {
      const spy = harness({ corpusRecord: { id: CORPUS_RECORD_ID, namespace: META_NAMESPACE, metadata: stored() ?? {} } });
      expect((await handlerWith().fetch(new Request('https://ask.example/'), spy.env, spy.ctx)).status).toBe(503);
      expect((await handlerWith().fetch(ask({ query: 'which tools predict protein structure?' }), spy.env, spy.ctx)).status).toBe(503);
    } finally {
      logs.restore();
    }
  });

  // A warm instance trusts a match for INDEX_RECHECK_MS without reading the
  // record, so the refusing record cannot reach it: a rebuild that changes the
  // settings is safe only after the redeploy. The build says so before it
  // writes anything.
  it('prints the safe order before writing anything when the settings changed', async () => {
    const { cf, steps } = recordingApi({ index: EXISTING, existing: [CORPUS_RECORD_ID], record: OLD_RECORD });
    const printed: string[] = [];
    await runBuild(plan, cf, { createIndex: false, log: (line) => (steps.push('notice'), printed.push(line)) });

    expect(printed).toEqual([settingsChangeNotice()]);
    expect(printed[0]).toMatch(/deploy the Worker .* first, then run this build/i);
    expect(steps.indexOf('notice'), 'the order was printed after a write').toBeLessThan(steps.indexOf('upsert'));
  });

  it('prints no such notice for a rebuild with the same settings', async () => {
    const { cf } = recordingApi({ index: EXISTING, existing: [CORPUS_RECORD_ID] });
    const printed: string[] = [];
    await runBuild(plan, cf, { createIndex: false, log: (line) => printed.push(line) });

    expect(printed).toEqual([]);
  });

  it('treats a corpus record it cannot read as changed, and refuses it first', async () => {
    const { cf, upserted } = recordingApi({ index: EXISTING, existing: [CORPUS_RECORD_ID], recordReadFails: true });
    await runBuild(plan, cf, { createIndex: false });

    expect(upserted[0].map((v) => v.id)).toEqual([CORPUS_RECORD_ID]);
    expect(upserted[0][0].metadata.corpusDate).toBeUndefined();
  });

  it('writes no refusing record when the index holds no record, which the Worker refuses already', async () => {
    const { cf, upserted } = recordingApi({ index: EXISTING, existing: [], record: null });
    await runBuild(plan, cf, { createIndex: false });

    expect(upserted.flat().filter(isRecord)).toHaveLength(1);
  });

  it('deletes nothing and writes no corpus record when upserting the entries fails', async () => {
    const { cf, steps, upserted, deleted } = recordingApi({ index: EXISTING, existing: [CORPUS_RECORD_ID, 'gone-1'], failUpsert: true });
    await expect(runBuild(plan, cf, { createIndex: false })).rejects.toThrow(/upserting vectors failed/);

    expect(deleted, 'stale vectors were deleted after a failed upsert').toEqual([]);
    expect(steps).not.toContain('delete');
    expect(upserted.flat().some((v) => v.id === CORPUS_RECORD_ID), 'the corpus record was written for a build that did not land').toBe(false);
  });

  it('reports a failed delete after the entries and the corpus record were written', async () => {
    const { cf, upserted } = recordingApi({ index: EXISTING, existing: [CORPUS_RECORD_ID, 'gone-1'], failDelete: true });
    await expect(runBuild(plan, cf, { createIndex: false })).rejects.toThrow(/deleting vectors failed/);

    const written = upserted.flat();
    expect(written).toHaveLength(plan.entries.length + 1);
    expect(written.at(-1)?.id).toBe(CORPUS_RECORD_ID);
  });

  it.each([
    ['an embedding request fails', async () => Promise.reject(new Error('embedding failed'))],
    ['an embedding has the wrong dimensions', async (texts: string[]) => texts.map(() => [0.1, 0.2])],
    ['fewer embeddings come back than were asked for', async (texts: string[]) => texts.slice(1).map(vector)],
    ['an embedding is not finite', async (texts: string[]) => texts.map(() => Array(EMBEDDING_DIMENSIONS).fill(Number.NaN))],
  ])('writes nothing when %s', async (_label, embed) => {
    for (const index of [null, EXISTING]) {
      const { cf, steps } = recordingApi({ index, embed });
      await expect(runBuild(plan, cf, { createIndex: true })).rejects.toThrow();
      expect(writes(steps)).toEqual([]);
    }
  });
});

/**
 * The largest list page the live index answered. Written out rather than read
 * from LIST_PAGE, so a build asking for more fails here.
 */
const LIVE_LIST_PAGE = 100;

/**
 * A fake of the REST endpoints the build calls. It answers as Cloudflare's
 * envelope does, records every request, and can be told to fail one step.
 */
function fakeRest(options: {
  indexExists: boolean;
  existing?: string[];
  failUpsert?: boolean;
  listFails?: boolean;
  /** The corpus record get_by_ids returns: this build's by default, or null for none. */
  record?: Record<string, unknown> | null;
  /** 'unknown' answers get_by_ids in a shape the client does not recognise. */
  recordShape?: 'documented' | 'unknown';
  /** The totalCount the list reports: the ids it holds by default, or null to report none. */
  listTotal?: number | null;
  /**
   * 'repeats' hands back the same next cursor on every page, and never ends;
   * 'missing' and 'empty' say the first page is truncated with no cursor, or an
   * empty one.
   */
  listCursor?: 'advances' | 'repeats' | 'missing' | 'empty';
  /** A last page that comes back exactly full says there is more, and the next is empty. */
  listEndsEmpty?: boolean;
}) {
  const ACCOUNT = 'acct-fixture';
  const TOKEN = 'token-fixture-do-not-leak';
  const calls: { method: string; path: string; search: string; contentType: string; authorization: string; body: string }[] = [];
  const ok = (result: unknown) => new Response(JSON.stringify({ success: true, errors: [], result }), { status: 200 });
  const fail = (status: number, code: number, message: string) =>
    new Response(JSON.stringify({ success: false, errors: [{ code, message }] }), { status });

  const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    const body = typeof init.body === 'string' ? init.body : '';
    const prefix = `/client/v4/accounts/${ACCOUNT}`;
    const path = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : `UNEXPECTED ${url.pathname}`;
    const method = init.method ?? 'GET';
    calls.push({ method, path, search: url.search, contentType: headers.get('Content-Type') ?? '', authorization: headers.get('Authorization') ?? '', body });

    const indexPath = `/vectorize/v2/indexes/${INDEX_NAME}`;
    // The documented list of indexes, which also holds one the build must not mistake for its own.
    if (method === 'GET' && path === '/vectorize/v2/indexes') {
      if (options.listFails) return fail(500, 1000, 'list unavailable');
      const ours = { name: INDEX_NAME, config: { dimensions: EMBEDDING_DIMENSIONS, metric: 'cosine' } };
      return ok([{ name: 'another-index', config: { dimensions: 384, metric: 'euclidean' } }, ...(options.indexExists ? [ours] : [])]);
    }
    // The single-index read, whose answer for a missing index is undocumented:
    // the build must not depend on it, so it always answers 404 here.
    if (method === 'GET' && path === indexPath) return fail(404, 3000, 'index not found');
    if (method === 'POST' && path === '/vectorize/v2/indexes') return ok({ name: INDEX_NAME });
    if (method === 'POST' && path === `/ai/run/${EMBEDDING_MODEL}`) {
      const { text } = JSON.parse(body) as { text: string[] };
      return ok({ shape: [text.length, EMBEDDING_DIMENSIONS], data: text.map(vector) });
    }
    // The live index timed out at the gateway (HTTP 504, no JSON envelope) on a
    // 1,000-id page and answered a 100-id one, so the fake refuses a larger page
    // the same way.
    if (method === 'GET' && path === `${indexPath}/list`) {
      const count = Number(url.searchParams.get('count'));
      if (count > LIVE_LIST_PAGE) return new Response('upstream request timeout', { status: 504 });
      const ids = options.existing ?? [];
      // Ends a listing that never would, a few requests past what its ids fill,
      // so a missing bound fails the test rather than hanging it.
      const ceiling = Math.ceil(ids.length / LIVE_LIST_PAGE) + 5;
      if (calls.filter((call) => call.path === `${indexPath}/list`).length > ceiling) return fail(500, 9998, 'fake: the listing never ended');
      const repeats = options.listCursor === 'repeats';
      const start = repeats ? 0 : Number(url.searchParams.get('cursor') ?? 0);
      const page = ids.slice(start, start + count);
      const more = repeats || (options.listEndsEmpty ? start + count <= ids.length : start + count < ids.length);
      const totalCount = options.listTotal === undefined ? ids.length : options.listTotal;
      const cursorless = options.listCursor === 'missing' || options.listCursor === 'empty';
      return ok({
        count: page.length,
        ...(totalCount === null ? {} : { totalCount }),
        isTruncated: more || cursorless,
        ...(options.listCursor === 'missing'
          ? {}
          : { nextCursor: options.listCursor === 'empty' ? '' : more ? (repeats ? 'stuck' : String(start + count)) : null }),
        vectors: page.map((id) => ({ id })),
      });
    }
    if (method === 'POST' && path === `${indexPath}/upsert`) {
      return options.failUpsert ? fail(500, 1000, 'upsert refused') : ok({ mutationId: `m${calls.length}` });
    }
    if (method === 'POST' && path === `${indexPath}/delete_by_ids`) return ok({ mutationId: `m${calls.length}` });
    // The documented get_by_ids shape: result.vectors.
    if (method === 'POST' && path === `${indexPath}/get_by_ids`) {
      if (options.recordShape === 'unknown') return ok({ items: [] });
      const record = options.record === undefined ? builtRecord() : options.record;
      return ok({ vectors: record ? [{ id: CORPUS_RECORD_ID, namespace: META_NAMESPACE, metadata: record }] : [] });
    }
    return fail(400, 9999, `no such fake route ${method} ${path}`);
  }) as typeof globalThis.fetch;

  return { api: restApi({ accountId: ACCOUNT, apiToken: TOKEN, fetch }), calls, TOKEN };
}

describe('the requests a run sends', () => {
  // An index that also holds 1,500 vectors for items that have left needs more
  // list requests than the plan's bound, so its run carries the approval a stop
  // would name.
  const withLeft = plan.entries.length + 1 + 1_500;
  it.each([
    ['into a new index', { indexExists: false }, { indexExists: false, existing: 0, stale: 0 }],
    ['rebuilding an index that holds this corpus', { indexExists: true, current: true }, { indexExists: true, existing: plan.entries.length + 1, stale: 0 }],
    [
      'rebuilding an index with entries that have left, its listing approved',
      { indexExists: true, current: true, extra: 1_500, listRequests: listRequestsFor(withLeft) },
      { indexExists: true, existing: withLeft, stale: 1_500 },
    ],
    [
      'rebuilding an index built with other embedding settings',
      { indexExists: true, current: true, record: { ...builtRecord(), embeddingModel: '@cf/test/older-embedding' } },
      { indexExists: true, existing: plan.entries.length + 1, stale: 0, settingsChanged: true },
    ],
  ])('never send more than the plan counts, %s', async (_label, setup, state) => {
    const existing = setup.indexExists
      ? [...plan.entries.map((planned) => planned.vectorId), CORPUS_RECORD_ID, ...Array.from({ length: (setup as { extra?: number }).extra ?? 0 }, (_, i) => `gone-${i}`)]
      : [];
    const listRequests = (setup as { listRequests?: number }).listRequests;
    const rest = fakeRest({ indexExists: setup.indexExists, existing, record: (setup as { record?: Record<string, unknown> }).record });
    await runBuild(plan, rest.api, { createIndex: true, listRequests });

    const counts = requestCounts(plan, state, listRequests);
    expect(rest.calls.length).toBeLessThanOrEqual(totalRequests(counts));
    // Exact where the fixture fixes the number. It never follows a full last page
    // with an empty one, so the listing takes the pages its ids fill and leaves
    // unsent the extra request the plan counts for an exact multiple; every
    // other step sends what it counts.
    const listed = state.indexExists ? Math.max(1, Math.ceil(state.existing / LIST_PAGE)) : 0;
    expect(rest.calls.filter((call) => call.path.endsWith('/list'))).toHaveLength(listed);
    expect(counts.list).toBe(state.indexExists ? (listRequests ?? listed + (state.existing % LIST_PAGE === 0 ? 1 : 0) + 1) : 0);
    expect(rest.calls).toHaveLength(totalRequests(counts) - counts.list + listed);
    expect(rest.calls.filter((call) => call.path.endsWith('/delete_by_ids'))).toHaveLength(counts.delete);
    expect(rest.calls.filter((call) => call.path.endsWith('/upsert'))).toHaveLength(counts.upsertEntries + counts.upsertRecord + counts.refusingRecord);
    expect(counts.delete).toBe(Math.ceil(state.stale / DELETE_BATCH));
  });

  it('upserts NDJSON lines Vectorize accepts, the corpus record last', async () => {
    const rest = fakeRest({ indexExists: false });
    await runBuild(plan, rest.api, { createIndex: true });

    const upserts = rest.calls.filter((call) => call.path.endsWith('/upsert'));
    expect(upserts.every((call) => call.contentType === 'application/x-ndjson')).toBe(true);
    const lines = upserts.flatMap((call) => call.body.split('\n')).map((line) => JSON.parse(line) as IndexVector);
    expect(lines).toHaveLength(plan.entries.length + 1);
    expect(lines.at(-1)?.id).toBe(CORPUS_RECORD_ID);
    for (const line of lines) {
      expect(line.values).toHaveLength(EMBEDDING_DIMENSIONS);
      expect(Object.keys(line).sort()).toEqual(['id', 'metadata', 'namespace', 'values']);
    }
  });

  // Cloudflare documents the index list's response, and not what reading one
  // missing index returns, so existence is read from the list.
  it('reads whether the index exists from the documented index list', async () => {
    const rest = fakeRest({ indexExists: true, existing: [CORPUS_RECORD_ID] });
    await runBuild(plan, rest.api, { createIndex: true });

    expect(rest.calls.some((call) => call.method === 'GET' && call.path === '/vectorize/v2/indexes')).toBe(true);
    expect(rest.calls.some((call) => call.method === 'POST' && call.path === '/vectorize/v2/indexes'), 'an existing index was created again').toBe(false);
  });

  it('refuses the old record when the corpus record read has an unknown shape', async () => {
    const rest = fakeRest({ indexExists: true, existing: [CORPUS_RECORD_ID], recordShape: 'unknown' });
    const result = await runBuild(plan, rest.api, { createIndex: false });

    expect(result.refused).toBe(true);
  });

  it('creates the index when the list does not hold it', async () => {
    const rest = fakeRest({ indexExists: false });
    await runBuild(plan, rest.api, { createIndex: true });

    expect(rest.calls.filter((call) => call.method === 'POST' && call.path === '/vectorize/v2/indexes')).toHaveLength(1);
  });

  it('fails closed when the index list cannot be read, writing nothing', async () => {
    const rest = fakeRest({ indexExists: true, listFails: true });
    await expect(runBuild(plan, rest.api, { createIndex: true })).rejects.toThrow(/reading the index list failed/);

    expect(rest.calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  it('creates the index with the dimensions and metric the Worker queries it with', async () => {
    const rest = fakeRest({ indexExists: false });
    await runBuild(plan, rest.api, { createIndex: true });

    const create = rest.calls.find((call) => call.method === 'POST' && call.path === '/vectorize/v2/indexes');
    expect(JSON.parse(create?.body ?? '{}')).toMatchObject({ name: INDEX_NAME, config: { dimensions: EMBEDDING_DIMENSIONS, metric: 'cosine' } });
  });

  it('sends the token only as the Authorization header, and never in an error', async () => {
    const rest = fakeRest({ indexExists: false, failUpsert: true });
    const error = await runBuild(plan, rest.api, { createIndex: true }).catch((e: Error) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/upserting vectors failed \(HTTP 500\): 1000 upsert refused/);
    expect((error as Error).message).not.toContain(rest.TOKEN);
    for (const call of rest.calls) {
      expect(call.authorization).toBe(`Bearer ${rest.TOKEN}`);
      expect(`${call.path}${call.search}${call.body}`).not.toContain(rest.TOKEN);
    }
  });
});

describe('listing an existing index', () => {
  const held = [...plan.entries.map((planned) => planned.vectorId), CORPUS_RECORD_ID];
  const gone = (n: number) => Array.from({ length: n }, (_, i) => `gone-${i}`);
  const lists = (rest: ReturnType<typeof fakeRest>) => rest.calls.filter((call) => call.path.endsWith('/list'));
  const embeds = (rest: ReturnType<typeof fakeRest>) => rest.calls.filter((call) => call.path.startsWith('/ai/run/'));
  const wrote = (rest: ReturnType<typeof fakeRest>) =>
    rest.calls.filter(
      (call) => call.path.endsWith('/upsert') || call.path.endsWith('/delete_by_ids') || (call.method === 'POST' && call.path === '/vectorize/v2/indexes'),
    );
  /**
   * The list requests a listing of n vectors can take, re-derived here rather
   * than read from listRequestsFor: one per page, and one more when the last page
   * is exactly full; an empty index is one request.
   */
  const requestsFor = (n: number) => Math.max(1, Math.ceil(n / LIST_PAGE)) + (n > 0 && n % LIST_PAGE === 0 ? 1 : 0);
  /**
   * The pages the plan's vectors fill, and the most list requests a run sends
   * without an approval: what they can take, and one more for slack.
   */
  const pages = Math.ceil(held.length / LIST_PAGE);
  const planned = requestsFor(held.length) + 1;
  /** An index that also holds 1,500 vectors for items that have left, and the approval its listing needs. */
  const withLeft = [...held, ...gone(1_500)];
  const approve = requestsFor(withLeft.length);
  /** An exact multiple of a page whose listing needs more than the plan allows. */
  const fullPages = (Math.ceil((held.length + 1) / LIST_PAGE) + 1) * LIST_PAGE;

  /** The message a run stopped with; fails when it finished instead. */
  async function stopMessage(rest: ReturnType<typeof fakeRest>, listRequests?: number): Promise<string> {
    const error = await runBuild(plan, rest.api, { createIndex: false, listRequests }).then(
      () => null,
      (e: Error) => e,
    );
    expect(error, 'the run finished instead of stopping').toBeInstanceOf(Error);
    return (error as Error).message;
  }

  it('stops after one request when the total the index reports needs more than the plan allows, naming the approval', async () => {
    const rest = fakeRest({ indexExists: true, existing: withLeft });
    const message = await stopMessage(rest);

    expect(message).toContain(`the index reports ${withLeft.length} vectors, which take up to ${approve} list requests`);
    expect(message).toContain(`more than the ${planned} list requests the plan allows`);
    expect(message).toContain(`re-run with --list-requests ${approve}.`);
    expect(lists(rest)).toHaveLength(1);
    expect(embeds(rest), 'a listing that stopped cost embeddings').toEqual([]);
    expect(wrote(rest)).toEqual([]);
  });

  it('finishes that rebuild with the approval it named, in pages the live index answers', async () => {
    const rest = fakeRest({ indexExists: true, existing: withLeft });
    const result = await runBuild(plan, rest.api, { createIndex: false, listRequests: approve });

    expect(result.deleted).toBe(1_500);
    expect(lists(rest)).toHaveLength(Math.ceil(withLeft.length / LIST_PAGE));
    for (const call of lists(rest)) expect(Number(new URLSearchParams(call.search).get('count'))).toBeLessThanOrEqual(LIVE_LIST_PAGE);
  });

  it('lists a total that is not a multiple of the page in the pages it fills, with no extra request', async () => {
    // 350 vectors fill 4 pages and cannot end on an exactly full one.
    const existing = held.slice(0, 3.5 * LIST_PAGE);
    const rest = fakeRest({ indexExists: true, existing });
    await runBuild(plan, rest.api, { createIndex: false, listRequests: 4 });

    expect(lists(rest)).toHaveLength(4);
  });

  it('stops after one request when an exact multiple needs the extra page past the bound, naming the number', async () => {
    const existing = [...held, ...gone(fullPages - held.length)];
    const rest = fakeRest({ indexExists: true, existing, listEndsEmpty: true });
    const message = await stopMessage(rest);

    expect(message).toContain(`the index reports ${fullPages} vectors, which take up to ${requestsFor(fullPages)} list requests`);
    expect(message).toContain(`re-run with --list-requests ${requestsFor(fullPages)}.`);
    expect(lists(rest)).toHaveLength(1);
    expect(embeds(rest)).toEqual([]);
    expect(wrote(rest)).toEqual([]);
  });

  it('takes the extra request an exactly full last page needs with the approval named, and no more than the plan prices that index', async () => {
    // The list says there is more after the last full page, and the page after comes back empty.
    const existing = [...held, ...gone(fullPages - held.length)];
    const rest = fakeRest({ indexExists: true, existing, listEndsEmpty: true });
    const result = await runBuild(plan, rest.api, { createIndex: false, listRequests: requestsFor(fullPages) });

    expect(result.deleted).toBe(fullPages - held.length);
    expect(lists(rest)).toHaveLength(fullPages / LIST_PAGE + 1);
    const counts = requestCounts(plan, { indexExists: true, existing: fullPages, stale: fullPages - held.length });
    expect(lists(rest).length).toBeLessThanOrEqual(counts.list);
    expect(rest.calls.length).toBeLessThanOrEqual(totalRequests(counts));
  });

  it('with no reported total, stops at the bound the plan sets, says so, and names the flag', async () => {
    const rest = fakeRest({ indexExists: true, existing: withLeft, listTotal: null });
    const message = await stopMessage(rest);

    expect(message).toContain(`reached the ${planned} list requests the plan allows for its ${held.length} vectors`);
    expect(message).toContain('the index reported no total, so this run cannot name the number it needs');
    expect(message).toContain(`Re-run with --list-requests of at least ${planned + 1}.`);
    expect(lists(rest)).toHaveLength(planned);
    expect(embeds(rest)).toEqual([]);
    expect(wrote(rest)).toEqual([]);
  });

  it('with no reported total, finishes when --list-requests allows enough', async () => {
    const rest = fakeRest({ indexExists: true, existing: withLeft, listTotal: null });
    const result = await runBuild(plan, rest.api, { createIndex: false, listRequests: approve });

    expect(result.deleted).toBe(1_500);
    expect(lists(rest)).toHaveLength(Math.ceil(withLeft.length / LIST_PAGE));
  });

  it('with no reported total, lists an index that holds this corpus', async () => {
    const rest = fakeRest({ indexExists: true, existing: held, listTotal: null });
    await runBuild(plan, rest.api, { createIndex: false });

    expect(lists(rest)).toHaveLength(pages);
  });

  it('lists, with no flag, an index one entry larger than a corpus that shrank across a page boundary', async () => {
    // A corpus whose vectors end one short of a page boundary, and an index that
    // still holds the entry it lost, which puts the index on an exact multiple.
    const kept = Math.floor((plan.entries.length + 1) / LIST_PAGE) * LIST_PAGE - 2;
    const shrunk = { ...plan, entries: plan.entries.slice(0, kept) };
    const existing = [...shrunk.entries.map((planned) => planned.vectorId), CORPUS_RECORD_ID, plan.entries[kept].vectorId];
    expect(existing.length % LIST_PAGE).toBe(0);
    const rest = fakeRest({ indexExists: true, existing });
    const result = await runBuild(shrunk, rest.api, { createIndex: false });

    expect(result.deleted).toBe(1);
    expect(lists(rest).length).toBeLessThanOrEqual(requestCounts(shrunk, { indexExists: true, existing: kept + 1, stale: 0 }).list);
  });

  it('stops at the bound when the list goes on past the total it reported, naming that total', async () => {
    // It reports 150 vectors and goes on serving pages past them.
    const rest = fakeRest({ indexExists: true, existing: withLeft, listTotal: 150 });
    const message = await stopMessage(rest);

    expect(message).toContain(`reached the ${planned} list requests the plan allows`);
    expect(message).toContain(`though the index reported 150 vectors, which take ${requestsFor(150)} list requests, so its total cannot name the number it needs`);
    expect(message).toContain(`Re-run with --list-requests of at least ${planned + 1}.`);
    expect(lists(rest)).toHaveLength(planned);
    expect(embeds(rest)).toEqual([]);
    expect(wrote(rest)).toEqual([]);
  });

  it('never refuses a listing complete on its first page for a total that lags', async () => {
    // A listing that ends on its first page has sent the only request it needs,
    // whatever total that page reports.
    const rest = fakeRest({ indexExists: true, existing: [CORPUS_RECORD_ID, 'gone-1'], listTotal: 5_000 });
    const result = await runBuild(plan, rest.api, { createIndex: false });

    expect(result.deleted).toBe(1);
    expect(lists(rest)).toHaveLength(1);
  });

  it('stops on a cursor the list already returned, as the API misbehaving', async () => {
    const rest = fakeRest({ indexExists: true, existing: held, listCursor: 'repeats' });
    const message = await stopMessage(rest);

    expect(message).toContain('returned a cursor it had already returned');
    expect(message).toContain('not a limit to raise');
    expect(lists(rest)).toHaveLength(2);
    expect(embeds(rest)).toEqual([]);
    expect(wrote(rest)).toEqual([]);
  });

  it.each(['missing', 'empty'] as const)('stops on a page that says more remain with its cursor %s, as the API misbehaving', async (cursor) => {
    const rest = fakeRest({ indexExists: true, existing: held, listCursor: cursor });
    const message = await stopMessage(rest);

    expect(message).toContain('said more pages remain but gave no cursor to reach them');
    expect(message).toContain('not a limit to raise');
    expect(lists(rest)).toHaveLength(1);
    expect(embeds(rest)).toEqual([]);
    expect(wrote(rest)).toEqual([]);
  });

  it('lists the index and reads its record before the first embedding', async () => {
    const rest = fakeRest({ indexExists: true, existing: held });
    await runBuild(plan, rest.api, { createIndex: false });

    const firstEmbed = rest.calls.findIndex((call) => call.path.startsWith('/ai/run/'));
    const lastList = rest.calls.findLastIndex((call) => call.path.endsWith('/list'));
    const recordRead = rest.calls.findIndex((call) => call.path.endsWith('/get_by_ids'));
    expect(lastList).toBeGreaterThan(-1);
    expect(recordRead).toBeGreaterThan(-1);
    expect(firstEmbed).toBeGreaterThan(lastList);
    expect(firstEmbed).toBeGreaterThan(recordRead);
  });
});
