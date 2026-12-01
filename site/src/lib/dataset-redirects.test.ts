/**
 * dataset-redirects.test.ts: each old species route goes to a page, a species and a heading that exist,
 * and the script sends an address there with its fragment and other parameters kept.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import GithubSlugger, { slug } from 'github-slugger';
import { toString as mdastToString } from 'mdast-util-to-string';

import { loadSpeciesVocabulary } from '../../scripts/parser/species';
import { parseFile, parseMarkdown } from '../../scripts/parser/markdown';
import { CAAIL_PAGES } from '../content/caail-pages';
import { DATASET_REDIRECTS, MOVED_ENTRIES, movedEntryTarget, redirectDocument, redirectScript, type DatasetRedirect } from './dataset-redirects';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const OLD = ['chicken', 'cow', 'crustacean', 'duck', 'goat', 'mollusk', 'pig', 'sheep', 'turkey'];
const entries = Object.entries(DATASET_REDIRECTS);

/** Where the script sends an address: it is run as a browser would run it, with `location` in its scope. */
function sentTo(redirect: DatasetRedirect, search: string, hash: string, base = ''): string {
  let to = '';
  runInNewContext(redirectScript(redirect, base), { location: { search, hash, replace: (url: string) => { to = url; } }, URLSearchParams });
  return to;
}

/** The heading ids a canonical page renders with, by its route segment ("humanreference"). */
function headingIds(page: string): Set<string> {
  const slugger = new GithubSlugger();
  const file = readdirSync(`${REPO_ROOT}Datasets`).find((f) => f.toLowerCase() === `${page}.md`);
  expect(file, page).toBeDefined();
  const root = parseFile(`${REPO_ROOT}Datasets/${file}`);
  return new Set(root.children.filter((n) => n.type === 'heading' && n.depth > 1).map((n) => slugger.slug(mdastToString(n))));
}

/** The curated entries the API serves (the committed `api/datasets.json`), each with its page and card anchor. */
const SERVED = (JSON.parse(readFileSync(`${REPO_ROOT}site/public/api/datasets.json`, 'utf-8')) as {
  entries: { id: string; page: string; anchor: string }[];
}).entries;

/** Each curated entry's heading id, by item id, from the heading the DB holds for it. */
const HEADING_ID = new Map(readFileSync(`${REPO_ROOT}site/db/ndjson/dataset_entries.ndjson`, 'utf-8').trim().split('\n')
  .map((line) => JSON.parse(line) as { item_id: string; heading_md: string })
  .map((r) => [r.item_id, slug(mdastToString(parseMarkdown(`### ${r.heading_md}`)))]));

/** The card anchors a dataset page serves, by its route segment. */
function servedAnchors(page: string): Set<string> {
  return new Set(SERVED.filter((e) => e.page.toLowerCase() === page).map((e) => e.anchor));
}

describe('the old routes', () => {
  it('are the nine pages the regroup retired, none of them still a page', () => {
    expect(Object.keys(DATASET_REDIRECTS).sort()).toEqual(OLD);
    for (const old of OLD) expect(CAAIL_PAGES.byId(`datasets/${old}`), old).toBeUndefined();
  });
  it.each(entries)('%s goes to a page that exists', (_old, r) => {
    expect(CAAIL_PAGES.byId(`datasets/${r.page}`)?.group).toBe('datasets');
  });
  it.each(entries.filter(([, r]) => r.species !== null))('%s opens on a species of that page', (_old, r) => {
    expect(loadSpeciesVocabulary()[r.species!]?.page.toLowerCase()).toBe(r.page);
  });
  it.each(entries.filter(([, r]) => r.fragments))('%s maps a heading the page renamed, and only such a one', (_old, r) => {
    const ids = headingIds(r.page);
    for (const [was, now] of Object.entries(r.fragments!)) {
      expect(ids.has(now), now).toBe(true);
      expect(ids.has(was), was).toBe(false);
    }
  });
});

