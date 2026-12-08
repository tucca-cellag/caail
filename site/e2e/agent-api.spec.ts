import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { SITE_BASE } from '../src/content/site-config';
import { RATE_LIMIT_SENTENCE, guideEndpoints, rawApiBase } from '../src/lib/agent-api-guide';

/**
 * /agent-api/ — the agent API described for people, and the homepage link to it.
 *
 * The page imports the committed manifest (`public/api/index.json`) at build time. Where
 * these check a value the page shows from it, they read the value from the same file
 * rather than pinning today's numbers, so a content merge that moves a count or adds an
 * endpoint changes the page and those expectations together. The rate-limit sentence is
 * likewise read from `RATE_LIMIT_SENTENCE`, the constant the page renders it from.
 *
 * The rest of the wording checked here is the page's own, typed by hand both there and
 * here, so it has to change in both places: the labels around those values (such as
 * "Corpus date:"), the title, the "Start here for" label, the Terms anchor, and the line
 * saying GitHub rate-limits unauthenticated requests to its commits API.
 */
type Manifest = {
  corpusDate: string;
  status: string;
  apiVersion: number;
  schemaVersion: number;
  site: string;
  canonical: string;
  scopeNote: string;
  license: string;
  repositoryActivity: { url: string };
  counts: Record<string, number>;
  endpoints: { path: string; use: string }[];
};
const manifest = JSON.parse(
  readFileSync(fileURLToPath(new URL('../public/api/index.json', import.meta.url)), 'utf8'),
) as Manifest;

const PAGE = './agent-api/';
const ROUTE = `${SITE_BASE}/agent-api/`;

/** Rendered text compared with a note: code spans lose their backticks, and whitespace collapses. */
const plain = (s: string) => s.replace(/`/g, '').replace(/\s+/g, ' ').trim();

test('the page states the corpus date, status, versions and counts the manifest carries', async ({ page }) => {
  await page.goto(PAGE);
  await expect(page.getByRole('heading', { level: 1, name: 'Agent API' })).toBeVisible();

  const main = page.locator('main');
  await expect(main).toContainText(`Corpus date: ${manifest.corpusDate}.`);
  await expect(main).toContainText(`Status: ${manifest.status}.`);
  await expect(main).toContainText(
    `API version ${manifest.apiVersion}, schema version ${manifest.schemaVersion}`,
  );
  const c = manifest.counts;
  await expect(main).toContainText(`${c.papersAllSections} references`);
  await expect(main).toContainText(`A matrix of ${c.matrixTotalCells} cells`);
  await expect(main).toContainText(`${c.software} software tools`);
  await expect(main).toContainText(`${c.databases} databases`);
  await expect(main).toContainText(`${c.datasetsTotal} datasets`);
  await expect(main.locator('blockquote')).toContainText(manifest.scopeNote);
});

test('the page states its terms: access, the one GitHub address, and both licenses', async ({ page }) => {
  await page.goto(PAGE);
  const main = page.locator('main');
  await expect(main).toContainText(RATE_LIMIT_SENTENCE);
  // The manifest's one address that is not a CAAIL file is named as GitHub's, so the
  // no-rate-limit term is not read as covering it.
  await expect(main).toContainText(manifest.repositoryActivity.url);
  await expect(main).toContainText('GitHub rate-limits unauthenticated requests to it');
  await expect(main).toContainText(manifest.license);
  await expect(page.locator(`.sl-markdown-content a[href="${manifest.canonical}/blob/main/LICENSE"]`)).toHaveCount(1);
  // The at-a-glance pointer lands on the section it names. Scoped to a list item because
  // Starlight gives every heading its own `#…` anchor link as well.
  await expect(page.locator('.sl-markdown-content li a[href="#terms"]')).toHaveCount(1);
  await expect(page.locator('main h2#terms')).toHaveCount(1);
});

