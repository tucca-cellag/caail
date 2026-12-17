/**
 * fetch-citations.test.ts: the OpenAlex lookups behind citation-cache.json, against a
 * stubbed network. Nothing here contacts OpenAlex.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';

import { doiKey, type CitationCache, type CitationCacheWork } from './citations.js';
import {
  CITATION_CHOICES_PATH,
  compareRecords,
  fetchCitationCache,
  loadCitationChoices,
  loadPreviousCache,
  parseArgs,
  refreshChanges,
  runFetchCitations,
  serializeCitationCache,
  writeCitationCache,
  type FetchLike,
} from './fetch-citations.js';
import { repoUserAgent } from '../../src/content/site-config.ts';

type OpenAlexRecord = {
  id: string;
  doi: string;
  cited_by_count?: number;
  referenced_works?: string[];
};

const ok = (body: unknown) => ({ ok: true, status: 200, statusText: 'OK', json: async () => body });

/**
 * What a promise rejects with, or null when it resolves. Used instead of `.rejects`, whose
 * failure does not print the assertion's message, so a test that expects a throw still
 * says why when the code under test resolves.
 */
const rejection = (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (e: unknown) => e);

/** What a call throws, or null when it returns: the synchronous twin of `rejection`. */
const thrown = (f: () => unknown): unknown => {
  try {
    f();
    return null;
  } catch (e) {
    return e;
  }
};

/** The branch's own committed copy, not main's, which may differ from it. */
const RESTORE = 'git checkout HEAD -- site/scripts/parser/citation-cache.json';

/** The choices file as the run's messages name it, from the repository root. */
const CHOICES = 'site/scripts/parser/citation-choices.json';

/**
 * A stand-in for OpenAlex's works endpoint over a fixed set of records. It answers a
 * `doi:` OR-filter with every matching record in the order given, cut to the page size
 * the request asked for, and reports the full number of matches in `meta.count`, as
 * OpenAlex does. Records every URL asked, and the headers sent with it at the same index.
 */
function openAlex(records: OpenAlexRecord[]) {
  const urls: string[] = [];
  const headers: Array<Record<string, string>> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    urls.push(url);
    headers.push(init.headers);
    const params = new URL(url).searchParams;
    const wanted = new Set((params.get('filter') ?? '').replace(/^doi:/, '').split('|'));
    const matches = records.filter((r) => wanted.has(doiKey(r.doi) ?? ''));
    const perPage = Number(params.get('per-page') ?? 25);
    return ok({ meta: { count: matches.length }, results: matches.slice(0, perPage) });
  };
  return { urls, headers, fetchImpl };
}

/** The cache entry a record becomes. */
const entry = (r: OpenAlexRecord): CitationCacheWork => ({
  openalexId: r.id,
  referencedWorks: r.referenced_works ?? [],
  citedByCount: r.cited_by_count ?? null,
  isOa: null,
  license: null,
});

/** A cache holding one record per DOI with the given counts, each under id W1 unless `ids` says otherwise. */
const cacheOf = (counts: Record<string, number>, ids: Record<string, string> = {}): CitationCache => ({
  generatedAt: '2026-01-01T00:00:00.000Z',
  works: Object.fromEntries(
    Object.entries(counts).map(([doi, n]) => [
      doi,
      entry({ id: ids[doi] ?? 'https://openalex.org/W1', doi, cited_by_count: n }),
    ]),
  ),
});

// Two OpenAlex records for one DOI: the work itself, and a stub. The stub has the lower
// id and the longer reference list, so each tie-break after the count favours it, and
// only the citation count can pick the work over it.
const work: OpenAlexRecord = {
  id: 'https://openalex.org/W200',
  doi: 'https://doi.org/10.1/dup',
  cited_by_count: 74,
  referenced_works: ['https://openalex.org/W9'],
};
const stub: OpenAlexRecord = {
  id: 'https://openalex.org/W100',
  doi: 'https://doi.org/10.1/DUP',
  cited_by_count: 2,
  referenced_works: ['https://openalex.org/W7', 'https://openalex.org/W8'],
};

