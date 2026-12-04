import { test, expect } from '@playwright/test';
import { topics, type TopicCounts } from './data';
import { CONTACT_EMAIL } from '../src/lib/report';
import { TOPIC_CONTENT_TYPES } from '../src/lib/topic-types';

// ---------------------------------------------------------------------------
// TopicsBand — the homepage subject band (tucca-cellag/caail-planning#199).
//
// Every figure here is read from the parser's output rather than pinned, per the
// note in data.ts: an assertion that survives a content merge is a real
// parser-to-render consistency check, and one that doesn't is noise someone will
// eventually triage away.
//
// The zero test is the one that matters. A rendered `0` is how the band shows that
// a theme holds nothing of one content type, and it is exactly the detail a later
// tidy-up would remove as visual clutter. When no theme has an empty type there is
// no zero to show, and the test skips until one exists again.
// ---------------------------------------------------------------------------

test.use({ viewport: { width: 1600, height: 900 } });

/**
 * The types the cards render, in card order, and the labels the band prints: the shared
 * list the band itself reads. The per-type test below is what catches a band that drops a
 * type from it. Whether the list leaves out a type the DB holds is parse's to refuse
 * (assertItemsOnAxis) and topic-types.test.ts's to catch against the schema.
 */
const TYPES: { key: keyof TopicCounts; label: string }[] = TOPIC_CONTENT_TYPES.map((t) => ({
  key: t.type,
  label: t.plural,
}));

test.beforeEach(async ({ page }) => {
  await page.goto('./');
});

test('the band renders one card per theme, each deep-linking to its own topic view', async ({ page }) => {
  const cards = page.locator('#topics .card');
  await expect(cards).toHaveCount(topics.themes.length);

  for (const theme of topics.themes) {
    const card = page.locator(`#topics .card[href$="?t=${theme.slug}"]`);
    await expect(card, `no card deep-links to ${theme.slug}`).toHaveCount(1);
    await expect(card.locator('h3')).toHaveText(theme.label);
  }
});

test('each card reports the parser\'s per-type counts, and only those types', async ({ page }) => {
  for (const theme of topics.themes) {
    const card = page.locator(`#topics .card[href$="?t=${theme.slug}"]`);
    const pairs = await card.locator('.cell').evaluateAll((els) =>
      els.map((e) => ({
        label: e.querySelector('dt')?.textContent?.trim() ?? '',
        value: e.querySelector('dd')?.textContent?.trim() ?? '',
      })),
    );
    expect(pairs, `${theme.slug} card`).toEqual(
      TYPES.map((t) => ({ label: t.label, value: String(theme.counts[t.key]) })),
    );
  }
});

test('a theme with an empty content type shows the zero rather than omitting it', async ({ page }) => {
  // Derived, not named: whichever themes currently have an empty column are the
  // ones this asserts on, so the test tracks the corpus instead of pinning
  // Scaffolding & Biomaterials forever.
  const withEmpty = topics.themes.filter((t) => TYPES.some((ty) => t.counts[ty.key] === 0));
  // A fully populated corpus is a legitimate state, not a regression: there is then no zero to
  // check, so the test skips rather than fails.
  test.skip(withEmpty.length === 0, 'no theme has an empty content type, so there is no zero to check');

  for (const theme of withEmpty) {
    const card = page.locator(`#topics .card[href$="?t=${theme.slug}"]`);
    for (const ty of TYPES.filter((t) => theme.counts[t.key] === 0)) {
      const cell = card.locator(`.cell:has(dt:text-is("${ty.label}"))`);
      await expect(cell, `${theme.slug} → ${ty.label}`).toHaveAttribute('data-empty', 'true');
      await expect(cell.locator('dd')).toHaveText('0');
      await expect(cell).toBeVisible();
    }
  }
});

