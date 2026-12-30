import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { metrics, stubSpeciesCount } from './data';
import { neverIdle } from './hydration';
import { SITE_BASE } from '../src/content/site-config';

const seriousOnly = (results: { violations: { impact?: string | null }[] }) =>
  results.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? ''));
/** A label as a pattern that matches only itself: a bar's label is a name, and may hold a `(` or a `.`. */
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------------------------------------------------------------------------
// M6 — By the Numbers (server-rendered dashboard)
// ---------------------------------------------------------------------------

test('by-the-numbers renders coverage, species bars, and momentum (no JS needed)', async ({ page }) => {
  await page.goto('./by-the-numbers/');
  await expect(page.getByRole('heading', { name: 'Research coverage' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /where help is wanted/i })).toBeVisible();
  // a dense species bar renders (scope to the dashboard's bar labels — "Fish"
  // also appears in the sidebar nav)
  await expect(page.locator('.md-label').filter({ hasText: 'Fish' })).toBeVisible();

  // One bar per species or group, and the stub marking matches metrics.json, which
  // decides whether there are any: asserting a stub row exists, or that none does,
  // would pin a count the data moves.
  // `.md-row` is shared with the coverage sections, so scope to the species one.
  const speciesBars = page
    .locator('.md-sec')
    .filter({ has: page.getByRole('heading', { name: /Datasets by species/i }) })
    .locator('.md-bars');
  await expect(speciesBars.locator('.md-row')).toHaveCount(metrics.species.length);
  await expect(speciesBars.locator('.md-row.stub')).toHaveCount(stubSpeciesCount);
  // Each bar opens its own animal's datasets: a class page filtered to it, or a group's whole page. The query is
  // encoded as a URL query is (round 8 of the review: "atlantic salmon" is `?species=atlantic+salmon`), and the label
  // is matched as text, not as a pattern.
  for (const s of metrics.species) {
    const link = speciesBars.locator('.md-label').filter({ hasText: new RegExp(`^${escapeRe(s.label)}$`) });
    const query = s.group || s.isStub ? '' : `?${new URLSearchParams({ species: s.species })}`;
    await expect(link).toHaveAttribute('href', `${SITE_BASE}/datasets/${s.page.toLowerCase()}/${query}`);
  }
  // A bar's number is what its link shows (round 2 of the species review): the seven-meat row names turkey and
  // sits on Mammals, and once made Turkey say one more than Birds?species=turkey listed.
  const turkey = metrics.species.find((s) => s.species === 'turkey')!;
  await speciesBars.locator('.md-label').filter({ hasText: /^Turkey$/ }).click();
  await page.waitForURL(/\/datasets\/birds\/\?species=turkey$/);
  const view = page.locator('.caail-tableview[data-ready]', { has: page.locator('.caail-sp') });
  await expect(view.locator('tbody tr').filter({ visible: true })).toHaveCount(turkey.inventoryRows);
  await page.goBack();
  // The stubs are named in the prose, as words: a list run into the next word reads as a typo.
  const stubs = metrics.species.filter((s) => s.isStub).map((s) => s.label);
  if (stubs.length > 0) {
    await expect(page.locator('.md-sec', { has: page.getByRole('heading', { name: /Datasets by species/i }) }).locator('.md-sub'))
      .toContainText(`${stubs.length} of them ${stubs.length === 1 ? 'has' : 'have'} no deposit yet (${stubs.join(', ')})`);
  }
});

/**
 * The three cross-cutting axes. Each panel must render one bar per group in
 * metrics.json AND show the same figure the corresponding hub does — that
 * dashboard-vs-hub agreement is the whole reason the tallies moved into the parser.
 * Counts are derived from the generated JSON, never pinned (see data.ts).
 */