describe('fetchCitationCache', () => {
  it('keeps the most-cited of several records for one DOI, whichever order they come back in', async () => {
    for (const order of [[stub, work], [work, stub]]) {
      const { fetchImpl } = openAlex(order);
      const logs: string[] = [];
      const cache = await fetchCitationCache(['10.1/dup'], {
        fetchImpl,
        delayMs: 0,
        log: (m) => logs.push(m),
      });
      expect(
        cache.works,
        `duplicate records for one DOI must resolve to the most-cited, not to the last one ` +
          `written (returned as ${order.map((r) => r.id).join(', ')})`,
      ).toEqual({ '10.1/dup': entry(work) });
      expect(logs).toContain(
        '2 OpenAlex records for 10.1/dup: https://openalex.org/W200 (cited by 74, 1 reference), ' +
          'https://openalex.org/W100 (cited by 2, 2 references); kept https://openalex.org/W200',
      );
    }
  });

  it('keeps a duplicate that lands past the 50th result of a 50-DOI batch', async () => {
    const singles: OpenAlexRecord[] = Array.from({ length: 49 }, (_, k) => ({
      id: `https://openalex.org/W${1000 + k}`,
      doi: `https://doi.org/10.1/s${k}`,
      cited_by_count: 1,
    }));
    // 50 DOIs, 51 records, and the work is the 51st.
    const { urls, fetchImpl } = openAlex([...singles, stub, work]);
    const cache = await fetchCitationCache([...singles.map((s) => s.doi), '10.1/dup'], {
      fetchImpl,
      delayMs: 0,
    });
    expect(urls).toHaveLength(1);
    expect(
      cache.works['10.1/dup']?.openalexId,
      'a page no larger than the batch cuts the 51st record, which here is the work itself',
    ).toBe(work.id);
    expect(Object.keys(cache.works)).toHaveLength(50);
  });

  it('throws when meta.count says more records match than came back, so none is cut silently', async () => {
    const fetchImpl: FetchLike = async () => ok({ meta: { count: 3 }, results: [work, stub] });
    const err = await rejection(fetchCitationCache(['10.1/dup'], { fetchImpl, delayMs: 0 }));
    expect(err, 'a page shorter than meta.count must fail the run, not write a partial cache').toBeInstanceOf(Error);
    expect(String(err)).toContain('OpenAlex batch 1/1: meta.count is 3 but 2 came back');
  });

  it('throws when a response carries no meta.count, since the page cannot be checked', async () => {
    const fetchImpl: FetchLike = async () => ok({ results: [work] });
    const err = await rejection(fetchCitationCache(['10.1/dup'], { fetchImpl, delayMs: 0 }));
    expect(err, 'a page with no meta.count cannot be checked, so it must fail the run').toBeInstanceOf(Error);
    expect(String(err)).toContain('OpenAlex batch 1/1: meta.count is missing but 1 came back');
  });

  it('checks every batch, and names the one that is short', async () => {
    const dois = Array.from({ length: 51 }, (_, k) => `10.1/b${k}`);
    let call = 0;
    const fetchImpl: FetchLike = async () =>
      ++call === 1 ? ok({ meta: { count: 0 }, results: [] }) : ok({ meta: { count: 1 }, results: [] });
    const err = await rejection(fetchCitationCache(dois, { fetchImpl, delayMs: 0 }));
    expect(err, 'a short second batch must fail the run like a short first one').toBeInstanceOf(Error);
    expect(String(err)).toContain('OpenAlex batch 2/2: meta.count is 1 but 0 came back');
    expect(call).toBe(2);
  });

  it('throws on a non-OK response, naming the batch', async () => {
    const fetchImpl: FetchLike = async () => ({
      ok: false,
      status: 503,
      statusText: 'Busy',
      json: async () => ({}),
    });
    await expect(fetchCitationCache(['10.1/a'], { fetchImpl, delayMs: 0 })).rejects.toThrow(
      'OpenAlex 503 Busy on batch 1/1',
    );
  });

  it('fails the refresh when the kept record becomes a stub, naming both records', async () => {
    const previous: CitationCache = {
      generatedAt: '2026-01-01T00:00:00.000Z',
      works: { '10.1/dup': entry(work) },
    };
    // The work no longer answers for the DOI; only the stub does.
    const { fetchImpl } = openAlex([stub]);
    const err = await rejection(fetchCitationCache(['10.1/dup'], { fetchImpl, delayMs: 0, previous }));
    expect(err, 'a swap from 74 citations to 2 must stop the refresh before anything is written').toBeInstanceOf(Error);
    expect(String(err)).toContain(
      '10.1/dup [record changed; count fell sharply]: ' +
        'https://openalex.org/W200 (cited by 74, 1 reference) -> https://openalex.org/W100 (cited by 2, 2 references)',
    );
  });

  it('fails the refresh when close counts flip which record is kept, though no count fell', async () => {
    const a: OpenAlexRecord = {
      id: 'https://openalex.org/W500',
      doi: 'https://doi.org/10.1/flip',
      cited_by_count: 41,
      referenced_works: ['https://openalex.org/W1', 'https://openalex.org/W2', 'https://openalex.org/W3'],
    };
    const b: OpenAlexRecord = { id: 'https://openalex.org/W501', doi: a.doi, cited_by_count: 43 };
    const previous: CitationCache = {
      generatedAt: '2026-01-01T00:00:00.000Z',
      works: { '10.1/flip': entry(a) },
    };
    const { fetchImpl } = openAlex([a, b]);
    const err = await rejection(fetchCitationCache(['10.1/flip'], { fetchImpl, delayMs: 0, previous }));
    expect(err, 'a change of kept record moves every edge of the DOI, so it must stop the refresh').toBeInstanceOf(Error);
    expect(String(err)).toContain(
      '10.1/flip [record changed]: ' +
        'https://openalex.org/W500 (cited by 41, 3 references) -> https://openalex.org/W501 (cited by 43, 0 references)',
    );
    expect(String(err)).toContain(
      '  10.1/flip, to keep the new record:\n    "10.1/flip": "https://openalex.org/W501"\n' +
        '  10.1/flip, to keep the cached record:\n    "10.1/flip": "https://openalex.org/W500"',
    );
  });

  it('keeps the previous record for a requested DOI that came back with nothing, and names it', async () => {
    const gone: OpenAlexRecord = {
      id: 'https://openalex.org/W300',
      doi: 'https://doi.org/10.1/gone',
      cited_by_count: 12,
      referenced_works: ['https://openalex.org/W9'],
    };
    const previous: CitationCache = {
      generatedAt: '2026-01-01T00:00:00.000Z',
      works: { '10.1/gone': entry(gone), '10.1/left-the-corpus': entry(work) },
    };
    const { fetchImpl } = openAlex([]);
    const logs: string[] = [];
    const cache = await fetchCitationCache(['https://doi.org/10.1/gone', '10.1/never-cached'], {
      fetchImpl,
      delayMs: 0,
      log: (m) => logs.push(m),
      previous,
    });
    expect(
      cache.works,
      'a requested DOI OpenAlex left out keeps its previous record; a DOI not requested is not brought back',
    ).toEqual({ '10.1/gone': entry(gone) });
    expect(logs).toContain('not returned this run, so the previous record is kept: 10.1/gone');
  });

  it('writes nothing for a DOI OpenAlex returned but the run did not ask for, and names it', async () => {
    // OpenAlex answers the request for 10.1/dup with a second record under 10.1/extra, a DOI
    // the run did not ask for, whose cached record is a different one.
    const extra: OpenAlexRecord = { id: 'https://openalex.org/W400', doi: 'https://doi.org/10.1/extra', cited_by_count: 9 };
    const fetchImpl: FetchLike = async () => ok({ meta: { count: 2 }, results: [work, extra] });
    const previous: CitationCache = {
      generatedAt: '2026-01-01T00:00:00.000Z',
      works: { '10.1/dup': entry(work), '10.1/extra': entry(stub) },
    };
    const logs: string[] = [];
    const run = await fetchCitationCache(['10.1/dup'], { fetchImpl, delayMs: 0, log: (m) => logs.push(m), previous }).then(
      (cache) => ({ cache, err: null }),
      (err: unknown) => ({ cache: null, err }),
    );
    expect(run.err, 'a record under a DOI not asked for must not block the run').toBeNull();
    expect(run.cache?.works, 'a DOI the run did not ask for must not be written').toEqual({ '10.1/dup': entry(work) });
    expect(logs).toContain(
      'OpenAlex returned records under DOI(s) not requested this run, so they are not written: 10.1/extra',
    );
  });
});