test('no card presents a total, which would read as a completeness claim', async ({ page }) => {
  for (const theme of topics.themes) {
    // Only meaningful where the total is distinguishable from the parts it sums;
    // if it collides with one of them the absence check cannot tell them apart.
    const parts = TYPES.map((t) => theme.counts[t.key]);
    if (parts.includes(theme.counts.total)) continue;

    const card = page.locator(`#topics .card[href$="?t=${theme.slug}"]`);
    const numbers = await card
      .locator('.cell dd')
      .evaluateAll((els) => els.map((e) => Number(e.textContent?.trim())));
    expect(numbers, `${theme.slug} renders its total`).not.toContain(theme.counts.total);
  }
});

test('each card\'s count pairs fill every row, and no label or value wraps', async ({ page }) => {
  // One pair per content type, two to a row; with an odd number of types the last pair
  // spans the row rather than sitting in half of it (the `.counts` comment in
  // TopicsBand.astro says why). At this width, four cards to a row, is where a wider count
  // grid wrapped "field reports" onto two lines, so it is checked here.
  const cards = await page.locator('#topics .card').evaluateAll((els) =>
    els.map((card) => {
      const lines = (el: Element) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
      };
      const grid = card.querySelector('.counts')!.getBoundingClientRect();
      const cells = [...card.querySelectorAll('.cell')].map((c) => ({
        label: c.querySelector('dt')?.textContent?.trim() ?? '',
        top: Math.round(c.getBoundingClientRect().top),
        right: c.getBoundingClientRect().right,
        lines: Math.max(lines(c.querySelector('dt')!), lines(c.querySelector('dd')!)),
      }));
      return { href: card.getAttribute('href') ?? '', gridRight: grid.right, cells };
    }),
  );
  expect(cards).toHaveLength(topics.themes.length);
  for (const { href, gridRight, cells } of cards) {
    for (const c of cells) expect(c.lines, `${href}: "${c.label}" wraps`).toBe(1);
    for (const top of new Set(cells.map((c) => c.top))) {
      const row = cells.filter((c) => c.top === top);
      const rowRight = Math.max(...row.map((c) => c.right));
      expect(
        Math.abs(rowRight - gridRight),
        `${href}: the row holding ${row.map((c) => `"${c.label}"`).join(', ')} stops short of the card's edge`,
      ).toBeLessThan(1);
    }
  }
});

test('every card carries a lead slot, in exactly one of two states', async ({ page }) => {
  // Deliberately NOT imported from src/lib/topic-curators: that module imports
  // topics.json, and Playwright's ESM loader rejects a JSON import without an import
  // attribute. Asserting the page against itself is the better test anyway — the module
  // already fails the build on a slug typo, so what is left to catch is the two surfaces
  // disagreeing, and that is visible here without any source of truth to import.
  const slots = page.locator('#topics .lead-slot');
  await expect(slots).toHaveCount(topics.themes.length);

  const states = await slots.evaluateAll((els) =>
    els.map((e) => ({
      open: e.getAttribute('data-open') === 'true',
      text: (e.textContent ?? '').replace(/\s+/g, ' ').trim(),
    })),
  );

  for (const s of states) {
    if (s.open) {
      expect(s.text, 'an open slot should say so').toBe('Lead open');
    } else {
      // A held slot must name somebody. "Lead" alone would be a slot that claims a lead
      // and shows none, which reads worse than the open state it is trying not to be.
      expect(s.text.replace(/^Lead\s*/, '').length, 'a held slot names nobody').toBeGreaterThan(0);
      expect(s.text).not.toBe('Lead open');
    }
  }
});

test('the recruitment banner agrees with the cards about how many themes are open', async ({ page }) => {
  const total = topics.themes.length;
  const open = await page.locator('#topics .lead-slot[data-open="true"]').count();

  const banner = page.locator('#topics .recruit');
  await expect(banner).toBeVisible();
  // The figure and the cards are rendered from one helper, so a mismatch means the copy
  // was hand-edited away from the data — the exact drift the derived count exists to stop.
  await expect(banner.locator('.recruit-lede')).toHaveText(
    `${open} of the ${total} themes have no lead.`,
  );

  // The sentence that stops a name reading as an endorsement of every placement inside
  // its theme, while those placements are still being re-verified. Trim this copy and the
  // guarantee disappears silently, so it is pinned.
  await expect(banner).toContainText('not a guarantee that every entry in it is right');
});

