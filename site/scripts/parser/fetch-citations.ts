/**
 * fetch-citations.ts — refreshes citation-cache.json from OpenAlex.
 *
 * MANUAL / opt-in (`pnpm fetch:citations`). This is the ONLY parser script that
 * touches the network: it looks up each DOI (Papers.md references plus the
 * associated-publication DOIs on catalog + dataset entries) in OpenAlex and records
 * the work's OpenAlex id, its `referenced_works` list, and its global
 * `cited_by_count`. graph.ts intersects the reference lists against the corpus at
 * parse time (offline) to derive in-corpus citation edges, and the parser folds the
 * `cited_by_count` onto every content type for the "cited by N" badge — so
 * `pnpm parse` / `pnpm build` stay deterministic and network-free, and you only
 * re-run this when papers/DOIs are added.
 *
 * Politeness: queries are batched 50 DOIs per request, so a run sends one request
 * per 50 DOIs and logs each batch. Set OPENALEX_MAILTO=<contact> to use OpenAlex's
 * faster "polite pool"; without it we fall back to the common pool (no email is
 * hardcoded).
 *
 * One DOI can match more than one OpenAlex record. What follows from that fails
 * closed or is decided by rule, never by the order results arrive in:
 *
 * - A batch can return more records than it asked for DOIs, so each request asks
 *   for OpenAlex's largest page (PER_PAGE) and throws unless the response's
 *   `meta.count` equals the results returned, so no record is cut off a page.
 * - Duplicates for one DOI are resolved by `compareRecords`: the most-cited record
 *   is kept, whatever position it came back in, unless the choices file below names
 *   another.
 * - A refresh that would change a DOI's kept record against the cache file on disk
 *   (normally the committed one), keeping a different OpenAlex record, throws and writes
 *   nothing (`refreshChanges`). A different record moves every citation edge of the
 *   DOI, and a swap to a stub record is one. The guard does not prefer the cached
 *   record.
 * - A `cited_by_count` cut sharply on the record kept before does not stop the refresh:
 *   the run prints a warning naming the DOI, the record and both counts, and writes the
 *   new count.
 * - A curator resolves a change of record in the committed choices file,
 *   citation-choices.json (`loadCitationChoices`): one JSON object mapping a DOI,
 *   written as doiKey writes it, to the OpenAlex work id the curator checked. A choice
 *   pins a record and never acknowledges a count: a change of record passes only when
 *   the DOI's choice names the record the run keeps, and a count that falls on a chosen
 *   record is warned about like any other. A choice also selects that record, on this
 *   run and on every later one until its line is removed: this run's copy when OpenAlex
 *   returned it, else the cache file's copy when that holds the same id, and the run
 *   then names the records OpenAlex did return for the DOI, or says it returned none;
 *   when neither holds it, the refresh fails naming the DOI and the chosen id, so a
 *   record nobody checked never lands. Wherever a choice keeps a record other than the
 *   one `compareRecords` puts first among those OpenAlex returned, every run prints a
 *   warning naming both, so a choice holding a record over a better one is seen. The
 *   error for a blocked change prints, for each DOI, the two lines that would resolve
 *   it, as JSON: one naming the new record and one the cached record.
 * - A DOI asked for this run that comes back with no record at all, and has no choice,
 *   keeps its record from the cache file on disk, and the run names it, so its badge,
 *   license and edges do not vanish without an error. A DOI no longer asked for is not
 *   kept.
 *
 * Every guard and warning above compares against the cache file on disk, so the run
 * refuses to start when that file is unreadable, and when it is missing unless
 * `--no-previous-cache` says to fetch without one (`loadPreviousCache`).
 *
 * The command line is read strictly (`parseArgs`): its one flag is
 * `--no-previous-cache`, and any other argument stops the run before anything is
 * fetched. The choices file is read before any request too, and a file that is not a
 * JSON object, a key that is not a DOI written as doiKey writes it, a value that is not
 * an OpenAlex work id, or a DOI listed twice stops the run naming the file and the
 * entry. A choice for a DOI not asked for this run is named as stale and does nothing.
 * Each record OpenAlex returns is checked against CitationCacheWorkSchema when it is
 * read, before it is ranked or compared with the cache, and a record that fails stops
 * the run naming its DOI and field (`checkedRecord`). The cache is written with its
 * DOIs sorted, and only once it passes CitationCacheSchema (`serializeCitationCache`).
 * Every list of DOIs the run prints, in its log and in its errors, is sorted by DOI too.
 *
 * Importing this module has no side effects: fetchCitationCache, parseArgs,
 * loadPreviousCache, loadCitationChoices, serializeCitationCache, writeCitationCache
 * and runFetchCitations act only when called, and the CLI run, with its DOI gathering
 * (`corpusDois`), happens only under the isMain guard.
 */

import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { buildPapersModel } from './papers.js';
import {
  CitationCacheSchema,
  CitationCacheWorkSchema,
  doiKey,
  type CitationCache,
  type CitationCacheWork,
} from './citations.js';

/**
 * Read the `doi` column from a committed NDJSON table (catalog / dataset_entries), so
 * the fetch resolves counts for tool/dataset DOIs too, not just papers. Read as plain
 * files (no node:sqlite import) since this script runs without --experimental-sqlite.
 */
function ndjsonDois(file: string): string[] {
  const path = fileURLToPath(new URL(`../../db/ndjson/${file}`, import.meta.url));
  if (!existsSync(path)) return [];
  const text = readFileSync(path, 'utf-8').trim();
  if (!text) return [];
  return text
    .split('\n')
    .map((l) => (JSON.parse(l) as { doi?: string | null }).doi)
    .filter((d): d is string => !!d);
}