test('by-the-numbers renders the topic, license and citation panels', async ({ page }) => {
  await page.goto('./by-the-numbers/');

  const sectionFor = (name: RegExp) =>
    page.locator('.md-sec').filter({ has: page.getByRole('heading', { name }) });

  // Subject coverage holds two bar groups: themes, then sub-topics (fine tags).
  const subjects = sectionFor(/Subject coverage/i);
  const themeBars = subjects.locator('.md-bars').nth(0);
  const tagBars = subjects.locator('.md-bars').nth(1);
  await expect(themeBars.locator('.md-row')).toHaveCount(metrics.topics.perTheme.length);
  await expect(tagBars.locator('.md-row')).toHaveCount(metrics.topics.tags);

  // the largest theme is listed first and shows its item count
  const biggest = [...metrics.topics.perTheme].sort((a, b) => b.items - a.items)[0];
  await expect(themeBars.locator('.md-row').first().locator('.md-label')).toHaveText(biggest.label);
  await expect(themeBars.locator('.md-row').first().locator('.md-val')).toHaveText(String(biggest.items));

  const lic = sectionFor(/Licensing/i);
  await expect(lic.locator('.md-bars .md-row')).toHaveCount(metrics.licenses.tiers.length);
  for (const t of metrics.licenses.tiers) {
    await expect(lic.locator(`.md-fill.tier[data-tier="${t.tier}"]`)).toHaveCount(1);
  }

  // Papers have a panel of their own: the free-to-read total, then one bar per group.
  const access = sectionFor(/free to read is not free to reuse/i);
  await expect(access.locator('.md-row')).toHaveCount(metrics.paperAccess.groups.length + 1);
  await expect(access.locator('.md-row').first().locator('.md-val')).toHaveText(String(metrics.paperAccess.freeToRead));
  for (const g of metrics.paperAccess.groups) {
    await expect(access.locator(`[data-access="${g.access}"] .md-val`)).toHaveText(String(g.count));
  }

  const cit = sectionFor(/Citation weight/i);
  await expect(cit.locator('.md-bars .md-row')).toHaveCount(metrics.citations.bands.length);
  for (const b of metrics.citations.bands) {
    await expect(cit.locator(`.md-fill.band[data-band="${b.band}"]`)).toHaveCount(1);
  }
});

test('dashboard license and citation figures match their hubs', async ({ page }) => {
  // The dashboard reads metrics.json (server-rendered); the hubs tally client-side
  // from catalog/datasets/papers. They must agree, or one of them is lying.
  await page.goto('./licenses/');
  for (const t of metrics.licenses.tiers) {
    await expect(
      page.locator(`.lh-tier-card[data-tier="${t.tier}"]`).getByText(`${t.count} resources`),
    ).toBeVisible();
  }

  await page.goto('./citations/');
  for (const b of metrics.citations.bands) {
    await expect(
      page
        .locator(`.ch-band-card[data-band="${b.band}"]`)
        .getByText(new RegExp(`\\b${b.count} of ${metrics.citations.withCount}\\b`)),
    ).toBeVisible();
  }
});

/**
 * Every bar label is a link, and the hrefs are built from slugs (`ai-tooling--methodology`,
 * `mediaoptimization`, `?t=sensory-flavor`). A wrong slug 404s silently, so walk the whole
 * dashboard and prove each destination resolves — including that an `#anchor` target really
 * exists on the page it points at.
 */
