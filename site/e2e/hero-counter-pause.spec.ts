import { test, expect, type Page } from '@playwright/test';

/**
 * The hero's pause control (WCAG 2.2.2, tucca-cellag/caail-planning#887), as it acts on
 * the counter. The same control holds the graphic's loops; hero-graphic.spec.ts covers
 * that half.
 *
 * The counter retypes itself and its caret blinks without end, so the reader needs a
 * control that stops both. Timers run on Playwright's clock, so these assert what the
 * loop does rather than how fast a machine happens to run it.
 */

const BUTTON = '.hero .tick-pause';
const live = (page: Page) => page.locator('.hero .tick').innerText();

async function caretStill(page: Page) {
  return page.locator('.hero .tick .tick-caret').evaluate((el) => {
    const s = getComputedStyle(el);
    return s.display === 'none' || s.animationPlayState === 'paused' || s.animationName === 'none';
  });
}

/** Every distinct text the counter shows while the clock runs `ms`, sampled each 50ms. */
async function textsOver(page: Page, ms: number) {
  const seen = new Set<string>();
  for (let t = 0; t < ms; t += 50) {
    await page.clock.runFor(50);
    seen.add(await live(page));
  }
  return seen;
}

test('the pause control stops the typing and the caret, and play resumes them', async ({ page }) => {
  await page.clock.install();
  await page.goto('./');
  const button = page.locator(BUTTON);
  await expect(button).toBeVisible();
  await expect(button).toHaveAccessibleName('Pause animations');

  // Running: over two full holds the counter must move on, or the rest proves nothing.
  expect((await textsOver(page, 5000)).size, 'the counter never moved, so pausing it shows nothing').toBeGreaterThan(1);
  expect(await caretStill(page), 'the caret is not animating while the counter runs').toBe(false);

  // Reachable and operable from the keyboard: Tab from the link before it, then Enter.
  await page.locator('.hero .tick-cap').focus();
  await page.keyboard.press('Tab');
  await expect(button).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(button).toHaveAccessibleName('Play animations');
  expect(await caretStill(page), 'the caret still blinks after pausing').toBe(true);
  const paused = await textsOver(page, 8000);
  expect([...paused], 'the counter kept typing after pausing').toHaveLength(1);

  // Returning to the tab must not override the reader's choice.
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect([...(await textsOver(page, 4000))], 'a visibility change restarted a paused counter').toHaveLength(1);

  await page.keyboard.press('Space');
  await expect(button).toHaveAccessibleName('Pause animations');
  expect(await caretStill(page)).toBe(false);
  expect((await textsOver(page, 5000)).size, 'play did not resume the counter').toBeGreaterThan(1);
});

test('only the live counter shows a caret: the width reserve keeps its carets hidden while it runs', async ({ page }) => {
  // The reserve repeats every entry, carets included, for their width alone. A caret
  // shown there would sit on the live text, blinking.
  await page.goto('./');
  await expect(page.locator(BUTTON)).toBeVisible();
  expect(await caretStill(page), 'the live caret is not blinking, so the hero is not live and this shows nothing').toBe(false);

  const reserve = await page.locator('.hero .tick-reserve .tick-caret').evaluateAll((els) =>
    els.map((el) => {
      const s = getComputedStyle(el);
      return `${s.visibility} ${s.animationName}`;
    }),
  );
  expect(reserve.length, 'the width reserve holds no carets').toBeGreaterThan(0);
  expect(reserve, 'a width-reserve caret shows or blinks while the counter runs').toEqual(reserve.map(() => 'hidden none'));
});

test('pausing and playing keep the counter column its width, so the routes beside it stay put', async ({ page }) => {
  // The reserve sizes the column. Pausing hides the live caret only; a reserve that lost
  // its carets too would narrow the column and move the routes beside it.
  await page.goto('./');
  const button = page.locator(BUTTON);
  await expect(button).toBeVisible();
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const width = () => page.locator('.hero .tick-col').evaluate((el) => el.getBoundingClientRect().width);
  const running = await width();

  await button.click();
  await expect(button).toHaveAccessibleName('Play animations');
  const paused = await width();
  expect(paused, `the counter column went from ${running}px to ${paused}px on Pause`).toBe(running);

  await button.click();
  await expect(button).toHaveAccessibleName('Pause animations');
  const played = await width();
  expect(played, `the counter column went from ${running}px to ${played}px on Play`).toBe(running);
});

