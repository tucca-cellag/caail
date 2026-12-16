/**
 * The documents the index is built from: one short document per item in the
 * published API (site/public/api/), each carrying the site page an answer cites.
 *
 * Read by the index build, which embeds each document's `text` and stores the
 * whole entry as the vector's metadata. The Worker never rebuilds documents; it
 * answers from the metadata the index holds, so an answer is built from exactly
 * the text that was embedded.
 *
 * The input types are structural and name only the fields read here. The API's
 * own schema is site/public/api/openapi.json.
 */
import { SITE_URL } from '../../../site/src/content/site-config.ts';
import { onRequestItemId, paperItemId, taxonomySlug, termItemId } from './ids.ts';
import { LINK_CHARS, LINK_TRAILING, linkKey } from './links.ts';

interface TopicRef {
  label: string;
}

interface CatalogItem {
  slug: string;
  itemId: string;
  name: string;
  group: string;
  summary: string;
  topics: TopicRef[];
  doi: string | null;
}

interface PaperRef {
  id: number;
  section: string;
  isPrimary: boolean;
  title: string | null;
  year: number | null;
  authors: string[] | null;
  journal: string | null;
  doi: string | null;
  topics: TopicRef[];
}

interface DatasetEntry {
  id: string;
  name: string;
  page: string;
  section: string;
  kind: string;
  anchor: string;
  topics: TopicRef[];
  doi: string | null;
  accessions: string[];
  species: string[];
}

interface InventoryRow {
  id: string;
  page: string;
  name: string;
  columns: Record<string, string>;
  dataStatus: string | null;
  accession: string | null;
  dataDoi: string | null;
  dataUrl: string | null;
  paperDoi: string | null;
  subseries: { accession: string }[];
  topics: TopicRef[];
  species: string[];
}

interface OnRequestStudy {
  page: string;
  study: string;
  paperDoi: string | null;
  statement: string;
}

/**
 * One entry of datasets.json's `species` block: the names a search for that species uses, and the class
 * page it is on. A group (fish) has no scientific name.
 */
interface SpeciesNames {
  page: string;
  scientific: string[];
  common: string[];
}

interface Report {
  id: string;
  title: string;
  editionLabel: string;
  current: boolean;
  topics: TopicRef[];
}

/** The published API files the corpus is built from. */
export interface ApiFiles {
  index: { corpusDate: string };
  catalog: { corpusDate: string; software: CatalogItem[]; databases: CatalogItem[] };
  papers: {
    corpusDate: string;
    areas: { key: string; label: string }[];
    cells: { method: string; area: string; refIds: number[] }[];
    references: PaperRef[];
  };
  datasets: {
    corpusDate: string;
    entries: DatasetEntry[];
    inventory: InventoryRow[];
    onRequest: OnRequestStudy[];
    species: Record<string, SpeciesNames>;
  };
  taxonomy: {
    corpusDate: string;
    definitions: Record<string, string>;
    axes: { area: Record<string, string>; method: Record<string, string> };
  };
  reports: { corpusDate: string; reports: Report[] };
}

/**
 * Every kind of entry the corpus builds, as a list that exists at run time, in
 * the order the system prompt names them (model.ts). The kind type is derived
 * from it, so the two cannot drift.
 */
export const KINDS = ['paper', 'software', 'database', 'dataset', 'study', 'term', 'report'] as const;
export type CorpusKind = (typeof KINDS)[number];

/** One indexed item, as embedded and as stored in its vector's metadata. */
export interface CorpusEntry {
  /** The entry id (see ids.ts). */
  id: string;
  kind: CorpusKind;
  name: string;
  /** The absolute site URL an answer cites for this entry. */
  link: string;
  /** What is embedded, and what the model reads. Its first line is `name`. */
  text: string;
}

/**
 * Every kind of entry, in a reader's words, so the prompt never calls CAAIL an
 * index of fewer kinds than it serves: a prompt naming only papers, software,
 * databases and datasets primes a model to answer a question about a field
 * report as though CAAIL held none.
 *
 * The Record type says every kind needs a phrase, but nothing type-checks the
 * Workers (test.yml runs their tests and a wrangler dry run, neither of which
 * checks types), so it guards nothing on its own. model.test.ts is the guard:
 * it holds these keys to KINDS exactly, and every kind the committed corpus
 * serves to KINDS.
 *
 * Each phrase says what the entries are, never whether the work in them
 * succeeds, and holds no comma, since the prompt joins them into one list.
 */
