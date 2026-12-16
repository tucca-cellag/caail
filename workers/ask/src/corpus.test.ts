/**
 * The corpus against the committed API it is built from, and each link against
 * the rule the site itself renders that page's ids by.
 *
 * Counts here are read from the API files, never typed: the corpus is held to
 * "one document per item the API serves", whatever that number is today.
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SITE_URL } from '../../../site/src/content/site-config.ts';
import { CAAIL_PAGES } from '../../../site/src/content/caail-pages.ts';
import { ghSlug } from '../../../site/src/lib/axis-links.ts';
import { editionAnchor as siteEditionAnchor } from '../../../site/src/lib/report-groups.ts';
import { siteSlug } from '../../../site/src/lib/heading-slug.ts';
import { ON_REQUEST_HEADING } from '../../../site/scripts/parser/datasets.ts';
import { speciesFromSearch, speciesOptions } from '../../../site/src/lib/species-filter.ts';
import { INVENTORY_ANCHOR, ON_REQUEST_ANCHOR, buildCorpus, clip, corpusDateOf, editionAnchor, rowSpecies, speciesLine, type ApiFiles } from './corpus.ts';
import { onRequestItemId, taxonomySlug, termItemId } from './ids.ts';
import { LINK_TRAILING } from './links.ts';
import { buildLookup, entryIdsOf } from './lookup.ts';
import { citedEntryIds } from './model.ts';

const apiFile = (name: string) => JSON.parse(readFileSync(new URL(`../../../site/public/api/${name}`, import.meta.url), 'utf8'));
const repoFile = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');

const api: ApiFiles = {
  index: apiFile('index.json'),
  catalog: apiFile('catalog.json'),
  papers: apiFile('papers.json'),
  datasets: apiFile('datasets.json'),
  taxonomy: apiFile('taxonomy.json'),
  reports: apiFile('reports.json'),
};
const corpus = buildCorpus(api);
const byId = new Map(corpus.map((entry) => [entry.id, entry]));
const ofKind = (kind: string) => corpus.filter((entry) => entry.kind === kind);

describe('one document per item the API serves', () => {
  const SERVED: [kind: string, served: () => number][] = [
    ['software', () => api.catalog.software.length],
    ['database', () => api.catalog.databases.length],
    ['paper', () => api.papers.references.length],
    ['dataset', () => api.datasets.entries.length + api.datasets.inventory.length],
    ['study', () => api.datasets.onRequest.length],
    ['term', () => Object.keys(api.taxonomy.definitions).length],
    ['report', () => api.reports.reports.length],
  ];

  it.each(SERVED)('%s', (kind, served) => {
    expect(ofKind(kind)).toHaveLength(served());
  });

  it('builds no kind the counts above do not check', () => {
    expect(new Set(corpus.map((entry) => entry.kind))).toEqual(new Set(SERVED.map(([kind]) => kind)));
  });

  it('uses the served ids where the API serves one', () => {
    for (const item of [...api.catalog.software, ...api.catalog.databases]) expect(byId.has(item.itemId)).toBe(true);
    for (const item of [...api.datasets.entries, ...api.datasets.inventory]) expect(byId.has(item.id)).toBe(true);
    for (const report of api.reports.reports) expect(byId.has(report.id)).toBe(true);
  });

  // A class page holds several species, so the page's name no longer says which animal a dataset is about.
  it('says which species a dataset is about, and says nothing where none is recorded', () => {
    const all = [...api.datasets.entries, ...api.datasets.inventory];
    const named = all.filter((item) => item.species.length > 0);
    expect(named.length).toBeGreaterThan(0);
    expect(named.length).toBeLessThan(all.length);
    for (const item of named) expect(byId.get(item.id)?.text, item.id).toContain(`\n${speciesLine(item.species, api.datasets.species)}\n`);
    for (const item of all.filter((i) => i.species.length === 0)) expect(byId.get(item.id)?.text, item.id).not.toMatch(/^Species: /m);
  });

  // Round 3 of the species review: the line wrote the keys, and a key is never a query word.
  it('names each species by its block\'s names, not its key, and keeps a value the block has no entry for', () => {
    const block = { 'murine-model': { scientific: ['mus musculus'], common: ['house mouse', 'mouse'] }, fish: { scientific: [], common: ['fish'] } };
    expect(speciesLine(['murine-model'], block)).toBe('Species: house mouse, mouse, mus musculus.');
    expect(speciesLine(['fish', 'murine-model', 'goose'], block)).toBe('Species: fish; house mouse, mouse, mus musculus; goose.');
    expect(speciesLine(['constructor'], block)).toBe('Species: constructor.');
    expect(speciesLine([], block)).toBeNull();
    const mouse = api.datasets.entries.find((e) => e.species.includes('murine-model'));
    expect(mouse, 'a dataset about mice').toBeDefined();
    expect(byId.get(mouse!.id)?.text).toMatch(/^Species: .*\bmus musculus\b/m);
    expect(byId.get(mouse!.id)?.text).not.toContain('murine-model');
  });

  // Nothing rebuilds a catalog id from its slug: a served id of any form is kept.
  it('keeps a catalog entry\'s served itemId', () => {
    const [first, ...rest] = api.catalog.software;
    const served = buildCorpus({ ...api, catalog: { ...api.catalog, software: [{ ...first, itemId: 'sw:served-id' }, ...rest] } });
    expect(served.find((entry) => entry.id === 'sw:served-id')?.link).toBe(`${SITE_URL}software/#${first.slug}`);
    expect(served.some((entry) => entry.id === first.itemId)).toBe(false);
  });

  it('names every document and starts its text with the name', () => {
    for (const entry of corpus) {
      expect(entry.name.length).toBeGreaterThan(0);
      expect(entry.text.startsWith(entry.name)).toBe(true);
    }
  });

  it('records the corpus date every file shares', () => {
    expect(corpusDateOf(api)).toBe(api.index.corpusDate);
  });

  it('refuses files from two different parses', () => {
    expect(() => corpusDateOf({ ...api, reports: { ...api.reports, corpusDate: '1999-01-01' } })).toThrow(/reports is dated 1999-01-01/);
  });

  // citedEntryIds maps a cited link to one entry, so no two entries may have
  // links it reads as the same, even when their ids differ.
  it('refuses two entries whose links name the same thing', () => {
    const [first, ...rest] = api.datasets.entries;
    const twin = { ...first, id: `${first.id}-twin` };
    expect(() => buildCorpus({ ...api, datasets: { ...api.datasets, entries: [first, twin, ...rest] } })).toThrow(
      /have links that name the same entry/,
    );
  });

  // The answer reader strips sentence punctuation and emphasis from the end of a
  // link (LINK_TRAILING), so a link ending in one could never be counted.
  it.each([
    ['an underscore', 'tool_'],
    ['a full stop', 'tool.'],
  ])('refuses a link ending in %s, which the answer reader strips', (_label, slug) => {
    const [first, ...rest] = api.catalog.software;
    const built = () => buildCorpus({ ...api, catalog: { ...api.catalog, software: [{ ...first, slug }, ...rest] } });
    expect(built).toThrow(new RegExp(`software/#tool\\${slug.at(-1)} ends in .*, which an answer's reader strips`));
  });

  it('builds today\'s corpus with every link counted when cited bare at a sentence end', () => {
    for (const entry of corpus) {
      expect(LINK_TRAILING.has(entry.link.at(-1) ?? ''), entry.link).toBe(false);
      expect(citedEntryIds(`See ${entry.link}.`, [entry]), entry.link).toEqual([entry.id]);
    }
  });

  it('refuses a duplicate id', () => {
    const twice = { ...api, reports: { ...api.reports, reports: [api.reports.reports[0], api.reports.reports[0]] } };
    expect(() => buildCorpus(twice)).toThrow(/two items share the id/);
  });
});

/**
 * An inventory row's document says what CAAIL holds about its data, as the row
 * does: a repository deposit (and where), a supplementary results table, or
 * data not yet public. Rows are chosen from the API by their status, never by
 * id, so the checks follow the data.
 */