test('every dashboard label link resolves', async ({ page, baseURL }) => {
  await page.goto('./by-the-numbers/');

  const hrefs = await page.locator('.md a.md-label, .md a.md-stat').evaluateAll((els) =>
    [...new Set(els.map((e) => (e as HTMLAnchorElement).getAttribute('href') ?? ''))],
  );
  expect(hrefs.length).toBeGreaterThan(25); // areas + themes + methods + species + tiers + bands + stats

  const anchorsByPath = new Map<string, string[]>();
  for (const href of hrefs) {
    const url = new URL(href, baseURL);
    const path = url.pathname;
    const res = await page.request.get(url.toString());
    expect(res.status(), `${href} did not resolve`).toBe(200);

    if (url.hash) {
      if (!anchorsByPath.has(path)) {
        const html = await res.text();
        anchorsByPath.set(path, [...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
      }
      expect(anchorsByPath.get(path), `${href} has no matching heading id`).toContain(
        url.hash.slice(1),
      );
    }
  }
});

/**
 * The citation x theme grid, and the combined-filter drill-down its cells point at.
 * The cell number and the filtered hub must agree, since the grid is only useful if
 * clicking a 36 actually shows 36 things.
 */
test('citation x theme grid cells open a matching filtered view', async ({ page }) => {
  await page.goto('./by-the-numbers/');
  // Two subject grids now render (licensing, citations); the citations one is second.
  const grids = page.locator('.md-grid');
  await expect(grids).toHaveCount(2);
  const grid = grids.nth(1);
  await expect(grid.locator('tbody tr')).toHaveCount(metrics.citations.bySubject.length);

  // Densest non-zero cell: the one most worth being right.
  const rows = [...metrics.citations.bySubject];
  let best = { slug: '', band: '', count: 0 };
  for (const t of rows) {
    for (const b of t.cells) {
      if (b.count > best.count) best = { slug: t.slug, band: b.key, count: b.count };
    }
  }
  expect(best.count).toBeGreaterThan(0);

  // Scope to the table: DataTableViews clones qualifying tables into a mobile card
  // view, so an unscoped selector matches the cell twice.
  const cell = grid.locator(`a.md-cell[href*="band=${best.band}"][href*="t=${best.slug}"]`);
  await expect(cell).toHaveText(String(best.count));
  await cell.click();

  // The filtered hub reports the same number and shows the filter chip. Waiting on the
  // bar first also waits out the island's hydrate-then-filter gap.
  await expect(page.locator('.hf-bar')).toBeVisible();
  await expect(page.locator('.hf-bar')).toContainText(String(best.count));
  const listed = await page.locator('.ch-items > li').count();
  expect(listed).toBe(best.count);
});

test('a secondary filter can be cleared, restoring the wider view', async ({ page }) => {
  // Assert the fixtures exist rather than `!`-asserting them: a miss should fail with a
  // readable message, not a TypeError on undefined.
  const t = metrics.citations.bySubject.find((x) => x.total > 0);
  expect(t, 'no subject row with any counted items').toBeDefined();
  const b = t!.cells.find((x) => x.count > 0);
  expect(b, `no non-empty band in ${t!.slug}`).toBeDefined();
  await page.goto(`./citations/?band=${b!.key}&t=${t!.slug}`);
  // The hub is a client:load island whose filter state is applied in an effect, so the
  // list is briefly unfiltered after paint. Wait for the filter bar, which only renders
  // once a secondary filter is active, before counting anything.
  await expect(page.locator('.hf-bar')).toBeVisible();
  await expect(page.locator('.ch-items > li')).toHaveCount(b!.count);

  await page.locator('.hf-clear').first().click();

  // Clearing restores exactly the band's full population. Asserting that number (rather
  // than "the bar is gone", which is also true of a page that simply hasn't hydrated yet)
  // both auto-retries through hydration and proves the filter was the only thing removed.
  const bandTotal = metrics.citations.bands.find((x) => x.band === b!.key)!.count;
  expect(bandTotal).toBeGreaterThan(b!.count);
  await expect(page.locator('.ch-items > li')).toHaveCount(bandTotal);
  await expect(page.locator('.hf-bar')).toHaveCount(0);
});

test('by-the-numbers has no serious/critical a11y violations', async ({ page }) => {
  await page.goto('./by-the-numbers/');
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  const serious = seriousOnly(results);
  expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
});

// ---------------------------------------------------------------------------
// M5 — Citation Network (Cytoscape island)
// ---------------------------------------------------------------------------

test('citation network hydrates and renders the graph canvas', async ({ page }) => {
  await page.goto('./papers/network/');
  // client:idle → cytoscape mounts <canvas> layers into .ng-canvas
  await page.waitForSelector('.ng-canvas canvas', { timeout: 20000 });
  expect(await page.locator('.ng-canvas canvas').count()).toBeGreaterThan(0);
  await expect(page.getByText(/shared-author links/)).toBeVisible();
});

// A busy runner can keep a page from ever going idle, and an idle-only island then never
// mounts: this file's canvas waits timed out in CI (tucca-cellag/caail-planning#604).
test('the citation network mounts on a page that never goes idle', async ({ page }) => {
  const stop = await neverIdle(page);
  try {
    await page.goto('./papers/network/');
    await page.waitForSelector('.ng-canvas canvas', { timeout: 20000 });
  } finally {
    await stop();
  }
});

test('citation network has no serious/critical a11y violations', async ({ page }) => {
  await page.goto('./papers/network/');
  await page.waitForSelector('.ng-canvas canvas', { timeout: 20000 });
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  const serious = seriousOnly(results);
  expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
});

// ---------------------------------------------------------------------------
// M7 — citation edge mode (toggle on the network island)
// ---------------------------------------------------------------------------

/**
 * The `cose` layout animates nodes into place (`animate: 'end'`), so a position
 * read mid-animation is stale by the time the click lands. It also holds nodes
 * still while it computes, so a single pair of matching frames is not enough —
 * require no running element animation plus sustained stillness.
 */
async function waitForGraphSettled(page: import('@playwright/test').Page) {
  await page.evaluate(() => {
    delete (window as any).__ngSnap;
    delete (window as any).__ngStable;
  });
  await page.waitForFunction(
    () => {
      const w = window as any;
      const cy = (document.querySelector('.ng-canvas') as any).__cy;
      if (!cy || cy.nodes().length === 0) return false;
      if (cy.elements().animated()) {
        w.__ngStable = 0;
        return false;
      }
      const snapshot = JSON.stringify(cy.nodes().map((n: any) => n.renderedPosition()));
      w.__ngStable = w.__ngSnap === snapshot ? (w.__ngStable ?? 0) + 1 : 0;
      w.__ngSnap = snapshot;
      return w.__ngStable >= 3; // ~300ms of stillness at the polling interval
    },
    null,
    { timeout: 20000, polling: 100 },
  );
}

/**
 * Pick the connected, on-screen node that sits furthest from any neighbour, and
 * return its label plus its position rendered relative to the canvas — i.e.
 * exactly where a user sees it and would click. Nodes overlap after `cose`, and
 * cytoscape hands a tap to the topmost one, so an arbitrary node would make the
 * "panel names the node I clicked" assertion ambiguous.
 */
async function pickNode(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('.ng-canvas') as HTMLElement;
    const cy = (canvas as any).__cy;
    const { width, height } = canvas.getBoundingClientRect();

    const pts = cy
      .nodes()
      .filter((el: any) => el.degree() > 0)
      .map((el: any) => ({ el, p: el.renderedPosition(), r: el.renderedWidth() / 2 }))
      .filter((c: any) => c.p.x > c.r && c.p.y > c.r && c.p.x < width - c.r && c.p.y < height - c.r);

    let best: any = null;
    for (const c of pts) {
      let nearest = Infinity;
      for (const o of pts) {
        if (o.el.id() === c.el.id()) continue;
        nearest = Math.min(nearest, Math.hypot(o.p.x - c.p.x, o.p.y - c.p.y));
      }
      if (!best || nearest > best.nearest) best = { ...c, nearest };
    }
    // Fail with a clear message rather than a TypeError if a filter ever empties the set.
    if (!best) throw new Error('pickNode: no connected, on-screen node to click');
    return { label: best.el.data('label') as string, x: best.p.x as number, y: best.p.y as number };
  });
}

