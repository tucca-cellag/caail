import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { awaitHydrated } from './hydration';
import { escapeRegExp } from '../src/lib/escape-regexp';

/**
 * Ground truths read from the parser's generated reports.json rather than
 * hard-coded, so adding an edition (or next year's series) exercises the same
 * assertions instead of reddening unrelated tests. Mirrors e2e/data.ts.
 */
type Report = {
  id: string;
  seriesSlug: string | null;
  current: boolean;
  supersededBy: string | null;
};
const dataDir = fileURLToPath(new URL('../src/content/data/', import.meta.url));
const RECORDS = (JSON.parse(readFileSync(`${dataDir}reports.json`, 'utf8')) as { reports: Report[] }).reports;
const SERIES_COUNT = new Set(RECORDS.map((r) => r.seriesSlug ?? r.id)).size;
const CURRENT_COUNT = RECORDS.filter((r) => r.current).length;
const SUPERSEDED_COUNT = RECORDS.length - CURRENT_COUNT;

test('the field reports page renders one card per edition, grouped by series', async ({ page }) => {
  await page.goto('./field-reports/');
  await awaitHydrated(page, 'FieldReports');
  await expect(page.locator('.cb-grp').first()).toBeVisible();
  await expect(page.locator('.cb-grp')).toHaveCount(SERIES_COUNT);
  await expect(page.locator('.cb-card')).toHaveCount(RECORDS.length);
});

test('the current edition of each series is badged, superseded editions link forward', async ({ page }) => {
  await page.goto('./field-reports/');
  await awaitHydrated(page, 'FieldReports');
  await expect(page.locator('.fr-current')).toHaveCount(CURRENT_COUNT);
  await expect(page.locator('.fr-superseded')).toHaveCount(SUPERSEDED_COUNT);

  // Every "superseded → see <edition>" link resolves to exactly one edition
  // card on the page (the derived current edition of its series).
  const links = page.locator('.fr-super-link');
  const n = await links.count();
  expect(n).toBe(RECORDS.filter((r) => r.supersededBy !== null).length);
  for (let i = 0; i < n; i++) {
    const href = await links.nth(i).getAttribute('href');
    expect(href).toBeTruthy();
    expect(href!.startsWith('#')).toBe(true);
    await expect(page.locator(href!)).toHaveCount(1);
  }
});

test('the cards render one topic chip per topic the served api/reports.json gives a report', async ({ page, request }) => {
  // Read from the served endpoints, not src/content/data: the chips and the API files are
  // outputs of one model, and this is the check that they still agree.
  const res = await request.get('./api/reports.json');
  expect(res.ok()).toBe(true);
  const served = (await res.json()) as { reports: { id: string; topics: { slug: string }[] }[] };
  const expected = served.reports.reduce((n, r) => n + r.topics.length, 0);

  await page.goto('./field-reports/');
  await awaitHydrated(page, 'FieldReports');
  await expect(page.locator('.cb-grp').first()).toBeVisible();
  await expect(page.locator('.cb-card .topic-chip')).toHaveCount(expected);

  // And api/topics.json lists each report under each slug it is tagged with, so a chip's
  // subject is one an agent can look up. Before reports were on the topic axis the index
  // had no list for them at all.
  const topicsRes = await request.get('./api/topics.json');
  expect(topicsRes.ok()).toBe(true);
  const { index } = (await topicsRes.json()) as { index: Record<string, { reports?: string[] }> };
  for (const r of served.reports) {
    for (const t of r.topics) {
      expect(index[t.slug]?.reports ?? [], `api/topics.json does not list ${r.id} under ${t.slug}`).toContain(r.id);
    }
  }
  const indexed = Object.values(index).reduce((n, e) => n + (e.reports ?? []).length, 0);
  expect(indexed, 'api/topics.json lists a report under a slug its record does not carry').toBe(expected);
});

test('each report topic chip leads to a /topics/ view that lists that report', async ({ page }) => {
  // A chip links to /topics/?t=<slug>. Before field reports were on the topic axis that
  // view listed every other tagged content type and not the report the reader came from.
  await page.goto('./field-reports/');
  await awaitHydrated(page, 'FieldReports');
  const chips = await page.locator('.cb-card').evaluateAll((cards) =>
    cards.flatMap((card) =>
      [...card.querySelectorAll('a.topic-chip')].map((a) => ({ card: card.id, href: a.getAttribute('href') ?? '' })),
    ),
  );
  test.skip(chips.length === 0, 'no field report carries a topic, so there is no chip to follow');

  for (const { card, href } of chips) {
    await page.goto(href);
    await awaitHydrated(page, 'TopicHub');
    // The hub links a report to its own card, by the id the card carries on this page.
    await expect(page.locator(`a.th-item[href$="#${card}"]`), `${href} does not list #${card}`).toHaveCount(1);
  }
});

test('a report the /topics/ hub lists says when a newer edition supersedes it', async ({ page }) => {
  // A topic tag says nothing about recency, so the hub listed a tagged superseded edition
  // exactly like a current one, under a chip that leads there from the edition's own card.
  // Each listed edition is checked against what this page says of it: its card's
  // "superseded · see <edition>" link, or none. Read from the page, not from reports.json,
  // so no copy of the anchor rule is needed here.
  await page.goto('./field-reports/');
  await awaitHydrated(page, 'FieldReports');
  const cards = await page.locator('.cb-card').evaluateAll((els) =>
    els.map((card) => ({
      card: card.id,
      successor: card.querySelector('a.fr-super-link')?.getAttribute('href') ?? null,
      chips: [...card.querySelectorAll('a.topic-chip')].map((a) => a.getAttribute('href') ?? ''),
    })),
  );
  const listed = cards.filter((c) => c.chips.length > 0);
  test.skip(listed.length === 0, 'no field report carries a topic, so the hub lists none');

  for (const { card, successor, chips } of listed) {
    for (const href of chips) {
      await page.goto(href);
      await awaitHydrated(page, 'TopicHub');
      const row = page.locator('.th-items > li', { has: page.locator(`a.th-item[href$="#${card}"]`) });
      await expect(row, `${href} does not list #${card}`).toHaveCount(1);
      const note = row.locator('.th-edition-note');
      if (successor === null) {
        await expect(note, `${href} marks the current edition #${card} as superseded`).toHaveCount(0);
        continue;
      }
      await expect(note, `${href} lists the superseded edition #${card} with no note`).toBeVisible();
      await expect(note.locator('a')).toHaveAttribute('href', new RegExp(`${escapeRegExp(successor)}$`));
      // The note is new markup inside a link list, on a view no other axe run loads.
      const results = await new AxeBuilder({ page }).analyze();
      expect(results.violations).toEqual([]);
    }
  }
});

test('the field reports page has no axe violations', async ({ page }) => {
  await page.goto('./field-reports/');
  await awaitHydrated(page, 'FieldReports');
  await expect(page.locator('.cb-grp').first()).toBeVisible();
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});