// The homepage band and the Topics hub render the same Topic leads panel wording (LEAD_CV_ASK in topic-curators.ts),
// so both are checked here: each asks for a CV and gives CAAIL's contact address as a working mailto link. The ask is
// pinned as text, like the guarantee above, since topic-curators.ts imports topics.json, which a spec cannot import.
test('both Topic leads panels ask for a CV by email', async ({ page }) => {
  for (const [route, selector] of [['./', '#topics .recruit'], ['./topics/', '.th-recruit']] as const) {
    if (route !== './') await page.goto(route);
    const panel = page.locator(selector);
    await expect(panel, `${route} has its Topic leads panel`).toBeVisible();
    await expect(panel).toContainText(`Send your CV, and the theme you work in, to ${CONTACT_EMAIL}.`);
    await expect(panel.locator(`a[href="mailto:${CONTACT_EMAIL}"]`)).toHaveText(CONTACT_EMAIL);
  }
});

test('the band stays out of the search index', async ({ page }) => {
  // Not tidiness. Indexed, the band puts all eight theme labels on the splash page and
  // Pagefind ranks it above the pages actually about those subjects: searching
  // "bioprocess" stops returning /research-areas/bioprocess/ at all, failing
  // explorer.spec.ts's prose-indexing test and privacy.spec.ts's search-event test.
  // Those two are the behavioural guard; this assertion exists so the failure names its
  // own cause instead of reading as a search bug.
  //
  // Re-testing that claim needs a controlled protocol, because two confounds each produced
  // a false answer once: a NUL-byte `dist/pagefind/*` from an incremental build, and a
  // manually started preview server surviving a `rm -rf dist` and being adopted by
  // `reuseExistingServer`. See the comment on the section in TopicsBand.astro.
  await expect(page.locator('#topics')).toHaveAttribute('data-pagefind-ignore', '');
});

test('the band is not offset by Starlight prose-flow margins', async ({ page }) => {
  // Starlight's `.sl-markdown-content` flow rule gives every non-first sibling a
  // `margin-top`, and its `+` selector excludes <a>. The cards are anchors so they
  // escape it the way SectionsGrid does — but the count cells inside each card are
  // <div>s, and so is `.grid` itself, which is exactly the shape the rule does match.
  //
  // `.grid` is asserted FIRST because the original version of this test checked only
  // `.cell` — which was already explicitly `margin: 0` — so it passed green while `.grid`
  // carried a real 16px of `--sl-content-gap-y`. A regression test that cannot fail on
  // the defect it is named for is worse than none, because it certifies the thing it
  // never looked at. Shown failing before being trusted: run against the build that
  // predates the `.grid { margin: 0 }` fix, this line reports 16px.
  await expect(page.locator('#topics .grid')).toHaveCSS('margin-top', '0px');

  const cells = page.locator('#topics .card').first().locator('.cell');
  await expect(cells).toHaveCount(TYPES.length);
  for (let i = 0; i < TYPES.length; i++) {
    await expect(cells.nth(i)).toHaveCSS('margin-top', '0px');
  }

  // The two Starlight description-list rules the component resets. Both were measured
  // live before the reset existed (dt at 700, dd with 16px of leading padding), and both
  // silently contradicted a comment in the stylesheet, so they are pinned rather than
  // trusted to stay reset.
  const firstCell = cells.first();
  await expect(firstCell.locator('dt')).toHaveCSS('font-weight', '400');
  await expect(firstCell.locator('dd')).toHaveCSS('padding-inline-start', '0px');

  // At 1600px the grid is four columns, so the first four cards share a row.
  const tops = await page
    .locator('#topics .card')
    .evaluateAll((els) => els.slice(0, 4).map((e) => Math.round(e.getBoundingClientRect().top)));
  expect(new Set(tops).size, 'cards in one row are vertically offset').toBe(1);
});
