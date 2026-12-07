import { test, expect, type Page } from '@playwright/test';

/**
 * The homepage hero's graphic (HeroGraphic.astro) runs a pointer parallax and a set of
 * infinite CSS animations. These tests assert the mechanism, never frame timing,
 * which is too noisy to gate on (tucca-cellag/caail-planning#650):
 *
 * - a burst of pointer moves reads the hero's box at most once and writes the two
 *   parallax properties once each per frame, through a passive listener;
 * - the animations pause while the hero is off-screen and resume when it returns;
 * - under reduced motion there is no animation and no parallax, as before;
 * - on a layout that hides the graphic, moves write nothing;
 * - while the graphic is off-screen the parallax rests, and only a new move shifts it;
 * - the reader's Pause/Play control (WCAG 2.2.2) holds the loops and the parallax until
 *   they press Play, is offered only when something moves, appears without shifting
 *   anything, and looks like the hero counter's control.
 */

const PAUSE = '.hero .hg-pause';

// Hero.astro hides the graphic on narrow layouts, so these need a desktop viewport.
// Pinned here so a narrower project default fails as a missing graphic, not as broken
// logic. The one test about the hidden layout sets its own.
test.use({ viewport: { width: 1280, height: 720 } });

type Probe = { rects: number; writes: number; options: unknown[] };

// Installed before any page script runs, so it sees the component's own listener.
// Counts layout reads of the hero's box and writes of the parallax properties, and
// records the options each pointermove listener on the hero was added with.
function instrument() {
  const w = window as unknown as { __hg: Probe };
  w.__hg = { rects: 0, writes: 0, options: [] };
  const rect = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.classList.contains('hero')) w.__hg.rects++;
    return rect.call(this);
  };
  const setProperty = CSSStyleDeclaration.prototype.setProperty;
  CSSStyleDeclaration.prototype.setProperty = function (this: CSSStyleDeclaration, name: string, value: string | null, priority?: string) {
    if (name === '--hgx' || name === '--hgy') w.__hg.writes++;
    return setProperty.call(this, name, value, priority);
  };
  const add = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (
    this: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ) {
    if (type === 'pointermove' && this instanceof Element && this.classList.contains('hero')) {
      w.__hg.options.push(options ?? null);
    }
    return add.call(this, type, listener, options);
  };
}

// Dispatches `n` pointer moves across the hero in one task, then waits two frames.
async function burst(page: Page, n: number) {
  return page.evaluate(async (count) => {
    const w = window as unknown as { __hg: Probe };
    const hero = document.querySelector('.hero') as HTMLElement;
    const hg = document.querySelector('.hero .hg') as HTMLElement;
    const r = hero.getBoundingClientRect();
    w.__hg.rects = 0;
    w.__hg.writes = 0;
    for (let i = 0; i < count; i++) {
      hero.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true,
        clientX: r.left + r.width * (0.1 + (0.76 * i) / Math.max(1, count - 1)),
        clientY: r.top + r.height * 0.25,
      }));
    }
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    return {
      rects: w.__hg.rects,
      writes: w.__hg.writes,
      hgx: hg.style.getPropertyValue('--hgx'),
      hgy: hg.style.getPropertyValue('--hgy'),
      options: w.__hg.options,
    };
  }, n);
}

// The play states of the CSS animations running inside the hero graphic. Transitions
// are left out: the parallax's transform transition is not one of the ambient loops.
function heroAnimations(page: Page) {
  return page.evaluate(() => {
    const hg = document.querySelector('.hero .hg') as Element;
    const anims = document.getAnimations().filter((a) => {
      const target = (a.effect as KeyframeEffect | null)?.target;
      return a instanceof CSSAnimation && target instanceof Element && hg.contains(target);
    });
    return { count: anims.length, states: [...new Set(anims.map((a) => a.playState))].sort() };
  });
}

// How many CSS animations the rendered elements of the hero graphic carry, read from
// the page rather than typed here, so adding a loop to the markup does not break the
// count. Unrendered elements (a hidden variant) run none, and one element can run several.
function animatedLoops(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('.hero .hg *')]
      .filter((el) => el.getClientRects().length > 0)
      .reduce((n, el) => n + getComputedStyle(el).animationName.split(',').filter((a) => a.trim() !== 'none').length, 0),
  );
}

