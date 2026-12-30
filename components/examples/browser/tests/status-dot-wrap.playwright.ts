/// <reference lib="dom" />
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

async function open(page: Page, direction: 'ltr' | 'rtl', width = 1280) {
  await page.goto(`${fixtureRoute('drawer')}&small-fixes=1&dir=${direction}`);
  await resizeAndSettle(page, { width, height: 900 });
  await expect(page.getByTestId('status')).toBeVisible();
}

/** How far the dot's middle is from the middle of the word's first line, in pixels. */
const dotOffFirstLine = (status: Locator) =>
  status.evaluate((host) => {
    const dot = host.querySelector('.cinder-status-dot__indicator')!.getBoundingClientRect();
    const label = host.querySelector('.cinder-status-dot__label')!;
    const range = document.createRange();
    range.selectNodeContents(label);
    const first = range.getClientRects()[0]!;
    return {
      offset: Math.abs(dot.top + dot.height / 2 - (first.top + first.height / 2)),
      wraps: label.getBoundingClientRect().height > first.height * 1.5,
    };
  });

for (const direction of ['ltr', 'rtl'] as const) {
  for (const width of [1280, 390, 320]) {
    test(`a wrapped status word keeps its dot on the first line (${direction}, ${width})`, async ({
      page,
    }) => {
      await open(page, direction, width);
      for (const id of ['status', 'status-small', 'status-pill']) {
        const { offset, wraps } = await dotOffFirstLine(page.getByTestId(id));
        expect(wraps, id).toBe(true);
        expect.soft(offset, id).toBeLessThanOrEqual(1);
      }
    });
  }

  test(`the dot stays on the first line with text at 200% (${direction})`, async ({ page }) => {
    await open(page, direction);
    await page.addStyleTag({ content: 'html { font-size: 200%; }' });
    const { offset, wraps } = await dotOffFirstLine(page.getByTestId('status'));
    expect(wraps).toBe(true);
    expect(offset).toBeLessThanOrEqual(1);
  });
}
