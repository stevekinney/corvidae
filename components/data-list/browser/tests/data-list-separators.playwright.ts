/// <reference lib="dom" />
/**
 * A DataList draws a quiet hairline between its rows and none after the last (a three-row list and
 * a three-row group each draw exactly two), and a status word is never cut: at 1280px a status
 * longer than the 128px column wraps inside it, stays left of the title by at least the 12px gap,
 * and its text is not clipped. Measured on the `separators` fixture.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

/** Sub-pixel rounding in layout. */
const TOLERANCE = 1;

test.beforeEach(async ({ page }) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await page.goto(fixtureRoute('data-list', { fixtureName: 'separators' }), {
    waitUntil: 'load',
  });
});

test('DataList rows are separated only between each other', async ({ page }) => {
  for (const id of ['ungrouped', 'grouped']) {
    const rows = page.locator(`[data-testid="${id}"] .cinder-stacked-list-item`);
    await rows.first().waitFor({ state: 'visible' });
    expect(await rows.count()).toBe(3);
    // A separator is a generated ::after with a nonzero border; the last row's is not generated.
    const drawn = await rows.evaluateAll(
      (elements) =>
        elements.filter((element) => {
          const style = getComputedStyle(element, '::after');
          return style.content !== 'none' && Number.parseFloat(style.borderBlockEndWidth) > 0;
        }).length,
    );
    expect(drawn).toBe(2);
  }
});

test('the row before a tinted group row draws no hairline', async ({ page }) => {
  const rows = page.locator('[data-testid="group-row"] .cinder-stacked-list-item');
  await rows.first().waitFor({ state: 'visible' });
  expect(await rows.count()).toBe(3);
  const drawn = await rows.evaluateAll((elements) =>
    elements.map((element) => {
      const style = getComputedStyle(element, '::after');
      return style.content !== 'none' && Number.parseFloat(style.borderBlockEndWidth) > 0;
    }),
  );
  // The first plain row is followed by a plain row: a hairline. The second is followed by the
  // tinted group row, whose own edge is the boundary: none. The group row is last: none.
  expect(drawn).toEqual([true, false, false]);
  const group = rows.nth(2);
  expect(
    await group.evaluate((element) =>
      element.classList.contains('cinder-stacked-list-item--group'),
    ),
  ).toBe(true);
});

test('a long status word wraps inside the status column and never meets the title', async ({
  page,
}) => {
  const row = page.locator('[data-testid="ungrouped"] .cinder-stacked-list-item').first();
  await row.waitFor({ state: 'visible' });
  const read = await row.evaluate((element) => {
    const status = element.querySelector('.cinder-stacked-list-item__status');
    // The whole phrase is one `.cinder-status-dot__label`, a flex item (so a block box): its own
    // `getClientRects()` is one rect however many lines it wraps to. A Range over its text gives
    // one rect per line box.
    const label = element.querySelector('.cinder-status-dot__label');
    const title = element.querySelector('.cinder-stacked-list-item__title');
    if (!(status instanceof HTMLElement) || label === null || title === null)
      throw new Error('The row has no status label or title.');
    const textRange = document.createRange();
    textRange.selectNodeContents(label);
    const labelRects = [...textRange.getClientRects()];
    return {
      // The cell's own end padding is the gap `--cinder-space-3` reserves before the title.
      gap: Number.parseFloat(getComputedStyle(status).paddingInlineEnd),
      labelRight: Math.max(...labelRects.map((rect) => rect.right)),
      labelLines: new Set(labelRects.map((rect) => Math.round(rect.top))).size,
      titleLeft: title.getBoundingClientRect().left,
      scrollWidth: status.scrollWidth,
      clientWidth: status.clientWidth,
      scrollHeight: status.scrollHeight,
      clientHeight: status.clientHeight,
    };
  });
  expect(read.gap).toBeGreaterThanOrEqual(12);
  expect(read.labelLines).toBeGreaterThan(1);
  expect(read.labelRight).toBeLessThanOrEqual(read.titleLeft - read.gap + TOLERANCE);
  expect(read.scrollWidth).toBe(read.clientWidth);
  expect(read.scrollHeight).toBeLessThanOrEqual(read.clientHeight + TOLERANCE);
});