test('no control is offered when nothing moves: reduced motion, or no script', async ({ page, request, browser, baseURL }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('./');
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
  await expect(page.locator(BUTTON)).toBeHidden();

  // Served HTML, as a reader with JavaScript off gets it: the button is there but pending.
  const html = await (await request.get('./')).text();
  expect(html).toMatch(/<button[^>]*class="[^"]*tick-pause[^"]*"[^>]*\sdata-pending[\s>]/);

  // And with the script off nothing moves: the caret neither shows nor blinks, since
  // there is no control to stop it.
  const ctx = await browser.newContext({ baseURL, javaScriptEnabled: false, reducedMotion: 'no-preference' });
  const noScript = await ctx.newPage();
  await noScript.goto('./');
  await expect(noScript.locator(BUTTON)).toBeHidden();
  const caret = await noScript.locator('.hero .tick .tick-caret').evaluate((el) => {
    const s = getComputedStyle(el);
    return { visibility: s.visibility, animation: s.animationName };
  });
  expect(caret, 'with no script the caret shows or blinks, and nothing can stop it').toEqual({ visibility: 'hidden', animation: 'none' });
  await ctx.close();
});

test('turning reduced motion off after loading with it on moves nothing', async ({ page }) => {
  // The loop never starts on this page view, so no control will ever appear: its
  // reserved row must not open when the preference changes. Nor may the column change
  // width, which would move the routes beside it: the reserve that sizes it keeps its
  // carets under either preference.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('./');
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const col = page.locator('.hero .tick-col');
  const before = await col.evaluate((el) => el.getBoundingClientRect().height);
  const widthBefore = await col.evaluate((el) => el.getBoundingClientRect().width);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(page.locator(BUTTON)).toBeHidden();
  const after = await col.evaluate((el) => el.getBoundingClientRect().height);
  expect(after, `the counter column grew from ${before}px to ${after}px when reduced motion was turned off`).toBe(before);
  const widthAfter = await col.evaluate((el) => el.getBoundingClientRect().width);
  expect(widthAfter, `the counter column went from ${widthBefore}px to ${widthAfter}px wide when reduced motion was turned off`).toBe(widthBefore);
});

test('turning reduced motion on after load pauses the counter and keeps its control, and focus on it', async ({ page }) => {
  // The script reads the preference at load. A reader who asks for less motion later gets
  // the loop paused, and the control they may be focused on stays where it is.
  await page.clock.install();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('./');
  const button = page.locator(BUTTON);
  await expect(button).toBeVisible();
  // The counter column keeps its width throughout, or the routes beside it move.
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const width = () => page.locator('.hero .tick-col').evaluate((el) => el.getBoundingClientRect().width);
  const running = await width();
  expect((await textsOver(page, 5000)).size, 'the counter never moved, so stopping it shows nothing').toBeGreaterThan(1);

  await button.focus();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(button, 'the control vanished when reduced motion came on').toBeVisible();
  await expect(button, 'focus left the control when reduced motion came on').toBeFocused();
  await expect(button).toHaveAccessibleName('Play animations');
  expect([...(await textsOver(page, 8000))], 'the counter kept typing after reduced motion came on').toHaveLength(1);
  expect(await caretStill(page), 'the caret still blinks under reduced motion').toBe(true);
  const reduced = await width();
  expect(reduced, `the counter column went from ${running}px to ${reduced}px when reduced motion came on`).toBe(running);

  // Turning it off again leaves the pause standing until the reader presses Play.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(button).toHaveAccessibleName('Play animations');
  expect([...(await textsOver(page, 4000))], 'turning reduced motion off restarted the counter by itself').toHaveLength(1);
  const restored = await width();
  expect(restored, `the counter column went from ${running}px to ${restored}px when reduced motion was turned off`).toBe(running);
});

test('enabling the control moves nothing: its row is reserved before the script runs', async ({ browser, baseURL }) => {
  // The script enables the button after first paint, so a row that appeared then would
  // shift the hero and everything below it. Measured with the script off and on.
  const heights: number[] = [];
  for (const javaScriptEnabled of [false, true]) {
    const ctx = await browser.newContext({ baseURL, javaScriptEnabled, reducedMotion: 'no-preference' });
    const page = await ctx.newPage();
    await page.goto('./');
    if (javaScriptEnabled) await expect(page.locator(BUTTON)).toBeVisible();
    else await expect(page.locator(BUTTON)).toBeHidden();
    heights.push(await page.locator('.hero .tick-col').evaluate((el) => el.getBoundingClientRect().height));
    await ctx.close();
  }
  expect(heights[1], `the counter column is ${heights[0]}px tall before the script and ${heights[1]}px after`).toBe(heights[0]);
});
