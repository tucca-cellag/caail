/**
 * fetch-citations.test.ts: the OpenAlex lookups behind citation-cache.json, against a
 * stubbed network. Nothing here contacts OpenAlex.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, it, expect } from 'vitest';

import { doiKey, type CitationCache, type CitationCacheWork } from './citations.js';
import {
  compareRecords,
  fetchCitationCache,
  loadPreviousCache,
  parseArgs,
  refreshChanges,
  serializeCitationCache,
  writeCitationCache,
  type FetchLike,
} from './fetch-citations.js';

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

/**
 * A stand-in for OpenAlex's works endpoint over a fixed set of records. It answers a
 * `doi:` OR-filter with every matching record in the order given, cut to the page size
 * the request asked for, and reports the full number of matches in `meta.count`, as
 * OpenAlex does. Records every URL asked.
 */
function openAlex(records: OpenAlexRecord[]) {
  const urls: string[] = [];
  const fetchImpl: FetchLike = async (url) => {
    urls.push(url);
    const params = new URL(url).searchParams;
    const wanted = new Set((params.get('filter') ?? '').replace(/^doi:/, '').split('|'));
    const matches = records.filter((r) => wanted.has(doiKey(r.doi) ?? ''));
    const perPage = Number(params.get('per-page') ?? 25);
    return ok({ meta: { count: matches.length }, results: matches.slice(0, perPage) });
  };
  return { urls, fetchImpl };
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

  it('fails the refresh when the same record\'s count falls sharply against the cache file on disk', async () => {
    const previous: CitationCache = {
      generatedAt: '2026-01-01T00:00:00.000Z',
      works: { '10.1/dup': entry(work) },
    };
    const { fetchImpl } = openAlex([{ ...work, cited_by_count: 2 }]);
    const err = await rejection(fetchCitationCache(['10.1/dup'], { fetchImpl, delayMs: 0, previous }));
    expect(err, 'a fall from 74 to 2 must stop the refresh before anything is written').toBeInstanceOf(Error);
    expect(String(err)).toContain(
      '10.1/dup [count fell sharply]: ' +
        'https://openalex.org/W200 (cited by 74, 1 reference) -> https://openalex.org/W200 (cited by 2, 1 reference)',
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
    expect(String(err)).toContain("  --accept-change='10.1/flip'  --keep-previous='10.1/flip'");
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

  it('lets a change through for a DOI named in acceptChanges, and logs it', async () => {
    const previous: CitationCache = {
      generatedAt: '2026-01-01T00:00:00.000Z',
      works: { '10.1/dup': entry(work) },
    };
    const { fetchImpl } = openAlex([stub]);
    const logs: string[] = [];
    const cache = await fetchCitationCache(['10.1/dup'], {
      fetchImpl,
      delayMs: 0,
      log: (m) => logs.push(m),
      previous,
      acceptChanges: new Set(['10.1/dup']),
    });
    expect(cache.works).toEqual({ '10.1/dup': entry(stub) });
    expect(logs).toContain(
      'accepted by --accept-change:\n  10.1/dup [record changed; count fell sharply]: ' +
        'https://openalex.org/W200 (cited by 74, 1 reference) -> https://openalex.org/W100 (cited by 2, 2 references)',
    );
  });

  it('keeps the cached record for a changed DOI named in keepPrevious, and logs it', async () => {
    const previous: CitationCache = {
      generatedAt: '2026-01-01T00:00:00.000Z',
      works: { '10.1/dup': entry(work) },
    };
    const { fetchImpl } = openAlex([stub]);
    const logs: string[] = [];
    const cache = await fetchCitationCache(['10.1/dup'], {
      fetchImpl,
      delayMs: 0,
      log: (m) => logs.push(m),
      previous,
      keepPrevious: new Set(['10.1/dup']),
    });
    expect(cache.works, 'a change turned down by --keep-previous must leave the cached record').toEqual({
      '10.1/dup': entry(work),
    });
    expect(logs).toContain(
      'turned down by --keep-previous, so the cached record is kept:\n  10.1/dup [record changed; count fell sharply]: ' +
        'https://openalex.org/W200 (cited by 74, 1 reference) -> https://openalex.org/W100 (cited by 2, 2 references)',
    );
  });
});

describe('the flags printed for a blocked change', () => {
  // Parentheses, as some cached DOIs carry, and a single quote: neither survives a shell
  // unquoted. Sorted, the quoted DOI comes first ('/' sorts before '0').
  const parens = '10.1016/s0309-1740(02)00328-5';
  const quote = "10.1/o'brien";
  const rec = (doi: string, id: string): OpenAlexRecord => ({
    id: `https://openalex.org/${id}`,
    doi: `https://doi.org/${doi}`,
    cited_by_count: 10,
  });

  /** The flag lines of the error a refresh throws when both DOIs change record. */
  async function flagLines(): Promise<string[]> {
    const previous: CitationCache = {
      generatedAt: '2026-01-01T00:00:00.000Z',
      works: { [parens]: entry(rec(parens, 'W1')), [quote]: entry(rec(quote, 'W2')) },
    };
    // Returned in the reverse of sorted order, so the listing has to sort them.
    const { fetchImpl } = openAlex([rec(parens, 'W4'), rec(quote, 'W3')]);
    const err = await rejection(fetchCitationCache([parens, quote], { fetchImpl, delayMs: 0, previous }));
    expect(err, 'a change of record must stop the refresh').toBeInstanceOf(Error);
    return String(err)
      .split('\n')
      .filter((l) => l.startsWith('  --'));
  }

  it('lists each blocked DOI, sorted, with both flags single-quoted', async () => {
    expect(await flagLines(), 'each blocked DOI needs its two flags, ready to paste').toEqual([
      `  --accept-change='10.1/o'\\''brien'  --keep-previous='10.1/o'\\''brien'`,
      `  --accept-change='10.1016/s0309-1740(02)00328-5'  --keep-previous='10.1016/s0309-1740(02)00328-5'`,
    ]);
  });

  it('prints flags that bash, zsh and fish read back as the DOI, and parseArgs accepts', async () => {
    const flags = (await flagLines()).join(' ');
    const shells: Array<[string, string[]]> = [
      ['bash', ['--norc', '--noprofile', '-c']],
      ['zsh', ['-f', '-c']],
      ['fish', ['--no-config', '-c']],
    ];
    for (const [shell, args] of shells) {
      const run = spawnSync(shell, [...args, `printf '%s\\n' ${flags}`], { encoding: 'utf-8' });
      // bash is required; zsh and fish are checked wherever they are installed.
      if (shell !== 'bash' && (run.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') continue;
      expect(run.error, `${shell} must start`).toBeUndefined();
      expect(run.status, `${shell} must read the flags without error: ${run.stderr}`).toBe(0);
      expect(run.stdout.split('\n').filter(Boolean), `${shell} must read each flag back exactly`).toEqual([
        `--accept-change=${quote}`,
        `--keep-previous=${quote}`,
        `--accept-change=${parens}`,
        `--keep-previous=${parens}`,
      ]);
    }
    expect(parseArgs([`--accept-change=${quote}`, `--keep-previous=${parens}`])).toEqual({
      acceptChanges: new Set([quote]),
      keepPrevious: new Set([parens]),
      noPreviousCache: false,
    });
  });
});

describe('a record OpenAlex returns with no id', () => {
  // The CLI always passes the cache file on disk as `previous`, so these do too.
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

describe('the warning for a DOI flag that matched no change', () => {
  it('warns when an accepted DOI matched no change, and names it', async () => {
    const previous: CitationCache = {
      generatedAt: '2026-01-01T00:00:00.000Z',
      works: { '10.1/dup': entry(work) },
    };
    const { fetchImpl } = openAlex([stub]);
    const logs: string[] = [];
    await fetchCitationCache(['10.1/dup'], {
      fetchImpl,
      delayMs: 0,
      log: (m) => logs.push(m),
      previous,
      acceptChanges: new Set(['10.1/dup', '10.1/no-change', '10.1/also-none']),
    });
    expect(logs, 'an --accept-change that matched nothing must be named, not dropped').toContain(
      'WARNING: --accept-change names DOI(s) with no change to accept, so it did nothing ' +
        'for them: 10.1/also-none 10.1/no-change',
    );
  });

  it('warns the same way when a --keep-previous DOI matched no change', async () => {
    const previous: CitationCache = {
      generatedAt: '2026-01-01T00:00:00.000Z',
      works: { '10.1/dup': entry(work) },
    };
    const { fetchImpl } = openAlex([work]);
    const logs: string[] = [];
    await fetchCitationCache(['10.1/dup'], {
      fetchImpl,
      delayMs: 0,
      log: (m) => logs.push(m),
      previous,
      keepPrevious: new Set(['10.1/dup', '10.1/not-requested']),
    });
    expect(logs, 'a --keep-previous that matched nothing must be named, not dropped').toContain(
      'WARNING: --keep-previous names DOI(s) with no change to turn down, so it did nothing ' +
        'for them: 10.1/dup 10.1/not-requested',
    );
  });
});

describe('parseArgs', () => {
  it('reads every form it knows, and skips a lone --', () => {
    expect(parseArgs([])).toEqual({ acceptChanges: new Set(), keepPrevious: new Set(), noPreviousCache: false });
    expect(
      parseArgs([
        '--',
        '--accept-change=https://doi.org/10.1/A',
        '--accept-change=10.1/b',
        '--keep-previous=https://doi.org/10.1/C',
        '--keep-previous=10.1/d',
        '--no-previous-cache',
      ]),
    ).toEqual({
      acceptChanges: new Set(['10.1/a', '10.1/b']),
      keepPrevious: new Set(['10.1/c', '10.1/d']),
      noPreviousCache: true,
    });
  });

  it('refuses unknown arguments and malformed forms, naming each one', () => {
    const err = thrown(() =>
      parseArgs([
        '--accept-change',
        '10.1/space-separated',
        '--accept-change=',
        '--accept-change=not-a-doi',
        '--keep-previous',
        '--keep-previous=',
        '--keep-previous=not-a-doi',
        '--no-previous-cache=yes',
        '--accept-drop=10.1/y',
      ]),
    );
    expect(err, 'malformed and unknown arguments must stop the run, not be ignored').toBeInstanceOf(Error);
    const message = String(err);
    for (const problem of [
      '--accept-change needs a DOI, written --accept-change=<doi> with no space',
      'unknown argument: 10.1/space-separated',
      '--accept-change= has an empty value',
      '--accept-change=not-a-doi does not name a DOI',
      '--keep-previous needs a DOI, written --keep-previous=<doi> with no space',
      '--keep-previous= has an empty value; write --keep-previous=<doi>',
      '--keep-previous=not-a-doi does not name a DOI',
      '--no-previous-cache takes no value: --no-previous-cache=yes',
      'unknown argument: --accept-drop=10.1/y',
      'usage: pnpm --dir site fetch:citations [--accept-change=<doi> ...] [--keep-previous=<doi> ...]',
    ]) {
      expect(message, `the message must name: ${problem}`).toContain(problem);
    }
  });

  it('refuses a DOI named by both --accept-change and --keep-previous, however it is spelled', () => {
    const err = thrown(() =>
      parseArgs(['--accept-change=10.1/both', '--keep-previous=https://doi.org/10.1/BOTH', '--keep-previous=10.1/one']),
    );
    expect(err, 'accepting and turning down one change at once must stop the run').toBeInstanceOf(Error);
    expect(String(err)).toContain('10.1/both is named by both --accept-change and --keep-previous; choose one');
    expect(String(err), 'a DOI named by one flag only is not a problem').not.toContain('10.1/one');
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
