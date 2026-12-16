import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test('curated dataset entries render as tagged cards on /datasets/birds/', async ({ page }) => {
  await page.goto('./datasets/birds/');
  // Featured atlas (linked) and GEM (unlinked) both become cards.
  await expect(page.locator('#ds-chickengtex-portal.ds-card')).toBeVisible();
  const gem = page.locator('.ds-card--gem').first();
  await expect(gem).toBeVisible();
  await expect(gem).toContainText('iES1300');
  // At least one card carries topic chips linking to the hub.
  const chip = page.locator('.ds-card .topic-chip').first();
  await expect(chip).toBeVisible();
  await expect(chip).toHaveAttribute('href', /\/topics\/\?t=/);
});

test('the inventory table and narrative stay intact (not carded)', async ({ page }) => {
  await page.goto('./datasets/birds/');
  // The `## Complete data inventory` table still renders as a real table…
  await expect(page.getByRole('heading', { name: 'Complete data inventory' })).toBeVisible();
  await expect(page.locator('table').first()).toBeVisible();
  // …and its rows are NOT wrapped in a dataset card.
  await expect(page.locator('.ds-card table')).toHaveCount(0);
});

test('dataset-card chips are not offset by Starlight prose-flow margins (#67 trap)', async ({ page }) => {
  await page.goto('./datasets/birds/');
  await expect(page.locator('.ds-card .topic-chip').first()).toBeVisible();
  const margins = await page.locator('.ds-card .topic-chips li').evaluateAll((els) =>
    els.map((e) => getComputedStyle(e).marginTop),
  );
  expect(margins.length).toBeGreaterThan(1);
  expect(margins.every((m) => m === '0px')).toBe(true);
});