describe('the contact address on each OpenAlex request', () => {
  // An address nobody owns, so a failing run here discloses nothing.
  const ADDRESS = 'curator@example.org';
  // The client's name, the same whether or not an address is set.
  const USER_AGENT = repoUserAgent('CAAIL-citation-graph');
  // One more than a 50-DOI batch, so the run sends two requests and every one is checked,
  // not only the first.
  const DOIS = Array.from({ length: 51 }, (_, k) => `10.1/m${k}`);

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** Every request a fetch over DOIS sends, as its parsed URL and its headers. */
  async function requests() {
    const api = openAlex([]);
    await fetchCitationCache(DOIS, { fetchImpl: api.fetchImpl, delayMs: 0 });
    return api.urls.map((url, k) => ({ url: new URL(url), headers: api.headers[k] }));
  }

  it('sends a set OPENALEX_MAILTO as mailto= and nowhere else, with a fixed User-Agent', async () => {
    vi.stubEnv('OPENALEX_MAILTO', ADDRESS);
    const sent = await requests();
    expect(sent, '51 DOIs must go out as two batches').toHaveLength(2);
    for (const { url, headers } of sent) {
      expect(url.searchParams.getAll('mailto'), 'the address goes once, as mailto=').toEqual([ADDRESS]);
      const rest = new URL(url);
      rest.searchParams.delete('mailto');
      expect(decodeURIComponent(rest.href), 'the address appears nowhere else in the URL').not.toContain(ADDRESS);
      expect(headers['User-Agent'], 'the User-Agent is a fixed client name').toBe(USER_AGENT);
      for (const [name, value] of Object.entries(headers)) {
        expect(value, `the ${name} header must not carry the address`).not.toContain(ADDRESS);
      }
    }
  });

  it('sends no address in the URL or any header when OPENALEX_MAILTO is unset or blank', async () => {
    for (const value of [undefined, '', '   ']) {
      vi.stubEnv('OPENALEX_MAILTO', value);
      const sent = await requests();
      expect(sent, '51 DOIs must go out as two batches').toHaveLength(2);
      for (const { url, headers } of sent) {
        expect(url.searchParams.has('mailto'), `no mailto= with OPENALEX_MAILTO ${JSON.stringify(value)}`).toBe(false);
        expect(decodeURIComponent(url.href), 'no address anywhere in the URL').not.toContain('@');
        expect(headers['User-Agent'], 'the User-Agent is the same fixed client name').toBe(USER_AGENT);
        for (const [name, header] of Object.entries(headers)) {
          expect(header, `the ${name} header must not carry an address`).not.toContain('@');
        }
      }
    }
  });
});

/** A cache holding, for each DOI, the entry the given record becomes. */
const cacheWith = (records: Record<string, OpenAlexRecord>): CitationCache => ({
  generatedAt: '2026-01-01T00:00:00.000Z',
  works: Object.fromEntries(Object.entries(records).map(([doi, r]) => [doi, entry(r)])),
});

/** Choices as loadCitationChoices returns them. */
const choicesOf = (choices: Record<string, string>): Map<string, string> => new Map(Object.entries(choices));

/** A third record for `work`'s DOI, more cited than either `work` or `stub`. */
const w300: OpenAlexRecord = { id: 'https://openalex.org/W300', doi: work.doi, cited_by_count: 95 };

describe('a choice in fetchCitationCache', () => {
  it("keeps this run's copy of the chosen record, not the cached copy, when OpenAlex returns it", async () => {
    // The cache holds W200 at 74 citations; this run returns W200 at 80 with one more
    // reference, beside W300, which is more cited, so the ranking puts it first.
    const fresh: OpenAlexRecord = {
      ...work,
      cited_by_count: 80,
      referenced_works: ['https://openalex.org/W9', 'https://openalex.org/W10'],
    };
    for (const chosen of ['https://openalex.org/W200', 'W200']) {
      const logs: string[] = [];
      const cache = await fetchCitationCache(['10.1/dup'], {
        fetchImpl: openAlex([w300, fresh]).fetchImpl,
        delayMs: 0,
        log: (m) => logs.push(m),
        previous: cacheWith({ '10.1/dup': work }),
        choices: choicesOf({ '10.1/dup': chosen }),
      });
      expect(
        cache.works,
        `a choice naming the cached record (written ${chosen}) must keep the copy OpenAlex ` +
          `returned this run, at 80 citations and 2 references, not freeze the cached copy at 74`,
      ).toEqual({ '10.1/dup': entry(fresh) });
      expect(logs).toContain(
        '2 OpenAlex records for 10.1/dup: https://openalex.org/W300 (cited by 95, 0 references), ' +
          `https://openalex.org/W200 (cited by 80, 2 references); kept https://openalex.org/W200, as ${CHOICES} names it`,
      );
    }
  });

  it('keeps the cached copy of the chosen record when OpenAlex does not return it, naming what it did return', async () => {
    for (const [returned, said] of [
      [[w300], 'OpenAlex returned https://openalex.org/W300 (cited by 95, 0 references)'],
      [[], 'OpenAlex returned no record'],
    ] as const) {
      const logs: string[] = [];
      const cache = await fetchCitationCache(['10.1/dup'], {
        fetchImpl: openAlex([...returned]).fetchImpl,
        delayMs: 0,
        log: (m) => logs.push(m),
        previous: cacheWith({ '10.1/dup': work }),
        choices: choicesOf({ '10.1/dup': 'https://openalex.org/W200' }),
      });
      expect(
        cache.works,
        `with ${returned.length} other record(s) returned, the chosen record's cached copy must be kept`,
      ).toEqual({ '10.1/dup': entry(work) });
      expect(
        logs,
        'the run must name the DOI whose chosen record came from the cache, and what OpenAlex returned for it',
      ).toContain(
        `${CHOICES} names a record OpenAlex did not return this run, so its copy in the cache ` +
          `file on disk is kept:\n  10.1/dup: https://openalex.org/W200 (cited by 74, 1 reference); ${said}`,
      );
    }
  });

  it('keeps the chosen record when a better-ranked record appears, and warns naming both, every run', async () => {
    const previous = cacheWith({ '10.1/dup': work });
    const choices = choicesOf({ '10.1/dup': 'https://openalex.org/W200' });
    const quiet: string[] = [];
    await fetchCitationCache(['10.1/dup'], {
      fetchImpl: openAlex([work]).fetchImpl,
      delayMs: 0,
      log: (m) => quiet.push(m),
      previous,
      choices,
    });
    expect(
      quiet.filter((m) => m.startsWith('WARNING')),
      'no warning while the chosen record is the one the ranking puts first',
    ).toEqual([]);

    // W300 now answers for the DOI too, and outranks the chosen W200.
    for (const run of [1, 2]) {
      const logs: string[] = [];
      const cache = await fetchCitationCache(['10.1/dup'], {
        fetchImpl: openAlex([w300, work]).fetchImpl,
        delayMs: 0,
        log: (m) => logs.push(m),
        previous,
        choices,
      });
      expect(cache.works, `run ${run}: the choice keeps its record over a better-ranked one`).toEqual({
        '10.1/dup': entry(work),
      });
      expect(logs, `run ${run}: a choice holding a record over a better-ranked one must be named`).toContain(
        `WARNING: for 1 DOI(s), ${CHOICES} keeps a record other than the one the ranking puts ` +
          'first. Check on OpenAlex that each choice still names the right record:\n' +
          '  10.1/dup: the choice keeps https://openalex.org/W200 (cited by 74, 1 reference); ' +
          'the ranking puts https://openalex.org/W300 (cited by 95, 0 references) first',
      );
    }
  });

  it('lets a change through when the choice names the new record, and logs it', async () => {
    const logs: string[] = [];
    const cache = await fetchCitationCache(['10.1/dup'], {
      fetchImpl: openAlex([stub]).fetchImpl,
      delayMs: 0,
      log: (m) => logs.push(m),
      previous: cacheWith({ '10.1/dup': work }),
      choices: choicesOf({ '10.1/dup': 'https://openalex.org/W100' }),
    });
    expect(cache.works).toEqual({ '10.1/dup': entry(stub) });
    expect(logs).toContain(
      `resolved by ${CHOICES}, which names the record kept:\n  10.1/dup [record changed; count fell sharply]: ` +
        'https://openalex.org/W200 (cited by 74, 1 reference) -> https://openalex.org/W100 (cited by 2, 2 references)',
    );
  });

  it('names a choice for a DOI not requested this run as stale, and it does nothing', async () => {
    const logs: string[] = [];
    const cache = await fetchCitationCache(['10.1/dup'], {
      fetchImpl: openAlex([work]).fetchImpl,
      delayMs: 0,
      log: (m) => logs.push(m),
      previous: cacheWith({ '10.1/dup': work, '10.1/not-asked': stub }),
      choices: choicesOf({
        '10.1/dup': 'https://openalex.org/W200',
        '10.1/not-asked': 'https://openalex.org/W100',
        '10.1/also-not-asked': 'W7',
      }),
    });
    expect(logs, 'a stale choice must be named, not dropped').toContain(
      `WARNING: stale choice(s) in ${CHOICES}, for DOI(s) not requested this run, so they do ` +
        'nothing: 10.1/also-not-asked 10.1/not-asked',
    );
    expect(cache.works, 'a stale choice must not bring its DOI back into the cache').toEqual({
      '10.1/dup': entry(work),
    });
  });
});