describe('the script', () => {
  const cow = DATASET_REDIRECTS.cow!;
  it('goes to the class page with the species set', () => {
    expect(sentTo(cow, '', '')).toBe('/datasets/mammals/?species=cow');
    expect(sentTo(DATASET_REDIRECTS.duck!, '', '')).toBe('/datasets/birds/?species=duck');
  });
  it('sets no species where the old page was the whole class', () => {
    expect(sentTo(DATASET_REDIRECTS.mollusk!, '', '#further-reading')).toBe('/datasets/molluscs/#further-reading');
  });
  it('keeps the fragment, and moves one whose heading was renamed', () => {
    expect(sentTo(cow, '', '#meat-quality-imaging')).toBe('/datasets/mammals/?species=cow#meat-quality-imaging');
    expect(sentTo(cow, '', '#postmortem-proteome--meat-quality-omics'))
      .toBe('/datasets/mammals/?species=cow#cattle-postmortem-proteome--meat-quality-omics');
    expect(sentTo(cow, '', '#constructor')).toBe('/datasets/mammals/?species=cow#constructor');
  });
  // Round 6 of the review: the script matched the fragment as written, while `movedEntryTarget` decodes it, so an
  // escaped link to a renamed heading kept its old id.
  it('matches a fragment written with escapes, and keeps a malformed one as written', () => {
    expect(sentTo(cow, '', '#postmortem-proteome%2D%2Dmeat-quality-omics'))
      .toBe('/datasets/mammals/?species=cow#cattle-postmortem-proteome--meat-quality-omics');
    expect(sentTo(cow, '', '#%E0%A4%A')).toBe('/datasets/mammals/?species=cow#%E0%A4%A');
  });
  it('keeps other parameters, and its own species over one in the address', () => {
    expect(sentTo(cow, '?item=ds:gse184128&species=pig', '#complete-data-inventory'))
      .toBe('/datasets/mammals/?item=ds%3Agse184128&species=cow#complete-data-inventory');
  });
  it('goes under the site\'s base', () => {
    expect(sentTo(cow, '', '', '/caail')).toBe('/caail/datasets/mammals/?species=cow');
  });
  it('cannot end its own element', () => {
    const script = redirectScript({ page: 'mammals', species: null, fragments: { a: '</script><b>' } }, '');
    expect(script).not.toContain('</script>');
    expect(sentTo({ page: 'mammals', species: null, fragments: { a: '</script><b>' } }, '', '#a')).toBe('/datasets/mammals/#</script><b>');
  });
});