test('the datasets page has no axe accessibility violations', async ({ page }) => {
  await page.goto('./datasets/birds/');
  await expect(page.locator('.ds-card').first()).toBeVisible();
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

/**
 * The species filter (tucca-cellag/caail-planning#907). The expected rows come from the API file, never
 * from the page, so a filter that showed the wrong rows, or every row, or none, fails here.
 */
const api = JSON.parse(readFileSync(new URL('../public/api/datasets.json', import.meta.url), 'utf-8')) as {
  inventory: { page: string; species: string[]; columns: Record<string, string> }[];
};
const onPage = (page: string) => api.inventory.filter((r) => r.page === page);
const CLASS_PAGES = ['Mammals', 'Birds', 'Fish', 'Crustaceans', 'Molluscs'];

/** The table and its filter, once the page's script has built them. */
async function inventoryOf(page: Page) {
  const view = page.locator('.caail-tableview[data-ready]', { has: page.locator('.caail-sp') });
  await expect(view).toHaveCount(1);
  return { rows: view.locator('tbody tr'), cards: view.locator('.caail-card'), select: view.getByLabel('Species'), status: view.locator('.caail-sp-status') };
}

for (const name of CLASS_PAGES) {
  test(`${name} filters its rows and cards by each species, and back`, async ({ page }) => {
    const records = onPage(name);
    const shared = records[0]!.species.filter((k) => records.every((r) => r.species.includes(k)));
    const species = [...new Set(records.flatMap((r) => r.species))].filter((k) => !shared.includes(k));
    expect(species.length).toBeGreaterThan(1);
    await page.goto(`./datasets/${name.toLowerCase()}/`);
    const { rows, cards, select, status } = await inventoryOf(page);
    await expect(rows).toHaveCount(records.length);
    await expect(select.locator('option')).toHaveCount(species.length + 1);
    const shownOf = async (items: typeof rows) =>
      items.evaluateAll((els) => els.flatMap((el, i) => (getComputedStyle(el).display === 'none' ? [] : [i])));

    for (const key of species) {
      await select.selectOption(key);
      const want = records.flatMap((r, i) => (r.species.includes(key) ? [i] : []));
      expect(await shownOf(rows), key).toEqual(want);
      expect(await cards.evaluateAll((els) => els.flatMap((el, i) => ((el as HTMLElement).hidden ? [] : [i]))), key).toEqual(want);
      await expect(status).toHaveText(`Showing ${want.length} of ${records.length} inventory rows`);
    }
    await select.selectOption('');
    expect(await shownOf(rows)).toEqual(records.map((_, i) => i));
    await expect(status).toHaveText('');
  });
}

test('the cards view shows only the chosen species\' cards', async ({ page }) => {
  await page.goto('./datasets/mammals/?species=sheep');
  await page.getByRole('button', { name: 'Cards' }).first().click();
  const { cards } = await inventoryOf(page);
  const want = onPage('Mammals').filter((r) => r.species.includes('sheep')).length;
  await expect(cards.filter({ visible: true })).toHaveCount(want);
});

test('a species in the address filters on load, and choosing one writes it there', async ({ page }) => {
  await page.goto('./datasets/mammals/?item=x&species=pig#complete-data-inventory');
  const { rows, select } = await inventoryOf(page);
  await expect(select).toHaveValue('pig');
  const pigs = onPage('Mammals').filter((r) => r.species.includes('pig')).length;
  await expect(rows.filter({ visible: true })).toHaveCount(pigs);
  await select.selectOption('goat');
  await expect(page).toHaveURL(/\/datasets\/mammals\/\?item=x&species=goat#complete-data-inventory$/);
  await select.selectOption('');
  await expect(page).toHaveURL(/\/datasets\/mammals\/\?item=x#complete-data-inventory$/);
});

test('a species the page does not hold shows every row', async ({ page }) => {
  await page.goto('./datasets/mammals/?species=atlantic+salmon');
  const { rows, select } = await inventoryOf(page);
  await expect(select).toHaveValue('');
  await expect(rows.filter({ visible: true })).toHaveCount(onPage('Mammals').length);
});

test('the filter is there on a phone, where the table gives way to cards', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./datasets/birds/?species=turkey');
  const { cards, select } = await inventoryOf(page);
  await expect(select).toBeVisible();
  await expect(cards.filter({ visible: true })).toHaveCount(onPage('Birds').filter((r) => r.species.includes('turkey')).length);
});

test('a page with no inventory, and the on-request table, get no filter', async ({ page }) => {
  await page.goto('./datasets/insects/');
  await expect(page.getByRole('heading', { name: 'Complete data inventory' })).toBeVisible();
  await expect(page.locator('.caail-sp')).toHaveCount(0);
  await page.goto('./datasets/mammals/');
  await expect(page.locator('.caail-sp')).toHaveCount(1);
});

test('the filter and the view toggle share a line (#67 trap)', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('./datasets/mammals/');
  await inventoryOf(page);
  const middle = async (selector: string) => {
    const box = await page.locator(selector).first().boundingBox();
    return box!.y + box!.height / 2;
  };
  expect(Math.abs((await middle('.caail-sp-select')) - (await middle('.caail-tv-toggle')))).toBeLessThan(2);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`a filtered page has no axe accessibility violations in the ${scheme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('./datasets/mammals/?species=cow');
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    const { status } = await inventoryOf(page);
    await expect(status).toBeVisible();
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });
}

// The nine pages the class pages replaced. Each lands on its class page, filtered, with its fragment kept.
for (const [old, want] of Object.entries({
  chicken: 'birds/?species=chicken', cow: 'mammals/?species=cow', crustacean: 'crustaceans/', duck: 'birds/?species=duck',
  goat: 'mammals/?species=goat', mollusk: 'molluscs/', pig: 'mammals/?species=pig', sheep: 'mammals/?species=sheep', turkey: 'birds/?species=turkey',
})) {
  test(`/datasets/${old}/ lands on ${want}, with its fragment`, async ({ page }) => {
    await page.goto(`./datasets/${old}/#complete-data-inventory`);
    await page.waitForURL((url) => url.pathname.endsWith(`/datasets/${want.split('?')[0]}`));
    const url = new URL(page.url());
    expect(`${url.pathname.split('/datasets/')[1]}${url.search}${url.hash}`).toBe(`${want}#complete-data-inventory`);
    await expect(page.getByRole('heading', { name: 'Complete data inventory' })).toBeVisible();
    const key = url.searchParams.get('species');
    if (key) await expect((await inventoryOf(page)).select).toHaveValue(key);
  });
}

test('an old section link lands on the section, under its new heading where that was renamed', async ({ page }) => {
  await page.goto('./datasets/pig/#postmortem-proteome--meat-quality-omics');
  await page.waitForURL(/\/datasets\/mammals\/\?species=pig#pig-postmortem-proteome--meat-quality-omics$/);
  await expect(page.locator('#pig-postmortem-proteome--meat-quality-omics')).toBeInViewport();
});

test('a link into an entry that moved off a page that stayed lands on the entry', async ({ page }) => {
  await page.goto('./datasets/humanreference/#mouse-genecorpus-20m');
  await page.waitForURL(/\/datasets\/murinereference\/#mouse-genecorpus-20m$/);
  await expect(page.locator('#mouse-genecorpus-20m')).toBeInViewport();
});

// Round 6 of the review: the card's anchor, which the API serves and the topics hub links to, was not followed.
test('a link into the moved entry\'s card lands on the card', async ({ page }) => {
  await page.goto('./datasets/humanreference/#ds-mouse-genecorpus-20m');
  await page.waitForURL(/\/datasets\/murinereference\/#ds-mouse-genecorpus-20m$/);
  await expect(page.locator('#ds-mouse-genecorpus-20m')).toBeInViewport();
});

// Round 6 of the review: a moved entry was followed at load only.
test('a moved entry is followed when the fragment changes on the page', async ({ page }) => {
  await page.goto('./datasets/humanreference/');
  await page.evaluate(() => { window.location.hash = 'mouse-genecorpus-20m'; });
  await page.waitForURL(/\/datasets\/murinereference\/#mouse-genecorpus-20m$/);
});

test('a moved entry is followed when the back-forward cache restores the page', async ({ page }) => {
  await page.goto('./datasets/humanreference/');
  // A restored page runs no script again and fires no hashchange, only a persisted pageshow.
  await page.evaluate(() => {
    history.replaceState(null, '', '#ds-mouse-genecorpus-20m');
    setTimeout(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })), 0);
  });
  await page.waitForURL(/\/datasets\/murinereference\/#ds-mouse-genecorpus-20m$/);
});

test('the page an entry moved off still opens, at the top or at its own sections', async ({ page }) => {
  await page.goto('./datasets/humanreference/#further-reading');
  await expect(page.locator('#further-reading')).toBeInViewport();
  expect(new URL(page.url()).pathname).toMatch(/\/datasets\/humanreference\/$/);
});

test('a browser that runs no script is sent to the class page too', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL: baseURL! });
  const page = await context.newPage();
  await page.goto('./datasets/cow/');
  await page.waitForURL(/\/datasets\/mammals\/\?species=cow$/);
  await context.close();
});