describe('the lists fetchCitationCache prints', () => {
  it('are sorted by DOI, whatever order the DOIs were asked for and came back in', async () => {
    const rec = (doi: string, w: number, n: number): OpenAlexRecord => ({
      id: `https://openalex.org/W${w}`,
      doi: `https://doi.org/${doi}`,
      cited_by_count: n,
    });
    // Two DOIs for each list the run prints, each pair asked for and returned in reverse
    // order: cc chosen and not returned, dr falling in count, nr not returned, ov chosen
    // under a better-ranked record, rs a change of record its choice resolves.
    const previous: CitationCache = {
      generatedAt: '2026-01-01T00:00:00.000Z',
      works: Object.fromEntries(
        (
          [
            ['cc-a', 11, 10],
            ['cc-b', 12, 10],
            ['dr-a', 21, 74],
            ['dr-b', 22, 74],
            ['nr-a', 31, 10],
            ['nr-b', 32, 10],
            ['ov-a', 41, 10],
            ['ov-b', 42, 10],
            ['rs-a', 51, 10],
            ['rs-b', 52, 10],
          ] as const
        ).map(([s, w, n]) => [`10.1/${s}`, entry(rec(`10.1/${s}`, w, n))]),
      ),
    };
    const returned = [
      rec('10.1/rs-b', 62, 10),
      rec('10.1/rs-a', 61, 10),
      rec('10.1/ov-b', 42, 10),
      rec('10.1/ov-b', 72, 90),
      rec('10.1/ov-a', 41, 10),
      rec('10.1/ov-a', 71, 90),
      rec('10.1/dr-b', 22, 2),
      rec('10.1/dr-a', 21, 2),
    ];
    const choices = choicesOf({
      '10.1/cc-a': 'W11',
      '10.1/cc-b': 'W12',
      '10.1/ov-a': 'W41',
      '10.1/ov-b': 'W42',
      '10.1/rs-a': 'W61',
      '10.1/rs-b': 'W62',
    });
    const logs: string[] = [];
    await fetchCitationCache(Object.keys(previous.works).sort().reverse(), {
      fetchImpl: openAlex(returned).fetchImpl,
      delayMs: 0,
      log: (m) => logs.push(m),
      previous,
      choices,
    });
    const listed = (start: string): string[] =>
      logs.find((m) => m.startsWith(start))?.match(/10\.1\/[a-z]+-[ab]/g) ?? [];
    for (const [start, sorted] of [
      ['not returned this run', ['10.1/nr-a', '10.1/nr-b']],
      [`${CHOICES} names a record OpenAlex did not return`, ['10.1/cc-a', '10.1/cc-b']],
      ['WARNING: for 2 DOI(s)', ['10.1/ov-a', '10.1/ov-b']],
      ['WARNING: cited_by_count fell', ['10.1/dr-a', '10.1/dr-b']],
      ['resolved by', ['10.1/rs-a', '10.1/rs-b']],
    ] as const) {
      expect.soft(listed(start), `each list fetchCitationCache prints must be sorted by DOI: "${start}"`).toEqual(sorted);
    }
    const perDoi = logs.map((m) => / OpenAlex records for (\S+):/.exec(m)?.[1]).filter(Boolean);
    expect.soft(perDoi, 'the per-DOI lines naming duplicate records must come out sorted by DOI').toEqual([
      '10.1/ov-a',
      '10.1/ov-b',
    ]);
  });
});

describe('a record OpenAlex returns with no id', () => {
  // The CLI passes the cache file on disk as `previous`, or null under
  // --no-previous-cache; these pass a cache, as a run without that flag does.
  const previous: CitationCache = {
    generatedAt: '2026-01-01T00:00:00.000Z',
    works: { '10.1/dup': entry(work) },
  };

  it('stops the run naming the DOI and field, for a DOI already in the cache', async () => {
    const { fetchImpl } = openAlex([{ ...work, id: null as unknown as string }]);
    const err = await rejection(fetchCitationCache(['10.1/dup'], { fetchImpl, delayMs: 0, previous }));
    expect(err, 'a record with a null id must stop the run before it is compared with the cache').toBeInstanceOf(
      Error,
    );
    expect(String(err), 'the message must name the DOI and the field').toContain(
      'OpenAlex returned a record for 10.1/dup that is not a valid cache entry (openalexId:',
    );
  });

  it('stops the run naming the DOI and field, when it ties another record on count and references', async () => {
    // Same count and same number of references as `work`, so only the ids can rank them.
    const { id: _dropped, ...twin } = work;
    const { fetchImpl } = openAlex([work, twin as OpenAlexRecord]);
    const err = await rejection(fetchCitationCache(['10.1/dup'], { fetchImpl, delayMs: 0, previous }));
    expect(err, 'a record with no id must stop the run before the duplicates are ranked').toBeInstanceOf(Error);
    expect(String(err), 'the message must name the DOI and the field').toContain(
      'OpenAlex returned a record for 10.1/dup that is not a valid cache entry (openalexId:',
    );
  });
});