describe('an inventory row says where its data are', () => {
  const rows = api.datasets.inventory;
  const textOf = (id: string) => byId.get(id)?.text ?? '';
  const dataLines = (id: string) => textOf(id).split('\n').filter((line) => line.startsWith('Data: '));
  const first = (test: (row: (typeof rows)[number]) => boolean) => {
    const row = rows.find(test);
    if (!row) throw new Error('the API has no inventory row of this kind any more; point this test at another');
    return row;
  };

  it('gives every row exactly one Data line', () => {
    for (const row of rows) expect(dataLines(row.id), row.id).toHaveLength(1);
  });

  it('says a deposit with an accession is deposited, and names the accession', () => {
    const row = first((r) => r.dataStatus === 'deposit' && r.accession !== null);
    expect(dataLines(row.id)[0]).toMatch(/^Data: deposited in a repository/);
    expect(dataLines(row.id)[0]).toContain(row.accession as string);
  });

  it('names a deposit hosted under a DOI by that DOI', () => {
    const row = first((r) => r.dataStatus === 'deposit' && r.accession === null && r.dataDoi !== null);
    expect(dataLines(row.id)[0]).toMatch(/^Data: deposited in a repository/);
    expect(dataLines(row.id)[0]).toContain(row.dataDoi as string);
  });

  it('names a deposit with neither accession nor DOI by its URL', () => {
    const row = first((r) => r.dataStatus === 'deposit' && r.accession === null && r.dataDoi === null);
    expect(dataLines(row.id)[0]).toContain(row.dataUrl as string);
  });

  it('says a supplementary row has no repository deposit', () => {
    const row = first((r) => r.dataStatus === 'supplementary');
    expect(dataLines(row.id)[0]).toMatch(/supplementary files/);
    expect(textOf(row.id)).not.toMatch(/deposited in a repository/);
  });

  // Every unavailable row, not the first: a row can be unavailable under a dated
  // embargo or because its repository lists it as not released with no date,
  // so the Data line may claim only what holds for both. Only the Data line is
  // checked: the description is curated prose, and may well say where the data
  // are deposited (one already does), which is the row's to say.
  it('says every unavailable row is not yet public, and nothing more, and keeps what its description says about its release', () => {
    const unavailable = rows.filter((r) => r.dataStatus === 'unavailable');
    expect(unavailable.length).toBeGreaterThan(0);
    for (const row of unavailable) {
      expect(dataLines(row.id), row.id).toEqual(['Data: not yet public; the description says what is known about its release.']);
      expect(dataLines(row.id)[0], row.id).not.toMatch(/embargo|lifts|deposit/i);
      // The description is where the row says what is known about its release, so none of it is cut.
      const description = (row.columns.Description ?? '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*]/g, '').replace(/\s+/g, ' ').trim();
      expect(textOf(row.id), row.id).toContain(description);
    }
  });

  // A SuperSeries row's SubSeries are deposits of their own, named nowhere else
  // when they have no row; the row's document names each one.
  it('names every SubSeries accession in its SuperSeries row', () => {
    const superseries = rows.filter((row) => row.subseries.length > 0);
    expect(superseries.length).toBeGreaterThan(0);
    for (const row of superseries) {
      for (const member of row.subseries) expect(textOf(row.id), row.id).toContain(member.accession);
    }
  });

  // An empty cell is written as a lone dash, in every column. None reaches a
  // document: not as a host name in the Data line, nor as a description.
  it('leaves out a Data or Description cell that is only the empty-cell dash', () => {
    const [template] = rows;
    const empty = '\u2014';
    const row = {
      ...template,
      id: 'ds:empty-cells',
      columns: { ...template.columns, Data: empty, Description: empty },
      dataStatus: 'deposit',
      accession: null,
      dataDoi: null,
      dataUrl: 'https://zenodo.org/records/1',
      subseries: [],
    };
    const built = buildCorpus({ ...api, datasets: { ...api.datasets, inventory: [row] } });
    const text = built.find((entry) => entry.id === row.id)?.text ?? '';

    expect(text).not.toContain(empty);
    expect(text).toContain('Data: deposited in a repository, https://zenodo.org/records/1.');
    expect(text).not.toMatch(/^Description:/m);
  });

  it('calls no row a deposit for being in the inventory', () => {
    for (const row of rows) expect(textOf(row.id)).not.toMatch(/a deposit in the data inventory/);
  });
});

describe('every link is a site page that names its entry', () => {
  const docsPage = (route: string) => existsSync(new URL(`../../../site/src/content/docs/${route}.mdx`, import.meta.url));
  const routeOf = (link: string) => new URL(link).pathname.replace(/^\/|\/$/g, '');

  it('is absolute, on the site, and unique to its entry', () => {
    for (const entry of corpus) expect(entry.link.startsWith(SITE_URL)).toBe(true);
    expect(new Set(corpus.map((entry) => entry.link)).size).toBe(corpus.length);
  });

  it('points at a page the site renders', () => {
    for (const entry of corpus) {
      const route = routeOf(entry.link);
      expect(docsPage(route) || CAAIL_PAGES.byId(route) !== undefined, `${entry.id}: /${route}/`).toBe(true);
    }
  });

  it('puts a catalog entry at its card, whose id is its slug', () => {
    for (const item of api.catalog.software) expect(byId.get(item.itemId)?.link).toBe(`${SITE_URL}software/#${item.slug}`);
    for (const item of api.catalog.databases) expect(byId.get(item.itemId)?.link).toBe(`${SITE_URL}databases/#${item.slug}`);
  });

  it('puts a dataset entry at its card, on the page the site routes it to', () => {
    for (const entry of api.datasets.entries) {
      const route = CAAIL_PAGES.idForSourcePath(`Datasets/${entry.page}`);
      expect(byId.get(entry.id)?.link).toBe(`${SITE_URL}${route}/#${entry.anchor}`);
    }
  });

  it('puts an inventory row and a study on request at their sections, the ids their headings render', () => {
    expect(siteSlug('Complete data inventory')).toBe(INVENTORY_ANCHOR);
    expect(siteSlug(ON_REQUEST_HEADING)).toBe(ON_REQUEST_ANCHOR);
    for (const page of new Set(api.datasets.inventory.map((row) => row.page))) {
      expect(repoFile(`Datasets/${page}.md`)).toMatch(/^## Complete data inventory$/m);
    }
    for (const page of new Set(api.datasets.onRequest.map((study) => study.page))) {
      expect(repoFile(`Datasets/${page}.md`)).toMatch(new RegExp(`^## ${ON_REQUEST_HEADING}$`, 'm'));
    }
    for (const row of api.datasets.inventory) {
      const route = CAAIL_PAGES.idForSourcePath(`Datasets/${row.page}`);
      const species = rowSpecies(row, api.datasets.species);
      const filter = species === null ? '' : `&species=${encodeURIComponent(species)}`;
      expect(byId.get(row.id)?.link).toBe(`${SITE_URL}${route}/?item=${row.id}${filter}#${INVENTORY_ANCHOR}`);
    }
  });

  // Round 9 of the species review: a cited row opened its whole class page, where the old species page held only its
  // animal's rows. The species its link names is held to the page's own reader, so the page applies it.
  it('opens a row\'s class page filtered to its species, as the page reads the link', () => {
    let filtered = 0;
    for (const row of api.datasets.inventory) {
      const species = rowSpecies(row, api.datasets.species);
      if (species === null) continue;
      filtered += 1;
      const options = speciesOptions(api.datasets.inventory.filter((r) => r.page === row.page).map((r) => r.species));
      expect(speciesFromSearch(new URL(byId.get(row.id)!.link).search, options), row.id).toBe(species);
    }
    expect(filtered).toBeGreaterThan(0);
  });

  it.each([
    ['one species of its page', 'Mammals', ['cow'], 'cow'],
    ['one species of its page, beside one of another page', 'Mammals', ['cow', 'chicken'], 'cow'],
    ['two species of its page', 'Mammals', ['cow', 'pig'], null],
    ['only its page\'s group', 'Fish', ['fish'], null],
    ['its page\'s group and one species', 'Fish', ['fish', 'atlantic salmon'], 'atlantic salmon'],
    ['a value with no entry', 'Mammals', ['deer'], null],
  ])('filters a row listing %s', (_label, page, species, expected) => {
    expect(rowSpecies({ page, species }, api.datasets.species)).toBe(expected);
  });

  it('writes a species with a space so the link stays whole', () => {
    const row = { ...api.datasets.inventory.find((r) => r.page === 'Fish')!, species: ['fish', 'atlantic salmon'] };
    const inventory = api.datasets.inventory.map((r) => (r.id === row.id ? row : r));
    const built = buildCorpus({ ...api, datasets: { ...api.datasets, inventory } });
    expect(built.find((entry) => entry.id === row.id)?.link).toContain('&species=atlantic%20salmon#');
  });

  it('anchors a taxonomy term as the site anchors it', () => {
    for (const label of Object.keys(api.taxonomy.definitions)) {
      expect(taxonomySlug(label)).toBe(ghSlug(label));
    }
    for (const entry of ofKind('term')) expect(entry.link).toMatch(new RegExp(`^${SITE_URL}taxonomy/#`));
  });

  it('anchors a field report edition as its card does', () => {
    for (const report of api.reports.reports) {
      expect(editionAnchor(report.id)).toBe(siteEditionAnchor(report.id));
      expect(byId.get(report.id)?.link).toBe(`${SITE_URL}field-reports/#${siteEditionAnchor(report.id)}`);
    }
  });

  // A study on request is named by its DOI, and DOIs may carry parentheses and
  // semicolons, which would end a Markdown link early. Its item is
  // percent-encoded in the link, so the link stays whole and still names it.
  it('builds a link for a study whose DOI carries parentheses and a semicolon, and counts it as cited', () => {
    const doi = '10.1016/S0168-1605(24)00001-2;V2';
    const [first, ...rest] = api.datasets.onRequest;
    const built = buildCorpus({ ...api, datasets: { ...api.datasets, onRequest: [{ ...first, paperDoi: doi }, ...rest] } });
    const study = built.find((entry) => entry.id === `onrequest:${doi.toLowerCase()}`);

    expect(study).toBeDefined();
    const link = study?.link ?? '';
    expect(link).not.toMatch(/[();]/);
    expect(new URL(link).searchParams.get('item')).toBe(study?.id);
    expect(citedEntryIds(`Listed as [a study](${link}).`, built)).toEqual([study?.id]);
  });

  // The served statement is CAAIL's own one-line wording, so the document labels it
  // as CAAIL's summary rather than as the paper's own statement.
  it('labels a study\'s data availability as CAAIL\'s summary, never as the paper\'s statement', () => {
    expect(api.datasets.onRequest.length).toBeGreaterThan(0);
    for (const study of api.datasets.onRequest) {
      const text = byId.get(onRequestItemId(study.paperDoi!))?.text ?? '';
      expect(text).toContain(`Data availability (CAAIL's summary): ${study.statement}`);
      expect(text).not.toContain('Data availability statement');
    }
  });

  it('sends a paper to the explorer or the reviews shelf by whether it is in the matrix', () => {
    for (const ref of api.papers.references) {
      const page = ref.isPrimary ? 'papers/explorer' : 'papers/reviews';
      expect(byId.get(`paper:${ref.id}`)?.link).toBe(`${SITE_URL}${page}/?item=paper:${ref.id}`);
    }
  });
});

describe('the lookup and the corpus agree', () => {
  const files = {
    catalog: api.catalog,
    papersIndex: apiFile('papers-index.json'),
    datasets: api.datasets,
    reports: api.reports,
    taxonomy: api.taxonomy,
  };
  const lookup = buildLookup(files);

  // The Worker drops any vector outside this set, so it has to be exactly the
  // corpus: an id missing from it would make an entry unreachable.
  it('knows exactly the ids the corpus holds, derived from the bundled files', () => {
    expect(entryIdsOf(files)).toEqual(new Set(corpus.map((entry) => entry.id)));
    for (const entry of corpus) expect(lookup.knows(entry.id), entry.id).toBe(true);
    expect(lookup.knows('paper:999999')).toBe(false);
  });

  // The lookup and entryIdsOf walk the files apart, each with its own id rules,
  // and retrieval drops in silence any named id entryIdsOf does not know. So
  // every id the lookup can return must be one it knows, and every entry but the
  // taxonomy terms, which are not boosted by name, one the lookup can return.
  it('can return exactly the ids entryIdsOf knows, but the taxonomy terms', () => {
    const known = entryIdsOf(files);
    const terms = new Set(Object.keys(files.taxonomy.definitions).map(termItemId));
    expect([...lookup.nameable].filter((id) => !known.has(id)), 'ids the lookup can return that entryIdsOf does not know').toEqual([]);
    expect([...known].filter((id) => !terms.has(id) && !lookup.nameable.has(id)), 'entries the lookup cannot return').toEqual([]);
  });

  // A lookup id the corpus does not hold would fetch nothing from the index, and
  // a corpus entry the lookup cannot name could never be boosted.
  it('finds a SuperSeries row by each of its SubSeries accessions', () => {
    for (const row of api.datasets.inventory) {
      for (const member of row.subseries) {
        expect(lookup.match(`Which dataset holds ${member.accession}?`), `${member.accession} under ${row.id}`).toContain(row.id);
      }
    }
  });

  it('names each entry but the taxonomy terms by its own name, and nothing the corpus lacks', () => {
    for (const entry of corpus) {
      const found = lookup.match(`Tell me about ${entry.name}.`);
      for (const id of found) expect(byId.has(id), `${id} is not in the corpus`).toBe(true);
      if (entry.kind === 'term') continue;
      expect(found, entry.id).toContain(entry.id);
    }
  });
});

describe('clip', () => {
  it('keeps short text whole and cuts long text at a sentence end', () => {
    expect(clip('One. Two.', 50)).toBe('One. Two.');
    expect(clip(`${'a'.repeat(30)}. ${'b'.repeat(40)}.`, 50)).toBe(`${'a'.repeat(30)}.`);
    expect(clip('word '.repeat(30), 20)).toMatch(/^(word ){3}word…$/);
  });
});