// Round 2 of the review: Mouse-Genecorpus-20M moved from HumanReference to MurineReference, and HumanReference
// is still a page, so its old link landed on a page without it.
describe('a curated entry that moved off a page that stayed', () => {
  const moves = Object.entries(MOVED_ENTRIES).flatMap(([from, ids]) => Object.entries(ids).map(([id, to]) => [from, id, to] as const));
  /** Every id a link into a dataset page can name: its headings' and its cards' anchors. */
  const linkIds = (page: string) => new Set([...headingIds(page), ...servedAnchors(page)]);
  it.each(moves)('%s#%s is on %s now, and gone from where it was', (from, id, to) => {
    expect(CAAIL_PAGES.byId(`datasets/${from}`)?.group, from).toBe('datasets');
    expect(CAAIL_PAGES.byId(`datasets/${to}`)?.group, to).toBe('datasets');
    expect(linkIds(to).has(id)).toBe(true);
    expect(linkIds(from).has(id)).toBe(false);
  });
  // Round 6 of the review: only the heading id was mapped, while the card anchor, which the API serves and the
  // topics hub and the ask Worker link to, still landed on the old page without the entry.
  it.each(moves)('%s#%s moves with the other id of its entry', (from, id, to) => {
    const entry = SERVED.find((e) => e.page.toLowerCase() === to && (e.anchor === id || HEADING_ID.get(e.id) === id));
    expect(entry, `${to} serves no entry named by ${id}`).toBeDefined();
    expect(MOVED_ENTRIES[from]![entry!.anchor], `${from}#${entry!.anchor}`).toBe(to);
    expect(MOVED_ENTRIES[from]![HEADING_ID.get(entry!.id)!], `${from}#${HEADING_ID.get(entry!.id)}`).toBe(to);
  });
  const at = (pathname: string, hash: string, search = '') => ({ pathname, search, hash });
  it('sends its link on, with the query and fragment kept', () => {
    expect(movedEntryTarget(at('/datasets/humanreference/', '#mouse-genecorpus-20m'), ''))
      .toBe('/datasets/murinereference/#mouse-genecorpus-20m');
    expect(movedEntryTarget(at('/datasets/humanreference/', '#ds-mouse-genecorpus-20m'), ''))
      .toBe('/datasets/murinereference/#ds-mouse-genecorpus-20m');
    expect(movedEntryTarget(at('/caail/datasets/humanreference/', '#mouse-genecorpus-20m', '?x=1'), '/caail'))
      .toBe('/caail/datasets/murinereference/?x=1#mouse-genecorpus-20m');
    expect(movedEntryTarget(at('/datasets/humanreference', '#mouse-genecorpus-20m'), ''))
      .toBe('/datasets/murinereference/#mouse-genecorpus-20m');
    // Round 9 of the review: Pages and `pnpm preview` also serve a page at its `index.html`, which was not read as the page.
    expect(movedEntryTarget(at('/datasets/humanreference/index.html', '#ds-mouse-genecorpus-20m'), ''))
      .toBe('/datasets/murinereference/#ds-mouse-genecorpus-20m');
  });
  it('leaves every other address alone', () => {
    for (const [pathname, hash] of [
      ['/datasets/humanreference/', ''], ['/datasets/humanreference/', '#further-reading'],
      ['/datasets/murinereference/', '#mouse-genecorpus-20m'], ['/datasets/murinereference/', '#ds-mouse-genecorpus-20m'],
      ['/papers/', '#mouse-genecorpus-20m'],
      ['/datasets/humanreference/', '#constructor'], ['/datasets/constructor/', '#x'], ['/datasets/humanreference/', '#%E0%A4%A'],
    ]) expect(movedEntryTarget(at(pathname!, hash!), ''), `${pathname}${hash}`).toBeNull();
  });
  it('is run on every page by the component mounted site-wide', () => {
    const component = readFileSync(`${REPO_ROOT}site/src/components/DataTableViews.astro`, 'utf-8');
    expect(component).toMatch(/if \(moved\) window\.location\.replace\(moved\)/);
    // Round 6 of the review: it ran at load only, so an in-page link or a page the back-forward cache restored
    // stayed on the old page. e2e/datasets.spec.ts runs both in a browser.
    expect(component).toContain("window.addEventListener('hashchange', followMovedEntry)");
    expect(component).toMatch(/window\.addEventListener\('pageshow', \(event\) => \{ if \(event\.persisted\) followMovedEntry\(\); \}\)/);
    expect(readFileSync(`${REPO_ROOT}site/src/components/Footer.astro`, 'utf-8')).toContain('DataTableViews');
  });
});

describe('the document', () => {
  it('sends a browser that runs no script there too, and stays out of search results', () => {
    const html = redirectDocument(DATASET_REDIRECTS.pig!, '', 'https://caail.tufts.edu');
    expect(html).toContain('<noscript><meta http-equiv="refresh" content="0;url=/datasets/mammals/?species=pig"></noscript>');
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).toContain('<link rel="canonical" href="https://caail.tufts.edu/datasets/mammals/">');
    expect(html).toContain(`<script>${redirectScript(DATASET_REDIRECTS.pig!, '')}</script>`);
  });
});

it('is served by the route that reads it', () => {
  const route = readFileSync(`${REPO_ROOT}site/src/pages/datasets/[old]/index.html.ts`, 'utf-8');
  expect(route).toContain('DATASET_REDIRECTS');
});
