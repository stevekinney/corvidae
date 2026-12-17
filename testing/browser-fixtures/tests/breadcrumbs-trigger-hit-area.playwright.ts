/// <reference lib="dom" />
/**
 * COR-2327 B2: Breadcrumbs' current page drawn as a popover trigger (a chat's title switcher)
 * paints 32px on every pointer and, under a coarse pointer, answers a press 44px tall through a
 * positioned pseudo-element that takes no layout space; the trail's list makes room for it inside
 * its own clip. A fine pointer answers only within the painted button.
 *
 * happy-dom performs no layout, so the trigger is measured in a browser on the `breadcrumbs`
 * assertion fixture with `?popover=1`, which adds the trail without touching the default fixture's
 * baselines. The hit area is proven by what a press 21px above and below the centre lands on, read
 * in one pass. A coarse pointer is resolved by Chromium from the context's `hasTouch` and
 * `isMobile`, not from `page.emulateMedia`.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';

/** A medium Button's painted height (COR-2438: the switcher matches the search field beside it). */
const PAINTED = 32;
const TRIGGER = '[data-testid="popover-trail"] .cinder-breadcrumbs__trigger';
const OVERFLOW_TRAIL = '[data-testid="overflow-trail"]';

async function openTrail(page: Page): Promise<void> {
  await page.goto(`${fixtureRoute('breadcrumbs')}&popover=1`, { waitUntil: 'load' });
  await page.locator(TRIGGER).waitFor({ state: 'visible' });
}

async function coarsePage(
  browser: Browser,
  width = 390,
): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1,
    viewport: { width, height: 844 },
  });
  return { page: await context.newPage(), close: () => context.close() };
}

/** The trigger's painted height and whether presses at its centre and 21px above and below land on it. */
function readTrigger(page: Page) {
  return page.evaluate((selector) => {
    const trigger = document.querySelector(selector);
    if (trigger === null) throw new Error('The trigger is not on the page.');
    const box = trigger.getBoundingClientRect();
    const centreX = box.x + box.width / 2;
    const centreY = box.y + box.height / 2;
    const lands = (y: number) => {
      const hit = document.elementFromPoint(centreX, y);
      return hit !== null && trigger.contains(hit);
    };
    return {
      height: box.height,
      centre: lands(centreY),
      above: lands(centreY - 21),
      below: lands(centreY + 21),
    };
  }, TRIGGER);
}

test.describe('Breadcrumbs popover trigger, fine pointer', () => {
  test('paints 30px and answers only within its painted box', async ({ page }) => {
    await page.emulateMedia({ media: 'screen' });
    await openTrail(page);
    expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(false);
    const read = await readTrigger(page);
    expect(read.height).toBeCloseTo(PAINTED, 0);
    expect(read.centre).toBe(true);
    expect(read.above).toBe(false);
    expect(read.below).toBe(false);
  });
});

test.describe('Breadcrumbs crumb link', () => {
  test('is drawn on its 20px line and answers a press 24px tall, the minimum target', async ({
    page,
  }) => {
    await page.emulateMedia({ media: 'screen' });
    await openTrail(page);
    // One read: the link's painted box, and what presses 11px above and below its centre (inside a
    // 24px target, outside a 20px one) and 14px out (past the target) land on.
    const read = await page.evaluate(() => {
      const link = document.querySelector('.cinder-breadcrumbs__link');
      if (link === null) throw new Error('The crumb link is not on the page.');
      const box = link.getBoundingClientRect();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      const lands = (at: number) => {
        const hit = document.elementFromPoint(x, at);
        return hit !== null && link.contains(hit);
      };
      return {
        height: box.height,
        above: lands(y - 11),
        below: lands(y + 11),
        farAbove: lands(y - 14),
        farBelow: lands(y + 14),
      };
    });
    expect(read.height).toBeCloseTo(20, 0);
    expect(read.above).toBe(true);
    expect(read.below).toBe(true);
    expect(read.farAbove).toBe(false);
    expect(read.farBelow).toBe(false);
  });
});

