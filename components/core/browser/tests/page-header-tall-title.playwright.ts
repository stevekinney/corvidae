/// <reference lib="dom" />
/**
 * A title in a face taller than its line box overflows the box by a few pixels with every word of it
 * shown, which is not being cut off (COR-3646). The face here is a system one with its ascent and
 * descent overridden, so the case does not depend on a font's own metrics.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test } from '@playwright/test';

const TALL_FACE = `
  @font-face {
    font-family: 'tall-face';
    src: local('DejaVu Sans'), local('Liberation Sans'), local('Arial');
    ascent-override: 130%;
    descent-override: 60%;
  }
  .cinder-page-header__title {
    font-family: 'tall-face';
  }
`;

const CASES = [
  { id: 'one-line', lines: 1, cut: false },
  { id: 'one-line-clamped', lines: 1, cut: false },
  { id: 'two-lines', lines: 2, cut: false },
  { id: 'cut-in-height', lines: 2, cut: true },
  { id: 'cut-in-width', lines: 1, cut: true },
] as const;

test('only a title that hides words gets the tooltip and a tab stop', async ({ page }) => {
  await page.goto(`${fixtureRoute('page-header')}&tall-title=1`, { waitUntil: 'load' });
  await page.addStyleTag({ content: TALL_FACE });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  // A face that arrives after the header measured it changes no box, so the titles are remeasured.
  await page.evaluate(() => {
    for (const host of document.querySelectorAll<HTMLElement>('.narrow-header')) {
      host.style.display = 'none';
      void host.offsetHeight;
      host.style.display = '';
    }
  });

  for (const { id, lines, cut } of CASES) {
    const title = page.getByTestId(id).locator('.cinder-page-header__title');
    const shape = await title.evaluate((element) => {
      const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
      return {
        lines: Math.round(element.clientHeight / lineHeight),
        overflow: element.scrollHeight - element.clientHeight,
      };
    });
    expect(shape.lines, id).toBe(lines);
    // The face does spill past its box, or the case proves nothing.
    expect(shape.overflow, id).toBeGreaterThan(1);
    if (cut) await expect(title, id).toHaveAttribute('tabindex', '0');
    else await expect(title, id).not.toHaveAttribute('tabindex');
    await title.hover();
    await expect(page.getByRole('tooltip'), id).toHaveCount(cut ? 1 : 0);
    await page.mouse.move(0, 0);
  }
});
