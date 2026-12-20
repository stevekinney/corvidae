import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test } from '@playwright/test';
import {
  ALIGNMENT_TOLERANCE,
  boxOf,
  firstLineOf,
} from '../../../../testing/testing/src/playwright/first-line-alignment.ts';

for (const { width, hasTouch } of [
  { width: 320, hasTouch: false },
  { width: 1280, hasTouch: false },
  { width: 375, hasTouch: true },
]) {
  test.describe(`Toggle description at ${width}px${hasTouch ? ' with touch' : ''}`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch });

    test('the description sits 4px below the label and the switch meets its first line', async ({
      page,
    }) => {
      await page.goto(`${fixtureRoute('toggle')}&below`, { waitUntil: 'load' });
      const field = page.locator('.cinder-toggle-field[data-cinder-description="below"]');
      const control = field.getByRole('switch');
      await expect(control).toBeVisible();

      const label = field.locator('.cinder-toggle-field__label');
      const description = field.locator('.cinder-toggle-field__description');
      const [descriptionBox, labelBox] = await Promise.all([boxOf(description), boxOf(label)]);
      const gap = descriptionBox.top - labelBox.bottom;
      expect(Math.abs(gap - 4), 'gap between the label and description boxes').toBeLessThanOrEqual(
        1,
      );

      const [switchBox, labelLine] = await Promise.all([boxOf(control), firstLineOf(label)]);
      expect(
        Math.abs(switchBox.center - labelLine.center),
        'first-line alignment',
      ).toBeLessThanOrEqual(ALIGNMENT_TOLERANCE);
    });
  });
}