// The two parallax properties as written on the graphic, 0 where unset.
function parallax(page: Page) {
  return page.locator('.hero .hg').evaluate((el) => [
    Number((el as HTMLElement).style.getPropertyValue('--hgx') || 0),
    Number((el as HTMLElement).style.getPropertyValue('--hgy') || 0),
  ]);
}

function isMarkedOffscreen(page: Page) {
  return page.locator('.hero .hg').evaluate((el) => el.hasAttribute('data-offscreen'));
}

test('a burst of pointer moves over the hero reads its box at most once and writes the parallax once per frame', async ({ page }) => {
  await page.addInitScript(instrument);
  await page.goto('./');
  await expect(page.locator('.hero .hg')).toBeVisible();

  const m = await burst(page, 20);
  // Every pointermove listener on the hero is passive, and there is at least one.
  // tucca-cellag/caail-planning#650's criteria ask for it; passive changes nothing for pointermove (only touch and wheel
  // listeners can block scrolling), so this records that the handler never cancels.
  expect(m.options.length).toBeGreaterThan(0);
  for (const o of m.options) expect(o).toMatchObject({ passive: true });
  // One frame passed, so one write of each property, and the box was read at most
  // once rather than once per move (20 reads and 40 writes before the fix).
  expect(m.rects).toBeLessThanOrEqual(1);
  expect(m.writes).toBe(2);
  // The parallax still follows the pointer: the last move sat 86% across and 25%
  // down the hero, so the properties read 0.36 and -0.25.
  expect(Number(m.hgx)).toBeCloseTo(0.36, 2);
  expect(Number(m.hgy)).toBeCloseTo(-0.25, 2);
});

test('the hero animations pause while it is off-screen and resume when it returns', async ({ page }) => {
  await page.goto('./');
  await expect(page.locator('.hero .hg')).toBeVisible();
  const loops = await animatedLoops(page);
  expect(loops).toBeGreaterThan(0);
  await expect.poll(() => heroAnimations(page)).toEqual({ count: loops, states: ['running'] });

  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  // The precondition, so a page too short to scroll the graphic away fails as that.
  await expect.poll(() => page.locator('.hero .hg').evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThan(0);
  await expect.poll(() => heroAnimations(page)).toEqual({ count: loops, states: ['paused'] });

  await page.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(() => heroAnimations(page)).toEqual({ count: loops, states: ['running'] });
});

test('under reduced motion the hero graphic neither animates nor follows the pointer', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(instrument);
  await page.goto('./');
  await expect(page.locator('.hero .hg')).toBeVisible();

  expect(await heroAnimations(page)).toEqual({ count: 0, states: [] });
  const m = await burst(page, 5);
  expect(m.writes).toBe(0);
  expect(m.options).toEqual([]);
});

test.describe('on a layout that hides the graphic', () => {
  test.use({ viewport: { width: 800, height: 720 } });

  test('pointer moves over the hero read nothing and write no parallax', async ({ page }) => {
    await page.addInitScript(instrument);
    await page.goto('./');
    // The precondition: Hero.astro hides the graphic at this width, and the script marks it.
    await expect(page.locator('.hero .hg')).toBeHidden();
    await expect.poll(() => isMarkedOffscreen(page)).toBe(true);

    const m = await burst(page, 10);
    expect(m.rects).toBe(0);
    expect(m.writes).toBe(0);
  });
});

