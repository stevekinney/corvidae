/// <reference lib="dom" />
/**
 * COR-2921: under a phone-width container Pagination swaps its page list for a position label in
 * every mode, and under a coarse pointer each step button answers a press over at least 44 by 44
 * px while its painted face stays as drawn. Measured on the `phone` fixture.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test } from '@playwright/test';

const expectedLabels: Record<string, string> = {
  numbered: 'Page 3 of 12',
  'open-ended': 'Page 3',
  callbacks: 'Page 2 of 4',
};

test.describe('on a phone', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('every mode shows its position in place of the page list', async ({ page }) => {
    await resizeAndSettle(page, { width: 375, height: 812 });
    await page.goto(fixtureRoute('pagination', { fixtureName: 'phone' }), { waitUntil: 'load' });
    for (const [testId, label] of Object.entries(expectedLabels)) {
      const root = page.getByTestId(testId);
      await expect(root.locator('.cinder-pagination__position')).toBeVisible();
      await expect(root.locator('.cinder-pagination__position')).toHaveText(label);
      await expect(root.locator('.cinder-pagination__pages')).toBeHidden();
    }
  });

  test('each step button answers a press over at least 44 by 44 px', async ({ page }) => {
    await resizeAndSettle(page, { width: 375, height: 812 });
    await page.goto(fixtureRoute('pagination', { fixtureName: 'phone' }), { waitUntil: 'load' });
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    for (const testId of Object.keys(expectedLabels)) {
      const steps = page.getByTestId(testId).locator('.cinder-pagination__step');
      await expect(steps).toHaveCount(2);
      for (let index = 0; index < 2; index++) {
        const read = await steps.nth(index).evaluate((node) => {
          const area = getComputedStyle(node, '::after');
          const { x, y, width, height } = node.getBoundingClientRect();
          // 21px above and below the centre is outside a face under 42px tall and inside a 44px
          // target, so a hit there lands on the button only if the target reaches that far.
          const hits = [-21, 21].map((offset) => {
            const hit = document.elementFromPoint(x + width / 2, y + height / 2 + offset);
            return hit === node;
          });
          return {
            targetWidth: Number.parseFloat(area.width),
            targetHeight: Number.parseFloat(area.height),
            faceWidth: width,
            faceHeight: height,
            hits,
          };
        });
        expect(read.targetWidth).toBeGreaterThanOrEqual(44);
        expect(read.targetHeight).toBeGreaterThanOrEqual(44);
        // The face is not enlarged to reach the target.
        expect(read.faceWidth).toBeLessThan(44);
        expect(read.faceHeight).toBeLessThan(44);
        expect(read.hits).toEqual([true, true]);
      }
    }
  });
});

test('on a wide viewport the page list shows and the position label does not', async ({ page }) => {
  await resizeAndSettle(page, { width: 1280, height: 800 });
  await page.goto(fixtureRoute('pagination', { fixtureName: 'phone' }), { waitUntil: 'load' });
  const numbered = page.getByTestId('numbered');
  await expect(numbered.locator('.cinder-pagination__pages')).toBeVisible();
  await expect(numbered.locator('.cinder-pagination__position')).toBeHidden();
});
