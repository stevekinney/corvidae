/// <reference lib="dom" />
/**
 * COR-2991: where a GridListItem's selection checkbox sits. On a card with no image it never
 * covers the title: neither the painted box nor the hit area around it (24px, 44px under a coarse
 * pointer) overlaps the title's text, and the box and the title's first line share one centre
 * line. On a card with an image the box sits inside the image's rect, whether the image is inset
 * or runs to the card's edges. A linked card's focus ring is drawn on the stretched link's
 * overlay, so it wraps the whole card and not the title's text.
 *
 * happy-dom performs no layout, so these are measured in a browser on the `selectable` fixture.
 * A coarse pointer is resolved by Chromium from the context's `hasTouch` and `isMobile`, not from
 * `page.emulateMedia`.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Browser, type Page, type TestInfo } from '@playwright/test';
import {
  ALIGNMENT_TOLERANCE,
  boxOf,
  firstLineOf,
  type Box,
} from '../../../../testing/testing/src/playwright/first-line-alignment.ts';

// Sub-pixel rounding in layout.
const TOLERANCE = 0.5;

async function openSelectable(page: Page): Promise<void> {
  await page.goto(fixtureRoute('grid-list', { fixtureName: 'selectable' }), { waitUntil: 'load' });
  await page.locator('[data-testid="title-only-title"]').waitFor({ state: 'visible' });
}

async function openUnselected(page: Page): Promise<void> {
  await page.goto(fixtureRoute('grid-list', { fixtureName: 'selection-reveal' }));
  await expect(page.getByTestId('bleed-image-card').locator('img')).toHaveJSProperty(
    'complete',
    true,
  );
  await expect
    .poll(() =>
      page
        .getByTestId('bleed-image-card')
        .locator('img')
        .evaluate((image) => (image as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
}

async function attachScreen(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

for (const viewport of [
  { width: 320, height: 640 },
  { width: 1920, height: 900 },
]) {
  test.describe(`unselected cards at ${viewport.width} by ${viewport.height}`, () => {
    test.use({ viewport });

    test('draws the same checkbox at rest, at hover and at keyboard focus', async ({
      page,
    }, testInfo) => {
      await openUnselected(page);
      const card = page.getByTestId('bleed-image-card');
      const checkbox = card.getByRole('checkbox');
      const backing = card.locator('.cinder-grid-list__select');
      await expect(page.locator('[data-cinder-selecting]')).toHaveCount(0);
      await expect(checkbox).not.toBeChecked();
      // The checkbox is always drawn, so a selectable card shows it can be selected.
      await expect(backing).toHaveCSS('opacity', '1');
      await expect(backing).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await attachScreen(page, testInfo, 'unselected-at-rest');

      await card.hover();
      await expect(backing).toHaveCSS('opacity', '1');
      await expect(backing).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await attachScreen(page, testInfo, 'unselected-photo-on-hover');

      await page.mouse.move(0, 0);
      await expect(backing).toHaveCSS('opacity', '1');
      await checkbox.focus();
      await expect(checkbox).toBeFocused();
      await expect(backing).toHaveCSS('opacity', '1');
      await attachScreen(page, testInfo, 'unselected-on-keyboard-focus');
    });
  });
}

test('the linked card focus ring clears every edge before and after selection', async ({
  page,
}, testInfo) => {
  await openUnselected(page);
  const card = page.getByTestId('title-only');
  const link = card.getByRole('link');
  const checkbox = card.getByRole('checkbox');
  for (const selected of [false, true]) {
    if (selected) await checkbox.check();
    await checkbox.focus();
    await page.keyboard.press('Tab');
    await expect(link).toBeFocused();
    const ring = await link.evaluate((anchor) => {
      const overlay = getComputedStyle(anchor, '::after');
      const border = getComputedStyle(anchor.closest('li')!);
      return {
        shadow: overlay.boxShadow,
        gaps: (['top', 'right', 'bottom', 'left'] as const).map((edge) => {
          const borderWidth = border.getPropertyValue(`border-${edge}-width`);
          return -Number.parseFloat(overlay[edge]) - Number.parseFloat(borderWidth);
        }),
      };
    });
    expect(ring.shadow).not.toBe('none');
    for (const gap of ring.gaps) expect(gap).toBeGreaterThan(0);
    await attachScreen(page, testInfo, selected ? 'selected-card-with-focus' : 'focused-card');
  }
});

test('forced colors keep selection, linked focus and highlight visible', async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await openSelectable(page);
  const card = page.getByTestId('title-only');
  await card.getByRole('checkbox').focus();
  await page.keyboard.press('Tab');
  const link = card.getByRole('link');
  await expect(link).toBeFocused();
  const outline = await link.evaluate((anchor) => {
    const style = getComputedStyle(anchor, '::after');
    return { width: Number.parseFloat(style.outlineWidth), style: style.outlineStyle };
  });
  expect(outline.width).toBeGreaterThan(0);
  expect(outline.style).toBe('solid');
  await attachScreen(page, testInfo, 'forced-colors-selectable');

  await page.goto(fixtureRoute('grid-list', { fixtureName: 'highlighted' }));
  await expect(page.getByTestId('highlighted').getByText('New')).toBeVisible();
  // The accent bar is a gradient, which forced colors would drop.
  const bar = await page
    .locator('.cinder-grid-list__item[data-cinder-highlighted]')
    .first()
    .evaluate((item) => getComputedStyle(item, '::before').backgroundImage);
  expect(bar).toContain('linear-gradient');
  await attachScreen(page, testInfo, 'forced-colors-highlighted');
});

test('in RTL the photo checkbox sits at inline start with both top corners rounded', async ({
  page,
}, testInfo) => {
  await openUnselected(page);
  await page.evaluate(() => {
    document.documentElement.dir = 'rtl';
  });
  const card = page.getByTestId('bleed-image-card');
  await card.hover();
  const edges = await card.evaluate((item) => {
    const photograph = item.querySelector('.cinder-grid-list__image')!;
    const checkbox = item.querySelector('.cinder-grid-list__select')!;
    const image = photograph.getBoundingClientRect();
    const control = checkbox.getBoundingClientRect();
    const style = getComputedStyle(photograph);
    return {
      inlineStart: image.right - control.right,
      inlineEnd: control.left - image.left,
      topStart: Number.parseFloat(style.borderStartStartRadius),
      topEnd: Number.parseFloat(style.borderStartEndRadius),
    };
  });
  expect(edges.inlineStart).toBeGreaterThanOrEqual(0);
  expect(edges.inlineStart).toBeLessThan(edges.inlineEnd);
  expect(edges.topStart).toBeGreaterThan(0);
  expect(edges.topEnd).toBe(edges.topStart);
  await attachScreen(page, testInfo, 'rtl-photo-and-checkbox');
});

async function coarsePage(browser: Browser): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1,
    viewport: { width: 390, height: 844 },
  });
  return { page: await context.newPage(), close: () => context.close() };
}

function overlaps(first: Box, second: Box): boolean {
  return (
    first.left < second.right &&
    second.left < first.right &&
    first.top < second.bottom &&
    second.top < first.bottom
  );
}

function within(inner: Box, outer: Box): boolean {
  return (
    inner.left >= outer.left - TOLERANCE &&
    inner.right <= outer.right + TOLERANCE &&
    inner.top >= outer.top - TOLERANCE &&
    inner.bottom <= outer.bottom + TOLERANCE
  );
}

/** The painted box, the hit area around it, and the title's text on the title-only card. */
async function measureTitleOnly(page: Page) {
  const card = page.locator('[data-testid="title-only"]');
  return {
    painted: await boxOf(card.locator('input[type="checkbox"]')),
    hit: await boxOf(card.locator('.cinder-checkbox-row')),
    text: await boxOf(card.locator('[data-testid="title-only-title"]')),
    firstLine: await firstLineOf(card.locator('.cinder-grid-list__title')),
  };
}