test('while the graphic is off-screen the parallax rests, and only a new move shifts it again', async ({ page }) => {
  await page.addInitScript(instrument);
  await page.goto('./');
  await expect(page.locator('.hero .hg')).toBeVisible();

  // Park the real cursor outside the hero, so a move Chromium synthesizes after a
  // scroll cannot reach it, then shift the parallax off its rest position.
  await page.mouse.move(0, 0);
  const before = await burst(page, 20);
  expect(Number(before.hgx)).toBeCloseTo(0.36, 2);

  // Scroll the graphic just past the top edge: it returns to rest, and moves write nothing.
  await page.evaluate(() => {
    const hg = document.querySelector('.hero .hg') as HTMLElement;
    window.scrollTo(0, hg.getBoundingClientRect().bottom + window.scrollY + 10);
  });
  await expect.poll(() => isMarkedOffscreen(page)).toBe(true);
  expect(await parallax(page)).toEqual([0, 0]);
  const away = await burst(page, 5);
  expect(away.writes).toBe(0);

  // Back on screen with no further move, nothing is written and it stays at rest.
  await page.evaluate(() => {
    (window as unknown as { __hg: Probe }).__hg.writes = 0;
    window.scrollTo(0, 0);
  });
  await expect.poll(() => isMarkedOffscreen(page)).toBe(false);
  const returned = await page.evaluate(async () => {
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    return (window as unknown as { __hg: Probe }).__hg.writes;
  });
  expect(returned).toBe(0);
  expect(await parallax(page)).toEqual([0, 0]);

  // The next move applies normally.
  const after = await burst(page, 20);
  expect(after.writes).toBe(2);
  expect(Number(after.hgx)).toBeCloseTo(0.36, 2);
});

