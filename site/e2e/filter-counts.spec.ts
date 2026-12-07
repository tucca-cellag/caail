import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { awaitHydrated } from './hydration';
import { papers, topics } from './data';
import { LICENSE_TIERS } from '../src/lib/licenses';

/**
 * Filter option counts, read off the rendered page and held to what choosing the option
 * lists. The unit tests beside each page's filter module check every option against the
 * generated data; these check that the islands render those counts, that a count is what
 * a click then shows, and that an option at 0 is still offered.
 */

/** The number a count element or option label ends with: "Imaging (4)", "(30)". */
const trailingNumber = (text: string | null): number => {
  const m = /(\d+)\)?\s*$/.exec((text ?? '').trim());
  if (!m) throw new Error(`no count at the end of ${JSON.stringify(text)}`);
  return Number(m[1]);
};

test('a catalog license toggle counts the entries at its tier, and switching it on alone lists that many', async ({ page }) => {
  // The tier toggles add together, so a toggle's count is its tier alone under the other
  // filters; with no other tier on, switching it on lists exactly that many.
  await page.goto('./software/');
  await awaitHydrated(page, 'CatalogBrowser');
  // A screen reader hears the toggle as "Restricted (N)".
  const toggle = page.getByRole('button', { name: /^Restricted \(\d+\)$/ });
  await expect(toggle).toHaveCount(1);
  const n = trailingNumber(await toggle.locator('.cb-n').textContent());
  expect(n).toBeGreaterThan(0);
  await toggle.click();
  await expect(page.locator('.cb-card')).toHaveCount(n);
});

test('a catalog area option shows how many entries it holds, and choosing it lists that many', async ({ page }) => {
  await page.goto('./databases/');
  await awaitHydrated(page, 'CatalogBrowser');
  const option = page.locator('.cb-select option').nth(1);
  const value = await option.getAttribute('value');
  const n = trailingNumber(await option.textContent());
  expect(n).toBeGreaterThan(0);
  await page.locator('.cb-select').selectOption({ value: value! });
  await expect(page.locator('.cb-card')).toHaveCount(n);
});

test('a catalog option that holds nothing shows 0 and is still offered', async ({ page }) => {
  await page.goto('./software/');
  await awaitHydrated(page, 'CatalogBrowser');
  const options = page.locator('.cb-select option');
  const offered = await options.count();
  await page.locator('.cb-search').fill('no entry says this zq');
  await expect(page.locator('.cb-card')).toHaveCount(0);
  await expect(options).toHaveCount(offered);
  await expect(options.first()).toHaveText('All areas (0)');
  for (const text of await options.allTextContents()) expect(trailingNumber(text), text).toBe(0);
  await expect(page.locator('.cb-tier')).toHaveCount(LICENSE_TIERS.length);
  for (const text of await page.locator('.cb-tier .cb-n').allTextContents()) expect(trailingNumber(text), text).toBe(0);
  await expect(page.locator('.cb-cited .cb-n')).toHaveText('(0)');
});

for (const scheme of ['light', 'dark'] as const) {
  test(`the catalog filter controls, counts included, have no axe violations in the ${scheme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('./software/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    await awaitHydrated(page, 'CatalogBrowser');
    // A pressed toggle has a tinted background, so check the counts there as well.
    const toggle = page.getByRole('button', { name: /^Restricted \(\d+\)$/ });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    const results = await new AxeBuilder({ page }).include('.cb-controls').include('.cb-facet').analyze();
    expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
  });
}

test('each Papers Explorer area option shows how many papers it holds', async ({ page }) => {
  await page.goto('./papers/explorer/');
  await awaitHydrated(page, 'PapersExplorer');
  // The menu's visible label says what its counts are, apart from the search panel's
  // matching papers, and is the menu's accessible name.
  await expect(page.locator('label[for="px-area"]')).toHaveText('Research area (papers in the matrix)');
  const menu = page.getByRole('combobox', { name: 'Research area (papers in the matrix)' });
  await expect(menu).toHaveCount(1);
  const options = menu.locator('option');
  await expect(options).toHaveCount(papers.areas.length + 1);
  // Every primary-research reference sits in at least one matrix cell, and nothing else does.
  const primary = papers.references.filter((r) => r.section === 'References').length;
  await expect(options.first()).toHaveText(`All areas (${primary})`);
  // The counts follow the search box, and an area matching nothing stays offered at 0.
  await page.getByPlaceholder(/Search authors/).fill('no paper says this zq');
  await expect(options.first()).toHaveText('All areas (0)');
  await expect(options).toHaveCount(papers.areas.length + 1);
  for (const text of await options.allTextContents()) expect(trailingNumber(text), text).toBe(0);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`the explorer's area menu and its label have no axe violations in the ${scheme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('./papers/explorer/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    await awaitHydrated(page, 'PapersExplorer');
    const results = await new AxeBuilder({ page }).include('.px-field').analyze();
    expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
  });
}

test('a topic sub-tag count follows the active tier filter, and its link opens that many items', async ({ page }) => {
  // Any theme will do, as long as one of its sub-tags holds a permissive item; which one
  // does is curation, so look across them rather than assume the first.
  const themes = (topics.themes as { slug: string; tags?: string[] }[]).filter((t) => (t.tags ?? []).length > 0);
  expect(themes.length, 'a theme with sub-tags').toBeGreaterThan(0);
  let found: { slug: string; pick: number; count: number } | null = null;
  for (const t of themes) {
    await page.goto(`./topics/?t=${t.slug}&tier=permissive`);
    // The filter bar renders once the island has applied the query string.
    await expect(page.locator('.hf-bar')).toBeVisible();
    await expect(page.locator('.th-subtag')).toHaveCount(t.tags!.length);
    const counts = (await page.locator('.th-subtag .th-subcount').allTextContents()).map(Number);
    const pick = counts.findIndex((n) => n > 0);
    if (pick >= 0) {
      found = { slug: t.slug, pick, count: counts[pick] };
      break;
    }
  }
  expect(found, 'no theme has a sub-tag holding a permissive item').not.toBeNull();
  const { slug, pick, count } = found!;
  // The page is still on the theme where the loop stopped.
  const link = page.locator('.th-subtag').nth(pick);
  await expect(link).toHaveAttribute('href', /[?&]tier=permissive(&|$)/);
  const label = (await link.textContent())!.replace(/\s*\d+\s*$/, '');
  await link.click();
  await expect(page.locator('.th-title')).toHaveText(label);
  await expect(page.locator('.hf-bar')).toBeVisible();
  await expect(page.locator('.th-items > li')).toHaveCount(count);
  // The crumb back to the theme keeps the filter too; the one to the index does not.
  const crumbs = page.locator('.th-crumbs a');
  await expect(crumbs.nth(1)).toHaveAttribute('href', new RegExp(`[?&]t=${slug}(&|$)`));
  await expect(crumbs.nth(1)).toHaveAttribute('href', /[?&]tier=permissive(&|$)/);
  await expect(crumbs.nth(0)).not.toHaveAttribute('href', /tier=/);
});