export const KIND_PHRASES: Record<CorpusKind, string> = {
  paper: 'research papers and reviews',
  software: 'software tools',
  database: 'databases',
  dataset: 'datasets',
  study: 'studies whose data are shared only on request',
  term: "CAAIL's own definitions of the methods and research areas in its papers matrix",
  report: 'recurring field reports such as industry surveys',
};

/**
 * An entry's text after its first line, which is its name. The index build
 * embeds the name as the document's title and this as its text, and the model
 * is given the name on a line of its own above this, so neither repeats the
 * name. A text that is only the name has no body, and one that does not start
 * with its name is all body.
 */
export function entryBody(entry: { name: string; text: string }): string {
  if (entry.text === entry.name) return '';
  return entry.text.startsWith(`${entry.name}\n`) ? entry.text.slice(entry.name.length + 1) : entry.text;
}

/** The longest a summary, description or definition runs in a document. */
const SUMMARY_CHARS = 500;
const DEFINITION_CHARS = 700;
/**
 * An inventory row's description is kept longer: it is where a row whose data
 * are not yet public says what is known about their release, and where
 * secondary deposits are named.
 */
const DESCRIPTION_CHARS = 1_000;

/**
 * The ids the dataset pages give their two non-entry sections: GitHub's slug of
 * the `## Complete data inventory` and `## Data on request` headings, which
 * corpus.test.ts checks against the headings in the canonical pages.
 */
export const INVENTORY_ANCHOR = 'complete-data-inventory';
export const ON_REQUEST_ANCHOR = 'data-on-request';

/**
 * A field report edition's card id on /field-reports/. A copy of `editionAnchor`
 * in site/src/lib/report-groups.ts, which imports generated data and so cannot
 * load here; corpus.test.ts runs both over every report id.
 */
export function editionAnchor(id: string): string {
  return id.replace(/[^a-z0-9]+/gi, '-');
}

/** A link made only of the characters a link may use (LINK_CHARS, links.ts). */
const LINK_SAFE = new RegExp(`^https://[${LINK_CHARS}]+$`);

/**
 * An absolute URL for a path on the site. The path is resolved against SITE_URL
 * rather than its origin, so a site served under a base path keeps the base.
 */
function sitePage(path: string): string {
  const link = new URL(path, SITE_URL).href;
  if (!LINK_SAFE.test(link)) throw new Error(`corpus: ${link} has a character an answer's link cannot carry`);
  return link;
}

/**
 * The link for an entry whose page renders no anchor of its own (the papers
 * explorer and reviews shelf, an inventory row, a study on request). The query
 * names the entry, which is what lets a question record say which entry an
 * answer cited; the page ignores it and opens at `fragment`, if one is given.
 */