/** Click a node at its own rendered position; the panel must name that node. */
async function clickNode(page: import('@playwright/test').Page) {
  await waitForGraphSettled(page);
  const t = await pickNode(page);
  await page.locator('.ng-canvas').click({ position: { x: t.x, y: t.y } });
  await expect(page.locator('.ng-panel')).toBeVisible();
  await expect(page.locator('.ng-panel .ng-slug')).toHaveText(t.label);
}

/**
 * The smallest connected node whose centre no other node covers. Small nodes are
 * the ones the fix is about, and cytoscape hands a tap to the topmost element, so
 * excluding covered ones keeps "the panel names the node I clicked" unambiguous.
 */
async function pickSmallNode(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('.ng-canvas') as HTMLElement;
    const cy = (canvas as any).__cy;
    const { width, height } = canvas.getBoundingClientRect();
    const all = cy.nodes().map((el: any) => ({ el, p: el.renderedPosition(), r: el.renderedWidth() / 2 }));
    const cand = all
      .filter((c: any) => c.el.degree() > 0 && c.p.x > c.r && c.p.y > c.r && c.p.x < width - c.r && c.p.y < height - c.r)
      .filter((c: any) => !all.some((o: any) => o.el.id() !== c.el.id() && Math.hypot(o.p.x - c.p.x, o.p.y - c.p.y) < o.r))
      .sort((a: any, b: any) => a.r - b.r);
    if (!cand.length) throw new Error('pickSmallNode: no uncovered small node');
    const c = cand[0];
    return { label: c.el.data('label') as string, x: c.p.x as number, y: c.p.y as number, r: c.r as number };
  });
}

