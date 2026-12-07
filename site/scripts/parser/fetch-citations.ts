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
 *   is kept, whatever position it came back in.
 * - A refresh that would change a DOI's kept record against the cache file on disk
 *   (normally the committed one) throws and writes nothing (`refreshChanges`). That is
 *   either a different OpenAlex record, which moves every citation edge of the DOI, or
 *   a `cited_by_count` cut sharply, which is what a swap to a stub record looks like.
 *   The guard does not prefer the cached record: the most-cited record is still the
 *   one chosen, and the guard asks for a decision whenever that choice moves. A change
 *   checked and found right is let through with `--accept-change=<doi>`, once per DOI;
 *   one found wrong is turned down with `--keep-previous=<doi>`, which keeps the DOI's
 *   record from the cache file on disk for this run. A DOI named by both is refused.
 *   The error lists both flags for each DOI, quoted for the shell, ready to paste.
 * - A DOI asked for this run that comes back with no record at all keeps its record
 *   from the cache file on disk, and the run names it, so its badge, license and
 *   edges do not vanish without an error. A DOI no longer asked for is not kept.
 *
 * Every guard above compares against the cache file on disk, so the run refuses to
 * start when that file is unreadable, and when it is missing unless
 * `--no-previous-cache` says to fetch without one (`loadPreviousCache`).
 *
 * The command line is read strictly (`parseArgs`): an unknown or malformed argument
 * stops the run before anything is fetched. Each record OpenAlex returns is checked
 * against CitationCacheWorkSchema when it is read, before it is ranked or compared with
 * the cache, and a record that fails stops the run naming its DOI and field
 * (`checkedRecord`). The cache is written with its DOIs sorted, and only once it passes
 * CitationCacheSchema (`serializeCitationCache`).
 *
 * Importing this module has no side effects: fetchCitationCache, parseArgs,
 * loadPreviousCache, serializeCitationCache and writeCitationCache act only when
 * called, and the DOI gathering and the run itself happen only under the isMain CLI
 * guard.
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
 * the committed one), that fails a refresh on its own, provided the new count is also under
 * half the old one. (A change of kept record fails a refresh whatever the counts.) Both
 * conditions together let small movements in a count through and stop a sharp one.
 */
const DROP_MIN = 5;

/**
 * Absolute path to the cache file this script compares against and writes (normally the
 * committed one).
 */
export const CITATION_CACHE_PATH: string = fileURLToPath(
  new URL('./citation-cache.json', import.meta.url),
);

/** What the command line asks for. */
export type CliOptions = {
  /** bare lowercase DOIs (doiKey) named by `--accept-change=<doi>` */
  acceptChanges: Set<string>;
  /** bare lowercase DOIs (doiKey) named by `--keep-previous=<doi>` */
  keepPrevious: Set<string>;
  /** `--no-previous-cache`: run with no cache file to compare against */
  noPreviousCache: boolean;
};

const USAGE =
  'usage: pnpm --dir site fetch:citations [--accept-change=<doi> ...] ' +
  '[--keep-previous=<doi> ...] [--no-previous-cache]';

/** The shape of a bare lowercase DOI: `10.`, a registrant, a slash, and a suffix. */
const DOI_SHAPE = /^10\.[^\s/]+\/\S+$/;

/** The flags that each name one DOI, written `<flag>=<doi>`; parseArgs reads them all one way. */
const DOI_FLAGS = ['--accept-change', '--keep-previous'] as const;

/**
 * Read the command-line arguments, refusing anything it cannot read exactly. It throws,
 * naming every problem at once, on:
 * - any argument it does not know (which is also how a DOI written after a space, as in
 *   `--accept-change 10.1/x`, shows up, beside the bare flag);
 * - `--accept-change` or `--keep-previous` with no `=<doi>`, with an empty value, or with
 *   a value that is not a DOI;
 * - a DOI named by both `--accept-change` and `--keep-previous`;
 * - `--no-previous-cache` given a value.
 * A lone `--`, the conventional end of options, is skipped.
 */