test.describe('Breadcrumbs popover trigger, coarse pointer', () => {
  test('paints 32px on a one-line trail and answers a press 44px tall', async ({ browser }) => {
    // A trail narrower than 30rem lets the title take a second line, so a one-line trigger is
    // measured where the trail has the room (a tablet), as the fine pointer's is.
    const { page, close } = await coarsePage(browser, 768);
    try {
      await openTrail(page);
      expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
      const read = await readTrigger(page);
      expect(read.height).toBeCloseTo(PAINTED, 0);
      expect(read.centre).toBe(true);
      expect(read.above).toBe(true);
      expect(read.below).toBe(true);
    } finally {
      await close();
    }
  });

  test('wraps a long title to a second line on a phone, a box taller than the 44px target', async ({
    browser,
  }) => {
    const { page, close } = await coarsePage(browser);
    try {
      await openTrail(page);
      const read = await readTrigger(page);
      expect(read.height).toBeGreaterThanOrEqual(44);
      expect(read.centre).toBe(true);
      expect(read.above).toBe(true);
      expect(read.below).toBe(true);
    } finally {
      await close();
    }
  });
});

async function openOverflowTrail(page: Page, withPopover = false) {
  await page.goto(
    `${fixtureRoute('breadcrumbs')}&overflow=1${withPopover ? '&overflowPopover=1' : ''}`,
    { waitUntil: 'load' },
  );
  const trail = page.locator(OVERFLOW_TRAIL).locator('nav');
  const button = trail.getByRole('button', { name: 'Show earlier pages' });
  await expect(button).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return { trail, button };
}

async function bounds(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('Expected a visible breadcrumb control or trail.');
  return box;
}

async function pressHitAreaEdges(
  page: Page,
  button: Locator,
  surface: Locator,
  size: number,
  otherSurface?: Locator,
) {
  const box = await bounds(button);
  const x = box.x + box.width / 2;
  const centreY = box.y + box.height / 2;
  const coarse = await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches);
  const inside = size / 2 - 0.5;
  const outside = size / 2 + 0.5;
  for (const direction of [-1, 1]) {
    const y = centreY + direction * inside;
    if (coarse) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
    await expect(surface, `press at ${direction * inside}px from center`).toBeVisible();
    if (otherSurface) await expect(otherSurface).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(surface).toBeHidden();
  }
  const ownership = await button.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element, '::before');
    const top = box.top + Number.parseFloat(style.top);
    const bottom = top + Number.parseFloat(style.height);
    const x = box.x + box.width / 2;
    return [
      Math.floor(top) - 1,
      Math.ceil(top) + 1,
      Math.floor(bottom) - 1,
      Math.ceil(bottom) + 1,
    ].map((y) => element.contains(document.elementFromPoint(x, y)));
  });
  console.log('Hit area measurement', { box, size, ownership });
  expect(ownership).toEqual([false, true, true, false]);
  if (!coarse) {
    for (const direction of [-1, 1]) {
      await page.mouse.click(x, centreY + direction * outside);
      await expect(surface, `press at ${direction * outside}px from center`).toBeHidden();
    }
  }
  expect(await button.evaluate((element) => getComputedStyle(element, '::before').height)).toBe(
    `${size}px`,
  );
}