/**
 * A rendered edge midpoint that lies clear of every node body — a spot that sat
 * inside the edge's invisible hit band before the `events: no` fix.
 */
async function pickEdgeMidpoint(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('.ng-canvas') as HTMLElement;
    const cy = (canvas as any).__cy;
    const canvasRect = canvas.getBoundingClientRect();
    const { width, height } = canvasRect;
    // When a node panel is open it overlays the canvas; a midpoint under it can't receive
    // the click (the panel intercepts it), so skip that region. Panel rect in canvas-local
    // coords; null when no panel is open (other callers).
    const pr = (() => {
      const panel = document.querySelector('.ng-panel');
      if (!panel) return null;
      const r = panel.getBoundingClientRect();
      return { x0: r.left - canvasRect.left, y0: r.top - canvasRect.top, x1: r.right - canvasRect.left, y1: r.bottom - canvasRect.top };
    })();
    const nodes = cy.nodes().map((n: any) => ({ p: n.renderedPosition(), r: n.renderedWidth() / 2 + 4 }));
    for (const e of cy.edges()) {
      const m = e.renderedMidpoint();
      if (!m || m.x < 5 || m.y < 5 || m.x > width - 5 || m.y > height - 5) continue;
      if (nodes.some((n: any) => Math.hypot(n.p.x - m.x, n.p.y - m.y) <= n.r)) continue;
      if (pr && m.x >= pr.x0 && m.x <= pr.x1 && m.y >= pr.y0 && m.y <= pr.y1) continue;
      return { x: m.x as number, y: m.y as number };
    }
    throw new Error('pickEdgeMidpoint: no edge midpoint clear of nodes');
  });
}

test('edge-mode toggle switches shared-author ↔ citation', async ({ page }) => {
  await page.goto('./papers/network/');
  await page.waitForSelector('.ng-canvas canvas', { timeout: 20000 });

  const author = page.getByRole('button', { name: 'Shared author' });
  const citation = page.getByRole('button', { name: 'Citation' });
  // Default is shared-author.
  await expect(author).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText(/shared-author links/)).toBeVisible();

  await citation.click();
  await expect(citation).toHaveAttribute('aria-pressed', 'true');
  await expect(author).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByText(/citation links/)).toBeVisible();
  await expect(page.locator('.ng-canvas')).toHaveAttribute('aria-label', /Citation network/);

  // Toggling back restores shared-author.
  await author.click();
  await expect(page.getByText(/shared-author links/)).toBeVisible();
});

test('citation-mode node panel shows cites / cited-by counts', async ({ page }) => {
  await page.goto('./papers/network/');
  await page.waitForSelector('.ng-canvas canvas', { timeout: 20000 });
  await page.getByRole('button', { name: 'Citation' }).click();
  await expect(page.getByText(/citation links/)).toBeVisible();

  await clickNode(page);
  await expect(page.locator('.ng-panel .ng-degree')).toContainText(/cites \d+ · cited by \d+/);
});

// ---------------------------------------------------------------------------
// Edges are illustration only. They carry `events: no` so they leave cytoscape's
// hit-testing: a thin edge otherwise has a wide invisible tap band that both
// makes it selectable and swallows clicks aimed just off a small node (the node
// reads as unselectable). These guard both halves of that fix.
// ---------------------------------------------------------------------------

