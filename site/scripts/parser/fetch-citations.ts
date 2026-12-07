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
 * One DOI can match more than one OpenAlex record. Three things follow, and each
 * fails closed or is decided by rule rather than by the order results arrive in:
 *
 * - A batch can return more records than it asked for DOIs, so each request asks
 *   for OpenAlex's largest page (PER_PAGE) and throws unless the response's
 *   `meta.count` equals the results returned, so no record is cut off a page.
 * - Duplicates for one DOI are resolved by `compareRecords`: the most-cited record
 *   is kept, whatever position it came back in.
 * - A refresh that would cut a DOI's `cited_by_count` sharply against the cache file
 *   on disk (normally the committed one) throws and writes nothing (`countDrops`),
 *   since that is what a swap to a stub record looks like. A fall checked and found
 *   real is let through with `--accept-drop=<doi>`, once per DOI.
 * - A DOI asked for this run that comes back with no record at all keeps its record
 *   from the cache file on disk, and the run names it, so its badge, license and
 *   edges do not vanish without an error. A DOI no longer asked for is not kept.
 *
 * The testable core (fetchCitationCache) is importable and side-effect-free;
 * the file write + DOI gathering happen only under the isMain CLI guard.
 */

import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { buildPapersModel } from './papers.js';
import {
  CitationCacheSchema,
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
 * the committed one), that fails a refresh, provided the new count is also under half the
 * old one. Both conditions together let small movements in a count through and stop a
 * swap to a stub record.
 */
const DROP_MIN = 5;

/**
 * Absolute path to the cache file this script compares against and writes (normally the
 * committed one).
 */
export const CITATION_CACHE_PATH: string = fileURLToPath(
  new URL('./citation-cache.json', import.meta.url),
);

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

/** A DOI whose `cited_by_count` a refresh would cut sharply, with each side's record id. */
export type CountDrop = {
  doi: string;
  before: number;
  after: number;
  beforeId: string;
  afterId: string;
};

/**
 * The DOIs whose `cited_by_count` falls from `previous` to `works` by at least DROP_MIN
 * and to under half its old value, leaving out any DOI in `accepted`. A DOI absent from
 * either side, or with no count on either side, is not compared.
 */
export function countDrops(
  previous: CitationCache | null,
  works: CitationCache['works'],
  accepted: ReadonlySet<string> = new Set(),
): CountDrop[] {
  if (!previous) return [];
  const drops: CountDrop[] = [];
  for (const [doi, next] of Object.entries(works)) {
    const prior = previous.works[doi];
    if (!prior || prior.citedByCount == null || next.citedByCount == null) continue;
    if (accepted.has(doi)) continue;
    const before = prior.citedByCount;
    const after = next.citedByCount;
    if (before - after >= DROP_MIN && after * 2 < before) {
      drops.push({ doi, before, after, beforeId: prior.openalexId, afterId: next.openalexId });
    }
  }
  return drops;
}

/**
 * Query OpenAlex for the given DOIs and assemble a CitationCache. DOIs are
 * normalized + de-duplicated (doiKey). A DOI OpenAlex doesn't return keeps its record
 * from `previous` when it has one, and the run logs every such DOI; otherwise it is
 * absent from the cache. Where OpenAlex returns more than one record for a DOI, the
 * one `compareRecords` puts first is kept, and the run logs every candidate.
 *
 * Throws, so the CLI writes nothing, on a non-OK HTTP response, on a batch whose
 * `meta.count` differs from the number of results returned, and when `countDrops`
 * reports any DOI against `previous`.
 */
export async function fetchCitationCache(
  dois: ReadonlyArray<string | null | undefined>,
  {
    fetchImpl = fetch as unknown as FetchLike,
    delayMs = BATCH_DELAY_MS,
    log = () => {},
    now = new Date().toISOString(),
    previous = null,
    acceptDrops = new Set<string>(),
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
    /** bare lowercase DOIs (doiKey) whose count may fall without failing the run */
    acceptDrops?: ReadonlySet<string>;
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
      list.push({
        openalexId: w.id,
        referencedWorks: w.referenced_works ?? [],
        citedByCount: w.cited_by_count ?? null,
        isOa: w.open_access?.is_oa ?? null,
        // Normalize a blank license to null at write time, so the committed cache never
        // carries `""`. licenseByDoi also rejects blanks at read time; this keeps the
        // artifact clean rather than relying on the reader to compensate.
        license: w.best_oa_location?.license?.trim() || null,
      });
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
        .map((r) => `${r.openalexId} (cited by ${r.citedByCount ?? 'unknown'})`)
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

  const drops = countDrops(previous, works, acceptDrops);
  if (drops.length > 0) {
    const lines = drops.map(
      (d) => `  ${d.doi}: ${d.before} (${d.beforeId}) -> ${d.after} (${d.afterId})`,
    );
    throw new Error(
      `cited_by_count would fall sharply for ${drops.length} DOI(s) against the cache file ` +
        `on disk (normally the committed one), which is what a swap to another OpenAlex ` +
        `record for the DOI looks like:\n` +
        `${lines.join('\n')}\n` +
        `Check each on OpenAlex; where the fall is real, re-run with --accept-drop=<doi> for it.`,
    );
  }

  return { generatedAt: now, works };
}

// ---------------------------------------------------------------------------
// CLI entrypoint — guarded so importing this module is side-effect-free
// ---------------------------------------------------------------------------

const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;

if (isMain) {
  (async () => {
    try {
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
      const previous = existsSync(CITATION_CACHE_PATH)
        ? CitationCacheSchema.parse(JSON.parse(readFileSync(CITATION_CACHE_PATH, 'utf-8')))
        : null;
      const acceptDrops = new Set(
        process.argv.slice(2).flatMap((arg) => {
          const m = /^--accept-drop=(.+)$/.exec(arg);
          const key = m ? doiKey(m[1]) : null;
          return key ? [key] : [];
        }),
      );
      const cache = await fetchCitationCache(dois, {
        // eslint-disable-next-line no-console
        log: (m) => console.log('  ' + m),
        previous,
        acceptDrops,
      });
      writeFileSync(
        CITATION_CACHE_PATH,
        JSON.stringify(cache, null, 2) + '\n',
        'utf-8',
      );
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