async function checkOverflowGeometry(page: Page, trail: Locator, button: Locator) {
  const painted = await bounds(button);
  const layout = await bounds(trail);
  expect(painted.width).toBe(24);
  expect(painted.height).toBe(20);

  // Recreate the base stylesheet's overflow-only geometry at the same viewport and pointer.
  const baseline = await page.addStyleTag({
    content: `
      ${OVERFLOW_TRAIL} .cinder-breadcrumbs__overflow { position: static; }
      ${OVERFLOW_TRAIL} .cinder-breadcrumbs__overflow::before { content: none; }
      ${OVERFLOW_TRAIL} .cinder-breadcrumbs__list {
        padding-block: var(--_cinder-breadcrumbs-link-overhang);
        margin-block: calc(var(--_cinder-breadcrumbs-link-overhang) * -1);
      }
    `,
  });
  const basePainted = await bounds(button);
  const baseLayout = await bounds(trail);
  console.log('Breadcrumb geometry', { painted, layout, basePainted, baseLayout });
  const coarse = await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches);
  const size = coarse ? 44 : 24;
  const x = basePainted.x + basePainted.width / 2;
  const y = basePainted.y + basePainted.height / 2;
  const baseHits = await button.evaluate(
    (element, points) =>
      points.map((point) => element.contains(document.elementFromPoint(point.x, point.y))),
    [-1, 1].map((direction) => ({ x, y: y + direction * (size / 2 - 0.5) })),
  );
  expect(baseHits, 'the original overflow target misses both inside-edge presses').toEqual([
    false,
    false,
  ]);
  // A missed press can land on an adjacent link. Keep its default navigation from interrupting
  // the comparison. This page checks only the overflow menu.
  await page.evaluate(() => {
    document.addEventListener(
      'click',
      (event) => {
        if (event.target instanceof Element && event.target.closest('a[href]')) {
          event.preventDefault();
        }
      },
      { capture: true },
    );
  });
  const baselineSurface = page.locator('.cinder-breadcrumbs__overflow-list');
  for (const direction of [-1, 1]) {
    const edge = y + direction * (size / 2 - 0.5);
    if (coarse) await page.touchscreen.tap(x, edge);
    else await page.mouse.click(x, edge);
    await expect(baselineSurface).toBeHidden();
  }
  await baseline.evaluate((style) => {
    style.parentNode?.removeChild(style);
  });
  for (const dimension of ['x', 'y', 'width', 'height'] as const) {
    expect(
      Math.abs(painted[dimension] - basePainted[dimension]),
      `button ${dimension}`,
    ).toBeLessThanOrEqual(0.5);
  }
  expect(Math.abs(layout.y - baseLayout.y), 'trail top').toBeLessThanOrEqual(0.5);
  expect(Math.abs(layout.height - baseLayout.height), 'trail height').toBeLessThanOrEqual(0.5);
}

for (const width of [1280, 768]) {
  test(`Breadcrumbs overflow answers 24px on a fine pointer at ${width}px`, async ({ page }) => {
    await resizeAndSettle(page, { width, height: 844 });
    const { trail, button } = await openOverflowTrail(page);
    expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(false);
    await checkOverflowGeometry(page, trail, button);
    await pressHitAreaEdges(page, button, page.locator('.cinder-breadcrumbs__overflow-list'), 24);
  });

  test(`Breadcrumbs overflow answers 44px on a coarse pointer at ${width}px`, async ({
    browser,
  }) => {
    const { page, close } = await coarsePage(browser, width);
    try {
      const { trail, button } = await openOverflowTrail(page);
      expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
      await checkOverflowGeometry(page, trail, button);
      await pressHitAreaEdges(page, button, page.locator('.cinder-breadcrumbs__overflow-list'), 44);
    } finally {
      await close();
    }
  });
}

test('Breadcrumbs overflow and popover trigger both answer 44px on a coarse pointer', async ({
  browser,
}) => {
  const { page, close } = await coarsePage(browser, 768);
  try {
    const { trail, button } = await openOverflowTrail(page, true);
    expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
    const overflowSurface = page.locator('.cinder-breadcrumbs__overflow-list');
    const popoverSurface = page.locator('.cinder-breadcrumbs__popover-text');
    const link = trail.getByRole('link', { name: 'Agents' });
    await expect(
      trail
        .locator('.cinder-breadcrumbs__item--overflow + .cinder-breadcrumbs__item')
        .getByRole('link', { name: 'Agents' }),
    ).toHaveCount(1);
    await link.evaluate((element) =>
      element.addEventListener('click', (event) => {
        event.preventDefault();
        element.setAttribute('data-clicked', 'true');
      }),
    );
    const linkBox = await bounds(link);
    await page.touchscreen.tap(linkBox.x + linkBox.width / 2, linkBox.y + linkBox.height / 2);
    await expect(link).toHaveAttribute('data-clicked', 'true');
    await expect(overflowSurface).toBeHidden();
    await expect(popoverSurface).toBeHidden();
    await pressHitAreaEdges(page, button, overflowSurface, 44, popoverSurface);
    await expect(popoverSurface).toBeHidden();
    await pressHitAreaEdges(
      page,
      trail.getByRole('button', { name: 'Memory' }),
      popoverSurface,
      44,
      overflowSurface,
    );
    await expect(overflowSurface).toBeHidden();
  } finally {
    await close();
  }
});
