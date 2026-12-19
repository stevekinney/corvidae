import { expect, test } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

for (const width of [320, 1280, 375]) {
  test.describe(`Section at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch: width === 375 });

    test.beforeEach(async ({ page }) => {
      await page.goto(`${fixtureRoute('section')}&empty`, { waitUntil: 'load' });
    });

    test('an empty snippet ends at the header and real content keeps its gap', async ({ page }) => {
      const empty = page.getByRole('region', { name: 'Scheduling' });
      const emptyHeader = empty.locator('.cinder-section__header');
      await expect(empty.getByText('The next seven days')).toBeVisible();
      await expect(empty.locator('.cinder-section__content')).toBeAttached();
      await expect(emptyHeader).toHaveCSS('margin-block-end', '0px');
      const [sectionBox, headerBox] = await Promise.all([
        empty.boundingBox(),
        emptyHeader.boundingBox(),
      ]);
      expect(Math.abs(sectionBox!.height - headerBox!.height)).toBeLessThanOrEqual(1);

      const filled = page.getByRole('region', { name: 'Run details' });
      const [filledHeader, content] = await Promise.all([
        filled.locator('.cinder-section__header').boundingBox(),
        filled.locator('.cinder-section__content').boundingBox(),
      ]);
      const gap = content!.y - (filledHeader!.y + filledHeader!.height);
      expect(Math.abs(gap - 12)).toBeLessThanOrEqual(1);
    });

    if (width !== 320) {
      test('the level 3 title is larger than a default description list term', async ({ page }) => {
        const section = page.getByRole('region', { name: 'Run details' });
        const [titleSize, termSize] = await Promise.all([
          section
            .getByRole('heading', { level: 3 })
            .evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize)),
          section
            .locator('dt')
            .evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize)),
        ]);
        expect(titleSize).toBeGreaterThan(termSize);
      });
    }
  });
}