/**
 * Flatten the `related_dois` JSON arrays from a committed NDJSON table (#102), so the
 * sibling version DOIs summed into a resource's badge also get their cited_by_count
 * fetched. A malformed/absent value contributes nothing.
 */
function ndjsonRelatedDois(file: string): string[] {
  const path = fileURLToPath(new URL(`../../db/ndjson/${file}`, import.meta.url));
  if (!existsSync(path)) return [];
  const text = readFileSync(path, 'utf-8').trim();
  if (!text) return [];
  return text.split('\n').flatMap((l) => {
    const raw = (JSON.parse(l) as { related_dois?: string | null }).related_dois;
    if (!raw) return [];
    try {
      const arr = JSON.parse(raw) as unknown;
      return Array.isArray(arr) ? arr.filter((d): d is string => typeof d === 'string') : [];
    } catch {
      return [];
    }
  });
}

/** OpenAlex works endpoint. */
const OPENALEX_WORKS = 'https://api.openalex.org/works';
/** DOIs per OR-filter request (OpenAlex accepts up to 50 values per OR). */
const BATCH_SIZE = 50;
/**
 * Results asked for per request: OpenAlex's largest page. It is larger than BATCH_SIZE
 * because a batch's DOIs can match more records than there are DOIs; a page of exactly
 * BATCH_SIZE dropped whatever came after the 50th record, and which record that was
 * depended on OpenAlex's ordering. `meta.count` is checked so a batch that still does not
 * fit fails instead of being cut.
 */
const PER_PAGE = 200;
/** Polite delay between batches (ms). */
const BATCH_DELAY_MS = 1100;
/**
 * The smallest fall in a DOI's `cited_by_count`, against the cache file on disk (normally
 * the committed one), that the run warns about, provided the new count is also under half
 * the old one. Both conditions together pass small movements in a count without a word and
 * name a sharp one. A sharp fall only warns: the new count is written. (A change of kept
 * record is what fails the refresh, whatever the counts, unless the DOI's choice names the
 * record kept.)
 */
const DROP_MIN = 5;

/**
 * Absolute path to the cache file this script compares against and writes (normally the
 * committed one).
 */
export const CITATION_CACHE_PATH: string = fileURLToPath(
  new URL('./citation-cache.json', import.meta.url),
);

/**
 * Absolute path to the committed choices file: the curator's record, per DOI, of the
 * OpenAlex work checked and found right (`loadCitationChoices`).
 */
export const CITATION_CHOICES_PATH: string = fileURLToPath(
  new URL('./citation-choices.json', import.meta.url),
);

/** The choices file as named from the repository root, in the run's messages. */
const CHOICES_FILE = 'site/scripts/parser/citation-choices.json';

/** What the command line asks for. */
export type CliOptions = {
  /** `--no-previous-cache`: run with no cache file to compare against */
  noPreviousCache: boolean;
};

const USAGE =
  'usage: pnpm --dir site fetch:citations [--no-previous-cache]\n' +
  `A changed record is resolved in ${CHOICES_FILE}, not on the command line.`;

/** The shape of a bare lowercase DOI: `10.`, a registrant, a slash, and a suffix. */
const DOI_SHAPE = /^10\.[^\s/]+\/\S+$/;

/**
 * Read the command-line arguments, refusing anything it cannot read exactly. It throws,
 * naming every problem at once, on any argument other than `--no-previous-cache`,
 * including that flag given a value. A lone `--`, the conventional end of options, is
 * skipped.
 */
export function parseArgs(argv: readonly string[]): CliOptions {
  let noPreviousCache = false;
  const problems: string[] = [];
  for (const arg of argv) {
    if (arg === '--') continue;
    if (arg === '--no-previous-cache') {
      noPreviousCache = true;
    } else if (arg.startsWith('--no-previous-cache=')) {
      problems.push(`--no-previous-cache takes no value: ${arg}`);
    } else {
      problems.push(`unknown argument: ${arg}`);
    }
  }
  if (problems.length > 0) throw new Error(`${problems.join('\n')}\n${USAGE}`);
  return { noPreviousCache };
}

/**
 * How to put the committed cache back, from the repository root: the copy committed on the
 * checked-out branch, not main's, which can differ from it.
 */
const RESTORE_CACHE = 'git checkout HEAD -- site/scripts/parser/citation-cache.json';

/** The first few issues of a failed parse, as `path: message`. */
function describeIssues(issues: ReadonlyArray<{ path: readonly PropertyKey[]; message: string }>): string {
  return issues
    .slice(0, 3)
    .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('; ');
}

/** The first few ways `value` fails CitationCacheSchema, as `path: message`, else null. */
function schemaProblems(value: unknown): string | null {
  const parsed = CitationCacheSchema.safeParse(value);
  if (parsed.success) return null;
  return describeIssues(parsed.error.issues);
}

/**
 * A record OpenAlex returned for `doi`, as a cache entry, checked against the schema each
 * cache entry is read with (CitationCacheWorkSchema). It throws, naming the DOI and the
 * field, on a record that fails it, so a record with no id stops the run here rather than
 * as a bare TypeError where records are ranked or compared with the cache.
 */
function checkedRecord(doi: string, record: unknown): CitationCacheWork {
  const parsed = CitationCacheWorkSchema.safeParse(record);
  if (parsed.success) return parsed.data;
  throw new Error(
    `OpenAlex returned a record for ${doi} that is not a valid cache entry ` +
      `(${describeIssues(parsed.error.issues)}), so nothing was written`,
  );
}