function itemOnPage(path: string, itemId: string, fragment = '', species: string | null = null): string {
  const filter = species === null ? '' : `&species=${encodeURIComponent(species)}`;
  return sitePage(`${path}?item=${encodeItem(itemId)}${filter}${fragment ? `#${fragment}` : ''}`);
}

/**
 * The species an inventory row's link opens its class page filtered to (`species` is the page's own
 * parameter, `SPECIES_PARAM` in site/src/lib/species-filter.ts), as the dashboard's bars and the old
 * species routes do, so a cited row is found among its own animal's rows rather than the whole class.
 * That is the one species of the row's own page that it lists. A row listing several, or none, or only
 * the page's group (which has no scientific name, and is every row of its page) opens the page whole.
 */
export function rowSpecies(row: { page: string; species: string[] }, block: Record<string, SpeciesNames>): string | null {
  const own = row.species.filter((key) => Object.hasOwn(block, key) && block[key]!.page === row.page && block[key]!.scientific.length > 0);
  return own.length === 1 ? own[0]! : null;
}

/** Characters an item value keeps as written: unreserved ones, and `:` and `/`, which a query may hold. */
const ITEM_KEPT = /^[A-Za-z0-9._~:/-]$/;

/**
 * An entry id as a query value: every character outside ITEM_KEPT is
 * percent-encoded, parentheses and semicolons included, which `encodeURIComponent`
 * leaves alone or a DOI may carry, and which would end a Markdown link early.
 * Ordinary ids (`paper:17`, `ds:gse169291`) are unchanged. The link reader
 * decodes the value before comparing (model.ts).
 */
function encodeItem(itemId: string): string {
  let out = '';
  for (const char of itemId) {
    if (ITEM_KEPT.test(char)) {
      out += char;
    } else {
      for (const byte of new TextEncoder().encode(char)) out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}

function datasetsPage(page: string): string {
  return `datasets/${page.toLowerCase()}/`;
}

/** Plain text from a short Markdown fragment: link text kept, link and code markers dropped. */
function plain(markdown: string): string {
  return markdown
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The species a dataset is about, by the names its `species` block gives each: common names, then
 * scientific. The page is a whole class, so the page's name alone would not say which of its animals
 * a dataset is about. A value is a key, never a query word (`murine-model`, `cho`), so it is written
 * only for a value with no entry in the block yet. Values are separated by semicolons, names by commas.
 */
export function speciesLine(species: string[], block: Record<string, SpeciesNames>): string | null {
  const names = (value: string): string => {
    const entry = Object.hasOwn(block, value) ? block[value] : undefined;
    return entry ? [...entry.common, ...entry.scientific].join(', ') : value;
  };
  return species.length ? `Species: ${species.map(names).join('; ')}.` : null;
}

/** How a dataset page writes an empty table cell: a lone dash (U+2014). */
const EMPTY_CELL = '\u2014';

/** A table cell's plain text, or '' when the cell is empty or only the empty-cell dash. */
function cellText(value: string | undefined): string {
  const text = value ? plain(value) : '';
  return text === EMPTY_CELL ? '' : text;
}

/** Cut text to `max` characters, at a sentence end where one falls in its second half. */
export function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const sentenceEnd = cut.lastIndexOf('. ');
  if (sentenceEnd >= max / 2) return cut.slice(0, sentenceEnd + 1);
  const space = cut.lastIndexOf(' ');
  return `${cut.slice(0, space > 0 ? space : max)}…`;
}

function lines(...parts: (string | false | null | undefined)[]): string {
  return parts.filter((part): part is string => typeof part === 'string' && part.length > 0).join('\n');
}

function topicsLine(topics: TopicRef[]): string | null {
  const labels = [...new Set(topics.map((topic) => topic.label))];
  return labels.length ? `Topics: ${labels.join('; ')}.` : null;
}

function catalogEntries(items: CatalogItem[], kind: 'software' | 'database'): CorpusEntry[] {
  const route = kind === 'software' ? 'software/' : 'databases/';
  return items.map((item) => ({
    id: item.itemId,
    kind,
    name: item.name,
    link: sitePage(`${route}#${item.slug}`),
    text: lines(
      item.name,
      `${kind === 'software' ? 'Software' : 'Database'} listed under "${item.group}".`,
      clip(plain(item.summary), SUMMARY_CHARS),
      topicsLine(item.topics),
      item.doi && `DOI: ${item.doi}`,
    ),
  }));
}

function paperEntries(papers: ApiFiles['papers']): CorpusEntry[] {
  const areaLabel = new Map(papers.areas.map((area) => [area.key, area.label]));
  const cellsOf = new Map<number, string[]>();
  for (const cell of papers.cells) {
    for (const ref of cell.refIds) {
      const label = `${cell.method} × ${areaLabel.get(cell.area) ?? cell.area}`;
      cellsOf.set(ref, [...(cellsOf.get(ref) ?? []), label]);
    }
  }
  return papers.references.map((ref) => {
    const id = paperItemId(ref.id);
    const title = ref.title ?? `Reference ${ref.id}`;
    const authors = ref.authors?.length ? `${ref.authors[0]}${ref.authors.length > 1 ? ' et al.' : ''}` : null;
    const byline = [authors, ref.year, ref.journal].filter((part) => part !== null && part !== '').join(', ');
    const cells = cellsOf.get(ref.id) ?? [];
    return {
      id,
      kind: 'paper' as const,
      name: title,
      link: itemOnPage(ref.isPrimary ? 'papers/explorer/' : 'papers/reviews/', id),
      text: lines(
        title,
        `Paper (${ref.isPrimary ? 'primary research' : ref.section})${byline ? `: ${byline}` : ''}.`,
        cells.length > 0 && `Matrix cells: ${cells.join('; ')}.`,
        topicsLine(ref.topics),
        ref.doi && `DOI: ${ref.doi}`,
      ),
    };
  });
}

/**
 * What an inventory row holds about its data and where they are, by the
 * status the API serves for its Data column (`dataStatus`): `deposit`, a
 * repository deposit named by its accession, its DOI or its URL;
 * `supplementary`, a results table in the paper's supplementary files; or
 * `unavailable`. A status this does not know fails the build rather than being
 * described as something it is not.
 *
 * Some `unavailable` rows are under an embargo with a release date, and some
 * are listed by their repository as not released, with no date and nothing
 * named that would release them. So the gloss says only what holds for every
 * such row, that the data are not yet public, and leaves the reason to the
 * row's description.
 */
function dataLine(row: InventoryRow): string {
  switch (row.dataStatus) {
    case 'deposit': {
      const host = cellText(row.columns.Data);
      const at = row.accession
        ? `accession ${row.accession}`
        : row.dataDoi
          ? `${host ? `${host}, ` : ''}DOI ${row.dataDoi}`
          : row.dataUrl
            ? `${host ? `${host}, ` : ''}${row.dataUrl}`
            : null;
      return `Data: deposited in a repository${at ? `, ${at}` : ''}.`;
    }
    case 'supplementary':
      return "Data: a results table in the paper's supplementary files, not a repository deposit.";
    case 'unavailable':
      return 'Data: not yet public; the description says what is known about its release.';
    case null:
      return 'Data: where the data are is not recorded.';
    default:
      throw new Error(`corpus: ${row.id} has data status "${row.dataStatus}", which the corpus cannot describe`);
  }
}

const ENTRY_KIND_LABEL: Record<string, string> = {
  atlas: 'atlas',
  gem: 'genome-scale metabolic model',
  other: 'curated entry',
};

function datasetEntries(datasets: ApiFiles['datasets']): CorpusEntry[] {
  const entries = datasets.entries.map((entry) => ({
    id: entry.id,
    kind: 'dataset' as const,
    name: entry.name,
    link: sitePage(`${datasetsPage(entry.page)}#${entry.anchor}`),
    text: lines(
      entry.name,
      `Dataset (${ENTRY_KIND_LABEL[entry.kind] ?? entry.kind}) on the ${entry.page} datasets page${entry.section ? `, under "${entry.section}"` : ''}.`,
      speciesLine(entry.species, datasets.species),
      topicsLine(entry.topics),
      entry.accessions.length > 0 && `Accessions: ${entry.accessions.join(', ')}.`,
      entry.doi && `DOI: ${entry.doi}`,
    ),
  }));

  // Study, Paper and Data are the row's name, paper link and data, carried below
  // by name, paperDoi and the Data line; Description has a line of its own.
  // Every cell goes through cellText, so an empty one is left out everywhere.
  const named = new Set(['Study', 'Paper', 'Data', 'Description']);
  const inventory = datasets.inventory.map((row) => {
    const facts = Object.entries(row.columns)
      .filter(([label, value]) => !named.has(label) && cellText(value))
      .map(([label, value]) => `${label}: ${cellText(value)}.`)
      .join(' ');
    const description = cellText(row.columns.Description);
    return {
      id: row.id,
      kind: 'dataset' as const,
      name: row.name,
      link: itemOnPage(datasetsPage(row.page), row.id, INVENTORY_ANCHOR, rowSpecies(row, datasets.species)),
      text: lines(
        row.name,
        `Dataset (a row of the data inventory) on the ${row.page} datasets page.`,
        speciesLine(row.species, datasets.species),
        dataLine(row),
        row.subseries.length > 0 && `SubSeries deposits: ${row.subseries.map((member) => member.accession).join(', ')}.`,
        facts,
        description && `Description: ${clip(description, DESCRIPTION_CHARS)}`,
        row.paperDoi && `Paper DOI: ${row.paperDoi}`,
        topicsLine(row.topics),
      ),
    };
  });

  const onRequest = datasets.onRequest.map((study) => {
    if (!study.paperDoi) throw new Error(`corpus: the study "${study.study}" on ${study.page} has no DOI to name it by`);
    const id = onRequestItemId(study.paperDoi);
    return {
      id,
      kind: 'study' as const,
      name: study.study,
      link: itemOnPage(datasetsPage(study.page), id, ON_REQUEST_ANCHOR),
      text: lines(
        study.study,
        `Study on the ${study.page} datasets page whose data are shared only on request. CAAIL lists the study and holds none of its data.`,
        `Data availability (CAAIL's summary): ${plain(study.statement)}`,
        `Paper DOI: ${study.paperDoi}`,
      ),
    };
  });

  return [...entries, ...inventory, ...onRequest];
}

function termEntries(taxonomy: ApiFiles['taxonomy']): CorpusEntry[] {
  return Object.entries(taxonomy.definitions).map(([label, definition]) => {
    const axis = label in taxonomy.axes.area ? 'research area (a column of the papers matrix)' : 'method (a row of CAAIL\'s method axis)';
    return {
      id: termItemId(label),
      kind: 'term' as const,
      name: label,
      link: sitePage(`taxonomy/#${taxonomySlug(label)}`),
      text: lines(label, `CAAIL's definition of a ${axis}.`, clip(definition, DEFINITION_CHARS)),
    };
  });
}

function reportEntries(reports: Report[]): CorpusEntry[] {
  return reports.map((report) => ({
    id: report.id,
    kind: 'report' as const,
    name: report.title,
    link: sitePage(`field-reports/#${editionAnchor(report.id)}`),
    text: lines(
      report.title,
      `Field report, ${report.current ? 'the current edition' : 'superseded by a later edition'} (${report.editionLabel}).`,
      topicsLine(report.topics),
    ),
  }));
}

/**
 * The corpus date every file was generated at. They are written together by one
 * `pnpm parse`, so a disagreement means a partial regeneration, and an index built
 * from it would record a date half of it does not have.
 */
export function corpusDateOf(api: ApiFiles): string {
  const date = api.index.corpusDate;
  for (const [name, file] of Object.entries(api)) {
    if (file.corpusDate !== date) {
      throw new Error(`corpus: ${name} is dated ${file.corpusDate}, index.json ${date}; re-run pnpm parse`);
    }
  }
  return date;
}

/** One document per item, in a fixed order. Throws on a duplicate id. */
export function buildCorpus(api: ApiFiles): CorpusEntry[] {
  corpusDateOf(api);
  const corpus = [
    ...catalogEntries(api.catalog.software, 'software'),
    ...catalogEntries(api.catalog.databases, 'database'),
    ...paperEntries(api.papers),
    ...datasetEntries(api.datasets),
    ...termEntries(api.taxonomy),
    ...reportEntries(api.reports.reports),
  ];
  const seen = new Set<string>();
  for (const entry of corpus) {
    if (seen.has(entry.id)) throw new Error(`corpus: two items share the id ${entry.id}`);
    seen.add(entry.id);
  }
  // A cited link is mapped back to one entry by its key (links.ts), so two
  // entries whose links the reader takes for the same would be miscounted, and
  // a link ending in a character the reader strips would never be counted.
  const byKey = new Map<string, string>();
  for (const entry of corpus) {
    const last = entry.link.at(-1) ?? '';
    if (LINK_TRAILING.has(last)) {
      throw new Error(`corpus: ${entry.id}'s link ${entry.link} ends in "${last}", which an answer's reader strips`);
    }
    const key = linkKey(entry.link);
    if (key === null) throw new Error(`corpus: ${entry.id}'s link ${entry.link} does not parse`);
    const other = byKey.get(key);
    if (other !== undefined) throw new Error(`corpus: ${other} and ${entry.id} have links that name the same entry`);
    byKey.set(key, entry.id);
  }
  return corpus;
}