describe("the order of the cache's DOIs", () => {
  const rec = (doi: string, n: number): OpenAlexRecord => ({
    id: `https://openalex.org/W${n}`,
    doi: `https://doi.org/${doi}`,
    cited_by_count: n,
  });

  it('comes back sorted by DOI, whatever order OpenAlex returned them in', async () => {
    const { fetchImpl } = openAlex([rec('10.1/c', 3), rec('10.1/a', 1), rec('10.1/b', 2)]);
    const cache = await fetchCitationCache(['10.1/c', '10.1/a', '10.1/b'], { fetchImpl, delayMs: 0 });
    expect(Object.keys(cache.works), 'works must be sorted by DOI').toEqual(['10.1/a', '10.1/b', '10.1/c']);
  });

  it('is sorted in the file text, which reads back to the same cache', () => {
    const cache: CitationCache = {
      generatedAt: '2026-01-01T00:00:00.000Z',
      works: {
        '10.2/z': entry(rec('10.2/z', 3)),
        '10.1/a': entry(rec('10.1/a', 1)),
        '10.1/m': entry(rec('10.1/m', 2)),
      },
    };
    const text = serializeCitationCache(cache);
    expect(JSON.parse(text)).toEqual(cache);
    const keys = text
      .split('\n')
      .filter((l) => /^ {4}"10\./.test(l))
      .map((l) => l.trim().split('"')[1]);
    expect(keys, 'the file must list works sorted by DOI, so a flip shows up in review').toEqual([
      '10.1/a',
      '10.1/m',
      '10.2/z',
    ]);
    expect(text.endsWith('}\n')).toBe(true);
  });
});

describe('parseArgs', () => {
  it('reads --no-previous-cache, and skips a lone --', () => {
    expect(parseArgs([])).toEqual({ noPreviousCache: false });
    expect(parseArgs(['--', '--no-previous-cache'])).toEqual({ noPreviousCache: true });
  });

  it('refuses every other argument, naming each one', () => {
    const err = thrown(() =>
      parseArgs(['--accept-change=10.1/x', '--keep-previous=10.1/y', '10.1/z', '--no-previous-cache=yes']),
    );
    expect(err, 'unknown and malformed arguments must stop the run, not be ignored').toBeInstanceOf(Error);
    const message = String(err);
    for (const problem of [
      'unknown argument: --accept-change=10.1/x',
      'unknown argument: --keep-previous=10.1/y',
      'unknown argument: 10.1/z',
      '--no-previous-cache takes no value: --no-previous-cache=yes',
      'usage: pnpm --dir site fetch:citations [--no-previous-cache]',
      `A changed record is resolved in ${CHOICES}, not on the command line.`,
    ]) {
      expect(message, `the message must name: ${problem}`).toContain(problem);
    }
  });
});

describe('loadCitationChoices', () => {
  let dir = '';
  let path = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'caail-fetch-citations-'));
    path = join(dir, 'citation-choices.json');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reads each DOI and the work id chosen for it, in either form', () => {
    writeFileSync(path, '{\n  "10.1/a": "https://openalex.org/W1",\n  "10.1/o\'brien": "W22"\n}\n');
    expect(loadCitationChoices(path)).toEqual(
      new Map([
        ['10.1/a', 'https://openalex.org/W1'],
        ["10.1/o'brien", 'W22'],
      ]),
    );
  });

  it('reads the committed choices file without a problem', () => {
    const warnings: string[] = [];
    expect(loadCitationChoices(CITATION_CHOICES_PATH, { warn: (m) => warnings.push(m) })).toBeInstanceOf(Map);
    expect(warnings, 'the committed choices file must be there and read without a warning').toEqual([]);
  });

  it('reads an absent file as no choices, and says so', () => {
    const warnings: string[] = [];
    expect(loadCitationChoices(path, { warn: (m) => warnings.push(m) })).toEqual(new Map());
    expect(warnings).toEqual([
      `WARNING: no choices file at ${path}, so no choice applies and every changed record fails ` +
        `the refresh. Restore it from the repository root with git checkout HEAD -- ${CHOICES}.`,
    ]);
  });
});