/**
 * Read the cache file the guards compare against.
 *
 * - A file that is not JSON, or not a citation cache, throws a message naming the file
 *   and how to restore it, whatever `allowMissing` says.
 * - A missing file throws unless `allowMissing` (the `--no-previous-cache` flag). With it,
 *   `warn` says loudly that nothing will be compared, and null is returned.
 * - `allowMissing` with a file present throws too: the flag is for running without a
 *   file, and accepting it beside one would switch the guards off for nothing.
 */
export function loadPreviousCache(
  path: string,
  {
    allowMissing = false,
    warn = () => {},
  }: { allowMissing?: boolean; warn?: (msg: string) => void } = {},
): CitationCache | null {
  if (!existsSync(path)) {
    if (!allowMissing) {
      throw new Error(
        `no cache file at ${path}, so the refresh would have nothing to compare against and ` +
          `every guard would be off. Restore it from the repository root with ` +
          `${RESTORE_CACHE}, or re-run with --no-previous-cache to fetch without one.`,
      );
    }
    warn(
      `WARNING: no cache file at ${path} and --no-previous-cache is set, so nothing is ` +
        `compared: no changed record is caught, no falling count is warned about, and no DOI ` +
        `OpenAlex leaves out keeps a previous record.`,
    );
    return null;
  }
  if (allowMissing) {
    throw new Error(
      `--no-previous-cache is set but a cache file exists at ${path}. Drop the flag so the ` +
        `refresh is compared against it.`,
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf-8'));
  } catch (err) {
    throw new Error(
      `the cache file at ${path} is not valid JSON ` +
        `(${err instanceof Error ? err.message : String(err)}). ` +
        `Restore it from the repository root with ${RESTORE_CACHE} and re-run.`,
    );
  }
  const problems = schemaProblems(raw);
  if (problems !== null) {
    throw new Error(
      `the cache file at ${path} is not a valid citation cache (${problems}). ` +
        `Restore it from the repository root with ${RESTORE_CACHE} and re-run.`,
    );
  }
  return CitationCacheSchema.parse(raw);
}

/**
 * The curator's choices: each bare lowercase DOI (doiKey) mapped to the OpenAlex work id
 * checked for it, as the choices file writes it.
 */
export type CitationChoices = ReadonlyMap<string, string>;

/**
 * An OpenAlex work id as a choice may write it: `https://openalex.org/W<digits>`, the form
 * the cache holds and the blocked-change message prints, or the bare `W<digits>`. The two
 * forms match one record, compared by `openalexKey`.
 */
const WORK_ID_SHAPE = /^(?:https:\/\/openalex\.org\/)?W\d+$/;

/** How to put the committed choices file back, from the repository root. */
const RESTORE_CHOICES = `git checkout HEAD -- ${CHOICES_FILE}`;

/**
 * Every key of the JSON object written in `text`, in order and with repeats, which
 * JSON.parse keeps only the last of. Call it only on text JSON.parse has accepted: in
 * valid JSON every quote outside a string opens one, so scanning string tokens from the
 * start stays aligned, and a string token followed by a colon is a key.
 */
function objectKeys(text: string): string[] {
  const keys: string[] = [];
  const token = /"(?:[^"\\]|\\.)*"/g;
  const colon = /\s*:/y;
  for (let m = token.exec(text); m !== null; m = token.exec(text)) {
    colon.lastIndex = token.lastIndex;
    if (colon.test(text)) keys.push(JSON.parse(m[0]) as string);
  }
  return keys;
}

/**
 * Read the choices file: a JSON object mapping a DOI, written as doiKey writes it (bare and
 * lowercase), to the OpenAlex work id the curator checked for it, either as the cache
 * writes ids (`https://openalex.org/W<digits>`) or bare (`W<digits>`). Read the way the
 * repository's other curated side files are: one JSON object, an absent file meaning no
 * entries. Here that is said in a warning, since without choices every changed record
 * fails the refresh.
 *
 * It throws, naming the file, on text that is not JSON or not a JSON object, and, naming
 * every bad entry at once, on a key that is not a DOI or not written as doiKey writes it, a
 * value that is not an OpenAlex work id, and a DOI listed more than once (JSON.parse would
 * keep the last silently, so pasting both of a blocked DOI's lines would choose one
 * unseen). The CLI reads it before it sends any request.
 */
export function loadCitationChoices(
  path: string,
  { warn = () => {} }: { warn?: (msg: string) => void } = {},
): Map<string, string> {
  if (!existsSync(path)) {
    warn(
      `WARNING: no choices file at ${path}, so no choice applies and every changed ` +
        `record fails the refresh. Restore it from the repository root with ${RESTORE_CHOICES}.`,
    );
    return new Map();
  }
  const text = readFileSync(path, 'utf-8');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `the choices file at ${path} is not valid JSON ` +
        `(${err instanceof Error ? err.message : String(err)}). Fix it, or restore it from ` +
        `the repository root with ${RESTORE_CHOICES}, and re-run.`,
    );
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(
      `the choices file at ${path} is not a JSON object mapping each DOI to an OpenAlex ` +
        `work id. Fix it, or restore it from the repository root with ${RESTORE_CHOICES}, ` +
        `and re-run.`,
    );
  }
  const problems: string[] = [];
  const times = new Map<string, number>();
  for (const key of objectKeys(text)) times.set(key, (times.get(key) ?? 0) + 1);
  for (const [key, n] of times) {
    if (n > 1) {
      problems.push(`${JSON.stringify(key)} is listed ${n} times; keep the one line naming the record checked`);
    }
  }
  const choices = new Map<string, string>();
  for (const [key, value] of Object.entries(raw)) {
    const bare = doiKey(key);
    if (!bare || !DOI_SHAPE.test(bare)) {
      problems.push(`${JSON.stringify(key)} is not a DOI`);
    } else if (bare !== key) {
      problems.push(`${JSON.stringify(key)} is not written as a bare lowercase DOI; write it ${JSON.stringify(bare)}`);
    } else if (typeof value !== 'string' || !WORK_ID_SHAPE.test(value)) {
      problems.push(
        `${JSON.stringify(key)}: ${JSON.stringify(value)} is not an OpenAlex work id; ` +
          `write it https://openalex.org/W<digits>`,
      );
    } else {
      choices.set(key, value);
    }
  }
  if (problems.length > 0) {
    throw new Error(
      `the choices file at ${path} has entries the refresh cannot use, so it stops before ` +
        `sending any request:\n${problems.map((p) => `  ${p}`).join('\n')}`,
    );
  }
  return choices;
}