/** The subtitle's text starts where the title's does, so the card's text shares one edge. */
async function expectSubtitleOnTitleEdge(page: Page): Promise<void> {
  const card = page.locator('[data-testid="title-only"]');
  const title = await boxOf(card.locator('[data-testid="title-only-title"]'));
  const subtitle = await boxOf(card.locator('[data-testid="title-only-subtitle"]'));
  expect(Math.abs(subtitle.left - title.left)).toBeLessThanOrEqual(TOLERANCE);
}

async function expectTitleUncovered(page: Page): Promise<void> {
  const { painted, hit, text } = await measureTitleOnly(page);
  expect(overlaps(painted, text)).toBe(false);
  expect(overlaps(hit, text)).toBe(false);
}

test.describe('GridListItem selection checkbox, fine pointer', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ media: 'screen' });
    await openSelectable(page);
    expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(false);
  });

  test('on a title-only card neither the box nor its hit area covers the title text', async ({
    page,
  }) => {
    await expectTitleUncovered(page);
  });

  test('on a title-only card the box and the title first line share one centre line', async ({
    page,
  }) => {
    const { painted, firstLine } = await measureTitleOnly(page);
    expect(Math.abs(painted.center - firstLine.center)).toBeLessThanOrEqual(ALIGNMENT_TOLERANCE);
  });

  test('on a title-only card the subtitle starts on the title left edge', async ({ page }) => {
    await expectSubtitleOnTitleEdge(page);
  });

  for (const card of ['inset-image-card', 'bleed-image-card'] as const) {
    test(`on the ${card} the box sits inside the image`, async ({ page }) => {
      const root = page.locator(`[data-testid="${card}"]`);
      const image = await boxOf(root.locator('.cinder-grid-list__image'));
      const painted = await boxOf(root.locator('input[type="checkbox"]'));
      expect(within(painted, image)).toBe(true);
    });
  }

  test('the linked card draws its focus ring on the overlay, around the whole card', async ({
    page,
  }) => {
    // The box is first in the card, then the link.
    await page.locator('[data-testid="title-only"] input[type="checkbox"]').focus();
    await page.keyboard.press('Tab');
    const link = page.locator('[data-testid="title-only"] a.cinder-grid-list__link');
    await expect(link).toBeFocused();
    const ring = await link.evaluate((anchor) => {
      const overlay = getComputedStyle(anchor, '::after');
      return {
        anchorShadow: getComputedStyle(anchor).boxShadow,
        overlayShadow: overlay.boxShadow,
        overlayTop: Number.parseFloat(overlay.top),
      };
    });
    expect(ring.anchorShadow).toBe('none');
    expect(ring.overlayShadow).not.toBe('none');
    // The overlay reaches past the card's border, so the ring floats outside it with a gap.
    expect(ring.overlayTop).toBeLessThan(0);
  });
});

test.describe('GridListItem selection checkbox, coarse pointer', () => {
  test('on a title-only card the 44px hit area does not cover the title text', async ({
    browser,
  }) => {
    const { page, close } = await coarsePage(browser);
    try {
      await openSelectable(page);
      expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
      const { hit } = await measureTitleOnly(page);
      expect(hit.right - hit.left).toBeGreaterThanOrEqual(44 - TOLERANCE);
      await expectTitleUncovered(page);
      await expectSubtitleOnTitleEdge(page);
    } finally {
      await close();
    }
  });
});