describe('a whole run (runFetchCitations)', () => {
  let dir = '';
  let cachePath = '';
  let choicesPath = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'caail-fetch-citations-'));
    cachePath = join(dir, 'citation-cache.json');
    choicesPath = join(dir, 'citation-choices.json');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const writeCache = (cache: CitationCache) => writeFileSync(cachePath, serializeCitationCache(cache));
  const readCache = () => JSON.parse(readFileSync(cachePath, 'utf-8')) as CitationCache;

  /**
   * One run against a stubbed OpenAlex holding `records`, asking for `dois`, with the cache
   * and choices files in a temporary directory. `err` is what it threw, or null.
   */
  async function run(records: OpenAlexRecord[], dois: string[], argv: string[] = []) {
    const api = openAlex(records);
    const out: string[] = [];
    const warnings: string[] = [];
    const err = await rejection(
      runFetchCitations({
        argv,
        gatherDois: () => dois,
        cachePath,
        choicesPath,
        fetchImpl: api.fetchImpl,
        delayMs: 0,
        now: '2026-02-01T00:00:00.000Z',
        out: (m) => out.push(m),
        warn: (m) => warnings.push(m),
      }),
    );
    return { err, urls: api.urls, out, warnings };
  }

  it('fails, writing nothing, when the chosen record is neither returned nor cached', async () => {
    // The cache holds W100 and the choice names W200, which OpenAlex no longer returns: the
    // run would keep W300, a record nobody checked.
    writeCache(cacheWith({ '10.1/dup': stub }));
    writeFileSync(choicesPath, '{\n  "10.1/dup": "https://openalex.org/W200"\n}\n');
    const before = readFileSync(cachePath, 'utf-8');
    const { err } = await run([w300], ['10.1/dup']);
    expect(err, 'a choice whose record is not available must stop the run').toBeInstanceOf(Error);
    expect(String(err), 'the message must name the DOI, the chosen id and what was there').toContain(
      `${CHOICES} names a record for 1 DOI(s) that OpenAlex did not return this run and the ` +
        'cache file on disk does not hold, so the record that was checked is not available:\n' +
        '  10.1/dup: chose https://openalex.org/W200; OpenAlex returned https://openalex.org/W300 ' +
        '(cited by 95, 0 references); cached https://openalex.org/W100 (cited by 2, 2 references)',
    );
    expect(readFileSync(cachePath, 'utf-8'), 'nothing may be written').toBe(before);
  });

  it('fails the same way for a choice whose DOI the cache does not hold, where no change is caught', async () => {
    // With no cached record there is no change to compare, so only this check stops the
    // record nobody checked.
    writeCache(cacheWith({}));
    writeFileSync(choicesPath, '{\n  "10.1/dup": "https://openalex.org/W200"\n}\n');
    const fresh = await run([w300], ['10.1/dup']);
    expect(
      fresh.err,
      'a choice for a DOI new to the cache must not let a different record land unchecked',
    ).toBeInstanceOf(Error);
    expect(String(fresh.err)).toContain(
      '  10.1/dup: chose https://openalex.org/W200; OpenAlex returned https://openalex.org/W300 ' +
        '(cited by 95, 0 references); the cache holds no record',
    );
    expect(readCache().works, 'nothing may be written').toEqual({});
  });

  /** The warning a fall from 74 to 2 on `work`'s unchanged record prints, as `out` holds it. */
  const DROP_WARNING =
    '  WARNING: cited_by_count fell by 5 or more, to under half, for 1 DOI(s) whose record is ' +
    'unchanged. Check each on OpenAlex:\n' +
    '  10.1/dup: https://openalex.org/W200, cited by 74 -> 2';

  it('writes the new count of an unchanged record whose count fell sharply, warning with both counts', async () => {
    writeCache(cacheWith({ '10.1/dup': work }));
    writeFileSync(choicesPath, '{}\n');
    const fell: OpenAlexRecord = { ...work, cited_by_count: 2 };
    const { err, out } = await run([fell], ['10.1/dup']);
    expect(err, 'a sharp fall on an unchanged record must not stop the refresh').toBeNull();
    expect(readCache().works, 'the new count must be written').toEqual({ '10.1/dup': entry(fell) });
    expect(out, 'the fall must be named in a warning: DOI, record and both counts').toContain(DROP_WARNING);
  });

  it('warns about a sharp fall on a chosen record and writes the new count: the choice does not hide it', async () => {
    writeCache(cacheWith({ '10.1/dup': work }));
    writeFileSync(choicesPath, '{\n  "10.1/dup": "https://openalex.org/W200"\n}\n');
    const fell: OpenAlexRecord = { ...work, cited_by_count: 2 };
    const { err, out } = await run([fell], ['10.1/dup']);
    expect(err, 'a sharp fall on a chosen record must not stop the refresh').toBeNull();
    expect(readCache().works, "the chosen record must be written at this run's count").toEqual({
      '10.1/dup': entry(fell),
    });
    expect(out, 'a choice pins a record and never acknowledges a count, so the fall must still be warned about').toContain(
      DROP_WARNING,
    );
    expect(out.join('\n'), 'a fall on an unchanged record is not a change for a choice to resolve').not.toContain(
      'resolved by',
    );
  });

  it('blocks a change of record that has no choice, writing nothing, with choice lines for it alone', async () => {
    const a: OpenAlexRecord = { id: 'https://openalex.org/W500', doi: 'https://doi.org/10.1/flip', cited_by_count: 41 };
    const b: OpenAlexRecord = { id: 'https://openalex.org/W501', doi: a.doi, cited_by_count: 43 };
    // Beside it, a sharp fall on 10.1/dup's unchanged record, which only warns.
    writeCache(cacheWith({ '10.1/flip': a, '10.1/dup': work }));
    writeFileSync(choicesPath, '{}\n');
    const before = readFileSync(cachePath, 'utf-8');
    const { err, out } = await run([a, b, { ...work, cited_by_count: 2 }], ['10.1/flip', '10.1/dup']);
    expect(err, 'a change of record with no choice must stop the refresh').toBeInstanceOf(Error);
    expect(readFileSync(cachePath, 'utf-8'), 'nothing may be written').toBe(before);
    const message = String(err);
    expect(message).toContain(
      'the refresh would change the record kept for 1 DOI(s) against the cache file on disk ' +
        '(normally the committed one):\n' +
        '  10.1/flip [record changed]: https://openalex.org/W500 (cited by 41, 0 references) -> ' +
        'https://openalex.org/W501 (cited by 43, 0 references)\n',
    );
    expect(
      message.split('\n').filter((l) => l.startsWith('    "')),
      'the message must print choice lines for the change of record and none for the fall in count',
    ).toEqual(['    "10.1/flip": "https://openalex.org/W501"', '    "10.1/flip": "https://openalex.org/W500"']);
    expect(message, 'a fall in count on an unchanged record must not block').not.toContain('10.1/dup');
    expect(out, 'the fall is warned about even on a run that is blocked').toContain(DROP_WARNING);
  });

  it('honours a choice on every later refresh, with no flag', async () => {
    const a: OpenAlexRecord = {
      id: 'https://openalex.org/W500',
      doi: 'https://doi.org/10.1/flip',
      cited_by_count: 41,
      referenced_works: ['https://openalex.org/W1', 'https://openalex.org/W2', 'https://openalex.org/W3'],
    };
    const b: OpenAlexRecord = { id: 'https://openalex.org/W501', doi: a.doi, cited_by_count: 43 };
    writeCache(cacheWith({ '10.1/flip': a }));
    writeFileSync(choicesPath, '{\n  "10.1/flip": "https://openalex.org/W501"\n}\n');

    const first = await run([a, b], ['10.1/flip']);
    expect(first.err, 'the choice resolves the change from W500 to W501').toBeNull();
    expect(readCache().works).toEqual({ '10.1/flip': entry(b) });

    // On the next refresh the counts cross back, so W500 is the more cited again.
    const crossed: OpenAlexRecord = { ...a, cited_by_count: 44 };
    const second = await run([crossed, b], ['10.1/flip']);
    expect(
      second.err,
      'the same choice must hold on the next refresh, with no flag: W501 stays kept though W500 is now more cited',
    ).toBeNull();
    expect(readCache().works).toEqual({ '10.1/flip': entry(b) });

    writeFileSync(choicesPath, '{}\n');
    const third = await run([crossed, b], ['10.1/flip']);
    expect(third.err, 'without the choice, the crossing back to W500 is a change to check').toBeInstanceOf(Error);
  });

  it('prints, per blocked DOI sorted, a JSON line for each record, and adding the chosen lines resolves the block', async () => {
    // Parentheses, as some cached DOIs carry, and a single quote. Sorted, the quoted DOI
    // comes first ('/' sorts before '0').
    const parens = '10.1016/s0309-1740(02)00328-5';
    const quote = "10.1/o'brien";
    const rec = (doi: string, id: string): OpenAlexRecord => ({
      id: `https://openalex.org/${id}`,
      doi: `https://doi.org/${doi}`,
      cited_by_count: 10,
    });
    writeCache(cacheWith({ [parens]: rec(parens, 'W1'), [quote]: rec(quote, 'W2') }));
    writeFileSync(choicesPath, '{}\n');
    // Returned in the reverse of sorted order, and neither cached record comes back.
    const records = [rec(parens, 'W4'), rec(quote, 'W3')];
    const { err } = await run(records, [parens, quote]);
    expect(err, 'a change of record must stop the refresh').toBeInstanceOf(Error);
    const message = String(err);
    expect(message).toContain(
      `  ${quote} [record changed]: https://openalex.org/W2 (cited by 10, 0 references) -> ` +
        'https://openalex.org/W3 (cited by 10, 0 references)\n' +
        `  ${parens} [record changed]: https://openalex.org/W1 (cited by 10, 0 references) -> ` +
        'https://openalex.org/W4 (cited by 10, 0 references)',
    );
    const lines = message.split('\n');
    const jsonLines = lines.filter((l) => l.startsWith('    "'));
    expect(
      jsonLines.map((l) => JSON.parse(`{${l}}`) as Record<string, string>),
      'each blocked DOI, sorted, needs a line naming the new record and one naming the cached record',
    ).toEqual([
      { [quote]: 'https://openalex.org/W3' },
      { [quote]: 'https://openalex.org/W2' },
      { [parens]: 'https://openalex.org/W4' },
      { [parens]: 'https://openalex.org/W1' },
    ]);
    for (const [doi, k] of [
      [quote, 0],
      [parens, 2],
    ] as const) {
      expect(lines[lines.indexOf(jsonLines[k]) - 1]).toBe(`  ${doi}, to keep the new record:`);
      expect(lines[lines.indexOf(jsonLines[k + 1]) - 1]).toBe(`  ${doi}, to keep the cached record:`);
    }

    // The new record for one, the cached record for the other, pasted as printed.
    writeFileSync(choicesPath, `{\n${jsonLines[0]},\n${jsonLines[3]}\n}\n`);
    const again = await run(records, [parens, quote]);
    expect(again.err, 'the printed lines, added to the choices file, must resolve the block').toBeNull();
    expect(readCache().works).toEqual({
      [parens]: entry(rec(parens, 'W1')),
      [quote]: entry(rec(quote, 'W3')),
    });
  });

  it('refuses a malformed choices file before sending any request, naming the file and each entry', async () => {
    const cases: Array<[string, string[]]> = [
      ['{ "10.1/dup": "W200", }', [`the choices file at ${choicesPath} is not valid JSON`]],
      ['["10.1/dup"]', [`the choices file at ${choicesPath} is not a JSON object`]],
      [
        '{\n' +
          '  "not-a-doi": "W1",\n' +
          '  "https://doi.org/10.1/A": "W2",\n' +
          '  "10.1/count": 123,\n' +
          '  "10.1/author": "https://openalex.org/A5",\n' +
          '  "10.1/twice": "W3",\n' +
          '  "10.1/twice": "W4",\n' +
          '  "10.1/q\\u0027s": "W5",\n' +
          '  "10.1/q\'s": "W6"\n' +
          '}\n',
        [
          `the choices file at ${choicesPath} has entries the refresh cannot use, so it stops before sending any request:`,
          '  "not-a-doi" is not a DOI',
          '  "https://doi.org/10.1/A" is not written as a bare lowercase DOI; write it "10.1/a"',
          '  "10.1/count": 123 is not an OpenAlex work id; write it https://openalex.org/W<digits>',
          '  "10.1/author": "https://openalex.org/A5" is not an OpenAlex work id',
          '  "10.1/twice" is listed 2 times; keep the one line naming the record checked',
          '  "10.1/q\'s" is listed 2 times',
        ],
      ],
      // Both of a blocked DOI's printed lines pasted, every entry well formed on its own:
      // JSON.parse would keep the second line and choose the cached record unseen.
      [
        '{\n  "10.1/dup": "https://openalex.org/W300",\n  "10.1/dup": "https://openalex.org/W200"\n}\n',
        ['  "10.1/dup" is listed 2 times; keep the one line naming the record checked'],
      ],
    ];
    for (const [text, problems] of cases) {
      writeCache(cacheWith({ '10.1/dup': work }));
      writeFileSync(choicesPath, text);
      const before = readFileSync(cachePath, 'utf-8');
      const { err, urls } = await run([work], ['10.1/dup']);
      expect(err, `a choices file reading ${JSON.stringify(text)} must stop the run`).toBeInstanceOf(Error);
      for (const problem of problems) {
        expect(String(err), `the message must name: ${problem}`).toContain(problem);
      }
      expect(urls, 'no request may be sent before the choices file is read and refused').toEqual([]);
      expect(readFileSync(cachePath, 'utf-8'), 'nothing may be written').toBe(before);
    }
  });

  it('reads the arguments and the cache file before sending any request', async () => {
    writeFileSync(choicesPath, '{}\n');
    const unknown = await run([work], ['10.1/dup'], ['--accept-change=10.1/dup']);
    expect(String(unknown.err)).toContain('unknown argument: --accept-change=10.1/dup');
    expect(unknown.urls, 'no request may be sent past an unknown argument').toEqual([]);

    const missing = await run([work], ['10.1/dup']);
    expect(String(missing.err)).toContain(`no cache file at ${cachePath}`);
    expect(missing.urls, 'no request may be sent with no cache file to compare against').toEqual([]);

    const allowed = await run([work], ['10.1/dup'], ['--no-previous-cache']);
    expect(allowed.err, '--no-previous-cache runs without a cache file').toBeNull();
    expect(allowed.urls).toHaveLength(1);
    expect(readCache()).toEqual({ generatedAt: '2026-02-01T00:00:00.000Z', works: { '10.1/dup': entry(work) } });
    expect(allowed.out).toContain('fetch:citations — wrote citation-cache.json (1 works). Run `pnpm parse` to regenerate graph.json.');
  });
});

