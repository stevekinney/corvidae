/// <reference lib="dom" />
/**
 * COR-2922: a docked Combobox sheet is flush with both physical viewport edges on phones, and at
 * 320 by 640 its top edge stays below the app bar even though a docked save bar lifts the sheet.
 * The anchored panel's inline cap (`min(32rem, 100vw - 16px)`) used to outrank the sheet's
 * `max-width: none` and left a 16px strip of page on the right; the sheet's 90dvh cap used to count
 * from the sheet's own bottom, so a lifted sheet could climb to the top of the viewport.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

for (const [width, height] of [
  [320, 640],
  [375, 812],
] as const) {
  test(`the Combobox sheet spans the viewport and clears the app bar at ${width} by ${height}`, async ({
    page,
  }) => {
    await resizeAndSettle(page, { width, height });
    await page.goto(fixtureRoute('combobox', { fixtureName: 'docked' }), { waitUntil: 'load' });
    await page.getByRole('combobox', { name: 'Model' }).click();

    const panel = page.locator('.cinder-combobox__panel[data-cinder-sheet="docked"]');
    await expect(panel).toBeVisible();
    const read = await page.evaluate(() => {
      const sheet = document
        .querySelector('.cinder-combobox__panel[data-cinder-sheet="docked"]')
        ?.getBoundingClientRect();
      const appBar = document.querySelector('[data-testid="app-bar"]')?.getBoundingClientRect();
      if (!sheet || !appBar) throw new Error('The sheet or the app bar is not on the page.');
      return { left: sheet.left, right: sheet.right, top: sheet.top, appBarBottom: appBar.bottom };
    });
    expect(Math.abs(read.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(read.right - width)).toBeLessThanOrEqual(1);
    expect(read.top).toBeGreaterThanOrEqual(read.appBarBottom - 1);
  });
}