/** `&mailto=…` query fragment when OPENALEX_MAILTO is set, else ''. */
function mailtoParam(): string {
  const m = process.env.OPENALEX_MAILTO?.trim();
  return m ? `&mailto=${encodeURIComponent(m)}` : '';
}

function userAgent(): string {
  const m = process.env.OPENALEX_MAILTO?.trim();
  return m ? `CAAIL-citation-graph (${m})` : 'CAAIL-citation-graph';
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** The minimal slice of `fetch` this script uses, so tests can stub the network. */
export type FetchLike = (
  url: string,
  init: { headers: Record<string, string> },
) => Promise<{ ok: boolean; status: number; statusText: string; json(): Promise<unknown> }>;

type OpenAlexWork = {
  id: string;
  doi: string | null;
  referenced_works?: string[];
  cited_by_count?: number;
  /** `is_oa` answers "can it be read", which is NOT "may its text be redistributed" */
  open_access?: { is_oa?: boolean; oa_status?: string };
  /** `license` is the redistribution grant, and is null for bronze OA and most green */
  best_oa_location?: { license?: string | null } | null;
};

/**
 * The number at the end of an OpenAlex work id that ends in `W` and digits (as
 * `https://openalex.org/W123` does, giving 123n), read exactly as a BigInt; null for any
 * other id.
 */
function workNumber(id: string): bigint | null {
  const m = /W(\d+)$/i.exec(id.trim());
  return m ? BigInt(m[1]) : null;
}

/**
 * Order two OpenAlex ids: ids that end in `W` and digits first, by that number and then by
 * their text; every other id after those, by its text.
 */
function compareIds(a: string, b: string): number {
  const na = workNumber(a);
  const nb = workNumber(b);
  if (na !== null && nb === null) return -1;
  if (na === null && nb !== null) return 1;
  if (na !== null && nb !== null && na !== nb) return na < nb ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Order two OpenAlex records for one DOI, best first: negative when `a` is kept over `b`.
 *
 * The most-cited record comes first. A record's `cited_by_count` counts the works whose
 * `referenced_works` name its id, so it is the count the "cited by N" badge should show
 * (citation-counts.ts), and the id that citations.ts's join matches most often when
 * another CAAIL paper cites this DOI.
 *
 * The keys, each consulted only when every key before it ties:
 * 1. `cited_by_count`, highest first; a record with no count comes after every record
 *    with one, including a count of 0.
 * 2. The length of `referenced_works` (the paper's outgoing edges), longest first.
 * 3. The id: an id that ends in `W` and digits comes before any id that does not; two
 *    such ids compare by that number, read exactly, smallest first, then by their text;
 *    two other ids compare by their text.
 *
 * Each key is compared exactly, so this is a total order: it is transitive, and it returns
 * 0 only for two records with the same count, the same number of references and the same
 * id string. The record kept therefore depends on the order OpenAlex returned the records
 * in only when two of them agree on all three, which two different OpenAlex records cannot,
 * since their ids differ.
 */
export function compareRecords(a: CitationCacheWork, b: CitationCacheWork): number {
  const byCount = (b.citedByCount ?? -1) - (a.citedByCount ?? -1);
  if (byCount !== 0) return byCount;
  const byRefs = b.referencedWorks.length - a.referencedWorks.length;
  if (byRefs !== 0) return byRefs;
  return compareIds(a.openalexId, b.openalexId);
}

/** A record as the run reports it: its id, its count and how many works it references. */
function describeRecord(r: CitationCacheWork): string {
  const n = r.referencedWorks.length;
  return `${r.openalexId} (cited by ${r.citedByCount ?? 'unknown'}, ${n} reference${n === 1 ? '' : 's'})`;
}

/**
 * An OpenAlex id's last path segment, lowercased: the form citations.ts joins citation
 * edges on, so two spellings of one id are not read as a change of record.
 */
function openalexKey(id: string): string {
  const trimmed = id.trim();
  return (trimmed.split('/').pop() ?? trimmed).toLowerCase();
}

/**
 * A DOI whose kept record a refresh would change, or whose count would fall sharply, with
 * the record on each side.
 */
export type RefreshChange = {
  doi: string;
  /** the kept OpenAlex record is a different one from the cache file's */
  recordChanged: boolean;
  /** `cited_by_count` falls by at least DROP_MIN and to under half its old value */
  countFell: boolean;
  before: CitationCacheWork;
  after: CitationCacheWork;
};

/**
 * The DOIs whose kept record changes from `previous` (the cache file on disk, normally the
 * committed one) to `works`: every DOI kept under a different OpenAlex id, and every DOI
 * whose `cited_by_count` falls by at least DROP_MIN and to under half its old value. A DOI
 * absent from either side is not compared, and a count that is null on either side is not
 * compared either. The caller decides what each means: a change of record fails the refresh
 * unless the DOI's choice names the record kept, and a fall on the same record is a warning.
 */
export function refreshChanges(
  previous: CitationCache | null,
  works: CitationCache['works'],
): RefreshChange[] {
  if (!previous) return [];
  const changes: RefreshChange[] = [];
  for (const [doi, after] of Object.entries(works)) {
    const before = previous.works[doi];
    if (!before) continue;
    const recordChanged = openalexKey(before.openalexId) !== openalexKey(after.openalexId);
    const countFell =
      before.citedByCount != null &&
      after.citedByCount != null &&
      before.citedByCount - after.citedByCount >= DROP_MIN &&
      after.citedByCount * 2 < before.citedByCount;
    if (recordChanged || countFell) changes.push({ doi, recordChanged, countFell, before, after });
  }
  return changes;
}

/** `works` with its DOIs in sorted order. */
function sortedWorks(works: CitationCache['works']): CitationCache['works'] {
  const out: CitationCache['works'] = {};
  for (const k of Object.keys(works).sort()) out[k] = works[k];
  return out;
}

/**
 * The cache as written to citation-cache.json: two-space JSON with `works` sorted by DOI,
 * as fetch-authors.ts sorts its cache, so a refresh shows in review as entries changed in
 * place rather than entries moved by the order OpenAlex returned them in.
 *
 * The cache is checked against CitationCacheSchema first, the schema the parser reads it
 * with, and a cache that fails it throws rather than being serialized, so a malformed
 * record from OpenAlex never reaches the file.
 */
export function serializeCitationCache(cache: CitationCache): string {
  const problems = schemaProblems(cache);
  if (problems !== null) {
    throw new Error(
      `the refreshed cache is not a valid citation cache (${problems}), so nothing was written`,
    );
  }
  const valid = CitationCacheSchema.parse(cache);
  return (
    JSON.stringify({ generatedAt: valid.generatedAt, works: sortedWorks(valid.works) }, null, 2) +
    '\n'
  );
}

/** Write the cache to `path` as serializeCitationCache renders it; a cache it refuses writes nothing. */
export function writeCitationCache(cache: CitationCache, path: string = CITATION_CACHE_PATH): void {
  writeFileSync(path, serializeCitationCache(cache), 'utf-8');
}

/** Whether two OpenAlex ids name one record, compared as citations.ts joins ids. */
function sameRecord(a: string, b: string): boolean {
  return openalexKey(a) === openalexKey(b);
}

/** One line naming a change: the DOI, what changed, and both records. */
function describeChange(c: RefreshChange): string {
  const what = [c.recordChanged && 'record changed', c.countFell && 'count fell sharply']
    .filter(Boolean)
    .join('; ');
  return `  ${c.doi} [${what}]: ${describeRecord(c.before)} -> ${describeRecord(c.after)}`;
}

/**
 * The line that chooses `id` for `doi`, as one member of the choices file's JSON object,
 * indented as the file indents its members.
 */
function choiceLine(doi: string, id: string): string {
  return `    ${JSON.stringify(doi)}: ${JSON.stringify(id)}`;
}

/**
 * The lines a curator could add to the choices file to resolve change `c`, a change of
 * record: one keeping the new record, one keeping the cached record.
 */
function choiceLines(c: RefreshChange): string {
  return (
    `  ${c.doi}, to keep the new record:\n${choiceLine(c.doi, c.after.openalexId)}\n` +
    `  ${c.doi}, to keep the cached record:\n${choiceLine(c.doi, c.before.openalexId)}`
  );
}

/** One line naming a sharp fall on an unchanged record: the DOI, the record and both counts. */
function describeDrop(c: RefreshChange): string {
  return `  ${c.doi}: ${c.after.openalexId}, cited by ${c.before.citedByCount} -> ${c.after.citedByCount}`;
}

/** A DOI whose choice keeps a record other than the one `compareRecords` puts first. */
type Override = {
  doi: string;
  /** the record the choice keeps */
  kept: CitationCacheWork;
  /** the record `compareRecords` puts first among those OpenAlex returned */
  ranked: CitationCacheWork;
  /**
   * whether the cache file on disk holds a record other than `ranked`, so that removing
   * the choice would block the run on a change of record
   */
  blocksWithout: boolean;
};

/**
 * One line naming an override: the record the choice keeps, the one the ranking puts first,
 * and what removing the choice would do.
 */
function describeOverride(o: Override): string {
  const without = o.blocksWithout
    ? 'removing the choice would block the run, since the cache file on disk holds a different record'
    : 'removing the choice would keep that record';
  return (
    `  ${o.doi}: the choice keeps ${describeRecord(o.kept)}; the ranking puts ` +
    `${describeRecord(o.ranked)} first, and ${without}`
  );
}

/** What OpenAlex returned for a DOI this run, as the run reports it. */
function describeReturned(returned: readonly CitationCacheWork[]): string {
  return returned.length > 0
    ? `OpenAlex returned ${returned.map(describeRecord).join(', ')}`
    : 'OpenAlex returned no record';
}

/** A DOI whose choice names a record neither this run nor the cache file on disk holds. */
type UnavailableChoice = {
  doi: string;
  /** the work id the choices file names */
  chosen: string;
  /** the records OpenAlex returned for the DOI this run, best first */
  returned: CitationCacheWork[];
  /** the DOI's record in the cache file on disk, if any */
  cached: CitationCacheWork | undefined;
};

/** One line naming an unavailable choice, with what the run and the cache did hold. */
function describeUnavailable(u: UnavailableChoice): string {
  const cached = u.cached ? `cached ${describeRecord(u.cached)}` : 'the cache holds no record';
  return `  ${u.doi}: chose ${u.chosen}; ${describeReturned(u.returned)}; ${cached}`;
}

/** Order by DOI, for every list the run prints. */
const byDoi = (a: { doi: string }, b: { doi: string }): number =>
  a.doi < b.doi ? -1 : a.doi > b.doi ? 1 : 0;

/**
 * Query OpenAlex for the given DOIs and assemble a CitationCache. DOIs are
 * normalized + de-duplicated (doiKey), and `works` comes back sorted by DOI.
 *
 * Each DOI asked for keeps one record:
 * - with a choice in `choices`, the record that choice names: this run's copy when
 *   OpenAlex returned it, else `previous`'s copy when that holds the same id, which the run
 *   logs beside the records OpenAlex did return for the DOI (or that it returned none);
 *   when neither does, the DOI is reported in the error below;
 * - without one, the record `compareRecords` puts first, or, when OpenAlex returned none,
 *   its record from `previous` if it has one, which the run logs; otherwise it is absent
 *   from the cache.
 * Where OpenAlex returns more than one record for a DOI the run logs every candidate and
 * the one kept. Where a choice keeps a record other than the one `compareRecords` puts
 * first among those OpenAlex returned, the run warns naming both. A choice for a DOI not
 * asked for is logged as stale and does nothing, and a record OpenAlex returns under a DOI
 * not asked for is logged and not written. Where `refreshChanges` reports a sharp
 * fall in count on the record `previous` holds, chosen or not, the run warns naming the
 * DOI, the record and both counts, and keeps the new count.
 *
 * Throws, so the CLI writes nothing, on a non-OK HTTP response, on a batch whose
 * `meta.count` differs from the number of results returned, and on a returned record
 * that fails CitationCacheWorkSchema (naming its DOI and field). After every batch is in,
 * it throws once for both of these: a choice whose record neither this run nor `previous`
 * holds (naming the chosen id and the records that were there), and a change of record
 * `refreshChanges` reports against `previous` that the DOI's choice does not resolve, a
 * change of record passing only when the choice names the record kept. Each blocked change
 * is printed with both records, followed by the two lines that would resolve it in the
 * choices file. Every list of DOIs it logs or throws is sorted by DOI.
 */
export async function fetchCitationCache(
  dois: ReadonlyArray<string | null | undefined>,
  {
    fetchImpl = fetch as unknown as FetchLike,
    delayMs = BATCH_DELAY_MS,
    log = () => {},
    now = new Date().toISOString(),
    previous = null,
    choices = new Map<string, string>(),
  }: {
    /** stands in for `fetch` (tests) */
    fetchImpl?: FetchLike;
    /** pause between batches, in ms */
    delayMs?: number;
    /** progress sink (defaults to no-op) */
    log?: (msg: string) => void;
    /** ISO timestamp for `generatedAt` (injectable for determinism in tests) */
    now?: string;
    /** the cache file on disk (normally the committed one), which the guard compares against */
    previous?: CitationCache | null;
    /** the curator's choices, as loadCitationChoices reads them from the choices file */
    choices?: CitationChoices;
  } = {},
): Promise<CitationCache> {
  // Every record returned for each DOI, keyed in the order the DOIs first came back.
  const records = new Map<string, CitationCacheWork[]>();
  const unique = [
    ...new Set(dois.map(doiKey).filter((d): d is string => d !== null)),
  ];
  const requested = new Set(unique);
  /** The work id chosen for `doi`, counting only DOIs asked for this run. */
  const choiceFor = (doi: string): string | undefined =>
    requested.has(doi) ? choices.get(doi) : undefined;
  const stale = [...choices.keys()].filter((d) => !requested.has(d)).sort();
  if (stale.length > 0) {
    log(
      `WARNING: stale choice(s) in ${CHOICES_FILE}, for DOI(s) not requested this run, so ` +
        `they do nothing: ${stale.join(' ')}`,
    );
  }
  const batches = Math.ceil(unique.length / BATCH_SIZE);

  for (let i = 0; i < unique.length; i += BATCH_SIZE) {
    const n = i / BATCH_SIZE + 1;
    const batch = unique.slice(i, i + BATCH_SIZE);
    const filter = encodeURIComponent(`doi:${batch.join('|')}`);
    const url =
      `${OPENALEX_WORKS}?filter=${filter}` +
      `&select=id,doi,referenced_works,cited_by_count,open_access,best_oa_location` +
      `&per-page=${PER_PAGE}${mailtoParam()}`;

    const res = await fetchImpl(url, { headers: { 'User-Agent': userAgent() } });
    if (!res.ok) {
      throw new Error(
        `OpenAlex ${res.status} ${res.statusText} on batch ${n}/${batches}`,
      );
    }
    const json = (await res.json()) as {
      results?: OpenAlexWork[];
      meta?: { count?: number };
    };
    const results = json.results ?? [];
    const count = json.meta?.count;
    if (count !== results.length) {
      throw new Error(
        `OpenAlex batch ${n}/${batches}: meta.count is ${count ?? 'missing'} but ` +
          `${results.length} came back, so records for these DOIs may be missing`,
      );
    }
    for (const w of results) {
      const key = doiKey(w.doi);
      if (!key) continue;
      const list = records.get(key) ?? [];
      // Checked here, before any record is ranked (compareRecords) or compared with the
      // cache (refreshChanges), both of which read its id.
      list.push(
        checkedRecord(key, {
          openalexId: w.id,
          referencedWorks: w.referenced_works ?? [],
          citedByCount: w.cited_by_count ?? null,
          isOa: w.open_access?.is_oa ?? null,
          // Normalize a blank license to null at write time, so the committed cache never
          // carries `""`. licenseByDoi also rejects blanks at read time; this keeps the
          // artifact clean rather than relying on the reader to compensate.
          license: w.best_oa_location?.license?.trim() || null,
        }),
      );
      records.set(key, list);
    }
    log(
      `batch ${n}/${batches}: ${results.length} works ` +
        `(${records.size} cached so far)`,
    );
    if (i + BATCH_SIZE < unique.length) await sleep(delayMs);
  }

  const works: CitationCache['works'] = {};
  // Requested DOIs OpenAlex returned nothing for, kept from `previous` with no choice.
  const notReturned: string[] = [];
  // Chosen records OpenAlex did not return, kept from `previous`, with what it did return.
  const chosenFromCache: Array<{ doi: string; record: CitationCacheWork; returned: CitationCacheWork[] }> = [];
  const unavailable: UnavailableChoice[] = [];
  const overrides: Override[] = [];
  const unrequested = [...records.keys()].filter((d) => !requested.has(d)).sort();
  if (unrequested.length > 0) {
    log(
      `OpenAlex returned records under DOI(s) not requested this run, so they are not ` +
        `written: ${unrequested.join(' ')}`,
    );
  }
  // Only the DOIs asked for, in DOI order, so the per-DOI lines logged here come out
  // sorted like the other lists this function prints.
  for (const doi of [...unique].sort()) {
    const ranked = [...(records.get(doi) ?? [])].sort(compareRecords);
    const cached = previous?.works[doi];
    const chosen = choiceFor(doi);
    if (chosen === undefined) {
      if (ranked.length > 0) {
        works[doi] = ranked[0];
      } else if (cached) {
        // As fetch-authors.ts does, rather than losing the DOI's badge, license and edges
        // silently. Only DOIs asked for this run get here, so a DOI removed from the corpus
        // drops out.
        works[doi] = cached;
        notReturned.push(doi);
      }
    } else {
      // The chosen record, this run's copy first, so its count and references move with
      // OpenAlex rather than staying as they were cached.
      const fresh = ranked.find((r) => sameRecord(r.openalexId, chosen));
      if (fresh) {
        works[doi] = fresh;
      } else if (cached && sameRecord(cached.openalexId, chosen)) {
        works[doi] = cached;
        chosenFromCache.push({ doi, record: cached, returned: ranked });
      } else {
        unavailable.push({ doi, chosen, returned: ranked, cached });
      }
      // An override keeps a record other than ranked[0], the record the ranking puts first;
      // when OpenAlex returned nothing there is no ranking to override. Removing the choice
      // would put ranked[0] in the cache, a change of record that blocks the run where the
      // cache file holds another record.
      const kept = works[doi];
      if (kept && ranked.length > 0 && !sameRecord(ranked[0].openalexId, kept.openalexId)) {
        const blocksWithout = cached !== undefined && !sameRecord(cached.openalexId, ranked[0].openalexId);
        overrides.push({ doi, kept, ranked: ranked[0], blocksWithout });
      }
    }
    if (ranked.length > 1 && works[doi]) {
      const seen = ranked.map(describeRecord).join(', ');
      const why = chosen === undefined ? '' : `, as ${CHOICES_FILE} names it`;
      log(`${ranked.length} OpenAlex records for ${doi}: ${seen}; kept ${works[doi].openalexId}${why}`);
    }
  }
  if (notReturned.length > 0) {
    log(`not returned this run, so the previous record is kept: ${notReturned.sort().join(' ')}`);
  }
  if (chosenFromCache.length > 0) {
    log(
      `${CHOICES_FILE} names a record OpenAlex did not return this run, so its copy in ` +
        `the cache file on disk is kept:\n` +
        chosenFromCache
          .sort(byDoi)
          .map((c) => `  ${c.doi}: ${describeRecord(c.record)}; ${describeReturned(c.returned)}`)
          .join('\n'),
    );
  }
  if (overrides.length > 0) {
    log(
      `WARNING: for ${overrides.length} DOI(s), ${CHOICES_FILE} keeps a record other than ` +
        `the one the ranking puts first. Check on OpenAlex that each choice still ` +
        `names the right record:\n` +
        overrides.sort(byDoi).map(describeOverride).join('\n'),
    );
  }

  const changes = refreshChanges(previous, works);
  // A sharp fall on the record kept before only warns, chosen or not: a choice pins a
  // record and never acknowledges a count.
  const drops = changes.filter((c) => !c.recordChanged).sort(byDoi);
  if (drops.length > 0) {
    log(
      `WARNING: cited_by_count fell by ${DROP_MIN} or more, to under half, for ` +
        `${drops.length} DOI(s) whose record is unchanged, so the new count is written. ` +
        `Check each on OpenAlex:\n` +
        drops.map(describeDrop).join('\n'),
    );
  }
  // One rule resolves a change of record: the DOI's choice names the record kept.
  const recordChanges = changes.filter((c) => c.recordChanged);
  const resolves = (c: RefreshChange): boolean => {
    const chosen = choiceFor(c.doi);
    return chosen !== undefined && sameRecord(chosen, c.after.openalexId);
  };
  const resolved = recordChanges.filter(resolves).sort(byDoi);
  if (resolved.length > 0) {
    log(
      `resolved by ${CHOICES_FILE}, which names the record kept:\n` +
        `${resolved.map(describeChange).join('\n')}`,
    );
  }
  const blocked = recordChanges.filter((c) => !resolves(c)).sort(byDoi);

  const problems: string[] = [];
  if (unavailable.length > 0) {
    problems.push(
      `${CHOICES_FILE} names a record for ${unavailable.length} DOI(s) that OpenAlex did ` +
        `not return this run and the cache file on disk does not hold, so the record that ` +
        `was checked is not available:\n` +
        `${unavailable.sort(byDoi).map(describeUnavailable).join('\n')}\n` +
        `Check each on OpenAlex, then change or remove its line in ${CHOICES_FILE}.`,
    );
  }
  if (blocked.length > 0) {
    problems.push(
      `the refresh would change the record kept for ${blocked.length} DOI(s) against the ` +
        `cache file on disk (normally the committed one):\n` +
        `${blocked.map(describeChange).join('\n')}\n` +
        `A changed record moves every citation edge of its DOI, and a swap to a stub record ` +
        `is one. Check each on OpenAlex, then add to ` +
        `${CHOICES_FILE}, inside its braces and with a comma between entries, the one line ` +
        `below for each DOI that names the right record. Every refresh from then on keeps ` +
        `the record a line names, until the line is removed.\n` +
        `${blocked.map(choiceLines).join('\n')}`,
    );
  }
  if (problems.length > 0) throw new Error(problems.join('\n\n'));

  return { generatedAt: now, works: sortedWorks(works) };
}

/**
 * One run of the fetch:citations command, from its arguments to the written cache, with
 * the network and every path passed in so it can run against a stub. In order, each step
 * before any request: read the arguments (`parseArgs`), the cache file at `cachePath`
 * (`loadPreviousCache`) and the choices file at `choicesPath` (`loadCitationChoices`),
 * any of which can stop the run; then gather the DOIs, fetch (`fetchCitationCache`), and
 * write the cache to `cachePath`. Anything that throws writes nothing. Returns the cache
 * written.
 */
export async function runFetchCitations({
  argv,
  gatherDois,
  cachePath,
  choicesPath,
  fetchImpl,
  delayMs,
  now,
  out,
  warn,
}: {
  /** the command-line arguments, without node and the script */
  argv: readonly string[];
  /** every DOI to look up; called once the arguments and both files have been read */
  gatherDois: () => ReadonlyArray<string | null | undefined>;
  /** the cache file compared against and written (CITATION_CACHE_PATH on the CLI) */
  cachePath: string;
  /** the choices file (CITATION_CHOICES_PATH on the CLI) */
  choicesPath: string;
  /** the network (`fetch` on the CLI) */
  fetchImpl: FetchLike;
  /** pause between batches, in ms (fetchCitationCache's default when absent) */
  delayMs?: number;
  /** ISO timestamp for `generatedAt` (the time of the run when absent) */
  now?: string;
  /** where progress goes */
  out: (msg: string) => void;
  /** where warnings about the files read go */
  warn: (msg: string) => void;
}): Promise<CitationCache> {
  const { noPreviousCache } = parseArgs(argv);
  const previous = loadPreviousCache(cachePath, { allowMissing: noPreviousCache, warn });
  const choices = loadCitationChoices(choicesPath, { warn });
  const dois = gatherDois();
  const withDoi = dois.filter((d) => d != null).length;
  out(
    `fetch:citations — querying OpenAlex for ${withDoi} DOIs (papers + catalog + dataset entries + related versions) ` +
      `(${process.env.OPENALEX_MAILTO ? 'polite pool' : 'common pool; set OPENALEX_MAILTO for the polite pool'})`,
  );
  const cache = await fetchCitationCache(dois, {
    fetchImpl,
    delayMs,
    now,
    log: (m) => out('  ' + m),
    previous,
    choices,
  });
  writeCitationCache(cache, cachePath);
  out(
    `fetch:citations — wrote citation-cache.json (${Object.keys(cache.works).length} works). ` +
      `Run \`pnpm parse\` to regenerate graph.json.`,
  );
  return cache;
}

/**
 * Every DOI the corpus asks OpenAlex about: Papers.md references, the associated-publication
 * DOIs on catalog and dataset entries, and their sibling version DOIs. Reads local files only.
 */
function corpusDois(): Array<string | null | undefined> {
  const model = buildPapersModel();
  return [
    ...model.references.map((r) => r.doi),
    ...ndjsonDois('catalog.ndjson'),
    ...ndjsonDois('dataset_entries.ndjson'),
    ...ndjsonRelatedDois('catalog.ndjson'),
    ...ndjsonRelatedDois('dataset_entries.ndjson'),
  ];
}

// ---------------------------------------------------------------------------
// CLI entrypoint — guarded so importing this module is side-effect-free
// ---------------------------------------------------------------------------

const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;

if (isMain) {
  runFetchCitations({
    argv: process.argv.slice(2),
    gatherDois: corpusDois,
    cachePath: CITATION_CACHE_PATH,
    choicesPath: CITATION_CHOICES_PATH,
    fetchImpl: fetch as unknown as FetchLike,
    // eslint-disable-next-line no-console
    out: (m) => console.log(m),
    // eslint-disable-next-line no-console
    warn: (m) => console.warn(m),
  }).catch((err: unknown) => {
    // eslint-disable-next-line no-console
    console.error(
      'fetch:citations — FAILED:',
      err instanceof Error ? err.message : String(err),
    );
    process.exitCode = 1;
  });
}