describe('compareRecords', () => {
  const base: CitationCacheWork = {
    openalexId: '',
    referencedWorks: [],
    citedByCount: 5,
    isOa: null,
    license: null,
  };

  it('puts the most-cited first, and a record with no count after one counted at zero', () => {
    const many = { ...base, openalexId: 'https://openalex.org/W3', citedByCount: 40 };
    const zero = { ...base, openalexId: 'https://openalex.org/W1', citedByCount: 0 };
    const unknown = { ...base, openalexId: 'https://openalex.org/W2', citedByCount: null };
    expect([unknown, zero, many].sort(compareRecords)).toEqual([many, zero, unknown]);
  });

  it('breaks a tie on the longer reference list, then on the lower OpenAlex id by number', () => {
    const refs = { ...base, openalexId: 'https://openalex.org/W300', referencedWorks: ['W9'] };
    const w20 = { ...base, openalexId: 'https://openalex.org/W20' };
    const w100 = { ...base, openalexId: 'https://openalex.org/W100' };
    // "W100" sorts before "W20" as text, so this also checks the ids compare as numbers.
    expect([w100, w20, refs].sort(compareRecords)).toEqual([refs, w20, w100]);
    expect([refs, w100, w20].sort(compareRecords)).toEqual([refs, w20, w100]);
  });

  it('stays a total order when some ids do not end in W and digits', () => {
    // W20 < W100 by number, but "W100" < "W15x" < "W20" as text: comparing a pair by
    // number only when both parse would make these three a cycle.
    const ids = [
      'https://openalex.org/W20',
      'https://openalex.org/W15x',
      'not-an-openalex-id',
      'https://openalex.org/W100',
      'https://openalex.org/W3',
    ];
    const recs = ids.map((openalexId) => ({ ...base, openalexId }));
    for (const a of recs) {
      for (const b of recs) {
        const ab = Math.sign(compareRecords(a, b));
        const ba = Math.sign(compareRecords(b, a));
        expect(ab + ba, `antisymmetric for ${a.openalexId} and ${b.openalexId}`).toBe(0);
        expect(ab === 0, `0 only for the same id: ${a.openalexId}, ${b.openalexId}`).toBe(a === b);
        for (const c of recs) {
          if (compareRecords(a, b) < 0 && compareRecords(b, c) < 0) {
            expect(
              compareRecords(a, c),
              `${a.openalexId} < ${b.openalexId} < ${c.openalexId} must give ${a.openalexId} < ${c.openalexId}`,
            ).toBeLessThan(0);
          }
        }
      }
    }
    const order = [
      'https://openalex.org/W3',
      'https://openalex.org/W20',
      'https://openalex.org/W100',
      'https://openalex.org/W15x',
      'not-an-openalex-id',
    ];
    expect([...recs].sort(compareRecords).map((r) => r.openalexId)).toEqual(order);
    expect([...recs].reverse().sort(compareRecords).map((r) => r.openalexId)).toEqual(order);
  });
});