test('edges are inert — clicking a connection selects nothing and clears the panel', async ({ page }) => {
  await page.goto('./papers/network/');
  await page.waitForSelector('.ng-canvas canvas', { timeout: 20000 });

  // Open a panel first, so the edge click has something to (not) leave behind.
  await clickNode(page);
  await expect(page.locator('.ng-panel')).toBeVisible();

  const e = await pickEdgeMidpoint(page);
  await page.locator('.ng-canvas').click({ position: { x: e.x, y: e.y } });

  // The tap falls through to the background: no edge selected, panel cleared.
  const selectedEdges = await page.evaluate(
    () => (document.querySelector('.ng-canvas') as any).__cy.$(':selected').edges().length,
  );
  expect(selectedEdges).toBe(0);
  await expect(page.locator('.ng-panel')).toHaveCount(0);
});

test('a small node selects when clicked at its centre', async ({ page }) => {
  await page.goto('./papers/network/');
  await page.waitForSelector('.ng-canvas canvas', { timeout: 20000 });
  await waitForGraphSettled(page);

  const t = await pickSmallNode(page);
  await page.locator('.ng-canvas').click({ position: { x: t.x, y: t.y } });
  await expect(page.locator('.ng-panel')).toBeVisible();
  await expect(page.locator('.ng-panel .ng-slug')).toHaveText(t.label);
});

test('the graph render layers share the container origin (no stray flow margin)', async ({ page }) => {
  await page.goto('./papers/network/');
  await page.waitForSelector('.ng-canvas canvas', { timeout: 20000 });

  // Cytoscape renders into sibling <canvas> layers. Under Starlight's prose
  // `* + *` rule the 2nd/3rd would gain a 1rem top margin, drawing the node layer
  // ~16px below where hit-testing (container origin) looks — so clicks would land
  // above the visual nodes. Every layer must share the container's top. A
  // coordinate-space assertion is the reliable guard (a pixel/click check would
  // need heavy screenshot analysis, or would clip the disc).
  const deltas = await page.evaluate(() => {
    const cont = document.querySelector('.ng-canvas') as HTMLElement;
    const top = cont.getBoundingClientRect().top;
    return [...cont.querySelectorAll('canvas')].map((cv) => Math.round(cv.getBoundingClientRect().top - top));
  });
  expect(deltas.length).toBeGreaterThanOrEqual(3); // cytoscape stacks 3 render layers
  expect(deltas).toEqual(deltas.map(() => 0));
});

// ---------------------------------------------------------------------------
// Tap-offset regression guard.
//
// Cytoscape caches the container's viewport position (`containerBB`, from
// getBoundingClientRect) with no TTL, and only invalidates it on cy.resize(), a
// pixel-ratio change, or scroll/transitionend/animationend on the container or
// an ancestor. So a *pure positional* shift — the container moves while its
// width and height stay the same — leaves the cache stale and offsets every tap
// by that delta. A ResizeObserver cannot see it (the box never changes), and
// cytoscape already ships one anyway.
//
// Growing the controls above the graph reproduces exactly that: `.ng-canvas` is
// `width:100%; height:min(72vh,640px)`, so only its `top` moves. In production
// the same shift comes from the async webfont swap reflowing the prose above.
// ---------------------------------------------------------------------------

test('node taps stay aligned after the container moves without resizing', async ({ page }) => {
  await page.goto('./papers/network/');
  await page.waitForSelector('.ng-canvas canvas', { timeout: 20000 });

  const before = await page.locator('.ng-canvas').boundingBox();

  await page.evaluate(() => {
    (document.querySelector('.ng-controls') as HTMLElement).style.paddingBottom = '120px';
  });

  const after = await page.locator('.ng-canvas').boundingBox();
  // The container moved down but kept its size — the case nothing observes.
  expect(after!.y).toBeGreaterThan(before!.y + 100);
  expect(after!.width).toBeCloseTo(before!.width, 0);
  expect(after!.height).toBeCloseTo(before!.height, 0);

  await clickNode(page);
});