test.describe("the graphic's pause control", () => {
  test('pausing holds every loop and rests the parallax, and play resumes both', async ({ page }) => {
    await page.addInitScript(instrument);
    await page.goto('./');
    const button = page.locator(PAUSE);
    await expect(button).toBeVisible();
    await expect(button).toHaveAccessibleName('Pause the graphic');

    // Running, with the parallax off rest, or pausing them shows nothing.
    const loops = await animatedLoops(page);
    expect(loops).toBeGreaterThan(0);
    await expect.poll(() => heroAnimations(page)).toEqual({ count: loops, states: ['running'] });
    // Park the real cursor outside the hero, so a move Chromium synthesizes after a
    // scroll cannot reach it.
    await page.mouse.move(0, 0);
    const before = await burst(page, 20);
    expect(Number(before.hgx)).toBeCloseTo(0.36, 2);

    // Reachable and operable from the keyboard: Tab from the last route in the text
    // column, the focusable element before it, then Enter.
    await page.locator('.hero .ways a').last().focus();
    await page.keyboard.press('Tab');
    await expect(button).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(button).toHaveAccessibleName('Play the graphic');
    await expect.poll(() => heroAnimations(page), 'a loop kept running after pausing').toEqual({ count: loops, states: ['paused'] });
    expect(await parallax(page), 'pausing left the parallax off rest').toEqual([0, 0]);
    const held = await burst(page, 20);
    expect(held.writes, 'the parallax followed the pointer while paused').toBe(0);

    // The graphic leaving the screen and returning must not override the reader's choice.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect.poll(() => isMarkedOffscreen(page)).toBe(true);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => isMarkedOffscreen(page)).toBe(false);
    expect(await heroAnimations(page), 'returning on screen restarted a paused graphic').toEqual({ count: loops, states: ['paused'] });

    await page.keyboard.press('Space');
    await expect(button).toHaveAccessibleName('Pause the graphic');
    await expect.poll(() => heroAnimations(page), 'play did not resume the loops').toEqual({ count: loops, states: ['running'] });
    const after = await burst(page, 20);
    expect(after.writes, 'play did not resume the parallax').toBe(2);
    expect(Number(after.hgx)).toBeCloseTo(0.36, 2);
  });

  test('nothing moves and no control is offered when nothing could stop it: reduced motion, or no script', async ({ page, request, browser, baseURL }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('./');
    await expect(page.locator('.hero .hg')).toBeVisible();
    await expect(page.locator(PAUSE)).toHaveCount(0);

    // Served HTML, as a reader with JavaScript off gets it: the button is there but pending.
    const html = await (await request.get('./')).text();
    expect(html).toMatch(/<button[^>]*class="[^"]*hg-pause[^"]*"[^>]*\sdata-pending[\s>]/);

    // And with the script off the loops do not run, since there is no control to stop them.
    const ctx = await browser.newContext({ baseURL, javaScriptEnabled: false, reducedMotion: 'no-preference', viewport: { width: 1280, height: 720 } });
    const noScript = await ctx.newPage();
    await noScript.goto('./');
    await expect(noScript.locator('.hero .hg')).toBeVisible();
    await expect(noScript.locator(PAUSE)).toBeHidden();
    expect(await heroAnimations(noScript), 'with no script the graphic moves and nothing can stop it').toEqual({ count: 0, states: [] });
    await ctx.close();
  });

  test('turning reduced motion off after loading with it on starts nothing and moves nothing', async ({ page }) => {
    // No control was offered on this page view, so the loops must not start without one,
    // and the control's row must not open.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('./');
    const hg = page.locator('.hero .hg');
    await expect(hg).toBeVisible();
    const before = await hg.evaluate((el) => el.getBoundingClientRect().height);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(false);
    await expect(page.locator(PAUSE)).toHaveCount(0);
    expect(await heroAnimations(page), 'the loops started with no control to stop them').toEqual({ count: 0, states: [] });
    const after = await hg.evaluate((el) => el.getBoundingClientRect().height);
    expect(after, `the graphic grew from ${before}px to ${after}px when reduced motion was turned off`).toBe(before);
  });

  test('turning reduced motion on after load pauses the graphic and keeps its control, and focus on it', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('./');
    const button = page.locator(PAUSE);
    await expect(button).toBeVisible();
    const loops = await animatedLoops(page);
    await expect.poll(() => heroAnimations(page)).toEqual({ count: loops, states: ['running'] });

    await button.focus();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(button, 'the control vanished when reduced motion came on').toBeVisible();
    await expect(button, 'focus left the control when reduced motion came on').toBeFocused();
    await expect(button).toHaveAccessibleName('Play the graphic');
    await expect.poll(async () => (await heroAnimations(page)).states, 'a loop still runs under reduced motion').not.toContain('running');

    // Turning it off again leaves the pause standing until the reader presses Play.
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect(button).toHaveAccessibleName('Play the graphic');
    await expect.poll(() => heroAnimations(page), 'turning reduced motion off restarted the graphic by itself').toEqual({ count: loops, states: ['paused'] });
  });

  test('enabling the control moves nothing: its row is reserved before the script runs', async ({ browser, baseURL }) => {
    // The script enables the button after first paint, so a row that appeared then would
    // shift the graphic. Measured with the script off and on.
    const heights: number[] = [];
    for (const javaScriptEnabled of [false, true]) {
      const ctx = await browser.newContext({ baseURL, javaScriptEnabled, reducedMotion: 'no-preference', viewport: { width: 1280, height: 720 } });
      const page = await ctx.newPage();
      await page.goto('./');
      if (javaScriptEnabled) await expect(page.locator(PAUSE)).toBeVisible();
      else await expect(page.locator(PAUSE)).toBeHidden();
      heights.push(await page.locator('.hero .hg').evaluate((el) => el.getBoundingClientRect().height));
      await ctx.close();
    }
    expect(heights[1], `the graphic is ${heights[0]}px tall before the script and ${heights[1]}px after`).toBe(heights[0]);
  });

  test("it looks like the counter's control, so the hero offers one kind of pause", async ({ page }) => {
    // HeroGraphic copies `.tick-pause`'s declarations rather than sharing them, so this
    // is what fails when one is restyled and the other is not.
    await page.goto('./');
    await expect(page.locator('.hero .tick-pause')).toBeVisible();
    await expect(page.locator(PAUSE)).toBeVisible();
    const look = (selector: string) =>
      page.locator(selector).evaluate((el) => {
        const s = getComputedStyle(el);
        const icon = getComputedStyle(el.querySelector('[data-icon]')!);
        return {
          font: [s.fontFamily, s.fontSize, s.fontWeight, s.lineHeight],
          color: s.color,
          background: s.backgroundColor,
          box: [s.minWidth, s.minHeight, s.padding, s.gap, s.borderTopWidth, s.borderTopLeftRadius],
          icon: [icon.width, icon.height],
          cursor: s.cursor,
        };
      });
    expect(await look(PAUSE)).toEqual(await look('.hero .tick-pause'));
  });
});