describe('refreshChanges', () => {
  const summary = (c: ReturnType<typeof refreshChanges>[number]) => [
    c.doi,
    c.recordChanged,
    c.countFell,
    c.before.citedByCount,
    c.after.citedByCount,
  ];

  it('reports a fall of at least 5 to under half the old count, and nothing smaller', () => {
    const previous = cacheOf({ '10.1/a': 74, '10.1/b': 10, '10.1/c': 100, '10.1/d': 4, '10.1/e': 10 });
    const next = cacheOf({ '10.1/a': 2, '10.1/b': 4, '10.1/c': 60, '10.1/d': 0, '10.1/e': 5, '10.1/new': 0 });
    // c falls by 40 but keeps more than half; d falls to zero but by only 4; e lands on
    // exactly half; new has nothing to compare against.
    expect(refreshChanges(previous, next.works).map(summary)).toEqual([
      ['10.1/a', false, true, 74, 2],
      ['10.1/b', false, true, 10, 4],
    ]);
  });

  it('reports any change of record whatever the counts, but not a second spelling of one id', () => {
    const previous = cacheOf(
      { '10.1/a': 41, '10.1/b': 7 },
      { '10.1/a': 'https://openalex.org/W500', '10.1/b': 'https://openalex.org/W7' },
    );
    const next = cacheOf({ '10.1/a': 43, '10.1/b': 9 }, { '10.1/a': 'https://openalex.org/W501', '10.1/b': 'W7' });
    expect(refreshChanges(previous, next.works).map(summary)).toEqual([['10.1/a', true, false, 41, 43]]);
  });

  it('reports nothing without a previous cache', () => {
    expect(refreshChanges(null, cacheOf({ '10.1/a': 2 }).works)).toEqual([]);
  });
});

describe('loadPreviousCache', () => {
  let dir = '';
  let path = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'caail-fetch-citations-'));
    path = join(dir, 'citation-cache.json');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const valid: CitationCache = {
    generatedAt: '2026-01-01T00:00:00.000Z',
    works: { '10.1/dup': entry(work) },
  };

  it('reads a valid cache file', () => {
    writeFileSync(path, JSON.stringify(valid));
    expect(loadPreviousCache(path)).toEqual(valid);
  });

  it('refuses a file that is not JSON, naming the file and how to restore it', () => {
    writeFileSync(path, '{ "generatedAt": ');
    const err = thrown(() => loadPreviousCache(path));
    expect(err, 'a broken cache file must stop the run').toBeInstanceOf(Error);
    expect(String(err), 'the message must name the file and say it is not JSON').toContain(
      `the cache file at ${path} is not valid JSON`,
    );
    expect(String(err), 'the message must say how to restore the file').toContain(RESTORE);
  });

  it('refuses JSON that is not a citation cache, naming the file, the field and how to restore it', () => {
    writeFileSync(
      path,
      JSON.stringify({ generatedAt: 'x', works: { '10.1/a': { openalexId: '', referencedWorks: [] } } }),
    );
    const err = thrown(() => loadPreviousCache(path));
    expect(err, 'a cache file that fails the schema must stop the run').toBeInstanceOf(Error);
    expect(String(err), 'the message must name the file and the field').toContain(
      `the cache file at ${path} is not a valid citation cache (works.10.1/a.openalexId:`,
    );
    expect(String(err), 'the message must say how to restore the file').toContain(RESTORE);
  });

  it('refuses a missing file unless --no-previous-cache is given', () => {
    const err = thrown(() => loadPreviousCache(path));
    expect(err, 'a missing cache must not switch the guards off silently').toBeInstanceOf(Error);
    expect(String(err)).toContain(`no cache file at ${path}`);
    expect(String(err)).toContain('--no-previous-cache');
    expect(String(err)).toContain(RESTORE);
  });

  it('runs without a file under --no-previous-cache, and says so loudly', () => {
    const warnings: string[] = [];
    expect(loadPreviousCache(path, { allowMissing: true, warn: (m) => warnings.push(m) })).toBeNull();
    expect(warnings).toEqual([
      expect.stringContaining(`WARNING: no cache file at ${path} and --no-previous-cache is set`),
    ]);
  });

  it('refuses --no-previous-cache beside a cache file that exists', () => {
    writeFileSync(path, JSON.stringify(valid));
    const err = thrown(() => loadPreviousCache(path, { allowMissing: true }));
    expect(err, 'the flag must not switch the guards off while a cache file exists').toBeInstanceOf(Error);
    expect(String(err)).toContain(`--no-previous-cache is set but a cache file exists at ${path}`);
  });
});

describe('writeCitationCache', () => {
  let dir = '';
  let path = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'caail-fetch-citations-'));
    path = join(dir, 'citation-cache.json');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('writes a valid cache as serializeCitationCache renders it', () => {
    const cache: CitationCache = {
      generatedAt: '2026-01-01T00:00:00.000Z',
      works: { '10.1/dup': entry(work) },
    };
    writeCitationCache(cache, path);
    expect(readFileSync(path, 'utf-8')).toBe(serializeCitationCache(cache));
  });

  it('refuses a cache that fails the schema, naming the field, and leaves the file as it was', () => {
    writeFileSync(path, 'the file before\n');
    // fetchCitationCache refuses a record like this as it reads it, so the cache is built
    // by hand to reach this last check.
    const cache: CitationCache = {
      generatedAt: '2026-01-01T00:00:00.000Z',
      works: { '10.1/dup': { ...entry(work), openalexId: '' } },
    };
    const err = thrown(() => writeCitationCache(cache, path));
    expect(err, 'a cache that fails CitationCacheSchema must not be written').toBeInstanceOf(Error);
    expect(String(err), 'the message must name the field at fault').toContain(
      'the refreshed cache is not a valid citation cache (works.10.1/dup.openalexId:',
    );
    expect(readFileSync(path, 'utf-8'), 'nothing may be written on a refusal').toBe('the file before\n');
  });
});