test('the page gives both addresses the files are served from', async ({ page }) => {
  await page.goto(PAGE);
  const main = page.locator('main');
  await expect(main).toContainText(new URL('api/', manifest.site).href);
  await expect(main).toContainText(rawApiBase(manifest.canonical));
});

test('every manifest endpoint is listed, in order, and links to a file that is served', async ({ page, request }) => {
  await page.goto(PAGE);
  const rows = page.locator('.caail-api-endpoints > li');
  await expect(rows).toHaveCount(manifest.endpoints.length);
  expect(await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-endpoint')))).toEqual(
    manifest.endpoints.map((e) => e.path),
  );

  const expected = guideEndpoints(manifest.endpoints);
  for (const [i, e] of expected.entries()) {
    const row = rows.nth(i);
    const href = `${SITE_BASE}/api/${e.path}`;
    await expect(row.locator('.ep-head a')).toHaveAttribute('href', href);
    expect(plain((await row.locator('.ep-summary').textContent()) ?? '')).toBe(plain(e.summary));
    // The folded note is the manifest's own text, whole, so a reader sees what an agent reads.
    expect(plain((await row.locator('.ep-note p').textContent()) ?? '')).toBe(plain(e.use));
    if (e.startHere) await expect(row.locator('.ep-start')).toHaveText(`Start here for ${e.startHere}`);
    else await expect(row.locator('.ep-start')).toHaveCount(0);

    // A link to a file the deploy does not carry is a 404 a reader hits first.
    const res = await request.get(href);
    expect(res.ok(), `${href} is linked from the page but not served`).toBe(true);
    await res.json(); // and it is the JSON it claims to be
  }
});

test('a folded note opens to show the text an agent reads', async ({ page }) => {
  await page.goto(PAGE);
  const note = page.locator('.caail-api-endpoints > li').first().locator('.ep-note');
  await expect(note.locator('p')).toBeHidden();
  await note.locator('summary').click();
  await expect(note.locator('p')).toBeVisible();
});

test('the page links to setup.md, the OpenAPI document and the install paths', async ({ page }) => {
  await page.goto(PAGE);
  const body = page.locator('.sl-markdown-content');
  // setup.md and the OpenAPI document carry the agent-side detail; the page links to them
  // rather than repeating it. Each is asserted outside the endpoint list, which links
  // openapi.json too and would otherwise satisfy this on its own.
  await expect(body.locator(`li:not(.ep) a[href="${SITE_BASE}/setup.md"]`)).toHaveCount(1);
  await expect(body.locator(`li:not(.ep) a[href="${SITE_BASE}/api/openapi.json"]`)).toHaveCount(1);
  await expect(body.locator(`a[href="${SITE_BASE}/#connect"]`).first()).toBeVisible();
});

test('every in-site link in the page body resolves', async ({ page, request }) => {
  await page.goto(PAGE);
  const hrefs = await page
    .locator('.sl-markdown-content a[href^="/"]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('href') ?? ''));
  const targets = [...new Set(hrefs.map((h) => h.split('#')[0]))];
  // Guards the derivation: the page has a dozen of these, and zero would pass vacuously.
  expect(targets.length).toBeGreaterThan(5);
  for (const t of targets) {
    const res = await request.get(t);
    expect(res.ok(), `${t} is linked from the page but does not resolve`).toBe(true);
  }
});

test('the page has no serious or critical a11y violations', async ({ page }) => {
  await page.goto(PAGE);
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  const serious = results.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? ''));
  expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
});

test('the homepage connect band links to the page', async ({ page }) => {
  await page.goto('./');
  const link = page.locator(`#connect a[href="${ROUTE}"]`);
  await expect(link).toHaveCount(1);
  await link.scrollIntoViewIfNeeded();
  await expect(link).toBeVisible();
  await link.click();
  await page.waitForURL((url) => url.pathname === ROUTE);
  await expect(page.getByRole('heading', { level: 1, name: 'Agent API' })).toBeVisible();
});
