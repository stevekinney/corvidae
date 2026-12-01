/// <reference lib="dom" />
/**
 * COR-2997: under `mediaBleed` a GridListItem's `image` slot runs to the card's left, right and
 * top edges with the card's radius on its top corners, while the title keeps the inset it has on
 * an item without `mediaBleed`. happy-dom performs no layout, so the edges are measured in a
 * browser on the `media-bleed` fixture, where the two cards sit side by side.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test } from '@playwright/test';

// Sub-pixel rounding in layout.
const TOLERANCE = 0.5;

test.beforeEach(async ({ page }) => {
  await page.goto(fixtureRoute('grid-list', { fixtureName: 'media-bleed' }), {
    waitUntil: 'load',
  });
  await page.locator('[data-testid="bleed-image"]').waitFor({ state: 'visible' });
});

async function measure(page: Page, name: 'bleed' | 'inset') {
  return page.evaluate((prefix) => {
    const item = document.querySelector(`[data-testid="${prefix}"]`);
    const image = document.querySelector(`[data-testid="${prefix}-image"]`)?.parentElement;
    const title = document.querySelector(`[data-testid="${prefix}-title"]`);
    if (!item || !image || !title) throw new Error(`The ${prefix} card did not render.`);
    const itemBox = item.getBoundingClientRect();
    const imageBox = image.getBoundingClientRect();
    const titleBox = title.getBoundingClientRect();
    const imageStyle = getComputedStyle(image);
    const itemStyle = getComputedStyle(item);
    return {
      imageLeft: imageBox.left - itemBox.left,
      imageRight: itemBox.right - imageBox.right,
      imageTop: imageBox.top - itemBox.top,
      titleLeft: titleBox.left - itemBox.left,
      itemRadius: itemStyle.borderTopLeftRadius,
      imageRadiusStart: imageStyle.borderTopLeftRadius,
      imageRadiusEnd: imageStyle.borderTopRightRadius,
    };
  }, name);
}

test('the image runs to the card left, right and top edges with the card radius on its top corners', async ({
  page,
}) => {
  const bleed = await measure(page, 'bleed');
  expect(Math.abs(bleed.imageLeft)).toBeLessThanOrEqual(TOLERANCE);
  expect(Math.abs(bleed.imageRight)).toBeLessThanOrEqual(TOLERANCE);
  expect(Math.abs(bleed.imageTop)).toBeLessThanOrEqual(TOLERANCE);
  expect(bleed.imageRadiusStart).toBe(bleed.itemRadius);
  expect(bleed.imageRadiusEnd).toBe(bleed.itemRadius);
});

test('without mediaBleed the image stays inside the padding', async ({ page }) => {
  const inset = await measure(page, 'inset');
  expect(inset.imageLeft).toBeGreaterThan(TOLERANCE);
  expect(inset.imageRight).toBeGreaterThan(TOLERANCE);
  expect(inset.imageTop).toBeGreaterThan(TOLERANCE);
});

test('the title keeps the inset it has without mediaBleed', async ({ page }) => {
  const bleed = await measure(page, 'bleed');
  const inset = await measure(page, 'inset');
  expect(inset.titleLeft).toBeGreaterThan(TOLERANCE);
  expect(Math.abs(bleed.titleLeft - inset.titleLeft)).toBeLessThanOrEqual(TOLERANCE);
});