export function parseArgs(argv: readonly string[]): CliOptions {
  const named: Record<(typeof DOI_FLAGS)[number], Set<string>> = {
    '--accept-change': new Set(),
    '--keep-previous': new Set(),
  };
  let noPreviousCache = false;
  const problems: string[] = [];
  for (const arg of argv) {
    if (arg === '--') continue;
    const flag = DOI_FLAGS.find((f) => arg === f || arg.startsWith(`${f}=`));
    if (flag === arg) {
      problems.push(`${flag} needs a DOI, written ${flag}=<doi> with no space`);
    } else if (flag) {
      const value = arg.slice(`${flag}=`.length);
      const key = doiKey(value);
      if (!value.trim()) problems.push(`${arg} has an empty value; write ${flag}=<doi>`);
      else if (!key || !DOI_SHAPE.test(key)) problems.push(`${arg} does not name a DOI`);
      else named[flag].add(key);
    } else if (arg === '--no-previous-cache') {
      noPreviousCache = true;
    } else if (arg.startsWith('--no-previous-cache=')) {
      problems.push(`--no-previous-cache takes no value: ${arg}`);
    } else {
      problems.push(`unknown argument: ${arg}`);
    }
  }
  const acceptChanges = named['--accept-change'];
  const keepPrevious = named['--keep-previous'];
  for (const doi of [...acceptChanges].filter((d) => keepPrevious.has(d)).sort()) {
    problems.push(`${doi} is named by both --accept-change and --keep-previous; choose one`);
  }
  if (problems.length > 0) throw new Error(`${problems.join('\n')}\n${USAGE}`);
  return { acceptChanges, keepPrevious, noPreviousCache };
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
        `compared: no changed record or falling count is caught, and no DOI OpenAlex leaves ` +
        `out keeps a previous record.`,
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

/** A DOI whose kept record a refresh would change, with the record on each side. */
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
 * compared either.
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

/**
 * `s` as one shell word: single-quoted, with each single quote in it written `'\''`, which
 * bash, zsh and fish all read back as `s`. A DOI can hold characters none of them takes
 * unquoted, such as the parentheses some cached DOIs carry.
 */
function shellWord(s: string): string {
  return `'${s.replaceAll("'", `'\\''`)}'`;
}

/** One line naming a change: the DOI, what changed, and both records. */
function describeChange(c: RefreshChange): string {
  const what = [c.recordChanged && 'record changed', c.countFell && 'count fell sharply']
    .filter(Boolean)
    .join('; ');
  return `  ${c.doi} [${what}]: ${describeRecord(c.before)} -> ${describeRecord(c.after)}`;
}

/**
 * Query OpenAlex for the given DOIs and assemble a CitationCache. DOIs are
 * normalized + de-duplicated (doiKey), and `works` comes back sorted by DOI. A DOI
 * OpenAlex doesn't return keeps its record from `previous` when it has one, and the run
 * logs every such DOI; otherwise it is absent from the cache. Where OpenAlex returns more
 * than one record for a DOI, the one `compareRecords` puts first is kept, and the run
 * logs every candidate.
 *
 * Throws, so the CLI writes nothing, on a non-OK HTTP response, on a batch whose
 * `meta.count` differs from the number of results returned, on a returned record that
 * fails CitationCacheWorkSchema (naming its DOI and field), and when `refreshChanges`
 * reports any DOI against `previous` that neither `acceptChanges` nor `keepPrevious`
 * names; that error lists those DOIs sorted, each with both flags quoted for the shell.
 * A DOI in `keepPrevious` with a change keeps its record from `previous`. A DOI in
 * either that matched no change is named in a logged warning.
 */
export async function fetchCitationCache(
  dois: ReadonlyArray<string | null | undefined>,
  {
    fetchImpl = fetch as unknown as FetchLike,
    delayMs = BATCH_DELAY_MS,
    log = () => {},
    now = new Date().toISOString(),
    previous = null,
    acceptChanges = new Set<string>(),
    keepPrevious = new Set<string>(),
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
    /** bare lowercase DOIs (doiKey) whose record or count may change without failing the run */
    acceptChanges?: ReadonlySet<string>;
    /** bare lowercase DOIs (doiKey) whose changed record is turned down, keeping `previous`'s */
    keepPrevious?: ReadonlySet<string>;
  } = {},
): Promise<CitationCache> {
  // Every record returned for each DOI, keyed in the order the DOIs first came back.
  const records = new Map<string, CitationCacheWork[]>();
  const unique = [
    ...new Set(dois.map(doiKey).filter((d): d is string => d !== null)),
  ];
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
  for (const [doi, list] of records) {
    const ranked = [...list].sort(compareRecords);
    works[doi] = ranked[0];
    if (ranked.length > 1) {
      const seen = ranked
        .map(describeRecord)
        .join(', ');
      log(`${ranked.length} OpenAlex records for ${doi}: ${seen}; kept ${ranked[0].openalexId}`);
    }
  }

  // A DOI asked for this run that OpenAlex returned nothing for keeps its previous record,
  // as fetch-authors.ts does, rather than losing its badge, license and edges silently.
  // Only DOIs asked for this run qualify, so a DOI removed from the corpus drops out.
  const kept = unique.filter((d) => !works[d] && previous?.works[d]);
  for (const d of kept) works[d] = previous!.works[d];
  if (kept.length > 0) {
    log(`not returned this run, so the previous record is kept: ${kept.join(' ')}`);
  }

  const changes = refreshChanges(previous, works);
  const accepted = changes.filter((c) => acceptChanges.has(c.doi));
  if (accepted.length > 0) {
    log(`accepted by --accept-change:\n${accepted.map(describeChange).join('\n')}`);
  }
  const turnedDown = changes.filter((c) => keepPrevious.has(c.doi));
  for (const c of turnedDown) works[c.doi] = c.before;
  if (turnedDown.length > 0) {
    log(
      `turned down by --keep-previous, so the cached record is kept:\n` +
        `${turnedDown.map(describeChange).join('\n')}`,
    );
  }
  const matched = new Set(changes.map((c) => c.doi));
  for (const [flag, named] of [
    ['--accept-change', acceptChanges],
    ['--keep-previous', keepPrevious],
  ] as const) {
    const unused = [...named].filter((d) => !matched.has(d)).sort();
    if (unused.length > 0) {
      log(
        `WARNING: ${flag} names DOI(s) with no change to ` +
          `${flag === '--accept-change' ? 'accept' : 'turn down'}, so it did nothing ` +
          `for them: ${unused.join(' ')}`,
      );
    }
  }
  const blocked = changes
    .filter((c) => !acceptChanges.has(c.doi) && !keepPrevious.has(c.doi))
    .sort((a, b) => (a.doi < b.doi ? -1 : a.doi > b.doi ? 1 : 0));
  if (blocked.length > 0) {
    const flags = blocked
      .map((c) => `  --accept-change=${shellWord(c.doi)}  --keep-previous=${shellWord(c.doi)}`)
      .join('\n');
    throw new Error(
      `the refresh would change ${blocked.length} DOI(s) against the cache file on disk ` +
        `(normally the committed one):\n` +
        `${blocked.map(describeChange).join('\n')}\n` +
        `A changed record moves every citation edge of its DOI, and a sharp fall in a count ` +
        `is what a swap to a stub record looks like. Check each on OpenAlex, then re-run ` +
        `with one of its two flags below for every DOI: --accept-change where the new ` +
        `record is right, --keep-previous where it is wrong, which keeps the cached record ` +
        `for this run.\n${flags}`,
    );
  }

  return { generatedAt: now, works: sortedWorks(works) };
}

// ---------------------------------------------------------------------------
// CLI entrypoint — guarded so importing this module is side-effect-free
// ---------------------------------------------------------------------------

const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;

if (isMain) {
  (async () => {
    try {
      const { acceptChanges, keepPrevious, noPreviousCache } = parseArgs(process.argv.slice(2));
      const previous = loadPreviousCache(CITATION_CACHE_PATH, {
        allowMissing: noPreviousCache,
        // eslint-disable-next-line no-console
        warn: (m) => console.warn(m),
      });
      const model = buildPapersModel();
      const dois = [
        ...model.references.map((r) => r.doi),
        ...ndjsonDois('catalog.ndjson'),
        ...ndjsonDois('dataset_entries.ndjson'),
        ...ndjsonRelatedDois('catalog.ndjson'),
        ...ndjsonRelatedDois('dataset_entries.ndjson'),
      ];
      const withDoi = dois.filter((d) => d != null).length;
      // eslint-disable-next-line no-console
      console.log(
        `fetch:citations — querying OpenAlex for ${withDoi} DOIs (papers + catalog + dataset entries + related versions) ` +
          `(${process.env.OPENALEX_MAILTO ? 'polite pool' : 'common pool; set OPENALEX_MAILTO for the polite pool'})`,
      );
      const cache = await fetchCitationCache(dois, {
        // eslint-disable-next-line no-console
        log: (m) => console.log('  ' + m),
        previous,
        acceptChanges,
        keepPrevious,
      });
      writeCitationCache(cache);
      // eslint-disable-next-line no-console
      console.log(
        `fetch:citations — wrote citation-cache.json (${Object.keys(cache.works).length} works). ` +
          `Run \`pnpm parse\` to regenerate graph.json.`,
      );
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(
        'fetch:citations — FAILED:',
        err instanceof Error ? err.message : String(err),
      );
      process.exitCode = 1;
    }
  })();
}
