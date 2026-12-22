/// <reference lib="dom" />
/** Empty, full, half and read-only stars paint under a policy that loads no images. */
import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import {
  paints,
  serveWithStrictContentPolicy,
} from '@lostgradient/testing/playwright/strict-content-policy';
import { expect, test } from '@playwright/test';

for (const colorScheme of ['light', 'dark'] as const) {
  test(`${colorScheme}: every rating star paints without loading an image`, async ({ page }) => {
    const violations = await serveWithStrictContentPolicy(page, colorScheme);
    await page.goto(`${fixtureRoute('rating')}&marks`, { waitUntil: 'load' });

    const fields = page.getByTestId('marks').locator('.cinder-rating-field');
    for (const [index, name] of ['empty', 'full', 'half', 'readonly'].entries()) {
      const star = fields.nth(index).locator('.cinder-rating__star');
      expect.soft(await paints(star), name).toBe(true);
    }
    expect(violations).toEqual([]);
  });
}
